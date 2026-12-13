/**
 * The trees of a repository as Nexus reads them (road-to-a-tree-of-its-own-
 * and-one-step-to-ship 1.4, 4.1–4.3; ADR-012 1, 9): who made each one, whether
 * it can go, and the one removal rule.
 *
 * Who made a tree is read from its folder, and inside `.worktrees` from its
 * branch — the shapes are the makers' own (ADR-012 Context):
 *   - `nexus`          `<main>/.worktrees/<name>` on branch `worktree-<name>`
 *   - `agent-config`   any other tree under `<main>/.worktrees/` (the skill
 *                      checks out `.worktrees/<branch>` on the branch itself)
 *   - `claude`         `<main>/.claude/worktrees/…` (Claude Code's own folder)
 *   - `nexus-earlier`  `<main's parent>/<main's name>.worktrees/…` (Nexus
 *                      before ADR-012), or a branch `agent-switch/…`
 *   - `task-folder`    `<environment repository>/.worktrees/<task>/<member path>`
 *                      on branch `worktree-<task>` (environment-repository 5.2/5.3:
 *                      a task's trees side by side, src/tree-set.ts); listed under
 *                      its member's repository, grouped by task, removed one member
 *                      at a time, and the last removal takes the emptied task folder
 *   - `other`          everything else, the main checkout included
 *
 * Whether a tree can go is agent-config's answer when it is installed (its
 * `worktree:cleanup inventory --json`, the contract tests/contract pins), and
 * `unknown` otherwise. Removal exists once: with agent-config its `apply` for
 * that one branch; without it one clean tree as `git worktree remove` without
 * force would remove it (but through the confined removes, environment-repository
 * 5.5c: `removeLinkedTree`), and only when both hold:
 *   - its tip is reachable from a remote-tracking ref (`refs/remotes/…`) or is
 *     the head of a merged PR in the PR cache. Another local branch is no
 *     proof: it is only another name in the same repository.
 *   - it holds no ignored file that cannot be made again, because the removal,
 *     as `git worktree remove`, deletes ignored files without asking. An ignored file is fine
 *     only under a well-known regenerable folder (REGENERABLE: node_modules,
 *     dist, build, caches, virtualenvs, …) or when it is exactly a
 *     `.worktreeinclude` copy made at birth: listed there, a regular file, and
 *     byte for byte the main checkout's file (sha-256, files up to 16 MiB).
 *     Anything else keeps the tree, and the refusal names the files, never
 *     their contents.
 * Both are decided on one tree: it is taken first (`bindLinkedTree`, 5.5h) and
 * read in its hold, and the removal is of that tree only.
 * Removal never deletes a branch, never removes a locked tree or the main
 * checkout, never prunes. A merged Nexus-made branch goes only by its own,
 * separately confirmed act (`deleteMergedBranch`, second pass 3.4): `git branch
 * -d`, never `-D`, never a remote branch.
 */

import { spawnSync } from "node:child_process";
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";

import type { Candidate } from "./attention.js";
import { resolveBinary } from "./providers.js";
import { bindLinkedTree, pruneTaskFolder, removeLinkedTree, TREE_BRANCH_PREFIX, TREES_DIR, type BoundTree } from "./start-choice.js";
import { inConfined } from "./plain-dir.js";
import { githubRepo, prsForHead, type Cache as PrCache } from "./pr-facts.js";
import type { SessionGitRow } from "./commands/pr.js";
import { canonical, pathKey } from "./git-facts.js";
import { ENVIRONMENT_INSTALL, REMOVAL_CLAIM_CAPABILITY, treeEnvironments, type TreeEnvironments } from "./environment.js";
import { claimStillHeld, dropRemovalClaim, renewWhileRemoving, writeRemovalClaim } from "./removal-claim.js";

export type TreeMaker = "nexus" | "nexus-earlier" | "claude" | "agent-config" | "task-folder" | "other";
export const TREE_MAKERS: readonly TreeMaker[] = ["nexus", "nexus-earlier", "claude", "agent-config", "task-folder", "other"];

export interface TreeRow {
  path: string;
  head: string | null;
  /** Short name; null on a detached HEAD. */
  branch: string | null;
  locked: boolean;
  /** The main checkout (the first entry git lists). */
  main: boolean;
}

