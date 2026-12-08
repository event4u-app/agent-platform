/**
 * `--repo <toplevel>` and the `repositories` list for `changes`, `diff` and `ship`
 * (road-to-projects-that-know-their-repositories 4.1, 4.4): the checkouts a session
 * reaches come from its launch record (`src/checkouts.ts`); `--repo` picks one of them
 * and nothing else, refused before any git runs on it.
 */

import { NOT_REACHED, repositoriesOf, resolveRepoScope, type Checkout, type Repository } from "./checkouts.js";
import { gitFacts } from "./git-facts.js";
import { carriedLaunch, defaultCarryDeps } from "./launch-carry.js";
import { findLaunch } from "./launches.js";
import { die } from "./profiles.js";
import { launchFile } from "./commands/launches.js";

export interface SessionWhere {
  provider: string;
  account: string;
  sessionId: string | null;
  /** The folder the session works in now. */
  cwd: string;
}

/** The session's reach from its launch record, its start checkout first; `[cwd]` without one. */
export function sessionReach(s: SessionWhere): string[] {
  const rec = s.sessionId ? (findLaunch(launchFile(), s.provider, s.account, s.sessionId) ?? carriedLaunch(`${s.provider}/${s.account}/${s.sessionId}`, defaultCarryDeps())?.record ?? null) : null;
  return rec?.reach.length ? rec.reach : [s.cwd];
}

/** `--repo`'s value; a bare `--repo` without one stops with the usage. */
export function repoFlag(flags: Record<string, string | boolean>, usage: string): string | undefined {
  if (flags.repo === undefined) return undefined;
  if (typeof flags.repo !== "string" || !flags.repo) die(usage);
  return flags.repo;
}

export interface Scoped {
  /** The checkout `--repo` named; null without `--repo`. */
  folder: string | null;
  /** The named checkout is the one the session works in (always true without `--repo`). */
  start: boolean;
  checkouts: Checkout[];
  repositories: () => Repository[];
}

/**
 * The checkout `--repo` names (null without it) and, read only when asked for, each
 * reached checkout's branch and changed count. A `--repo` that is not a reached
 * toplevel is refused here: `{ ok:false, error, code:"not-reached" }` with exit 2 as
 * JSON (null back: the caller returns), `error: …` otherwise — before any git runs on it.
 */
export function scopeOrRefuse(s: SessionWhere, repo: string | undefined, json: boolean): Scoped | null {
  const scope = resolveRepoScope({ cwd: s.cwd, reach: sessionReach(s), repo });
  if (!scope.ok) {
    if (json) {
      console.log(JSON.stringify({ ok: false, error: scope.error, code: NOT_REACHED }));
      process.exitCode = 2;
      return null;
    }
    die(scope.error);
  }
  let memo: Repository[] | null = null;
  const start = scope.folder === null || !!scope.checkouts.find((c) => c.toplevel === scope.folder)?.start;
  return { folder: scope.folder, start, checkouts: scope.checkouts, repositories: () => (memo ??= repositoriesOf(scope.checkouts, (t) => gitFacts(t))) };
}
