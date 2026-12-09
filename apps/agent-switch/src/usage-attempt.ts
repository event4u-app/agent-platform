/**
 * One usage-read attempt record per profile, on disk (`usage-attempt.json`
 * beside `usage-latest.json`). Every reader — the daemon, `status`, the app's
 * `status --json` — consults it before asking Anthropic for usage and writes it
 * after, so a throttle the server announced holds back all of them, and a
 * daemon restart does not forget it. No lease and no lock held for life: the
 * record is read-modify-written under the file's lock (shared-json.ts).
 *
 * It also counts the usage requests per hour (the last 24 h), which `doctor`
 * reports and the daemon logs.
 */

import * as crypto from "node:crypto";
import * as path from "node:path";

import { fetchUsage, readProfileCredential, type UsageOutcome, type UsageRead } from "./api.js";
import { readJsonOrNull, updateJsonLocked } from "./shared-json.js";
import { parseUsage, type UsageSnapshot } from "./usage.js";

export const ATTEMPT_FILE = "usage-attempt.json";
export const MIN_INTERVAL_MS = 60_000; // never poll faster than once a minute
export const MAX_BACKOFF_MS = 30 * 60_000; // cap backoff at 30 min
const HOUR_MS = 3_600_000;
/** Hours kept in `requests`: the current one and the 23 before it. */
const KEPT_HOURS = 24;

export interface AttemptRecord {
  v: 1;
  /** When the last attempt ended (ISO). */
  at: string;
  outcome: UsageOutcome;
  /** Failed attempts in a row; 0 after an ok. */
  failures: number;
  /** No reader asks again before this (ISO); null = free to read. */
  notBefore: string | null;
  /** {@link loginStamp} of the login at the attempt; a different one lifts `notBefore`. */
  stamp: string | null;
  /** Anthropic usage requests per UTC hour (`2026-12-09T10`), the last 24 h. */
  requests: Record<string, number>;
}

/** Exponential backoff on consecutive failures, floored at the base interval
 *  and capped at MAX_BACKOFF_MS. */
export function nextIntervalMs(baseMs: number, consecutiveFailures: number, capMs = MAX_BACKOFF_MS): number {
  const base = Math.max(baseMs, MIN_INTERVAL_MS);
  if (consecutiveFailures <= 0) return base;
  return Math.min(base * 2 ** consecutiveFailures, capMs);
}

/** A fingerprint of a stored login, so a change can be noticed without the
 *  service holding on to the credential. */
export function loginStamp(raw: string | null): string | null {
  return raw === null ? null : crypto.createHash("sha256").update(raw, "utf8").digest("hex").slice(0, 16);
}

/** The stamp of a Claude profile's stored login, given its config dir. Every
 *  recorder stamps with it, so a new login lifts a wait whoever recorded it. */
export function claudeLoginStamp(configDir: string): string | null {
  return loginStamp(readProfileCredential(configDir));
}

/** The UTC hour an instant falls in, as the `requests` key. */
export function hourKey(now: number): string {
  return new Date(now).toISOString().slice(0, 13);
}

function hourStart(key: string): number {
  return Date.parse(`${key}:00:00.000Z`);
}

function keptHours(requests: Record<string, number> | undefined, now: number): [string, number][] {
  const oldest = hourStart(hourKey(now)) - (KEPT_HOURS - 1) * HOUR_MS;
  return Object.entries(requests ?? {})
    .filter(([k, n]) => Number.isFinite(n) && hourStart(k) >= oldest)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
}

export function attemptFile(dir: string): string {
  return path.join(dir, ATTEMPT_FILE);
}

export function readAttempt(dir: string): AttemptRecord | null {
  const rec = readJsonOrNull<AttemptRecord>(attemptFile(dir));
  return rec && typeof rec === "object" && rec.v === 1 ? rec : null;
}

/** True while the record holds readers back: now < notBefore, unless the login
 *  changed since (`currentStamp` undefined = not known, time alone decides). */
export function attemptBlocks(rec: AttemptRecord | null, now: number, currentStamp?: string | null): boolean {
  if (!rec?.notBefore) return false;
  if (currentStamp !== undefined && currentStamp !== rec.stamp) return false;
  return now < Date.parse(rec.notBefore);
}