/** `git worktree list --porcelain` for one repository. Pure. */
export function parseWorktreeList(out: string): TreeRow[] {
  return out
    .replace(/\r\n/g, "\n")
    .split(/\n\n+/)
    .map((block) => block.split("\n").filter(Boolean))
    .filter((lines) => lines.some((l) => l.startsWith("worktree ")))
    .map((lines, i) => {
      const get = (k: string) => lines.find((l) => l === k || l.startsWith(`${k} `))?.slice(k.length + 1) ?? null;
      const branch = get("branch");
      return { path: get("worktree")!, head: get("HEAD"), branch: branch ? branch.replace(/^refs\/heads\//, "") : null, locked: lines.some((l) => l === "locked" || l.startsWith("locked ")), main: i === 0 };
    });
}

const norm = (p: string) => p.replace(/\\/g, "/").replace(/\/+$/, "");
/**
 * A tree's path as a key (agent-config's verdicts, the listing, the round): on Windows `/` and `\` are one separator and
 * case does not count; elsewhere a `\` is part of a folder name, so `/r/a\b` and `/r/a/b` are two trees (4.8 (6)).
 */
const keyOf = (p: string, platform: NodeJS.Platform = process.platform) => {
  const win = platform === "win32";
  const trailing = win ? /[\\/]+$/ : /\/+$/;
  const stripped = p.replace(trailing, "");
  // A root keeps one separator: `/` is not ``, and on Windows `C:\` is not `C:` (that drive's current folder).
  const root = stripped === "" || (win && /^[a-z]:$/i.test(stripped));
  return pathKey(root ? p.replace(trailing, "/") : stripped, platform);
};
/**
 * A path's shape for matching folder names, trailing slashes dropped: a Windows path (on Windows, or spelled with a drive
 * or a share) reads `\` as `/`; elsewhere a `\` is part of a folder name (4.8 (6)).
 */
const shape = (p: string, platform: NodeJS.Platform = process.platform) => (platform === "win32" || /^([a-z]:[\\/]|\\\\)/i.test(p) ? norm(p) : p.replace(/\/+$/, ""));
/** A path as compared: forward slashes, and a Windows drive or share without case. */
const cmp = (p: string) => (/^([a-z]:|\/\/[^/])/i.test(p) ? p.toLowerCase() : p);

/** Where a task-folder tree sits (environment-repository 5.3): the environment repository, the task, the member path below it (forward slashes). */
export interface TaskFolderPlace {
  root: string;
  task: string;
  member: string;
}

/**
 * The task folder a tree of `main`'s repository sits in: `<root>/.worktrees/<task>/<member path>` on branch
 * `worktree-<task>` (src/tree-set.ts), outside the member's own checkout. When the member's checkout lies below that
 * root, it must be the same member path, so another member's place is never read as this one's. `root` keeps the
 * spelling of `row.path`. Null for every other tree. Pure.
 */
export function taskFolderOf(row: Pick<TreeRow, "path" | "branch" | "main">, main: string, platform: NodeJS.Platform = process.platform): TaskFolderPlace | null {
  if (row.main || !row.branch?.startsWith(TREE_BRANCH_PREFIX)) return null;
  const p = shape(row.path, platform);
  const m = shape(main, platform);
  if (cmp(p).startsWith(`${cmp(m)}/`)) return null;
  const parts = p.split("/");
  for (let i = parts.length - 3; i >= 1; i--) {
    if (parts[i] !== TREES_DIR || row.branch !== `${TREE_BRANCH_PREFIX}${parts[i + 1]}`) continue;
    const rootNorm = parts.slice(0, i).join("/");
    const member = parts.slice(i + 2).join("/");
    if (cmp(m).startsWith(`${cmp(rootNorm)}/`) && cmp(m.slice(rootNorm.length + 1)) !== cmp(member)) return null;
    // shape only turns `\` into `/` (Windows) and drops trailing slashes, so the root's length is the same in the given spelling.
    return { root: row.path.slice(0, rootNorm.length), task: parts[i + 1]!, member };
  }
  return null;
}

/** Who made a tree, from its folder (and in `.worktrees` its branch). See the header. Pure. */
export function treeMaker(row: TreeRow, main: string, platform: NodeJS.Platform = process.platform): TreeMaker {
  if (row.main) return "other";
  // On Windows git prints `/` and a native path has `\`; elsewhere a `\` is part of a folder name (4.8 (6)).
  const p = shape(row.path, platform);
  const m = shape(main, platform);
  const trees = `${m}/${TREES_DIR}/`;
  if (p.startsWith(trees)) {
    const rest = p.slice(trees.length);
    return !rest.includes("/") && row.branch === `${TREE_BRANCH_PREFIX}${rest}` ? "nexus" : "agent-config";
  }
  if (p.startsWith(`${m}/.claude/worktrees/`)) return "claude";
  if (taskFolderOf(row, main)) return "task-folder";
  if (p.startsWith(`${path.posix.dirname(m)}/${path.posix.basename(m)}.worktrees/`) || row.branch?.startsWith("agent-switch/")) return "nexus-earlier";
  return "other";
}

export interface Verdict {
  removable: boolean;
  reasons: string[];
}

/**
 * agent-config's inventory (`worktree:cleanup inventory <repo> --json`) as a
 * verdict per tree path: `safe` can go; `review` and `live` say why not. The
 * fields read are `rows[].path`, `rows[].classification` and `rows[].reasons`
 * (tests/contract/worktree-inventory.test.mjs). Null when it is not that shape. Pure.
 */
export function inventoryVerdicts(json: string, platform: NodeJS.Platform = process.platform): Map<string, Verdict> | null {
  let o: unknown;
  try {
    o = JSON.parse(json);
  } catch {
    return null;
  }
  const rows = (o as { rows?: unknown })?.rows;
  if (!Array.isArray(rows)) return null;
  const out = new Map<string, Verdict>();
  for (const r of rows as Record<string, unknown>[]) {
    if (typeof r?.path !== "string" || typeof r.classification !== "string") continue;
    const reasons = Array.isArray(r.reasons) ? r.reasons.filter((x): x is string => typeof x === "string") : [];
    out.set(keyOf(r.path, platform), { removable: r.classification === "safe", reasons: r.classification === "live" && !reasons.length ? ["live"] : reasons });
  }
  return out;
}

/**
 * One agent-config call: its exit status and output, or null when it is not installed or gave no answer. `timedOut`:
 * it was still running when its time ran out (its own child processes may go on).
 */
export type AcRunner = (args: string[]) => { status: number; stdout: string; timedOut?: true } | null;

export const AC_TIMEOUT_MS = 30_000;

/** agent-config as installed, or null when it is not. */
export const agentConfig: AcRunner = (args) => {
  const r = spawnSync(resolveBinary("agent-config"), args, { encoding: "utf8", timeout: AC_TIMEOUT_MS, maxBuffer: 16 * 1024 * 1024, env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } });
  // Ended by its time running out or by a signal: its own children (git removing a tree) may go on.
  if ((r.error as NodeJS.ErrnoException | undefined)?.code === "ETIMEDOUT" || (r.status === null && r.signal)) return { status: -1, stdout: r.stdout ?? "", timedOut: true };
  if (r.error || r.status === null) return null;
  return { status: r.status, stdout: r.stdout ?? "" };
};

/** agent-config's verdicts for one repository; null without agent-config or an answer. `offline` skips its forge lookup. */
export function acVerdicts(main: string, ac: AcRunner | null = agentConfig, offline = false): Map<string, Verdict> | null {
  if (!ac) return null;
  const r = ac(["worktree:cleanup", "inventory", main, "--json", ...(offline ? ["--offline"] : [])]);
  return r && r.status === 0 ? inventoryVerdicts(r.stdout) : null;
}

/** A tree row as `worktrees --json` gives it. */
export interface TreeJson extends TreeRow {
  maker: TreeMaker;
  removable: boolean | "unknown";
  reasons: string[];
  sessions: string[];
  /** Why an environment keeps the tree (4.6); null when none does, Agent Environment is absent, or it is the main checkout. */
  environment: EnvironmentKeep | null;
  /** The task folder the tree sits in (environment-repository 5.3); null for every other tree. */
  taskFolder: TaskFolderPlace | null;
}

/** The rows with maker, verdict and the environment that keeps a tree. Without agent-config's answer every verdict is `unknown`. */
export function treeRows(rows: readonly TreeRow[], main: string, verdicts: ReadonlyMap<string, Verdict> | null, sessionsAt: (p: string) => string[] = () => [], environments: EnvironmentsReader = () => ({ kind: "absent" })): TreeJson[] {
  return rows.map((r) => {
    const v = verdicts?.get(keyOf(r.path));
    const taskFolder = taskFolderOf(r, main);
    const environment = r.main ? null : environmentKeeps(r.path, environments, main, taskFolder?.task);
    // A tree the removal refuses is never listed as removable, whatever agent-config says.
    return { ...r, maker: treeMaker(r, main), removable: r.main || environment ? false : v ? v.removable : "unknown", reasons: r.main ? ["main checkout"] : (v?.reasons ?? []), sessions: sessionsAt(r.path), environment, taskFolder };
  });
}

/**
 * The one Needs-you item for trees that can go (4.2): about no session, so it
 * sits under Needs you › System; versioned by the set of trees, so "Later"
 * holds until another one joins. No new attention kind. Null when none. Pure.
 */
export function treesCanGo(trees: readonly { path: string }[]): Candidate | null {
  if (!trees.length) return null;
  const paths = trees.map((t) => t.path).sort();
  const n = paths.length;
  return {
    kind: "update",
    subject: "worktrees",
    who: n === 1 ? "1 tree" : `${n} trees`,
    what: n === 1 ? "1 tree can go" : `${n} trees can go`,
    detail: paths.map((p) => path.basename(p)).join(", "),
    since: new Date(0).toISOString(),
    version: crypto.createHash("sha256").update(paths.join("\0")).digest("hex").slice(0, 12),
    verb: "Show trees",
  };
}

// ---------- an archived session's tree (4.5) ----------

/** A tree path as agent-config's verdicts are keyed (`inventoryVerdicts`). */
export const treeKey = (p: string, platform: NodeJS.Platform = process.platform): string => keyOf(p, platform);

// ---------- a tree an environment still uses (4.6) ----------

/** How the removal rule reads Agent Environment: injected in tests, `onceEnvironments()` otherwise. */
export type EnvironmentsReader = () => TreeEnvironments;

/** One `status --json --read-only` call however often it is asked, so a pass over many trees asks once. */
export function onceEnvironments(read: EnvironmentsReader = () => treeEnvironments()): EnvironmentsReader {
  let got: TreeEnvironments | null = null;
  return () => (got ??= read());
}

/** The states in which an environment's containers run (the product's RUNNING). */
const ENV_RUNNING: ReadonlySet<string> = new Set(["starting", "ready", "degraded"]);

/** Why a tree stays for Agent Environment, and which environments use it. */
export interface EnvironmentKeep {
  reason: string;
  /** Empty when Agent Environment did not answer. */
  environments: { id: string; state: string }[];
}

/**
 * Whether an environment still uses `dir` (4.6): any environment whose record names the folder or
 * one below it (a `--tree <repo>=<dir>` may point inside a tree; a folder above, such as the main
 * checkout, never counts), or, given the tree's main checkout, a record of that repository whose tree
 * name is the folder's name or `alsoNamed` (a task-folder tree's task, the name a start from the Worktrees view gives
 * it; a record rebuilt from labels names only main checkouts) — running or not — a stopped, parked or failed one keeps its slot and data and starts again from
 * that folder. The reason names the command that stops or removes it; the environment itself is
 * never removed here. Agent Environment not installed: null, nothing changes. Installed but not
 * answering: the tree stays too, because a tree removed under a running environment cannot be
 * put back.
 */
export function environmentKeeps(dir: string, read: EnvironmentsReader, main?: string, alsoNamed?: string): EnvironmentKeep | null {
  const envs = read();
  if (envs.kind === "absent") return null;
  if (envs.kind === "unavailable" && envs.reason === "no-removal-claim") return { reason: `Agent Environment is older than the removal claim (its status names no "${REMOVAL_CLAIM_CAPABILITY}"), so a start in the tree while it is removed would not be refused: update it (\`${ENVIRONMENT_INSTALL}\`)`, environments: [] };
  if (envs.kind === "unavailable") return { reason: `Agent Environment did not answer (${envs.reason}), so whether an environment uses it is unknown: \`agent-environment status\` shows it`, environments: [] };
  const key = pathKey(canonical(dir));
  const below = (d: string) => {
    const k = pathKey(canonical(d));
    return k === key || k.startsWith(key.endsWith(path.sep) ? key : key + path.sep);
  };
  // A record rebuilt from the engine's labels names the main checkouts only; its tree name still says which tree.
  const mainKey = main === undefined ? null : pathKey(canonical(main));
  const names = new Set([path.basename(dir), ...(alsoNamed ? [alsoNamed] : [])]);
  const named = (e: { tree?: string; dirs: string[] }) => mainKey !== null && e.tree !== undefined && names.has(e.tree) && e.dirs.some((d) => pathKey(canonical(d)) === mainKey);
  const using = envs.list.filter((e) => e.dirs.some(below) || named(e));
  if (!using.length) return null;
  const said = using.map((e) =>
    ENV_RUNNING.has(e.state)
      ? `environment ${e.id} runs in it: \`agent-environment stop ${e.id}\` stops it, \`agent-environment remove ${e.id} --data\` removes it`
      : `environment ${e.id} is ${e.state} and keeps its data: \`agent-environment remove ${e.id} --data\` removes it`,
  );
  return { reason: said.join("; "), environments: using.map((e) => ({ id: e.id, state: e.state })) };
}

/**
 * Why a session's linked tree is not one 4.2 offers, from git, the PR cache and Agent Environment;
 * null when it is. Agent Environment is asked only for a tree git would let go.
 */
export function treeStays(r: SessionGitRow, rows: readonly SessionGitRow[], cache: PrCache, environments: EnvironmentsReader = onceEnvironments()): string | null {
  if (r.git!.dirty) return "uncommitted changes";
  const repo = githubRepo(r.git!.remote ?? null);
  if (!repo || !prsForHead(cache, repo, r.git!.headSha ?? null).some((p) => p.lifecycle === "MERGED")) return "branch not merged";
  if (rows.some((o) => o.row.live && o.git?.toplevel === r.git!.toplevel)) return "a live session works in it";
  return environmentKeeps(r.git!.toplevel, environments, r.git!.repoRoot || undefined)?.reason ?? null;
}

/** An archived session's own linked tree: offered (it is in 4.2's item) or named with why it stays. */
export interface ArchivedTree {
  path: string;
  offered: boolean;
  reason?: string;
}

/**
 * What archiving session `key` does with its own linked tree (road-to-a-tree-
 * of-its-own-and-one-step-to-ship 4.5, t3code's "settle"): offered when it is
 * one `treeCandidates` (src/commands/needs.ts) puts in the "N trees can go"
 * item (the same rule, so nothing new is offered and nothing is removed here —
 * removal stays 4.3's `removeTree`); otherwise named with the reason. Null when the session has no
 * linked tree of its own (or is not among `rows`).
 */
export function archivedTree(
  key: string,
  rows: readonly SessionGitRow[],
  cache: PrCache,
  ac: AcRunner | null = agentConfig,
  o: { watched?: ReadonlySet<string>; verdicts?: Map<string, ReturnType<typeof acVerdicts>>; environments?: EnvironmentsReader } = {},
): ArchivedTree | null {
  const r = rows.find((x) => x.key === key);
  if (!r?.git?.worktree) return null;
  const dir = r.git.toplevel;
  const stays = treeStays(r, rows, cache, o.environments);
  if (stays) return { path: dir, offered: false, reason: stays };
  const main = r.git.repoRoot;
  if (o.verdicts && !o.verdicts.has(main)) o.verdicts.set(main, acVerdicts(main, ac, true));
  const v = (o.verdicts ? o.verdicts.get(main) : acVerdicts(main, ac, true))?.get(treeKey(dir));
  if (v?.removable === false) return { path: dir, offered: false, reason: `agent-config keeps it${v.reasons.length ? `: ${v.reasons.join(", ")}` : ""}` };
  // 4.2's item reads only the sessions Needs you watches; past them the tree is not offered there.
  if (o.watched && !o.watched.has(key)) return { path: dir, offered: false, reason: `its session is older than the ones Needs you watches; \`agent-nexus worktrees remove ${dir}\` removes it` };
  return { path: dir, offered: true };
}

// ---------- removal (4.3) ----------

export type GitRunner = (cwd: string, args: string[]) => { status: number; stdout: string; stderr: string };

const realGit: GitRunner = (cwd, args) => {
  const r = spawnSync("git", ["-C", cwd, ...args], { encoding: "utf8", timeout: 30_000, env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } });
  return { status: r.status ?? 1, stdout: r.stdout ?? "", stderr: r.stderr ?? (r.error ? r.error.message : "") };
};

