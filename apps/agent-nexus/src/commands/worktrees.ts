/**
 * `agent-nexus worktrees [--json]` and `agent-nexus worktrees remove <path>
 * [--yes] [--json]` — the trees of the repositories your sessions work in, who
 * made each one and whether it can go, and the one removal (src/worktrees.ts;
 * road-to-a-tree-of-its-own-and-one-step-to-ship 1.4, 4.1, 4.3). `worktrees
 * delete-branch <main-checkout> <branch> [--tip <sha>] [--yes] [--json]` deletes one merged
 * Nexus-made branch whose tree is gone, by `git branch -d` (second pass 3.4).
 * A tree an Agent Environment environment still uses stays, with the command that
 * stops or removes the environment (4.6). A task folder's trees (environment-repository
 * 5.3) are listed under their members' repositories and once more grouped by task;
 * each is removed on its own.
 */

import { spawnSync } from "node:child_process";
import * as path from "node:path";

import { appendActivity } from "../activity.js";
import { sessionCheckouts } from "../checkouts.js";
import { gitFacts } from "../git-facts.js";
import { carriedLaunch, defaultCarryDeps, type CarryDeps } from "../launch-carry.js";
import { die, ROOT } from "../profiles.js";
import { githubRepo, prCacheFile, prsForHead, readPrCache, type PullRequest } from "../pr-facts.js";
import { sessionsWithGit, type SessionGitRow } from "./pr.js";
import { acVerdicts, agentConfig, deleteMergedBranch, nativeTreeRows, onceEnvironments, parseWorktreeList, removeTree, restoreBranch, treeRows, type AcRunner, type EnvironmentsReader, type RemoveDeps, type TreeJson } from "../worktrees.js";

const USAGE = "usage: agent-nexus worktrees [--json] | worktrees remove <path> [--yes] [--json] | worktrees delete-branch <main-checkout> <branch> [--tip <sha>] [--yes] [--json]";

export interface RepoTrees {
  repository: string;
  /** Who answered `removable`: agent-config's inventory, or nobody (`unknown` on every tree). */
  verdicts: "agent-config" | "unknown";
  worktrees: (TreeJson & { pr: { number: number; url: string; lifecycle: string; ci: string } | null })[];
}

/** A session's reach from its launch record or the one it continues (`provider/account/sessionId`); none without one. `deps` keeps one list call's reads. */
export function launchReachOf(key: string, deps: CarryDeps = defaultCarryDeps()): readonly string[] {
  return carriedLaunch(key, deps)?.record.reach ?? [];
}

/** The trees of every repository a recent session works in or reaches through its launch, grouped by the main checkout. */
export function listTrees(rows: readonly SessionGitRow[] = sessionsWithGit(), ac: AcRunner | null = agentConfig, reachOf: (key: string) => readonly string[] = ((deps) => (key: string) => launchReachOf(key, deps))(defaultCarryDeps()), environments: EnvironmentsReader = onceEnvironments()): RepoTrees[] {
  // One read of Agent Environment for the whole listing, and only when a linked tree is listed.
  const envs = onceEnvironments(environments);
  const byRepo = new Map<string, SessionGitRow[]>();
  const remotes = new Map<string, string>();
  for (const r of rows) {
    if (!r.git) continue;
    const key = r.git.repoRoot || r.git.toplevel;
    byRepo.set(key, [...(byRepo.get(key) ?? []), r]);
  }
  // Each further checkout the session's launch reaches (road-to-projects-that-know-their-repositories 2.3): its repository too, without the session on its trees.
  for (const r of rows) {
    if (!r.git) continue;
    const reach = reachOf(r.key);
    if (!reach.length) continue;
    for (const c of sessionCheckouts({ cwd: r.git.toplevel, reach })) {
      if (c.start) continue;
      const f = gitFacts(c.toplevel);
      if (!f) continue;
      const key = f.repoRoot || f.toplevel;
      if (!byRepo.has(key)) byRepo.set(key, []);
      if (f.remote && !remotes.has(key)) remotes.set(key, f.remote);
    }
  }
  const cache = readPrCache(prCacheFile(ROOT));
  return [...byRepo.entries()].map(([main, sessions]) => {
    const out = spawnSync("git", ["-C", main, "worktree", "list", "--porcelain"], { encoding: "utf8", timeout: 5000 }).stdout ?? "";
    const verdicts = acVerdicts(main, ac);
    const repo = githubRepo(sessions.find((s) => s.git?.remote)?.git?.remote ?? remotes.get(main) ?? null);
    const pr = (head: string | null): PullRequest | undefined => (repo ? prsForHead(cache, repo, head)[0] : undefined);
    return {
      repository: main,
      verdicts: verdicts ? "agent-config" : "unknown",
      worktrees: treeRows(nativeTreeRows(parseWorktreeList(out)), main, verdicts, (p) => sessions.filter((s) => s.git!.toplevel === p).map((s) => s.key), envs).map((t) => {
        const p = pr(t.head);
        return { ...t, pr: p ? { number: p.number, url: p.url, lifecycle: p.lifecycle, ci: p.ci } : null };
      }),
    };
  });
}

