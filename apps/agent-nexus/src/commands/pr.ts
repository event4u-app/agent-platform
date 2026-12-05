/**
 * `agent-nexus pr status [--json] [--refresh]` — the PR side of the sessions
 * (road-to-agent-switch-v3-central Phase 3; `worktrees` is src/commands/worktrees.ts). `pr status` refreshes what is due (all of it with
 * `--refresh`) through `gh`, one GraphQL call per repository; `sessions --json`
 * and the queue read the cache it leaves. Without gh, or signed out, it says so
 * in one line with the fix — Agent Nexus never asks for or stores a token.
 */

import { eventFile, readEvents } from "../hooks.js";
import { configDir, die, listProfiles, ROOT } from "../profiles.js";
import { listCodexSessions, listSessions, markLive, pidCwds, type SessionRow } from "../sessions.js";
import { githubRepo, prCacheFile, prsForHead, readPrCache, refreshRepos, writePrCache, type PullRequest } from "../pr-facts.js";
import type { ProviderId } from "../providers.js";
import { gitFor } from "./sessions.js";
import type { GitFacts } from "../git-facts.js";

export interface SessionGitRow {
  key: string;
  row: SessionRow;
  git: (GitFacts & { cwd: string; cwdSource: string }) | null;
}

/** Recent sessions of every Claude and Codex account, with their git facts.
 *  The working folders of the live ones are looked up in one go. */
export function sessionsWithGit(limit = 10, cwdsOf: (pids: readonly number[]) => Map<number, string> = pidCwds): SessionGitRow[] {
  const found: { key: string; row: SessionRow; events: ReturnType<typeof readEvents> }[] = [];
  for (const providerId of ["claude", "codex"] as ProviderId[]) {
    for (const p of listProfiles(providerId)) {
      const cfg = configDir(providerId, p);
      const rows = providerId === "codex" ? listCodexSessions(cfg, limit) : listSessions(cfg, limit);
      if (providerId === "claude") markLive(cfg, rows);
      const events = providerId === "claude" ? readEvents(eventFile(ROOT, providerId, p)) : [];
      for (const r of rows) found.push({ key: `${providerId}/${p}/${r.sessionId}`, row: r, events });
    }
  }
  const pids = [...new Set(found.flatMap((f) => (f.row.pid ? [f.row.pid] : [])))];
  const cwds = pids.length ? cwdsOf(pids) : new Map<number, string>();
  return found.map((f) => ({ key: f.key, row: f.row, git: gitFor(f.row, f.events, (pid) => cwds.get(pid) ?? null) }));
}

/** Refresh the PR cache for the repositories these sessions work in. */
export function refreshForSessions(rows: readonly SessionGitRow[], force: boolean) {
  const repos = new Map<string, { anyLive: boolean }>();
  for (const r of rows) {
    const repo = githubRepo(r.git?.remote ?? null);
    if (!repo) continue;
    repos.set(repo, { anyLive: (repos.get(repo)?.anyLive ?? false) || r.row.live });
  }
  const file = prCacheFile(ROOT);
  const res = refreshRepos(readPrCache(file), repos, { force });
  if (res.calls > 0) writePrCache(file, res.cache);
  return { ...res, repos: repos.size };
}

export function cmdPr(sub: string | undefined, flags: Record<string, string | boolean>): void {
  if ((sub ?? "status") !== "status") die("usage: agent-nexus pr status [--json] [--refresh] · pr create <session> [--base B] [--title T] [--yes] [--json] [--expect-branch B --expect-head SHA --expect-remote R --expect-ref REF]");
  const rows = sessionsWithGit();
  const { cache, problem, errors, calls, repos } = refreshForSessions(rows, !!flags.refresh);
  const withPr = rows
    .map((r) => {
      const repo = githubRepo(r.git?.remote ?? null);
      return { key: r.key, branch: r.git?.branch ?? null, repo, prs: repo ? prsForHead(cache, repo, r.git?.headSha ?? null) : [] };
    })
    .filter((r) => r.repo);
  if (flags.json) {
    console.log(JSON.stringify({ problem: problem ? { message: problem.message, fix: problem.fix } : null, errors, calls, repos, sessions: withPr }, null, 2));
    return;
  }
  if (problem) console.log(`PRs unavailable: ${problem.message}. Fix: ${problem.fix}`);
  for (const e of errors) console.log(`  ${e}`);
  if (withPr.length === 0) {
    console.log("No session works in a GitHub repository.");
    return;
  }
  for (const r of withPr) {
    const pr = r.prs[0];
    console.log(`${r.key}  ${r.branch ?? "(detached)"}  ${pr ? describe(pr) + (r.prs.length > 1 ? ` (+${r.prs.length - 1} more on this commit)` : "") : "no PR"}`);
  }
}

function describe(p: PullRequest): string {
  const ci = p.ci === "FAILURE" ? `CI failing: ${p.failingChecks.join(", ") || "checks"}` : `CI ${p.ci.toLowerCase()}`;
  return `#${p.number} ${p.lifecycle.toLowerCase()} · ${p.mergeable === "CONFLICTING" ? "conflict" : p.mergeable.toLowerCase()} · review ${p.review.toLowerCase().replace(/_/g, " ")} · ${ci}`;
}
