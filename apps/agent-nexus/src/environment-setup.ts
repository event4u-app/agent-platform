/**
 * `agent-nexus project setup` (road-to-an-environment-repository-per-project 2.1b): Agent Environment's
 * `setup` through the bridge. The product reads the environment repository's agent-environment.yml,
 * clones the members missing there, fetches the others and records what it cloned; `setup --undo`
 * removes only that. Nexus parses nothing of the file, clones nothing and keeps nothing: one
 * `agent-environment setup --json` call, run in the repository's folder (the product finds the file from
 * it), with SETUP_TIMEOUT_MS, and its answer is passed on.
 *
 * Who may: whoever runs the CLI. The caller's environment travels with the call, so the product applies its
 * own rule (its contract § Who may open; `setup` is open to every caller there). Nexus offers setup on no
 * remote method, MCP tool or window action, so nothing reaching Nexus from outside can start a clone.
 */

import * as path from "node:path";

import { callEnvironment, ENVIRONMENT_INSTALL, environmentArgs, type EnvironmentDeps } from "./environment.js";
import { environmentRepositoryAbove, ENVIRONMENT_FILE, pinMismatch } from "./environment-import.js";
import { findProject, ProjectError, readProjects } from "./projects.js";
import { printable } from "./vendor/harness/later.js";

export interface SetupInput {
  /** The environment repository, or a folder in it. */
  dir?: string;
  /** A stored project: the repository it was imported from, else the one above its main member. */
  project?: string;
  /** Optional members to clone too (`--with`). */
  with: readonly string[];
  undo: boolean;
}

export interface SetupReply {
  /** The product's exit: 0, or 1 when a member failed (setup only). */
  exit: number;
  /** The product's answer as it gave it. */
  json: Record<string, unknown>;
}

/** The folder the call names and runs in: `dir`, else the project's environment repository. */
export function setupFolder(input: Pick<SetupInput, "dir" | "project">, file?: string): string {
  if (input.dir !== undefined && input.project !== undefined) throw new ProjectError("bad-value", "name either a folder or --project, not both");
  if (input.dir !== undefined) return path.resolve(input.dir);
  if (input.project === undefined) throw new ProjectError("no-environment", "name the environment repository's folder, or a project with --project");
  const p = findProject(readProjects(file).projects, input.project);
  const main = p.members.find((m) => m.main);
  const repo = p.environment ?? (main ? environmentRepositoryAbove(main.path) : null);
  if (repo === null) throw new ProjectError("no-environment", `"${p.name}" lies in no environment repository (no ${ENVIRONMENT_FILE} with a project section above its main member)`);
  return repo;
}

/** One `agent-environment setup --json` call. A refusal, or no answer, is a ProjectError; a failed member is exit 1. */
export function setupEnvironment(input: SetupInput, opts: { file?: string; deps?: EnvironmentDeps } = {}): SetupReply {
  if (input.undo && input.with.length) throw new ProjectError("bad-value", "--undo takes no --with: it removes what setup cloned, whatever was switched on");
  const dir = setupFolder(input, opts.file);
  const values: Record<string, string | string[]> = { dir };
  if (input.with.length) values.with = [...input.with];
  // setup asks nothing at a terminal: the caller's stdin is never handed to it.
  const r = callEnvironment(environmentArgs("setup", [], values, input.undo ? ["undo"] : []), { ...opts.deps, cwd: dir, terminal: false });
  if (r.kind === "absent") throw new ProjectError("environment-absent", `agent-environment is not installed; it clones the members. Install it: ${ENVIRONMENT_INSTALL}`);
  if (r.kind === "unavailable") throw new ProjectError("environment-refused", `agent-environment did not answer (${r.reason})`);
  // A failed member is exit 1 with every member's outcome; exit 1 with an error (no repository found) is a refusal.
  if (r.exit === 0 || (r.exit === 1 && !input.undo && Array.isArray(r.json.members))) return { exit: r.exit, json: r.json };
  const pinned = pinMismatch(r.json);
  if (pinned) throw pinned;
  const e = r.json.error as { message?: unknown } | undefined;
  throw new ProjectError("environment-refused", `agent-environment refused: ${typeof e?.message === "string" ? printable(e.message, Number.POSITIVE_INFINITY) : `exit ${r.exit}`}`);
}

interface Member {
  name: string;
  path: string;
  dir: string;
  result: string;
  reason: string | null;
}

/** The product's string made inert for a terminal: a Git message in a reason can carry control sequences. */
const str = (v: unknown): string => (typeof v === "string" ? printable(v, Number.POSITIVE_INFINITY) : "");
const list = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? v.filter((x): x is Record<string, unknown> => typeof x === "object" && x !== null) : []);
const quote = (s: string) => (/^[\w./:@+-]+$/.test(s) ? s : JSON.stringify(s));

/** A setup answer as lines: each member's outcome, the record, the way out and the next step. */
export function setupText(json: Record<string, unknown>): string {
  const repo = str(json.repository);
  const members: Member[] = list(json.members).map((m) => ({ name: str(m.name), path: str(m.path), dir: str(m.dir), result: str(m.result), reason: typeof m.reason === "string" ? str(m.reason) : null }));
  const w1 = Math.max(4, ...members.map((m) => m.name.length));
  const w2 = Math.max(4, ...members.map((m) => m.path.length));
  const out = [`${str(json.name)}  ${repo}`];
  for (const m of members) out.push(`  ${m.name.padEnd(w1)} ${m.path.padEnd(w2)} ${m.result}${m.reason ? `  (${m.reason})` : ""}`.trimEnd());
  const unignored = Array.isArray(json.unignored) ? json.unignored.filter((x): x is string => typeof x === "string").map(str) : [];
  if (unignored.length) out.push(`not ignored by ${path.basename(repo)}'s Git: add these to its .gitignore: ${unignored.join(", ")}`);
  const cloned = members.some((m) => m.result === "cloned");
  if (typeof json.record === "string") out.push(`Record: ${str(json.record)}${cloned ? `. Remove what setup cloned: agent-nexus project setup ${quote(repo)} --undo` : ""}`);
  if (members.some((m) => m.result === "cloned" || m.result === "fetched")) out.push(`A project from its members: agent-nexus project import-environment ${quote(repo)}`);
  return out.join("\n");
}

/** An undo answer as lines: what was removed, what was kept and why. */
export function undoText(json: Record<string, unknown>): string {
  const rows = [
    ...list(json.removed).map((x) => ({ name: str(x.name), dir: str(x.dir), what: "removed" })),
    ...list(json.kept).map((x) => ({ name: str(x.name), dir: str(x.dir), what: `kept  (${str(x.reason)})` })),
  ];
  const w1 = Math.max(4, ...rows.map((r) => r.name.length));
  const out = [`${str(json.name)}  ${str(json.repository)}`];
  if (typeof json.note === "string") out.push(str(json.note));
  for (const r of rows) out.push(`  ${r.name.padEnd(w1)} ${r.dir} ${r.what}`);
  out.push(typeof json.record === "string" ? `Record: ${str(json.record)} (the members kept)` : "Record: none left");
  return out.join("\n");
}
