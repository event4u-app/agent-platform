/**
 * Per-account usage for the view model, gentle on the rate-limited Claude
 * endpoint: the last snapshot is cached (so a reload never blanks the bars),
 * a fetch attempt — success OR failure — puts that account on cooldown for one
 * refresh interval, and consecutive Claude fetches are spaced. A manual refresh
 * forces a fetch past the cooldown. Ported from the classic window's refresh().
 */

import { profileUsageRead } from "../ipc.js";
import { getRefreshMinutes, setNextUsageRefreshAt } from "../settings-store.js";
import { fetchOnCooldown, getUsageAttempts, loadUsageCache, markUsageAttempt, saveUsageSnapshot, withStickyResets } from "../usage-cache.js";
import { hasUsageReadout, type ProviderId, type UsageReadInfo, type UsageSnapshot } from "../transforms.js";
import { notify } from "../redesign/engines/bus.js";
import { noticeEn } from "../redesign/engines/notice-text.js";
import type { TKey } from "../i18n/index.js";

/** The /api/oauth/usage endpoint 429s on a few near-simultaneous reads, so
 *  consecutive Claude fetches are spaced; the other readouts are local. */
export const USAGE_FETCH_STAGGER_MS = import.meta.env?.MODE === "test" ? 0 : 1500;

let forceNext = false;

/** The next load fetches every account, ignoring the cooldown (manual refresh). */
export function forceUsageOnNextLoad(): void {
  forceNext = true;
}

const forcedKeys = new Set<string>();

/** The next load fetches this one account (`provider/name`) past its cooldown;
 *  the others keep theirs, so one refresh doesn't hit the rate-limited endpoint
 *  for every account. */
export function forceUsageFor(key: string): void {
  forcedKeys.add(key);
}

function takeForce(): boolean {
  const f = forceNext;
  forceNext = false;
  return f;
}

export function refreshIntervalMs(): number {
  return getRefreshMinutes() * 60_000;
}

/** Restart the auto-refresh countdown at a full interval; returns the deadline. */
export function restartUsageCountdown(now: number = Date.now()): number {
  const next = now + refreshIntervalMs();
  setNextUsageRefreshAt(next);
  return next;
}

type NoticeKey = Extract<TKey, `engines.notice.${string}`>;

/** The wall-clock HH:MM (24 h) of an instant, the way the CLI names a next try. */
function clock(ms: number): string {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

/** The notice body for a failed usage read: names a sign-in, a throttle with its
 *  next try, or being offline; any other outcome keeps the generic text. */
export function usageFailureNotice(read: UsageReadInfo | null, profile: string, now: number): { key: NoticeKey; params: Record<string, string> } {
  const generic = { key: "engines.notice.usageFetchFailedBody" as const, params: { profile } };
  if (!read) return generic;
  if (read.outcome === "sign-in-needed") return { key: "engines.notice.usageReadSignIn", params: { profile } };
  if (read.outcome === "offline") return { key: "engines.notice.usageReadOffline", params: { profile } };
  if (read.outcome === "throttled") {
    const at = read.notBefore ? Date.parse(read.notBefore) : NaN;
    return isNaN(at) || at <= now ? generic : { key: "engines.notice.usageReadThrottled", params: { profile, time: clock(at) } };
  }
  return generic;
}

export interface UsageDeps {
  fetch(provider: ProviderId, name: string): Promise<UsageSnapshot | null>;
  /** The attempt record the last `fetch` of this account saw, if it kept one. */
  failureRead?(provider: ProviderId, name: string): UsageReadInfo | null;
  onFailure(provider: ProviderId, name: string, read?: UsageReadInfo | null): Promise<void>;
  sleep(ms: number): Promise<void>;
  now(): number;
}

/** What the default fetch last learned about why an account's read failed. */
const lastRead = new Map<string, UsageReadInfo | null>();

const defaultDeps: UsageDeps = {
  fetch: async (p, n) => {
    const r = await profileUsageRead(p, n).catch(() => null);
    lastRead.set(`${p}/${n}`, r?.usageRead ?? null);
    return r?.usage ?? null;
  },
  failureRead: (p, n) => lastRead.get(`${p}/${n}`) ?? null,
  onFailure: (p, n, read) => {
    const f = usageFailureNotice(read ?? null, `${p}/${n}`, Date.now());
    return notify("warning", noticeEn("engines.notice.usageFetchFailedTitle"), noticeEn(f.key, f.params));
  },
  sleep: (ms) => (ms > 0 ? new Promise((r) => setTimeout(r, ms)) : Promise.resolve()),
  now: () => Date.now(),
};

/** Usage per profile (same order). On cooldown or failure the cached snapshot
 *  stands in — its own capturedAt carries its age. */
export async function loadUsage(
  profiles: readonly { provider: ProviderId; name: string; disabled?: boolean }[],
  opts: { force?: boolean; cooldownMs?: number; staggerMs?: number } = {},
  deps: UsageDeps = defaultDeps,
): Promise<(UsageSnapshot | null)[]> {
  const force = opts.force ?? takeForce();
  const forcedOne = new Set(forcedKeys);
  forcedKeys.clear();
  const cooldown = opts.cooldownMs ?? refreshIntervalMs();
  const stagger = opts.staggerMs ?? USAGE_FETCH_STAGGER_MS;
  const cache = loadUsageCache();
  const attempts = getUsageAttempts();
  const out: (UsageSnapshot | null)[] = profiles.map((p) => cache[`${p.provider}/${p.name}`]?.snap ?? null);

  const fetchOne = async (i: number) => {
    const { provider, name } = profiles[i];
    const key = `${provider}/${name}`;
    markUsageAttempt(key, deps.now()); // before the await: a rebuild mid-fetch can't re-fire it
    const snap = await deps.fetch(provider, name);
    if (snap) {
      const merged = withStickyResets(cache[key]?.snap, snap);
      saveUsageSnapshot(key, merged);
      out[i] = merged;
    } else {
      await deps.onFailure(provider, name, deps.failureRead?.(provider, name) ?? null);
    }
  };

  const due = profiles
    .map((p, i) => ({ p, i }))
    // A disabled account is read only when that one account is refreshed by
    // hand — never on the timer or a refresh-all; its last readout stays on show.
    .filter(({ p }) => {
      if (!hasUsageReadout(p.provider)) return false;
      const key = `${p.provider}/${p.name}`;
      if (forcedOne.has(key)) return true;
      return !p.disabled && (force || !fetchOnCooldown(attempts[key], cooldown, deps.now()));
    });
  const claude = due.filter(({ p }) => p.provider === "claude");
  const rest = due.filter(({ p }) => p.provider !== "claude");

  const sequential = async () => {
    for (let k = 0; k < claude.length; k++) {
      if (k > 0) await deps.sleep(stagger);
      await fetchOne(claude[k].i);
    }
  };
  await Promise.all([sequential(), ...rest.map(({ i }) => fetchOne(i))]);
  return out.map((snap, i) => (hasUsageReadout(profiles[i].provider) ? snap : null));
}
