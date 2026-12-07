// Generated from packages/agent-core by its bin/vendor.mjs. Do not edit; change the package and re-run.
/**
 * One list across kinds (S-D6, step 3.1): the sessions read from disk joined to
 * the windows Agent Nexus hosts, so a session started hosted and the transcript
 * it writes are one row, and a window before its first turn is a row of its own.
 * Pure: the host reads the transcripts, the rollouts and its host registry
 * (Agent Nexus: src/commands/session-ref.ts, src/commands/sessions.ts) and
 * passes its own path rule (`realOf`).
 */

import type { RefCandidate } from './ref.js';

/** A window the host runs (Agent Nexus: `host list --json`). */
export interface HostedWindow {
  key: string;
  provider: string;
  account: string;
  sessionId: string;
  cwd: string;
  startedAt: string;
  alive: boolean;
}

/** A Codex rollout as the host read it; `profile` is its account. */
export interface RolloutFacts {
  sessionId: string;
  profile: string;
  cwd: string | null;
  birthtimeMs: number;
}

/** A row of the list; `hostKey`: the window that runs it, when the host keys it under another id (Codex picks its own thread id). */
export type ListRow = RefCandidate & { hostKey?: string };

/**
 * Which rollout each hosted window writes. A window keyed by the rollout's own
 * id takes it; else the first free rollout of the same account and folder born
 * after the window started, else one born at most 5 s before. A rollout is
 * never claimed by two windows; windows are matched in start order.
 */
export function matchHostedRows<R extends { sessionId: string; profile: string; cwd: string | null; birthtimeMs: number }, H extends { sessionId: string; account: string; cwd: string; startedAt: string }>(
  rows: readonly R[],
  hosted: readonly H[],
): Map<R, H> {
  const out = new Map<R, H>();
  const byStart = [...hosted].sort((a, b) => Date.parse(a.startedAt) - Date.parse(b.startedAt));
  for (const h of byStart) {
    const exact = rows.find((r) => r.profile === h.account && r.sessionId === h.sessionId && !out.has(r));
    if (exact) {
      out.set(exact, h);
      continue;
    }
    const start = Date.parse(h.startedAt);
    const free = rows.filter((r) => !out.has(r) && r.profile === h.account && r.cwd === h.cwd);
    const after = free.filter((r) => r.birthtimeMs >= start).sort((a, b) => a.birthtimeMs - b.birthtimeMs)[0];
    const near = free.filter((r) => r.birthtimeMs < start && r.birthtimeMs >= start - 5_000).sort((a, b) => b.birthtimeMs - a.birthtimeMs)[0];
    const cand = after ?? near;
    if (cand) out.set(cand, h);
  }
  return out;
}

/**
 * Join the host's windows to the rows in `out`, in place. A Codex window is
 * joined to its rollout by `matchHostedRows` (only a live window claims a
 * rollout by folder); any other window marks the row of its key hosted, or
 * becomes a row of its own, its folder spelled by `realOf`.
 */
export function linkHosted(out: Map<string, ListRow>, hosted: readonly HostedWindow[], codexRows: readonly RolloutFacts[], realOf: (dir: string) => string): void {
  const joined = new Set<HostedWindow>();
  for (const [row, h] of matchHostedRows(codexRows, hosted.filter((x) => x.provider === "codex" && x.alive))) {
    const c = out.get(`codex/${row.profile}/${row.sessionId}`);
    if (!c) continue;
    c.hosted = true;
    if (h.key !== c.key) c.hostKey = h.key;
    joined.add(h);
  }
  for (const h of hosted) {
    if (joined.has(h)) continue;
    const cur = out.get(h.key);
    if (cur) cur.hosted = true;
    else out.set(h.key, { key: h.key, provider: h.provider, account: h.account, sessionId: h.sessionId, cwd: realOf(h.cwd), title: null, activeMs: Date.parse(h.startedAt) || 0, hosted: true });
  }
}

/** The window that runs `c` is alive. */
export function hostedAliveFor(c: ListRow, hosted: readonly HostedWindow[]): boolean {
  const k = c.hostKey ?? c.key;
  return hosted.some((h) => h.key === k && h.alive);
}

/**
 * The one list: `sessions` (one row per key; a later row with the same key
 * replaces an earlier one in its place) joined to `hosted`. The input rows are
 * copied, never changed.
 */
export function listAcross(sessions: readonly ListRow[], hosted: readonly HostedWindow[], codexRows: readonly RolloutFacts[], realOf: (dir: string) => string): ListRow[] {
  const out = new Map<string, ListRow>();
  for (const s of sessions) out.set(s.key, { ...s });
  linkHosted(out, hosted, codexRows, realOf);
  return [...out.values()];
}