const pad2 = (n: number) => String(n).padStart(2, "0");

/**
 * Why a usage read failed, in the one English phrasing every surface shares
 * (`dir`, `status`, the limits report, the daemon's notice): "sign in again",
 * "the provider is throttling usage reads, next try 12:40", "offline". `ok`
 * says nothing. A throttle names the next try (local time, 24 h) only while it
 * still lies ahead.
 */
export function outcomeReason(outcome: UsageOutcome, notBefore: string | null, now: number): string | null {
  switch (outcome) {
    case "ok":
      return null;
    case "sign-in-needed":
      return "sign in again";
    case "refused":
      return "the provider refused the usage read";
    case "throttled": {
      const at = notBefore ? Date.parse(notBefore) : NaN;
      if (isNaN(at) || at <= now) return "the provider is throttling usage reads";
      const d = new Date(at);
      return `the provider is throttling usage reads, next try ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
    }
    case "provider-error":
      return "the provider answered with an error";
    case "offline":
      return "offline";
    case "unreadable":
      return "the usage answer had an unknown shape";
  }
}

/** {@link outcomeReason} for a profile's record; null with no record or after an ok. */
export function readReason(rec: AttemptRecord | null, now: number = Date.now()): string | null {
  return rec ? outcomeReason(rec.outcome, rec.notBefore, now) : null;
}

/** The limits report's `readFailure` for a profile: its last failed read, named. */
export function readFailureOf(
  rec: AttemptRecord | null,
  now: number,
): { outcome: UsageOutcome; reason: string; notBefore: string | null } | null {
  const reason = readReason(rec, now);
  return rec && reason ? { outcome: rec.outcome, reason, notBefore: rec.notBefore } : null;
}

export interface AttemptOptions {
  now?: number;
  /** The reader's base interval for the doubling (default MIN_INTERVAL_MS). */
  baseMs?: number;
  stamp?: string | null;
  /** Count it as an Anthropic usage request (default true; a Codex read is not one). */
  countRequest?: boolean;
  /** When the request was sent. A request older than the stored record never
   *  lifts that record's wait: the newer attempt knows more. */
  startedAt?: number;
  /** When each HTTP request was sent; each is counted in its own hour (default: one, at `now`). */
  sentAt?: number[];
}

/** The record after an attempt that ended in `outcome`. Pure. */
export function nextAttemptRecord(
  prev: AttemptRecord | null,
  outcome: UsageOutcome,
  opts: AttemptOptions & { retryAfterMs?: number | null },
): AttemptRecord {
  const now = opts.now ?? Date.now();
  const requests = Object.fromEntries(keptHours(prev?.requests, now));
  if (opts.countRequest !== false) {
    const oldest = hourStart(hourKey(now)) - (KEPT_HOURS - 1) * HOUR_MS;
    for (const t of opts.sentAt?.length ? opts.sentAt : [now]) {
      if (!Number.isFinite(t) || t < oldest) continue;
      requests[hourKey(t)] = (requests[hourKey(t)] ?? 0) + 1;
    }
  }
  // A request sent before the stored attempt ended is older news: it counts, but
  // it does not lift (or change) a wait the newer attempt set and that still holds.
  if (prev && opts.startedAt !== undefined && opts.startedAt < Date.parse(prev.at) && prev.notBefore && Date.parse(prev.notBefore) > now) {
    return { ...prev, requests };
  }
  const failures = outcome === "ok" ? 0 : (prev?.failures ?? 0) + 1;
  const waitMs =
    outcome === "ok"
      ? null
      : outcome === "throttled" && opts.retryAfterMs != null
        ? Math.min(opts.retryAfterMs, MAX_BACKOFF_MS)
        : nextIntervalMs(opts.baseMs ?? MIN_INTERVAL_MS, failures);
  return {
    v: 1,
    at: new Date(now).toISOString(),
    outcome,
    failures,
    notBefore: waitMs === null ? null : new Date(now + waitMs).toISOString(),
    stamp: opts.stamp ?? null,
    requests,
  };
}

/** Write the attempt that ended in `read` into the profile's record. */
export function recordAttempt(dir: string, read: UsageRead | { outcome: UsageOutcome }, opts: AttemptOptions = {}): AttemptRecord {
  const retryAfterMs = read.outcome === "throttled" && "retryAfterMs" in read ? read.retryAfterMs : null;
  const sentAt = opts.sentAt ?? ("sentAt" in read ? read.sentAt : undefined);
  return updateJsonLocked<AttemptRecord>(attemptFile(dir), (cur) =>
    nextAttemptRecord(cur && cur.v === 1 ? cur : null, read.outcome, { ...opts, retryAfterMs, sentAt }),
  );
}

export interface GatedReadOptions {
  /** The clock: a fixed instant, or a function read at each step. */
  now?: number | (() => number);
  baseMs?: number;
  /** The current login's stamp, asked for only when it matters. */
  stampOf?: () => string | null;
  /** Record a missing login as `sign-in-needed` (the daemon's backoff); default off. */
  recordMissingLogin?: boolean;
  /** Test seam: the request itself. */
  fetch?: (token: string) => Promise<UsageRead>;
}

/**
 * A Claude profile's usage through the gate: no request while the record holds
 * readers back; otherwise one request, recorded. null = no snapshot — the
 * reason is in the record (`readAttempt`). `token` may be a getter, so a held
 * back read never asks for (or freshens) a login.
 */
export async function readUsageGated(
  dir: string,
  token: string | null | (() => string | null),
  opts: GatedReadOptions = {},
): Promise<UsageSnapshot | null> {
  const now = () => (typeof opts.now === "function" ? opts.now() : (opts.now ?? Date.now()));
  const prev = readAttempt(dir);
  if (prev?.notBefore && attemptBlocks(prev, now(), opts.stampOf ? opts.stampOf() : undefined)) return null;
  const tok = typeof token === "function" ? token() : token;
  const stamp = () => (opts.stampOf ? opts.stampOf() : null);
  if (!tok) {
    // No login to read with: no request was made. The daemon records it, so it
    // backs off until the login changes; a one-off reader leaves no trace.
    if (opts.recordMissingLogin) recordAttempt(dir, { outcome: "sign-in-needed" }, { now: now(), baseMs: opts.baseMs, stamp: stamp(), countRequest: false });
    return null;
  }
  // Stamped once the token is in hand (a refresh the token getter made is the
  // baseline) and before the request goes out, so a sign-in while it is in
  // flight is a different login and is not held back by this attempt's wait.
  const sentStamp = stamp();
  const startedAt = now();
  const read = await (opts.fetch ?? fetchUsage)(tok);
  // A 200 object without a single usage window (`{"message": "temporarily
  // unavailable"}`, an extra_usage block alone) is no usage answer: recorded as
  // unreadable, so it keeps the backoff and never replaces the last real snapshot.
  const snapshot = read.outcome === "ok" ? parseUsage(read.body) : null;
  const recorded: UsageRead = snapshot && snapshot.windows.length === 0 ? { outcome: "unreadable", sentAt: read.sentAt } : read;
  recordAttempt(dir, recorded, { now: now(), baseMs: opts.baseMs, stamp: sentStamp, startedAt });
  return recorded.outcome === "ok" ? snapshot : null;
}

/** The record's request counts over the last 24 h, oldest hour first. */
export function requestSummary(rec: Pick<AttemptRecord, "requests"> | null, now: number): { last24h: number; perHour: { hour: string; count: number }[] } {
  const perHour = keptHours(rec?.requests, now).map(([hour, count]) => ({ hour, count }));
  return { last24h: perHour.reduce((n, h) => n + h.count, 0), perHour };
}

/**
 * The daemon's request log: at most one line per account per hour, for the hour
 * that just ended. `lastHour` is the hour this account was last looked at
 * (undefined after a start: only noted).
 */
export function requestLogLine(
  account: string,
  rec: Pick<AttemptRecord, "requests"> | null,
  lastHour: string | undefined,
  now: number,
): { line: string | null; hour: string } {
  const hour = hourKey(now);
  if (lastHour === undefined || lastHour === hour) return { line: null, hour };
  const count = rec?.requests?.[lastHour] ?? 0;
  return { line: `usage requests: ${account} made ${count} in the hour from ${lastHour}:00Z`, hour };
}
