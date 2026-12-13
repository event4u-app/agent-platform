/**
 * "New sessions get their own tree" (road-to-a-tree-of-its-own-and-one-step-
 * to-ship 2.1; ADR-012 3 as amended): one value for the installation and one
 * per repository, in `worktree-default.json` under the state folder.
 *
 * A repository is keyed by its main checkout (normalized like a folder rule in
 * mappings.json), so a tree of it and a subfolder read the same value. Its own
 * value wins over the installation's.
 *
 * The installation's value is decided once, at the first read, and written:
 *   - a new installation — no event store yet, or one with no launch record and
 *     no session row (`storeHasHistory`) — starts with the default on;
 *   - an installation that already started sessions keeps today's behaviour
 *     (off) and is offered the default once (`offer: "pending"`), as one
 *     Needs-you › System item with a fixed version, so "Later" hides it for
 *     good and nobody's next start moves without being asked.
 * Writing the answer at the first read keeps it: a new installation stays on
 * after its first session exists. A store that cannot be read counts as one
 * with history: unsure, nothing moves.
 *
 * Off — for one repository, or `--all` for every one (which also drops each
 * repository's own value) — is today's behaviour exactly; that is the rollback.
 * The file holds repository paths and on/off only; no free text.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { spawnSync } from "node:child_process";

import type { Candidate } from "./attention.js";
import { normalizePath } from "./mappings.js";
import { ROOT, ensureRoot } from "./profiles.js";
import { openDriverSync } from "./store/driver.js";
import { storeFile } from "./store/store.js";

export const TREE_DEFAULT_FILE = path.join(ROOT, "worktree-default.json");
/** The Needs-you subject of the one-time offer. */
export const TREE_DEFAULT_OFFER = "worktree-default";

export type OnOff = "on" | "off";

export interface TreeDefaults {
  install: OnOff;
  /** Who set the installation's value: the first read for a new or an existing installation, or the person. */
  installBy: "new-installation" | "existing-installation" | "person";
  /** The one-time offer to an existing installation: still open, answered, or never made. */
  offer: "pending" | "answered" | "none";
  /** Main checkout → its own value. */
  repos: Record<string, OnOff>;
  /**
   * Task folders (road-to-an-environment-repository-per-project 5.2, ADR-012 § Proposed amendment B):
   * `on` puts a multi-repository task whose members point at each other below their environment
   * repository. Off unless the person turns it on; off is today's behaviour exactly.
   */
  taskFolders: OnOff;
}

export interface TreeDefaultRead {
  on: boolean;
  source: "repo" | "install";
  /** The repository's key (its main checkout); null outside git. */
  repo: string | null;
  git: boolean;
}

const onOff = (v: unknown): v is OnOff => v === "on" || v === "off";

/** Whether this installation already started sessions: a launch record or a session row in its event store. */
export function storeHasHistory(root: string = ROOT): boolean {
  const file = storeFile(root);
  if (!fs.existsSync(file)) return false;
  try {
    const db = openDriverSync(file, { readOnly: true });
    try {
      const tables = new Set(db.all<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table'").map((t) => t.name));
      const any = (t: string) => tables.has(t) && db.get(`SELECT 1 AS x FROM ${t} LIMIT 1`) !== undefined;
      return any("launches") || any("sessions");
    } finally {
      db.close();
    }
  } catch {
    return true;
  }
}

function parse(text: string): TreeDefaults | null {
  try {
    const o = JSON.parse(text);
    if (!o || typeof o !== "object" || !onOff(o.install)) return null;
    const repos: Record<string, OnOff> = {};
    if (o.repos && typeof o.repos === "object") for (const [k, v] of Object.entries(o.repos)) if (onOff(v)) repos[k] = v;
    const installBy = o.installBy === "new-installation" || o.installBy === "existing-installation" || o.installBy === "person" ? o.installBy : "person";
    const offer = o.offer === "pending" || o.offer === "answered" || o.offer === "none" ? o.offer : "none";
    return { install: o.install, installBy, offer, repos, taskFolders: o.taskFolders === "on" ? "on" : "off" };
  } catch {
    return null;
  }
}

const body = (d: TreeDefaults) => JSON.stringify({ schema: 1, ...d }, null, 2) + "\n";

function write(file: string, d: TreeDefaults, exclusive = false): void {
  if (file === TREE_DEFAULT_FILE) ensureRoot();
  else fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, body(d), { mode: 0o600, ...(exclusive ? { flag: "wx" } : {}) });
}