export interface RemoveDeps {
  git?: GitRunner;
  /** agent-config, or null when it is not installed. */
  ac?: AcRunner | null;
  /** Whether a PR with this head is merged (the PR cache): proves a squash merge. */
  mergedHead?: (sha: string) => boolean;
  /** The journal (the activity log). */
  record?: (e: { path: string; branch: string | null; action: string; reason: string; ok: boolean }) => void;
  /** Agent Environment's environments (4.6); read once per removal otherwise. */
  environments?: EnvironmentsReader;
  /**
   * Tests only: called once the removal claim is written (`claimed`, before Agent Environment is read) and once the
   * read is done (`removing`, before agent-config or git is asked), so a test can put a start between them (4.7).
   */
  step?: (at: "claimed" | "removing") => void;
  /** The clock the claim is written and checked with; tests move it. */
  now?: () => Date;
  /** How often the claim is renewed while the removal runs (4.8 (2)); tests shorten it. */
  renewEveryMs?: number;
}

export interface RemoveResult {
  path: string;
  branch: string | null;
  removed: boolean;
  by: "git" | "agent-config";
  /** Without `yes`: what would happen. */
  plan?: string;
  /** Why it stays: Nexus's gate, or git's or agent-config's own words as they are. */
  refused?: string;
  /** When removed: the main checkout, where its branch still lives. */
  main?: string;
  /** When removed: whether Nexus made the tree by its location and its branch is one Nexus names (`nexusBranch`), so the app may offer it. */
  nexusBranch?: boolean;
  /** When removed: the tree's head, the tip the app passes to `delete-branch --tip`. */
  head?: string;
  /** When removed but its registration in the git directory (`worktrees/<id>`) could not be: why (git's `worktree prune` removes it). */
  registrationLeft?: string;
  /** Refused because environments use the tree (4.6): which, so the app can offer to stop them first; empty when Agent Environment did not answer. */
  environments?: { id: string; state: string }[];
}

