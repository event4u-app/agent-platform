/**
 * The reach a continuation passes again (road-to-projects-that-know-their-repositories 2.3,
 * probe 0.2): Claude drops added folders on resume, so a resume, a respawn or a chat start of a
 * recorded session gets `--add-dir` once more for each folder its start reached.
 *
 * Read from the session's OWN record only: its launch record, else (a hosted start writes none)
 * its entry in the host registry. Never from a carried lineage — a `continued_from` edge can come
 * from an inherited environment, and an added folder widens what the agent may write (the
 * approval card holds the same line, 2.4). Stricter, never wider: a session without its own
 * record continues in its start checkout only.
 */

import * as fs from "node:fs";

import { TmuxHost, type HostedSession } from "./host/tmux-host.js";
import { findLaunch, type LaunchReach } from "./launches.js";
import { ROOT } from "./profiles.js";
import { reachArgs, takesAddDir } from "./reach-args.js";
import { storeFile } from "./store/store.js";

export interface OwnReachDeps {
  /** The launch store (default: this state folder's). */
  launchFile?: string;
  /** The host registry's record of a key (default: this state folder's registry). */
  hostRecord?: (key: string) => Pick<HostedSession, "reach"> | null;
}

/** What the session's own launch record, or its hosted record, says it reaches; null when neither names one. */
export function ownReach(provider: string, account: string, sessionId: string, deps: OwnReachDeps = {}): LaunchReach | null {
  const rec = findLaunch(deps.launchFile ?? storeFile(ROOT), provider, account, sessionId);
  if (rec?.reach.length) return { projectId: rec.projectId, projectRevision: rec.projectRevision, reach: rec.reach };
  const hostRecord = deps.hostRecord ?? ((key: string) => new TmuxHost(ROOT).record(key));
  try {
    return hostRecord(`${provider}/${account}/${sessionId}`)?.reach ?? null;
  } catch {
    return null;
  }
}

/**
 * The `--add-dir` pairs a continuation of `provider/account/sessionId` running in `cwd` adds:
 * the recorded folders that still exist, without `cwd` and without one `already` names; []
 * for a tool whose `addDir` is false.
 */
export function continuationReach(provider: string, account: string, sessionId: string | null | undefined, cwd: string, already: readonly string[] = [], deps: OwnReachDeps = {}): string[] {
  if (!sessionId) return [];
  if (!takesAddDir(provider)) return [];
  const r = ownReach(provider, account, sessionId, deps);
  return r ? reachArgs(provider, r.reach.filter((d) => fs.existsSync(d)), cwd, already) : [];
}