function readFile(file: string): TreeDefaults | null {
  try {
    return parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

/** The stored values; the first read decides the installation's and writes it. */
export function readTreeDefaults(file: string = TREE_DEFAULT_FILE, hasHistory: () => boolean = () => storeHasHistory()): TreeDefaults {
  const stored = readFile(file);
  if (stored) return stored;
  const first: TreeDefaults = hasHistory() ? { install: "off", installBy: "existing-installation", offer: "pending", repos: {}, taskFolders: "off" } : { install: "on", installBy: "new-installation", offer: "none", repos: {}, taskFolders: "off" };
  try {
    // Two first reads at once: whoever creates the file decides; the other reads that.
    write(file, first, true);
  } catch {
    return readFile(file) ?? first;
  }
  return first;
}

/** The main checkout of `cwd`'s repository, normalized; null outside git. */
export function repoKey(cwd: string): string | null {
  const r = spawnSync("git", ["-C", cwd, "rev-parse", "--path-format=absolute", "--git-common-dir", "--show-toplevel"], { encoding: "utf8", timeout: 10_000, env: { ...process.env, GIT_OPTIONAL_LOCKS: "0", GIT_TERMINAL_PROMPT: "0" } });
  if (r.status !== 0) return null;
  const [common, top] = r.stdout.trim().split(/\r?\n/);
  if (!common) return null;
  const main = path.basename(common) === ".git" ? path.dirname(common) : (top ?? null);
  return main ? normalizePath(main) : null;
}

/** The default for a start in `cwd`: its repository's own value, else the installation's; never on outside git. */
export function treeDefaultFor(cwd: string, file: string = TREE_DEFAULT_FILE): TreeDefaultRead {
  const d = readTreeDefaults(file);
  const repo = repoKey(cwd);
  if (!repo) return { on: false, source: "install", repo: null, git: false };
  const own = d.repos[repo];
  return own ? { on: own === "on", source: "repo", repo, git: true } : { on: d.install === "on", source: "install", repo, git: true };
}

/** Sets the value for one repository, or for every one (`all`: the installation's, dropping each repository's own). */
export function setTreeDefault(value: OnOff, where: { repo: string } | { all: true }, file: string = TREE_DEFAULT_FILE): TreeDefaults {
  const d = readTreeDefaults(file);
  const next: TreeDefaults = "all" in where ? { install: value, installBy: "person", offer: d.offer === "pending" ? "answered" : d.offer, repos: {}, taskFolders: d.taskFolders } : { ...d, repos: { ...d.repos, [where.repo]: value } };
  write(file, next);
  return next;
}

/** Turns task folders on or off for every start (5.2); off is the way back to `<repo>/.worktrees/<task>` everywhere. */
export function setTaskFolders(value: OnOff, file: string = TREE_DEFAULT_FILE): TreeDefaults {
  const next: TreeDefaults = { ...readTreeDefaults(file), taskFolders: value };
  write(file, next);
  return next;
}

/** The one-time offer to an installation that already started sessions; null once answered or never made. */
export function offerCandidate(d: TreeDefaults): Candidate | null {
  if (d.offer !== "pending") return null;
  return {
    kind: "update",
    subject: TREE_DEFAULT_OFFER,
    who: "Own trees",
    what: "new sessions can get a tree of their own",
    detail: "agent-nexus worktree-default on --all · off for one repository restores today's behaviour there",
    since: new Date(0).toISOString(),
    // Fixed: "Later" hides it until it changes, which it never does — offered once.
    version: "1",
    verb: "Turn on",
  };
}