/** One task folder and the trees in it, across the members' repositories (environment-repository 5.3). */
export interface TaskFolderGroup {
  root: string;
  task: string;
  /** `<root>/.worktrees/<task>`. */
  folder: string;
  members: { member: string; repository: string; path: string }[];
}

/** The task-folder trees of a listing, grouped by task folder in the order they first appear. Pure. */
export function taskFolderGroups(repos: readonly RepoTrees[]): TaskFolderGroup[] {
  const groups = new Map<string, TaskFolderGroup>();
  for (const r of repos) {
    for (const w of r.worktrees) {
      if (!w.taskFolder) continue;
      const folder = path.join(w.taskFolder.root, ".worktrees", w.taskFolder.task);
      // One task folder whatever the slashes, and on Windows whatever the drive's or share's case.
      const slashed = folder.replace(/\\/g, "/");
      const key = /^([a-z]:|\/\/[^/])/i.test(slashed) ? slashed.toLowerCase() : slashed;
      const g = groups.get(key) ?? { root: w.taskFolder.root, task: w.taskFolder.task, folder, members: [] };
      g.members.push({ member: w.taskFolder.member, repository: r.repository, path: w.path });
      groups.set(key, g);
    }
  }
  return [...groups.values()];
}

/** What `worktrees remove` runs with outside tests: the PR cache proves a squash merge; every outcome goes to the activity log. */
export function removeDeps(): RemoveDeps {
  const cache = readPrCache(prCacheFile(ROOT));
  return {
    // One read of Agent Environment per operation, however many trees it removes (swarm).
    environments: onceEnvironments(),
    mergedHead: (sha) => Object.values(cache).some((r) => r.prs.some((p) => p.headSha === sha && p.lifecycle === "MERGED")),
    record: (e) => void appendActivity({ kind: "remove", target: e.path, action: e.branch && e.action.startsWith("branch ") ? `${e.action}: ${e.branch}` : e.action, reason: e.reason, ok: e.ok }),
  };
}

export function cmdWorktrees(positional: string[], flags: Record<string, string | boolean>): void {
  const [sub, arg, arg2] = positional;
  if (sub === "delete-branch") {
    if (!arg || !arg2 || positional.length > 3) die(USAGE);
    if (flags.tip !== undefined && (typeof flags.tip !== "string" || !/^(?:[0-9a-fA-F]{40}|[0-9a-fA-F]{64})$/.test(flags.tip))) die(`--tip takes the commit id the branch must still point at (40 or 64 hex digits)\n${USAGE}`);
    const res = deleteMergedBranch(arg, arg2, { yes: flags.yes === true, ...(typeof flags.tip === "string" ? { tip: flags.tip } : {}) }, removeDeps());
    // With --json a refusal is an answer, not a failure: `refused` carries Nexus's gate or git's words.
    if (flags.json) return void console.log(JSON.stringify(res));
    if (res.deleted) return void console.log(`Deleted the branch ${res.branch} in ${res.main} (git branch -d; it pointed at ${res.tip}). The remote branch stays. To restore it: ${restoreBranch(res.branch, res.tip!)}`);
    if (res.plan) return void console.log(`${res.plan}.\nRun again with --yes to delete it.`);
    die(`kept the branch ${res.branch}: ${res.refused}`);
  }
  if (sub === "remove") {
    if (!arg) die(USAGE);
    const res = removeTree(arg, { yes: flags.yes === true }, removeDeps());
    // With --json a refusal is an answer, not a failure: `refused` carries git's or agent-config's words.
    if (flags.json) return void console.log(JSON.stringify(res));
    if (res.removed) return void console.log(`Removed ${res.path}${res.by === "agent-config" ? " (agent-config)" : ""}. Its branch ${res.branch ?? "(detached)"} stays${res.nexusBranch ? `; \`agent-nexus worktrees delete-branch ${res.main} ${res.branch}${res.head ? ` --tip ${res.head}` : ""}\` deletes it once it is merged` : ""}.${res.registrationLeft ? ` But ${res.registrationLeft}.` : ""}`);
    if (res.plan) return void console.log(`${res.plan}.\nRun again with --yes to remove it.`);
    die(`kept ${res.path}: ${res.refused}`);
  }
  if (sub !== undefined) die(USAGE);
  const result = listTrees();
  if (flags.json) return void console.log(JSON.stringify(result, null, 2));
  if (result.length === 0) console.log("No session works in a git repository.");
  for (const r of result) {
    console.log(r.repository);
    for (const w of r.worktrees) {
      const can = w.main ? "" : w.environment ? `  stays: ${w.environment.reason}` : w.removable === true ? "  can go" : w.removable === false ? `  stays: ${w.reasons.join(", ") || "not removable"}` : "";
      console.log(`  ${w.path}  ${w.branch ?? "(detached)"}  [${w.maker}]${w.taskFolder ? `  task ${w.taskFolder.task} (${w.taskFolder.member})` : ""}${w.locked ? "  locked" : ""}${can}${w.sessions.length ? `  ← ${w.sessions.join(", ")}` : ""}`);
    }
  }
  const tasks = taskFolderGroups(result);
  if (tasks.length) console.log("Task folders (each tree is removed on its own: agent-nexus worktrees remove <path>)");
  for (const g of tasks) console.log(`  ${g.folder}: ${g.members.map((m) => `${m.member} (${m.repository})`).join(", ")}`);
}
