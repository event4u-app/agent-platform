/**
 * Every account's limits as one report, for another tool to read (the
 * agent-config link, `agent-switch limits --json`, MCP `limits_get`).
 *
 * Observations, never reservations: a usable account can be full by the time a
 * caller acts on it. Cached data only — the daemon and the app keep it fresh —
 * so reading this costs no request and no quota. A stale account keeps its
 * numbers and is marked, because a caller that sees nothing cannot tell "no
 * account" from "no fresh read".
 */

import { weigh } from "../balance.js";
import type { CachedUsage } from "../dir-resolve.js";
import type { HistorySample } from "../history.js";
import { burnRate, etaFull, pacePoints } from "./pace.js";
import type { ProviderId } from "../providers.js";

export const LIMITS_SCHEMA = 1;

export interface LimitWindow {
  key: string;
  /** 0-100, or null when unknown or the window has reset since it was read. */
  fill: number | null;
  resetsAt: string | null;
  resetPassed: boolean;
  /** Fill change per hour over the account's recent captures; null when unknown. */
  burnPerHour: number | null;
  /** Hours until the protection threshold at that burn; null when unknown or idle. */
  etaFull: number | null;
}

export interface AccountLimits {
  id: string;
  provider: ProviderId;
  name: string;
  disabled: boolean;
  /** Free to take work now: fresh, enabled and under its threshold in every window. */
  usable: boolean;
  /** Why not usable; null when usable. */
  why: string | null;
  stale: boolean;
  /** Why the account's last usage read failed, from its attempt record; null when
   *  it did not fail or was never read. Additive: the schema stays 1. */
  readFailure?: { outcome: string; reason: string; notBefore: string | null } | null;
  observedAt: string | null;
  thresholdPct: number;
  windows: LimitWindow[];
}

export interface LimitsReport {
  v: typeof LIMITS_SCHEMA;
  at: string;
  accounts: AccountLimits[];
}

export interface LimitsInputs {
  now: number;
  accounts: { provider: ProviderId; name: string; disabled: boolean }[];
  usage: (provider: ProviderId, name: string) => CachedUsage;
  threshold: (provider: ProviderId, name: string) => number;
  freshMs: number;
  /** The account's own usage history, for burn and ETA; absent → both null. */
  history?: (provider: ProviderId, name: string) => HistorySample[];
  /** The account's last failed usage read, named; absent or null → no failure known. */
  readFailure?: (provider: ProviderId, name: string) => NonNullable<AccountLimits["readFailure"]> | null;
}

const round1 = (n: number | null): number | null => (n === null ? null : Math.round(n * 10) / 10);

function account(i: LimitsInputs, a: LimitsInputs["accounts"][number]): AccountLimits {
  const thresholdPct = i.threshold(a.provider, a.name);
  const base = { id: `${a.provider}/${a.name}`, provider: a.provider, name: a.name, disabled: a.disabled, thresholdPct };
  const u = i.usage(a.provider, a.name);
  const readFailure = i.readFailure?.(a.provider, a.name) ?? null;
  if (!u.snapshot || u.capturedMs === null) {
    return { ...base, usable: false, why: a.disabled ? "disabled" : `no usage readout${readFailure ? ` — ${readFailure.reason}` : ""}`, stale: false, readFailure, observedAt: null, windows: [] };
  }
  const history = i.history?.(a.provider, a.name) ?? null;
  const windows: LimitWindow[] = u.snapshot.windows.map((w) => {
    const resetPassed = w.resetsAt !== null && !isNaN(Date.parse(w.resetsAt)) && Date.parse(w.resetsAt) <= i.now;
    const fill = resetPassed ? null : w.utilization;
    const burn = history && fill !== null ? burnRate(pacePoints(history, u.snapshot!, w.key), i.now) : null;
    return { key: w.key, fill, resetsAt: w.resetsAt, resetPassed, burnPerHour: round1(burn), etaFull: fill === null ? null : round1(etaFull(fill, burn, thresholdPct)) };
  });
  const stale = i.now - u.capturedMs > i.freshMs;
  // weigh drops a window past its reset: it is no longer full.
  const w = weigh(u.snapshot, i.now, thresholdPct);
  const why = a.disabled
    ? "disabled"
    : stale
      ? `stale: last read ${Math.round((i.now - u.capturedMs) / 60_000)} min ago${readFailure ? ` — ${readFailure.reason}` : ""}`
      : w.usable
        ? null
        : w.why;
  return { ...base, usable: why === null, why, stale, readFailure, observedAt: new Date(u.capturedMs).toISOString(), windows };
}

export function buildLimits(i: LimitsInputs): LimitsReport {
  const accounts = i.accounts
    .map((a) => account(i, a))
    .sort((x, y) => (x.provider === y.provider ? x.name.localeCompare(y.name) : x.provider.localeCompare(y.provider)));
  return { v: LIMITS_SCHEMA, at: new Date(i.now).toISOString(), accounts };
}
