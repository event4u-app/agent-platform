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
 *   - `other`          everything else, the main checkout included
 *
 * Whether a tree can go is agent-config's answer when it is installed (its
 * `worktree:cleanup inventory --json`, the contract tests/contract pins), and
 * `unknown` otherwise. Removal exists once: with agent-config its `apply` for
 * that one branch; without it one clean tree by `git worktree remove` without
 * force, and only when both hold:
 *   - its tip is reachable from a remote-tracking ref (`refs/remotes/…`) or is
 *     the head of a merged PR in the PR cache. Another local branch is no
 *     proof: it is only another name in the same repository.
 *   - it holds no ignored file that cannot be made again, because `git worktree
 *     remove` deletes ignored files without asking. An ignored file is fine
 *     only under a well-known regenerable folder (REGENERABLE: node_modules,
 *     dist, build, caches, virtualenvs, …) or when it is exactly a
 *     `.worktreeinclude` copy made at birth: listed there, a regular file, and
 *     byte for byte the main checkout's file (sha-256, files up to 16 MiB).
 *     Anything else keeps the tree, and the refusal names the files, never
 *     their contents.
 * Nexus never deletes a branch, never removes a locked tree or the main
 * checkout, never prunes.
 */

import { spawnSync } from "node:child_process";
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";

import type { Candidate } from "./attention.js";
import { resolveBinary } from "./providers.js";
import { TREE_BRANCH_PREFIX, TREES_DIR } from "./start-choice.js";
import { githubRepo, prsForHead, type Cache as PrCache } from "./pr-facts.js";
import type { SessionGitRow } from "./commands/pr.js";
import { canonical } from "./git-facts.js";

export type TreeMaker = "nexus" | "nexus-earlier" | "claude" | "agent-config" | "other";
export const TREE_MAKERS: readonly TreeMaker[] = ["nexus", "nexus-earlier", "claude", "agent-config", "other"];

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

/** Who made a tree, from its folder (and in `.worktrees` its branch). See the header. Pure. */
export function treeMaker(row: TreeRow, main: string): TreeMaker {
  if (row.main) return "other";
  const p = norm(row.path);
  const m = norm(main);
  const trees = `${m}/${TREES_DIR}/`;
  if (p.startsWith(trees)) {
    const rest = p.slice(trees.length);
    return !rest.includes("/") && row.branch === `${TREE_BRANCH_PREFIX}${rest}` ? "nexus" : "agent-config";
  }
  if (p.startsWith(`${m}/.claude/worktrees/`)) return "claude";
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
export function inventoryVerdicts(json: string): Map<string, Verdict> | null {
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
    out.set(norm(r.path), { removable: r.classification === "safe", reasons: r.classification === "live" && !reasons.length ? ["live"] : reasons });
  }
  return out;
}

/** One agent-config call: its exit status and output, or null when it is not installed or gave no answer. */
export type AcRunner = (args: string[]) => { status: number; stdout: string } | null;

export const AC_TIMEOUT_MS = 30_000;

/** agent-config as installed, or null when it is not. */
export const agentConfig: AcRunner = (args) => {
  const r = spawnSync(resolveBinary("agent-config"), args, { encoding: "utf8", timeout: AC_TIMEOUT_MS, maxBuffer: 16 * 1024 * 1024, env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } });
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
}