/** The main checkout of the repository `dir` is in. */
function mainOf(git: GitRunner, dir: string): string | null {
  const r = git(dir, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
  if (r.status !== 0) return null;
  const common = r.stdout.trim();
  // git prints forward slashes on Windows; the main checkout is passed on (agent-config's apply, the claim, the result) as a native path.
  return path.basename(common) === ".git" ? path.resolve(path.dirname(common)) : null;
}

/**
 * A tree's folder as `removeTree` compares it: its real path, keyed for the platform (`pathKey`: on Windows `/` and `\`
 * are one separator and case does not count; elsewhere a `\` is part of a name, so `/r/a\b` is not `/r/a/b`, tree 4.8 (6)).
 */
const real = (p: string, platform: NodeJS.Platform = process.platform) => {
  let r: string;
  try {
    r = fs.realpathSync.native(p);
  } catch {
    r = path.resolve(p);
  }
  return pathKey(r, platform);
};

/** Folders whose ignored contents a build or install makes again; an ignored file under one never keeps a tree. */
export const REGENERABLE: ReadonlySet<string> = new Set([
  "node_modules", ".pnpm-store", "bower_components", "vendor",
  "dist", "build", "out", "target", "coverage", ".nyc_output",
  ".next", ".nuxt", ".svelte-kit", ".turbo", ".parcel-cache", ".vite", ".cache", ".gradle",
  "__pycache__", ".pytest_cache", ".mypy_cache", ".ruff_cache", ".tox", ".venv", "venv",
]);
const REGENERABLE_FILES: ReadonlySet<string> = new Set([".DS_Store", "Thumbs.db"]);
const HASH_CAP = 16 * 1024 * 1024;

function lsIgnored(git: GitRunner, cwd: string, extra: string[]): string[] | null {
  const r = git(cwd, ["ls-files", "-z", "--others", "--ignored", ...extra]);
  return r.status === 0 ? r.stdout.split("\0").filter(Boolean) : null;
}

function sha(file: string): string | null {
  try {
    const st = fs.lstatSync(file);
    if (!st.isFile() || st.size > HASH_CAP) return null;
    return crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
  } catch {
    return null;
  }
}

/** `sha` of a file in the held tree, by its path relative to the tree (5.5h): a tree swapped at its path is never read. */
const heldSha = (held: BoundTree, rel: string): string | null => {
  try {
    return inConfined(held.tree, () => sha(rel));
  } catch {
    return null;
  }
};

/**
 * The ignored files in `tree` that the removal would delete and that
 * cannot be made again (see the header), by name; null when git cannot say,
 * which keeps the tree too. Never reads a file beyond hashing it.
 */
export function unreproducibleIgnored(git: GitRunner, tree: string, main: string, held?: BoundTree): string[] | null {
  const regenerable = (rel: string) => rel.split("/").filter(Boolean).some((seg) => REGENERABLE.has(seg)) || REGENERABLE_FILES.has(path.posix.basename(rel));
  // With `held` (5.5h) the tree is read in its hold, the one tree `worktrees remove` took, never by its path.
  const inTree = (extra: string[]) => {
    if (!held) return lsIgnored(git, tree, extra);
    const r = held.read("ls-files", "-z", "--others", "--ignored", ...extra);
    return r && r.status === 0 ? r.stdout.split("\0").filter(Boolean) : null;
  };
  const top = inTree(["--exclude-standard", "--directory"]);
  if (!top) return null;
  const files: string[] = [];
  for (const rel of top) {
    if (regenerable(rel)) continue;
    if (!rel.endsWith("/")) {
      files.push(rel);
      continue;
    }
    // A folder git collapsed: its own files decide, so a copied file inside it can still be told apart.
    const inner = inTree(["--exclude-standard", "--", rel]);
    if (!inner) return null;
    files.push(...(inner.length ? inner.filter((f) => !regenerable(f)) : [rel]));
  }
  if (!files.length) return [];
  const list = path.join(main, ".worktreeinclude");
  const included = fs.existsSync(list) ? new Set(lsIgnored(git, main, [`--exclude-from=${list}`]) ?? []) : new Set<string>();
  return files.filter((rel) => {
    if (!included.has(rel)) return true;
    const mine = held ? heldSha(held, rel) : sha(path.join(tree, rel));
    return mine === null || mine !== sha(path.join(main, rel));
  });
}

const namesOf = (files: readonly string[], max = 20) => (files.length > max ? `${files.slice(0, max).join(", ")} and ${files.length - max} more` : files.join(", "));

/**
 * Removes one tree, the one removal Nexus has (ADR-012 9). Asks first: without
 * `yes` it only says what it would do. With agent-config, its `apply` for that
 * tree's branch decides (it re-checks and journals itself). Without it, the
 * tree must be a linked, unlocked tree whose tip is on a remote-tracking ref or
 * is the head of a merged PR, holding no ignored file that cannot be made again
 * (see the header); then `removeLinkedTree`: kept, as `git worktree remove`
 * without force keeps it, when it has modified or untracked files or a submodule;
 * the tree and its entry in the git directory go through the confined removes, so
 * a folder or the git directory swapped for a link meanwhile has nothing removed
 * behind it (environment-repository 5.5c). The branch always stays.
 */
export function removeTree(dir: string, o: { yes: boolean }, deps: RemoveDeps = {}): RemoveResult {
  const git = deps.git ?? realGit;
  const ac = deps.ac === undefined ? agentConfig : deps.ac;
  const asked = real(dir);
  const base = { path: dir, branch: null as string | null, removed: false, by: "git" as RemoveResult["by"] };
  const main = mainOf(git, dir);
  if (!main) return { ...base, refused: `not a tree of a git repository: ${dir}` };
  const rows = parseWorktreeList(git(main, ["worktree", "list", "--porcelain"]).stdout);
  const row = rows.find((r) => real(r.path) === asked);
  if (!row) return { ...base, refused: `not a worktree of ${main}: ${dir}` };
  // git prints forward slashes on Windows; what is reported and journalled is the native path.
  const native = path.resolve(row.path);
  const at = { ...base, path: native, branch: row.branch };
  if (row.main) return { ...at, refused: "the main checkout is never removed" };
  if (row.locked) return { ...at, refused: "it is locked (git worktree lock); a locked tree is never removed" };
  // A removal claims the tree before it reads Agent Environment (4.7): a start writes its record before it reads the
  // claim, so a start after this read sees the claim and is refused. Without yes nothing is removed, so nothing is claimed.
  const now = deps.now ?? (() => new Date());
  const claimed = o.yes ? writeRemovalClaim(native, main, now()) : null;
  if (claimed && "busy" in claimed) return { ...at, refused: claimed.busy };
  const claim = claimed && "claim" in claimed ? claimed.claim : null;
  // Renewed while the removal runs (4.8 (2)), so a removal longer than the claim's window does not lose it.
  const stopRenewing = claim ? renewWhileRemoving(claim, deps.renewEveryMs) : null;
  if (claim) deps.step?.("claimed");
  const keep = { claim: false };
  try {
    return removeClaimed(o, deps, { git, ac, asked, main, row, native, at, keep, ready: () => (claim ? claimStillHeld(claim, now()) : null) }, claimed && "failed" in claimed ? claimed.failed : null);
  } finally {
    stopRenewing?.();
    if (claim && !keep.claim) dropRemovalClaim(claim);
  }
}

/**
 * The rest of `removeTree` once the tree is claimed (or the claim could not be written: `unclaimed` says why). `ready`
 * is asked right before agent-config or git removes: null while the claim still holds.
 */
function removeClaimed(
  o: { yes: boolean },
  deps: RemoveDeps,
  c: { git: GitRunner; ac: AcRunner | null; asked: string; main: string; row: TreeRow; native: string; at: RemoveResult; keep: { claim: boolean }; ready: () => string | null },
  unclaimed: string | null,
): RemoveResult {
  const { git, ac, asked, main, row, native, at, ready } = c;
  // An environment that still uses the tree keeps it, before agent-config or git is asked (4.6); the environment is never removed here.
  const environments = onceEnvironments(deps.environments ?? (() => treeEnvironments()));
  const taskFolder = taskFolderOf(row, main);
  const env = environmentKeeps(native, environments, main, taskFolder?.task);
  if (env) return { ...at, refused: env.reason, environments: env.environments };
  // Unmarked, a start after the read would not be seen; only an installed Agent Environment can start one.
  if (unclaimed !== null && environments().kind !== "absent") return { ...at, refused: `the tree could not be marked for removal, so a start of Agent Environment in it would not be seen: ${unclaimed}` };
  if (o.yes) deps.step?.("removing");
  const plan = `would remove ${row.path}; its branch ${row.branch ?? "(detached)"} stays`;
  // Who made the tree, by where it is, read before it goes.
  const madeHere = nexusMadeHere(row, main);
  if (ac) {
    if (!row.branch) return { ...at, by: "agent-config", refused: "agent-config removes only a tree on a branch; this one is detached" };
    if (!o.yes) return { ...at, by: "agent-config", plan: `${plan} (agent-config decides, if it is in its proven set)` };
    // agent-config's apply takes a branch, not a folder: the branch must still be this tree's, the one claimed and read.
    const holders = parseWorktreeList(git(main, ["worktree", "list", "--porcelain"]).stdout).filter((r) => r.branch === row.branch);
    if (holders.length !== 1 || real(holders[0]!.path) !== asked) return { ...at, by: "agent-config", refused: `its branch ${row.branch} is no longer checked out in this tree; ask again` };
    const late = ready();
    if (late) return { ...at, by: "agent-config", refused: late };
    const r = ac(["worktree:cleanup", "apply", main, `--branch=${row.branch}`, "--json"]);
    if (r?.timedOut) {
      // Its git may still be removing the tree: the claim stays until it goes stale, and Nexus's own rule is not tried.
      c.keep.claim = true;
      return { ...at, by: "agent-config", refused: "agent-config did not answer in time and may still be removing the tree; it stays marked for 10 minutes so no start goes in meanwhile, then `worktrees` shows what became of it" };
    }
    if (r) {
      let outcomes: { path?: unknown; removed?: unknown; error?: unknown }[] = [];
      try {
        const parsed = JSON.parse(r.stdout) as { outcomes?: unknown };
        if (Array.isArray(parsed.outcomes)) outcomes = parsed.outcomes as typeof outcomes;
      } catch {
        // not its JSON: said below
      }
      const mine = outcomes.find((x) => typeof x.path === "string" && real(x.path) === asked);
      if (mine?.removed === true) {
        if (taskFolder) pruneTaskFolder({ dir: native, taskFolder: { root: path.resolve(taskFolder.root) } });
        deps.record?.({ path: native, branch: row.branch, action: "worktree removed", reason: "agent-config's proven set, asked in Agent Nexus", ok: true });
        return { ...at, by: "agent-config", removed: true, ...gone(main, row, madeHere) };
      }
      return { ...at, by: "agent-config", refused: typeof mine?.error === "string" && mine.error ? `agent-config kept it: ${mine.error}` : "agent-config kept it: it is not in its proven set (merged, clean, unused); worktrees --json says why" };
    }
    // No answer from agent-config: Nexus's own rule below.
  }
  // The tree, its registration and its HEAD are taken before anything is decided on them (5.5h): the merged check is
  // of the HEAD read in the held tree, the ignored files are listed and hashed there, and the removal is of that tree
  // only, so another tree put at the path meanwhile is refused, never removed on this one's checks.
  const bound = bindLinkedTree(native, main);
  if (typeof bound === "string") return { ...at, refused: bound };
  if (bound.head === null || bound.head !== row.head?.toLowerCase()) return { ...at, refused: `${native} changed since the trees were listed; ask again` };
  const tip = bound.head;
  const onRemote = git(main, ["for-each-ref", "--format=%(refname)", "--contains", tip, "refs/remotes"]).stdout.split("\n").some(Boolean);
  if (!onRemote && !deps.mergedHead?.(tip)) return { ...at, refused: "not merged: its commits are on no remote branch, and no merged PR has its head (another local branch is no proof)" };
  const keep = unreproducibleIgnored(git, row.path, main, bound);
  if (keep === null) return { ...at, refused: "git could not list its ignored files, and the removal would delete them" };
  if (keep.length) return { ...at, refused: `it holds ignored files that cannot be made again, and the removal would delete them: ${namesOf(keep)}. Move or delete them yourself, then ask again` };
  if (!o.yes) return { ...at, plan };
  const late = ready();
  if (late) return { ...at, refused: late };
  let left: string | undefined;
  const said = removeLinkedTree(native, main, (why) => (left = why), bound);
  if (said !== null) {
    deps.record?.({ path: native, branch: row.branch, action: "worktree kept", reason: said, ok: false });
    return { ...at, refused: said };
  }
  // A task-folder tree (5.3): the folders its removal emptied go too, up to the task folder, never one with anything in it.
  if (taskFolder) pruneTaskFolder({ dir: native, taskFolder: { root: path.resolve(taskFolder.root) } });
  deps.record?.({ path: native, branch: row.branch, action: "worktree removed", reason: left ? `clean and merged, asked in Agent Nexus; ${left}` : "clean and merged, asked in Agent Nexus", ok: true });
  return { ...at, removed: true, ...gone(main, row, madeHere), ...(left ? { registrationLeft: left } : {}) };
}

/**
 * Whether Nexus made this tree, by its location: `.worktrees/<name>` on
 * `worktree-<name>`, or the earlier `<repo>.worktrees/<name>`. The branch prefix
 * alone is no proof (treeMaker also reads `agent-switch/<…>` anywhere as the
 * earlier shape). Pure.
 */
export function nexusMadeHere(row: TreeRow, main: string): boolean {
  const maker = treeMaker(row, main);
  return maker === "nexus" || maker === "task-folder" || treeMaker({ ...row, branch: null }, main) === "nexus-earlier";
}

/** What a removal adds about the branch left behind. */
const gone = (main: string, row: TreeRow, madeHere: boolean) => ({
  main: path.resolve(main),
  nexusBranch: madeHere && row.branch !== null && nexusBranch(row.branch),
  ...(row.head ? { head: row.head } : {}),
});

// ---------- the merged branch, by its own act (second pass 3.4) ----------

/**
 * A branch name Nexus made: `worktree-<name>` (no further `/`) or the earlier
 * `agent-switch/<…>`, in ASCII letters, digits, `.`, `_`, `-` (and `/` after
 * `agent-switch/`), not starting with `-`, never `..`. Exactly the GUI
 * allowlist's NEXUS_BRANCH class (gui/src-tauri/cli-allowlist.json; a test
 * keeps them equal), so the app never offers a branch it may not run. Pure.
 */
export const NEXUS_BRANCH_CLASS =
  "worktree-(?:[A-Za-z0-9_]|\\.[A-Za-z0-9_-])(?:[A-Za-z0-9_-]|\\.[A-Za-z0-9_-]){0,199}|agent-switch/(?:[A-Za-z0-9_]|\\.[A-Za-z0-9_/-])(?:[A-Za-z0-9_/-]|\\.[A-Za-z0-9_/-]){0,199}";
const NEXUS_BRANCH_RE = new RegExp(`^(?:${NEXUS_BRANCH_CLASS})$`);
export function nexusBranch(branch: string): boolean {
  return NEXUS_BRANCH_RE.test(branch);
}

export interface BranchDeleteResult {
  main: string;
  branch: string;
  deleted: boolean;
  /** Without `yes`: what would happen. */
  plan?: string;
  /** Why it stays: Nexus's gate, or git's own words as they are. */
  refused?: string;
  /** When deleted: the tip it pointed at; `git branch <branch> <tip>` makes it again. */
  tip?: string;
}

/** How to make a deleted branch again: `git branch -d` also deletes the branch's own reflog, so the tip is the way back. */
export const restoreBranch = (branch: string, tip: string) => `git branch ${branch} ${tip}`;

/**
 * Deletes one merged branch Nexus made, after its tree is gone — the second,
 * separate question after Remove or Clean up, never part of a removal. Refused
 * unless the branch is Nexus-made, exists, is checked out in no tree (the main
 * checkout included), and its tip is on a remote-tracking ref or is the head of
 * a merged PR. Without `yes` it only says what it would do. With `yes`: `git
 * branch -d` alone — never `-D`, never `--force`, never a remote branch — so
 * git checks the merge again itself, and its refusal (a squash-merged tip is
 * "not fully merged") is returned as it is, never retried. With `tip` (the
 * app always passes the removed tree's head) the branch must still point
 * there; the tip is read again right before `git branch -d`, so a branch that
 * moved meanwhile stays. `git branch -d` deletes the branch's reflog too: the
 * way back is the returned `tip` (`git branch <branch> <tip>`); the commits
 * stay on the remote or in the merged PR.
 */
export function deleteMergedBranch(dir: string, branch: string, o: { yes: boolean; tip?: string }, deps: RemoveDeps = {}): BranchDeleteResult {
  const git = deps.git ?? realGit;
  const base = { main: dir, branch, deleted: false };
  if (!nexusBranch(branch)) return { ...base, refused: `not a branch Agent Nexus made (worktree-<name> or agent-switch/<name>): ${branch}` };
  const main = fs.existsSync(dir) ? mainOf(git, dir) : null;
  if (!main) return { ...base, refused: `not in a git repository: ${dir}` };
  const at = { ...base, main: path.resolve(main) };
  const tip = git(main, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}^{commit}`]);
  if (tip.status !== 0 || !tip.stdout.trim()) return { ...at, refused: `no branch ${branch} in ${main}` };
  const sha = tip.stdout.trim();
  const moved = `the branch moved since it was offered: it points at ${sha}, not ${o.tip}; it stays`;
  if (o.tip !== undefined && o.tip.toLowerCase() !== sha) return { ...at, refused: moved };
  const list = git(main, ["worktree", "list", "--porcelain"]);
  if (list.status !== 0) return { ...at, refused: "git could not list the trees, so whether the branch is checked out is unknown" };
  const holder = parseWorktreeList(list.stdout).find((r) => r.branch === branch);
  if (holder) return { ...at, refused: `it is checked out in ${path.resolve(holder.path)}; remove that tree first` };
  // The branch's own published copy (`refs/remotes/<remote>/<branch>`) is no proof: a pushed, unmerged branch sits there too.
  const onRemote = git(main, ["for-each-ref", "--format=%(refname)", "--contains", sha, "refs/remotes"]).stdout.split("\n").some((ref) => ref.trim() !== "" && !ref.trim().endsWith(`/${branch}`));
  if (!onRemote && !deps.mergedHead?.(sha)) return { ...at, refused: "not merged: its commits are on no other remote branch, and no merged PR has its head (its own pushed copy and another local branch are no proof)" };
  if (!o.yes) return { ...at, plan: `would delete the local branch ${branch} with git branch -d (git checks the merge again; the remote branch stays)` };
  // Read again right before the write: a branch moved while the merge was checked stays.
  const again = git(main, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}^{commit}`]);
  if (again.status !== 0 || again.stdout.trim() !== sha) {
    const now = again.status === 0 ? again.stdout.trim() : "nothing";
    return { ...at, refused: `the branch moved since it was offered: it points at ${now}, not ${sha}; it stays` };
  }
  const r = git(main, ["branch", "-d", branch]);
  if (r.status !== 0) {
    const said = (r.stderr || r.stdout).trim() || `git exited ${r.status}`;
    deps.record?.({ path: at.main, branch, action: "branch kept", reason: said, ok: false });
    return { ...at, refused: said };
  }
  deps.record?.({ path: at.main, branch, action: "branch deleted", reason: `merged, asked in Agent Nexus (git branch -d, tip ${sha}; to restore it: ${restoreBranch(branch, sha)})`, ok: true });
  return { ...at, deleted: true, tip: sha };
}
/** Rows with each tree's path as the system spells it: git prints `C:/…` on Windows, sessions and checkouts are canonical. */
export function nativeTreeRows(rows: readonly TreeRow[]): TreeRow[] {
  return rows.map((r) => ({ ...r, path: canonical(r.path) }));
}
