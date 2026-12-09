/**
 * The webview's caches of what the product read (store-manifest row
 * webview-storage): the view-model snapshots and the slow cache. They hold
 * session titles, summaries and doctor/tooling output, so they go when an
 * account is signed out or removed, and from Settings › Stored data
 * (road-to-stores-that-leave-with-their-owner 2.2). A cache is never a source
 * of truth: the next read fills it again from what is there now. A signed-out
 * account keeps its profile and transcripts, so the next read still lists its
 * sessions: `snapshotOf` leaves them out of what is saved. A session's last
 * reply (`lastReply`, 6.3) is never saved: it is reply text, which Settings ›
 * Hide session summaries may be hiding; the first live list brings it back.
 */

import { clearSlowCache } from "./slow-cache.js";
import { clearSnapshots } from "./snapshot.js";
import type { ViewModel } from "./types.js";

/** Removes both caches; returns how many localStorage entries went. Never throws. */
export function clearViewCaches(): number {
  return clearSnapshots() + (clearSlowCache() ? 1 : 0);
}


/** Accounts signed out in this run: their auth state may not read signed-out yet. */
const signedOutThisRun = new Set<string>();

/** After a sign-out: this run keeps the account's sessions out of every snapshot. */
export function keepOutOfSnapshots(accountId: string): void {
  signedOutThisRun.add(accountId);
}

/**
 * The feeds snapshot (library, needs, activity) has no per-account shape to
 * filter, so it is not saved at all while an account signed out in this run
 * has not read connected again.
 */
export function feedSnapshotsPaused(): boolean {
  return signedOutThisRun.size > 0;
}

/**
 * What a snapshot may hold: the view model without the sessions (and raw
 * session rows) of a signed-out account, one whose state reads signed-out or
 * that was signed out in this run and has not read connected since.
 */
export function snapshotOf(vm: ViewModel): ViewModel {
  for (const a of vm.accounts) if (a.auth?.state === "connected") signedOutThisRun.delete(a.id);
  const out = new Set([...signedOutThisRun, ...vm.accounts.filter((a) => a.state === "signed-out").map((a) => a.id)]);
  const replies = !!vm.sessionRows?.some((r) => "lastReply" in r);
  if (!out.size && !replies) return vm;
  const rows = vm.sessionRows?.filter((r) => !out.has(`${r.provider}:${r.profile}`)).map((r) => {
    if (!("lastReply" in r)) return r;
    const { lastReply: _reply, ...rest } = r;
    return rest;
  });
  return {
    ...vm,
    sessions: out.size ? vm.sessions.filter((s) => !out.has(s.accountId)) : vm.sessions,
    ...(rows ? { sessionRows: rows } : {}),
  };
}