/** The rows with maker and verdict. Without agent-config's answer every verdict is `unknown`. Pure. */
export function treeRows(rows: readonly TreeRow[], main: string, verdicts: ReadonlyMap<string, Verdict> | null, sessionsAt: (p: string) => string[] = () => []): TreeJson[] {
  return rows.map((r) => {
    const v = verdicts?.get(norm(r.path));
    return { ...r, maker: treeMaker(r, main), removable: r.main ? false : v ? v.removable : "unknown", reasons: r.main ? ["main checkout"] : (v?.reasons ?? []), sessions: sessionsAt(r.path) };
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
export const treeKey = norm;

/** Why a session's linked tree is not one 4.2 offers, from git and the PR cache alone; null when it is. Pure. */
export function treeStays(r: SessionGitRow, rows: readonly SessionGitRow[], cache: PrCache): string | null {
  if (r.git!.dirty) return "uncommitted changes";
  const repo = githubRepo(r.git!.remote ?? null);
  if (!repo || !prsForHead(cache, repo, r.git!.headSha ?? null).some((p) => p.lifecycle === "MERGED")) return "branch not merged";
  if (rows.some((o) => o.row.live && o.git?.toplevel === r.git!.toplevel)) return "a live session works in it";
  return null;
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
  o: { watched?: ReadonlySet<string>; verdicts?: Map<string, ReturnType<typeof acVerdicts>> } = {},
): ArchivedTree | null {
  const r = rows.find((x) => x.key === key);
  if (!r?.git?.worktree) return null;
  const dir = r.git.toplevel;
  const stays = treeStays(r, rows, cache);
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
}

/** The main checkout of the repository `dir` is in. */
function mainOf(git: GitRunner, dir: string): string | null {
  const r = git(dir, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
  if (r.status !== 0) return null;
  const common = r.stdout.trim();
  return path.basename(common) === ".git" ? path.dirname(common) : null;
}

const real = (p: string) => {
  try {
    return norm(fs.realpathSync.native(p));
  } catch {
    return norm(path.resolve(p));
  }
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

/**
 * The ignored files in `tree` that `git worktree remove` would delete and that
 * cannot be made again (see the header), by name; null when git cannot say,
 * which keeps the tree too. Never reads a file beyond hashing it.
 */
export function unreproducibleIgnored(git: GitRunner, tree: string, main: string): string[] | null {
  const regenerable = (rel: string) => rel.split("/").filter(Boolean).some((seg) => REGENERABLE.has(seg)) || REGENERABLE_FILES.has(path.posix.basename(rel));
  const top = lsIgnored(git, tree, ["--exclude-standard", "--directory"]);
  if (!top) return null;
  const files: string[] = [];
  for (const rel of top) {
    if (regenerable(rel)) continue;
    if (!rel.endsWith("/")) {
      files.push(rel);
      continue;
    }
    // A folder git collapsed: its own files decide, so a copied file inside it can still be told apart.
    const inner = lsIgnored(git, tree, ["--exclude-standard", "--", rel]);
    if (!inner) return null;
    files.push(...(inner.length ? inner.filter((f) => !regenerable(f)) : [rel]));
  }
  if (!files.length) return [];
  const list = path.join(main, ".worktreeinclude");
  const included = fs.existsSync(list) ? new Set(lsIgnored(git, main, [`--exclude-from=${list}`]) ?? []) : new Set<string>();
  return files.filter((rel) => {
    if (!included.has(rel)) return true;
    const mine = sha(path.join(tree, rel));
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
 * (see the header); then `git worktree remove` without force,
 * from the main checkout, so git refuses a dirty tree itself and its refusal is
 * shown as it is. The branch always stays.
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
  const plan = `would remove ${row.path}; its branch ${row.branch ?? "(detached)"} stays`;
  if (ac) {
    if (!row.branch) return { ...at, by: "agent-config", refused: "agent-config removes only a tree on a branch; this one is detached" };
    if (!o.yes) return { ...at, by: "agent-config", plan: `${plan} (agent-config decides, if it is in its proven set)` };
    const r = ac(["worktree:cleanup", "apply", main, `--branch=${row.branch}`, "--json"]);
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
        deps.record?.({ path: native, branch: row.branch, action: "worktree removed", reason: "agent-config's proven set, asked in Agent Nexus", ok: true });
        return { ...at, by: "agent-config", removed: true };
      }
      return { ...at, by: "agent-config", refused: typeof mine?.error === "string" && mine.error ? `agent-config kept it: ${mine.error}` : "agent-config kept it: it is not in its proven set (merged, clean, unused); worktrees --json says why" };
    }
    // No answer from agent-config: Nexus's own rule below.
  }
  const tip = row.head;
  const onRemote = tip ? git(main, ["for-each-ref", "--format=%(refname)", "--contains", tip, "refs/remotes"]).stdout.split("\n").some(Boolean) : false;
  if (!onRemote && !(tip && deps.mergedHead?.(tip))) return { ...at, refused: "not merged: its commits are on no remote branch, and no merged PR has its head (another local branch is no proof)" };
  const keep = unreproducibleIgnored(git, row.path, main);
  if (keep === null) return { ...at, refused: "git could not list its ignored files, and git worktree remove would delete them" };
  if (keep.length) return { ...at, refused: `it holds ignored files that cannot be made again, and git worktree remove would delete them: ${namesOf(keep)}. Move or delete them yourself, then ask again` };
  if (!o.yes) return { ...at, plan };
  const r = git(main, ["worktree", "remove", row.path]);
  if (r.status !== 0) {
    const said = (r.stderr || r.stdout).trim() || `git exited ${r.status}`;
    deps.record?.({ path: native, branch: row.branch, action: "worktree kept", reason: said, ok: false });
    return { ...at, refused: said };
  }
  deps.record?.({ path: native, branch: row.branch, action: "worktree removed", reason: "clean and merged, asked in Agent Nexus", ok: true });
  return { ...at, removed: true };
}
/** Rows with each tree's path as the system spells it: git prints `C:/…` on Windows, sessions and checkouts are canonical. */
export function nativeTreeRows(rows: readonly TreeRow[]): TreeRow[] {
  return rows.map((r) => ({ ...r, path: canonical(r.path) }));
}
