// `agent-space init --interview` (roadmap 1.9): the questions an agent asks
// before it proposes vaults, entries and an index file; nothing is written
// until the person confirms the proposal.
import * as fs from "node:fs";
import * as path from "node:path";

import { usage } from "./errors.js";
import { type Env, openHome } from "./home.js";
import { canonicalRepos } from "./model.js";
import { addEntry, guardCheck, type GuardInput, listEntries, writeGuarded } from "./store.js";
import { addVault, checkVaultName, DEFAULT_VAULT, initHome, readableVault } from "./vault.js";

export const QUESTIONS = [
  { key: "who", question: "Who are you, in one line? (name and role; it goes into the index an agent reads first)" },
  { key: "work", question: "What work do you do? (one line per kind of work, for example: client work for Acme)" },
  {
    key: "projects",
    question: "Which projects should Space know about? (for each: a title, the vault it belongs in, and the remote URLs of its repositories if it has any)",
  },
] as const;

export interface Answers {
  readonly who: string;
  readonly work: readonly string[];
  readonly vaults: readonly string[];
  readonly projects: readonly { readonly title: string; readonly vault: string; readonly repos: readonly string[] }[];
}

export interface ProposedEntry {
  readonly vault: string;
  readonly zone: "items";
  readonly kind: "project" | "note";
  readonly title: string;
  readonly repos: readonly string[];
}

export interface Proposal {
  readonly vaults: readonly string[];
  readonly entries: readonly ProposedEntry[];
  readonly index: string;
}

const oneLine = (s: string): string => s.replace(/\s+/g, " ").trim();

export function readAnswers(file: string): Answers {
  let raw: unknown;
  try {
    raw = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (e) {
    throw usage(`answers file ${file} is not readable JSON (${(e as Error).message})`);
  }
  const a = (raw ?? {}) as Record<string, unknown>;
  const list = (v: unknown, what: string): string[] => {
    if (v === undefined) return [];
    if (!Array.isArray(v) || !v.every((x) => typeof x === "string")) throw usage(`answers: ${what} must be a list of strings`);
    return v.map(oneLine).filter(Boolean);
  };
  if (typeof a.who !== "string" || !oneLine(a.who)) throw usage("answers: who must be a line of text");
  const projects = a.projects === undefined ? [] : a.projects;
  if (!Array.isArray(projects)) throw usage("answers: projects must be a list");
  return {
    who: oneLine(a.who),
    work: list(a.work, "work"),
    vaults: list(a.vaults, "vaults").map(checkVaultName),
    projects: projects.map((p: unknown) => {
      const q = (p ?? {}) as Record<string, unknown>;
      if (typeof q.title !== "string" || !oneLine(q.title)) throw usage("answers: every project needs a title");
      const vault = q.vault === undefined ? DEFAULT_VAULT : checkVaultName(String(q.vault));
      return { title: oneLine(q.title), vault, repos: q.repos === undefined ? [] : canonicalRepos(list(q.repos, "repos")) };
    }),
  };
}

export function propose(a: Answers): Proposal {
  const vaults = [...new Set([DEFAULT_VAULT, ...a.vaults, ...a.projects.map((p) => p.vault)])];
  // A project without a repository yet is filed as a note: a project entry names its repos (doctor 1.8).
  const entries: ProposedEntry[] = a.projects.map((p) =>
    p.repos.length
      ? { vault: p.vault, zone: "items", kind: "project", title: p.title, repos: p.repos }
      : { vault: p.vault, zone: "items", kind: "note", title: `Project ${p.title}: add its repositories once it has some`, repos: [] },
  );
  const lines = [
    "# Space index",
    "",
    "Read this first. It says what this Space holds and where, so an agent does not search all of it.",
    "",
    `Owner: ${a.who}`,
    "",
    ...(a.work.length ? ["Work:", "", ...a.work.map((w) => `- ${w}`), ""] : []),
    "## Vaults",
    "",
    "Each vault is one audience and its own Git repository under `vaults/<name>/`.",
    "",
    ...vaults.map((v) => `- \`${v}\``),
    "",
    "## Zones",
    "",
    "- `items/`: the owner's notes, to-dos, filed text and entries agents made for the owner. Never loaded into a session on its own.",
    "- `shared/`: what the owner released; each entry has one binding (a project, a product or the team).",
    "",
    "## Kinds",
    "",
    "note, todo, project, product, knowledge.",
    "",
    "## Projects",
    "",
    ...(a.projects.length ? a.projects.map((p) => `- ${p.title} (vault \`${p.vault}\`): ${p.repos.length ? p.repos.join(", ") : "no repository yet"}`) : ["- none yet"]),
    "",
    "## How to find things",
    "",
    "- `agent-space list --vault <name> --json` lists the entries of a vault: id, kind, state, title.",
    "- `agent-space list --kind knowledge --json` lists knowledge entries; `answers:` in each says which question it answers.",
    "- `agent-space show <id> --vault <name> --json` prints one entry.",
    "",
  ];
  return { vaults, entries, index: lines.join("\n") };
}

export function proposalText(p: Proposal): string {
  const out = ["Proposed Space (nothing written yet):", "", "  index.md"];
  for (const v of p.vaults) out.push(`  vaults/${v}/  (vault.json, items/, shared/; its own Git repository)`);
  out.push("", "Entries:");
  if (p.entries.length === 0) out.push("  none");
  for (const e of p.entries) out.push(`  vaults/${e.vault}/${e.zone}/  ${e.kind}  ${e.title}${e.repos.length ? `  repos: ${e.repos.join(", ")}` : ""}`);
  out.push("", "index.md:", "", ...p.index.split("\n").map((l) => (l ? `  ${l}` : "")), "Run the same command with --confirm to write this.");
  return `${out.join("\n")}\n`;
}

export const INDEX_STORE = "space.index";

/** Writes the proposal; every text passes the guard before the first byte lands. Re-running adds no duplicate. */
export function confirm(env: Env, p: Proposal, guard: GuardInput): void {
  guardCheck(INDEX_STORE, p.index, guard);
  for (const e of p.entries) guardCheck("space.items", `${e.title}\n${e.repos.join("\n")}`, guard);
  initHome(env);
  for (const v of p.vaults) if (v !== DEFAULT_VAULT && !vaultExists(env, v)) addVault(env, v);
  for (const e of p.entries) {
    const have = listEntries(env, e.vault, { kind: e.kind }).entries.some((x) => x.title === e.title);
    if (!have) addEntry({ env, vault: e.vault, kind: e.kind, title: e.title, repos: e.repos, guard });
  }
  const root = openHome(env, true) as string;
  writeGuarded({ store: INDEX_STORE, file: path.join(root, "index.md"), text: p.index, guard, root });
}

function vaultExists(env: Env, vault: string): boolean {
  try {
    return readableVault(env, vault) !== null;
  } catch {
    return false;
  }
}
