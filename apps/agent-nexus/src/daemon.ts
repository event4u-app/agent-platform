/**
 * Background usage daemon — poller, cache, and (opt-in) threshold notifier.
 *
 * It polls Claude and Codex profiles for their OWN usage — the active one, any
 * with a live session, and the members of pools a folder rule targets (spaced
 * to {@link POOL_POLL_INTERVAL_MS}, so `dir`'s pool pick has fresh numbers) —
 * appends history, detects
 * active-profile threshold crossings, and writes `daemon-state.json` so
 * `status`/the GUI can read a fresh snapshot without hitting the API. When
 * `autoSwitch.enabled` (default OFF) it also watches every profile and, once the
 * active one hits the configured threshold, NOTIFIES the operator and SUGGESTS
 * the account with the most headroom — it never switches automatically. The
 * suggestion is a convenience; the actual switch is always a user interaction
 * (see `AutoSwitchConfig`). The daemon never mutates the active profile.
 *
 * Codex banked resets: when the active Codex profile is over the threshold and
 * holds a reset credit, the daemon NOTIFIES that one is available (once per
 * reset cycle). It redeems one only when the user opted in (`auto-reset on`,
 * default off): then a Codex account that reached 100 % gets one credit, at
 * most once per reset cycle. Otherwise redeeming stays an explicit user action
 * (`agent-nexus reset`, or the GUI's confirmed button). It also fires the
 * per-profile protection notice (see `protection.ts`), and on Claude profiles
 * puts the protection brake on and off (`guard.ts`); nothing is switched.
 *
 * The pure helpers (single-instance, poll-target selection, backoff, state
 * freshness, suggestion decision in `usage.ts`) are exported for unit testing;
 * `runDaemon` is the loop.
 */

import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { StringDecoder } from "node:string_decoder";

import { ROOT, activeFor, configDir, isDisabled, labelFor, listProfiles, readAutoSwitch, readBinaryPath, readCodexAutoReset } from "./profiles.js";
import { ProviderId } from "./providers.js";
import { withFileLockSync } from "./locks.js";
import { listAllProfiles, profileDir } from "./profiles.js";
import { startEngine } from "./engine/run.js";
import { limitsFingerprint } from "./engine/watch.js";
import { appHidden, visibilityFile } from "./app-visibility.js";
import { fetchUsage, liveSessions, readProfileCredential } from "./api.js";
import { queryThenPoll } from "./usage-query.js";
import { claudeLoginRefreshAllowed, defaultFreshenDeps, usageToken } from "./token-freshen.js";
import { codexProfilesWithSession, codexSessionCounts, keepAliveSweep } from "./login-keepalive.js";
import { LoginLedger, leaseOf, type LoginLedgerLine } from "./login-ledger.js";
import { effectiveAccount } from "./lease.js";
import type { FreshenOutcome } from "./token-freshen.js";
import { servedStatuslineSnapshot, statuslineFresh } from "./statusline.js";
import { parseUsage, resolveClaudeUsage, detectCrossings, pickSwitchTarget, maxUtilization, freedAfterReset, resetPassed, SwitchCandidate, ThresholdState, UsageSnapshot, type Crossing } from "./usage.js";
import { readCodexUsage, rolloutUsage } from "./codex-usage.js";
import { autoRedeemDue, redeemResetCredit, resetReflected, usageAfterRedeem } from "./codex-reset.js";
import { LATEST_FILE, readHistory, recordHistorySample, writeLatestSnapshot } from "./history.js";
import { appendNotification, markOsNotified, Notification, readMutedNotices } from "./notifications.js";
import { isNoticeMuted } from "./notice-category.js";
import { readOsNotifications, readPaceSuggest, readQuietHours } from "./profiles.js";
import { inQuietHours, parseQuietHours, type QuietHours } from "./quiet-hours.js";
import { osNotify } from "./os-notify.js";
import { SessionRow, activeSessionsHere, listSessions, listCodexSessions, liveSessionsHere, markLive } from "./sessions.js";
import { readContext } from "./telemetry.js";
import {
  readTelemetryConfig,
  detectContextCrossings,
  coalesce,
  ContextThresholdState,
  ContextSample,
} from "./notify.js";
import { readEvents, eventFile } from "./hooks.js";
import { activeProtectionNotice, autoContinueState, readProtection } from "./protection.js";
import { guardHooksInstalled, readGuard, syncGuard, tripped } from "./guard.js";
import { queueResume, resumeCandidates, resumeOne, type ResumeAction } from "./after-limit.js";
import { readSettings } from "./hooks.js";
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { appendActivity } from "./activity.js";
import { CONTINUE_TEXT, continueInto, type RuntimeOf } from "./commands/continue.js";
import { InputLeases } from "./host/lease.js";
import { TmuxHost } from "./host/tmux-host.js";
import { rebind } from "./rebind.js";
import { defaultLeaseDeps, endLeasesOnce, type RefusedLeases } from "./lease.js";
import { armsFile, watchArmsOnce, type ArmWatchDeps } from "./rebind-arm.js";
import { executeApproved, type Continuer, type MoveContext, type Runner } from "./link/execute.js";
import type { RequestStore, SwitchRequest } from "./link/requests.js";
import { REQUESTS_DIR, requestStore, selfRunner } from "./link/store.js";
import { buildLimits } from "./link/limits.js";
import { candidatesFor } from "./link/candidates.js";
import { projectedAtReset } from "./link/pace.js";
import { raiseAsks } from "./link/raise.js";
import { FRESH_USAGE_MS } from "./dir-resolve.js";
import { fenceRefusal } from "./ownership.js";
import { windowOfSession } from "./host/codex-window.js";
import { cleanForStore, refuseSecrets, StoreRefused } from "./store-guard.js";

const FENCE_CHECK_MS = 2_000;
import { builtAt, checkoutOf } from "./build-freshness.js";
import { defaultAutosweepDeps, startEnvironmentAutosweep } from "./environment-autosweep.js";

export interface NotifyDeps {
  osOn: () => boolean;
  quiet: () => QuietHours | null;
  os: (title: string, body: string) => boolean;
  now: () => Date;
  /** Alert types muted in Settings › Notifications; read from disk when absent. */
  muted?: () => readonly string[];
}

const NOTIFY_DEPS: NotifyDeps = { osOn: readOsNotifications, quiet: () => parseQuietHours(readQuietHours()), os: osNotify, now: () => new Date(), muted: readMutedNotices };

/** Append an event to the shared log and, when the operator opted into
 *  daemon-side OS notifications, fire a desktop notification too — marking the
 *  record so the GUI does not show it a second time. Deduped events (append
 *  returns null) never OS-notify; a `key` (category + account) mutes repeats for
 *  NOTIFY_COOLDOWN_MS. Inside quiet hours, or when its alert type is muted, the
 *  event is only logged. */
export function notify(event: Pick<Notification, "kind" | "title" | "message" | "key">, opts: { os?: boolean } = {}, deps: NotifyDeps = NOTIFY_DEPS): void {
  const created = appendNotification(event);
  const muted = () => isNoticeMuted(event, (deps.muted ?? readMutedNotices)());
  if (created && opts.os !== false && deps.osOn() && !inQuietHours(deps.quiet(), deps.now()) && !muted() && deps.os(event.title, event.message)) {
    markOsNotified(created.id);
  }
}

/** How long reads must fail before it counts as an outage. A single failed read
 *  is routine — a rate-limited endpoint answers again a minute later — and the
 *  last known values keep being served meanwhile. */
export const FETCH_OUTAGE_MS = 15 * 60_000;

/** The notice for a profile whose reads have failed since `sinceMs`, or null
 *  while it is still a blip. Kept off the desktop: a fetch failure is a
 *  diagnostic for the app's log, not something to interrupt anyone for. */
export function fetchFailureNotice(
  key: string,
  sinceMs: number,
  now: number,
): { kind: "warning"; title: string; message: string; os: false } | null {
  if (now - sinceMs < FETCH_OUTAGE_MS) return null;
  return {
    kind: "warning",
    title: "Usage fetch failed",
    message: `Could not fetch usage limits for ${key} for ${Math.round((now - sinceMs) / 60_000)} min. Keeping the last known values.`,
    os: false,
  };
}

/**
 * One notice for all threshold crossings of an account in a poll (grouping), the
 * highest threshold per window only, or null. Inhibited when session protection
 * warned for the same account in this poll — that notice already says it.
 */
export function thresholdNotice(
  target: string,
  crossings: Crossing[],
  protectionFired: boolean,
): { kind: "info"; title: string; message: string; key: string } | null {
  if (crossings.length === 0 || protectionFired) return null;
  const top = new Map<string, Crossing>();
  for (const c of crossings) {
    const seen = top.get(c.window);
    if (!seen || c.threshold > seen.threshold) top.set(c.window, c);
  }
  const parts = [...top.values()].map((c) => `${c.window} passed ${c.threshold}% (now ${c.utilization}%)`);
  return { kind: "info", title: "Usage threshold crossed", message: `${target} ${parts.join(", ")}.`, key: `threshold:${target}` };
}

// Providers the daemon may suggest a switch for on threshold (they expose a
// usage readout to base a headroom suggestion on). Antigravity has none.
const AUTO_PROVIDERS = ["claude", "codex"] as const;

export const PIDFILE = path.join(ROOT, "daemon.pid");
export const STATE_FILE = path.join(ROOT, "daemon-state.json");
export const MIN_INTERVAL_MS = 60_000; // never poll faster than once a minute
export const MAX_BACKOFF_MS = 30 * 60_000; // cap backoff at 30 min

/** A live session's context snapshot for the GUI/status (schema-versioned via
 *  the enclosing DaemonState). Own-session only. */
export interface SessionContextSnapshot {
  sessionId: string;
  pct: number | null;
  contextTokens: number;
  windowTokens: number | null;
  where: string;
  confidence: "high" | "low";
  at: string;
}

export interface DaemonState {
  lastPoll: string | null;
  pollIntervalMs: number;
  /** "claude/<name>" → the profile's own usage snapshot. */
  profiles: Record<string, UsageSnapshot>;
  lastError: string | null;
  /** "provider/<name>" → per-live-session context snapshots (active profile). */
  sessionContext?: Record<string, SessionContextSnapshot[]>;
  /** Persisted usage-window fired state (fixes the restart re-fire gap). */
  usageThresholds?: Record<string, ThresholdState>;
  /** Persisted per-session context fired state. */
  contextThresholds?: Record<string, ContextThresholdState>;
  /** "provider/<name>" → true while a usage-fetch failure has already been
   *  notified, so the daemon warns ONCE per outage instead of every cycle. */
  notifiedFetchFail?: Record<string, boolean>;
  /** When a profile's usage reads started failing (ISO), per `provider/name`. */
  fetchFailingSince?: Record<string, string>;
  /** "provider/<name>" → the window cycle the protection warning last fired for. */
  protectionNotified?: Record<string, string>;
  /** `codex/<name>` → the reset cycle a credit was auto-redeemed in (opt-in
   *  auto-reset). Persisted so a restart cannot redeem the same cycle twice. */
  autoRedeemed?: Record<string, string>;
  /** The checkout this daemon runs from and its `dist/` build time at start; absent for an installed package. */
  engineBuild?: { checkout: string; builtAt: number } | null;
}

// ---------- state file (the cache) ----------

export function readDaemonState(file: string = STATE_FILE): DaemonState | null {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8")) as DaemonState;
  } catch {
    return null;
  }
}

export function writeDaemonState(state: DaemonState, file: string = STATE_FILE): void {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  fs.writeFileSync(file, JSON.stringify(state, null, 2) + "\n", { mode: 0o600 });
}

// ---------- single instance (pidfile) ----------

export function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err: any) {
    return err?.code === "EPERM";
  }
}

export function readPid(file: string = PIDFILE): number | null {
  try {
    const n = Number(fs.readFileSync(file, "utf8").trim());
    return Number.isInteger(n) && n > 0 ? n : null;
  } catch {
    return null;
  }
}

/**
 * Acquire the single-instance lock. Returns true and writes the pidfile when no
 * live daemon holds it (taking over a stale pidfile); false when another live
 * daemon is already running.
 */
export function acquireSingleInstance(myPid: number, file: string = PIDFILE): boolean {
  // Services started at the same moment must not all see "no owner yet".
  return withFileLockSync(file, () => {
    const existing = readPid(file);
    if (existing && existing !== myPid && processAlive(existing)) return false;
    fs.writeFileSync(file, String(myPid) + "\n", { mode: 0o600 });
    return true;
  });
}

export function releaseSingleInstance(myPid: number, file: string = PIDFILE): void {
  if (readPid(file) === myPid) {
    try {
      fs.rmSync(file, { force: true });
    } catch {
      /* best-effort */
    }
  }
}

// ---------- poll discipline ----------

/** How often a profile that is polled ONLY because a pool rule targets it is
 *  refreshed. Below {@link FRESH_USAGE_MS} (10 min) so `dir` keeps seeing pool
 *  members as fresh, yet five times sparser than the active profile's cadence —
 *  idle pool members cost one usage read per profile every 5 minutes. */
export const POOL_POLL_INTERVAL_MS = 5 * 60_000;

/**
 * Which profiles to poll this cycle. Normally the active one plus any with a
 * live session — never a busy-poll of idle accounts. With `watchAll`
 * (auto-switch enabled) every profile is polled, since the switch decision
 * needs each candidate's headroom. `pooled` profiles (every enabled account:
 * plain starts and pools are balanced across them) are added too, but only once
 * their last capture is at least
 * {@link POOL_POLL_INTERVAL_MS} old — that is what keeps `dir`'s pool pick on
 * fresh numbers without polling idle accounts every minute. `liveCheck` and
 * `lastCapturedMs` are injected for testability.
 */
export function selectPollTargets(
  claudeNames: string[],
  active: string | null,
  liveCheck: (name: string) => boolean,
  watchAll = false,
  pooled: readonly string[] = [],
  lastCapturedMs: (name: string) => number | null = () => null,
  now: number = Date.now(),
): string[] {
  if (watchAll) return [...claudeNames];
  const targets = new Set<string>();
  if (active && claudeNames.includes(active)) targets.add(active);
  for (const n of claudeNames) if (liveCheck(n)) targets.add(n);
  for (const n of pooled) {
    if (!claudeNames.includes(n) || targets.has(n)) continue;
    const last = lastCapturedMs(n);
    if (last === null || now - last >= POOL_POLL_INTERVAL_MS) targets.add(n);
  }
  return [...targets];
}

/** Exponential backoff on consecutive failures, floored at the base interval
 *  and capped at MAX_BACKOFF_MS. */
export function nextIntervalMs(baseMs: number, consecutiveFailures: number, capMs = MAX_BACKOFF_MS): number {
  const base = Math.max(baseMs, MIN_INTERVAL_MS);
  if (consecutiveFailures <= 0) return base;
  return Math.min(base * 2 ** consecutiveFailures, capMs);
}

/** One profile's own backoff: a dead login must not slow the healthy ones. */
export interface ProfileBackoff {
  failures: number;
  /** Epoch ms before which this profile is not read again. */
  nextAt: number;
  /** {@link loginStamp} of the stored login at the failure; a different one
   *  (signed in again, refreshed) lifts the backoff. Absent = time only. */
  stamp?: string | null;
}

/** The profile's backoff after a read — undefined once a read succeeds. */
export function nextProfileBackoff(
  prev: ProfileBackoff | undefined,
  ok: boolean,
  baseMs: number,
  now: number,
  stamp?: string | null,
): ProfileBackoff | undefined {
  if (ok) return undefined;
  const failures = (prev?.failures ?? 0) + 1;
  return { failures, nextAt: now + nextIntervalMs(baseMs, failures), ...(stamp !== undefined ? { stamp } : {}) };
}

export function backoffBlocks(b: ProfileBackoff | undefined, now: number, stamp?: string | null): boolean {
  if (b === undefined) return false;
  if (b.stamp !== undefined && stamp !== b.stamp) return false;
  return now < b.nextAt;
}

/** A fingerprint of a stored login, so a change can be noticed without the
 *  service holding on to the credential. */
export function loginStamp(raw: string | null): string | null {
  return raw === null ? null : crypto.createHash("sha256").update(raw, "utf8").digest("hex").slice(0, 16);
}

/** The targets a cycle reads: those not held back by their own backoff. The
 *  login is read only for a profile that has a backoff entry. */
export function dueTargets(
  provider: ProviderId,
  targets: readonly string[],
  backoff: ReadonlyMap<string, ProfileBackoff>,
  now: number,
  stampOf: (name: string) => string | null,
): string[] {
  return targets.filter((n) => {
    const b = backoff.get(`${provider}/${n}`);
    return !b || !backoffBlocks(b, now, b.stamp !== undefined ? stampOf(n) : undefined);
  });
}

/** The loop-wide failure count after a cycle: it grows only when every read
 *  failed (offline, API down) — single failures are handled by
 *  {@link nextProfileBackoff}. A cycle that read nothing leaves it unchanged. */
export function nextConsecutiveFailures(prev: number, failures: number, attempted: number): number {
  if (attempted === 0) return prev;
  return failures >= attempted ? prev + 1 : 0;
}

/** How old a cached snapshot may be and still be served instead of a live read:
 *  the daemon's slowest cadence (an idle account, or its current interval when
 *  that is longer) plus one loop wake. A healthy daemon answers from cache; a
 *  profile whose reads keep failing ages out and is read live. */
export function cacheMaxAgeMs(pollIntervalMs: number | undefined): number {
  return Math.max(POOL_POLL_INTERVAL_MS, pollIntervalMs ?? 0) + MIN_INTERVAL_MS;
}

export function snapshotFresh(snap: UsageSnapshot | undefined | null, now: number = Date.now(), maxAgeMs = cacheMaxAgeMs(undefined)): boolean {
  if (!snap) return false;
  const t = Date.parse(snap.capturedAt);
  return !isNaN(t) && now - t <= maxAgeMs;
}

// ---------- threshold action decision (pure, no side-effects) ----------

export interface ThresholdAction {
  /** NOTIFY the operator the active profile is out of headroom (with a suggestion). */
  notify: boolean;
  /** The account SUGGESTED (most headroom), or null when none qualifies. NEVER
   *  switched to automatically — the switch is always a user interaction. */
  suggestedTarget: string | null;
}

/**
 * Compliance-locked threshold decision (Council follow-up). Given the active
 * profile and the same-provider candidates polled this cycle, decide whether to
 * NOTIFY and which account to SUGGEST. Pure — no I/O, and crucially NO `setActive`:
 * the daemon never auto-switches. Returns `{ notify: false }` while the active
 * profile still has headroom (or auto-switch is off / there is no active profile).
 * `notify` fires only alongside a concrete suggestion, mirroring the behavior
 * before this decision was extracted from `pollProvider`.
 */
export function decideThresholdAction(
  active: string | null,
  polled: SwitchCandidate[],
  autoSwitch: { enabled: boolean; threshold: number },
  isEligible: (name: string) => boolean = () => true,
): ThresholdAction {
  if (!autoSwitch.enabled || !active) return { notify: false, suggestedTarget: null };
  const activeSnap = polled.find((p) => p.name === active)?.snapshot;
  const activeMax = activeSnap ? maxUtilization(activeSnap) : null;
  if (activeMax === null || activeMax < autoSwitch.threshold) return { notify: false, suggestedTarget: null };
  const target = pickSwitchTarget(active, polled, autoSwitch.threshold, isEligible);
  const suggestedTarget = target && target !== active ? target : null;
  return { notify: suggestedTarget !== null, suggestedTarget };
}

/**
 * The "a banked Codex reset is available" notice (D3). Pure: returns the notice
 * when the active profile is at/over the threshold, holds a reset credit, and
 * this reset cycle was not announced yet — else null. Redeeming stays an
 * explicit user action (`agent-nexus reset`, the GUI's confirmed button).
 */
export function codexResetNotice(
  active: string,
  snap: UsageSnapshot,
  threshold: number,
  lastNotifiedCycle: string | undefined,
): { cycle: string; title: string; message: string } | null {
  if ((snap.resetCredits ?? 0) <= 0) return null;
  const stuck = snap.windows.find((w) => typeof w.utilization === "number" && w.utilization >= threshold);
  if (!stuck) return null;
  const cycle = stuck.resetsAt ?? "";
  if (lastNotifiedCycle === cycle) return null;
  return {
    cycle,
    title: "Codex reset available",
    message:
      `codex/${active} hit ≥${threshold}% and has ${snap.resetCredits} banked reset(s). ` +
      `Nothing was redeemed — to use one: agent-nexus reset ${active} --provider codex`,
  };
}

// ---------- context monitoring (own-session; Phase 3) ----------

let _claudeVer: string | null | undefined;
function claudeVer(): string | null {
  if (_claudeVer !== undefined) return _claudeVer;
  try {
    _claudeVer = execFileSync("claude", ["--version"], { encoding: "utf8" }).trim() || null;
  } catch {
    _claudeVer = null;
  }
  return _claudeVer;
}

/** Session ids for `provider/name` that saw a real compaction (or a fresh
 *  clear) since `sinceISO`, from the hook event ring — the ground-truth re-arm
 *  signal (Phase 2.5). Empty when hooks are not installed. */
function compactedSince(provider: ProviderId, name: string, sinceISO: string | null): Set<string> {
  const out = new Set<string>();
  const since = sinceISO ? Date.parse(sinceISO) : 0;
  for (const e of readEvents(eventFile(ROOT, provider, name))) {
    if (!e.sessionId) continue;
    const isCompact = e.event === "PreCompact" || e.event === "PostCompact" || (e.event === "SessionStart" && (e.source === "compact" || e.source === "clear"));
    if (isCompact && (!since || Date.parse(e.at) >= since)) out.add(e.sessionId);
  }
  return out;
}

/**
 * Tail the active profile's LIVE sessions, snapshot their own context into the
 * daemon state, detect per-session threshold crossings (edge-triggered, re-armed
 * on real compaction events), and record ONE coalesced event in the shared
 * notification log per cycle when alerts are enabled. Local file reads only —
 * no API calls. Own-session only: nothing here compares profiles. Best-effort;
 * never throws.
 */
export function monitorContext(provider: ProviderId, name: string, state: DaemonState, log: (l: string) => void): void {
  try {
    if (provider !== "claude" && provider !== "codex") return;
    const cfg = configDir(provider, name);
    const rows: SessionRow[] = provider === "codex" ? listCodexSessions(cfg, 30) : listSessions(cfg, 30);
    if (provider === "claude") markLive(cfg, rows);
    const live = rows.filter((r) => r.live && r.file);
    const key = `${provider}/${name}`;
    const now = new Date().toISOString();

    const samples: ContextSample[] = [];
    const snapshots: SessionContextSnapshot[] = [];
    for (const r of live) {
      const c = readContext(provider, r.file!, { claudeVersion: claudeVer() });
      if (!c) continue;
      const where = (r.cwd ?? r.projectDir).split("/").filter(Boolean).slice(-1)[0] || r.projectDir;
      samples.push({ sessionId: r.sessionId, pct: c.pct, where });
      snapshots.push({ sessionId: r.sessionId, pct: c.pct, contextTokens: c.contextTokens, windowTokens: c.windowTokens, where, confidence: c.confidence, at: now });
    }

    state.sessionContext = state.sessionContext ?? {};
    state.sessionContext[key] = snapshots;

    const cfgT = readTelemetryConfig(ROOT);
    const prev: ContextThresholdState = (state.contextThresholds ?? {})[key] ?? {};
    const compacted = compactedSince(provider, name, state.lastPoll);
    const { crossings, state: next } = detectContextCrossings(samples, prev, cfgT.contextThresholds, compacted);
    state.contextThresholds = state.contextThresholds ?? {};
    state.contextThresholds[key] = next;

    for (const c of crossings) log(`context: ${provider}/${name} ${c.where} crossed ${c.threshold}% (now ${c.pct}%)`);
    // Feed the ONE coalesced crossing into the shared notification log (the app's
    // single notifier: the GUI bell/flyout reads it and fires a best-effort
    // desktop notification). Off by default via the alerts config.
    const note = coalesce(crossings);
    if (note && cfgT.notify) {
      appendNotification({ kind: "warning", title: note.title, message: note.body });
    }
  } catch (err: any) {
    log(`context monitor error: ${String(err?.message ?? err)}`);
  }
}

// ---------- armed switches (D3) ----------

/** How often the daemon reads the registry while a switch is armed. Local file
 *  reads only; a tick with no arm file returns at once. */
export const ARM_WATCH_MS = 2_000;

/** Type the continuation into a session Agent Nexus hosts, through the input
 *  lease: true, or why it could not (it is then left for the user to type). */
export function continueHosted(key: string, deps: { host?: TmuxHost; leases?: InputLeases; runtimeOf?: RuntimeOf } = {}): true | string {
  if (!deps.host && !TmuxHost.available()) return "no hosted sessions here";
  try {
    // continueInto: the daemon never answers a prompt the session waits at (G2).
    continueInto(deps.host ?? new TmuxHost(ROOT), deps.leases ?? new InputLeases(ROOT), key, { id: `daemon-${process.pid}`, pid: process.pid, kind: "daemon" }, CONTINUE_TEXT, deps.runtimeOf ? { runtimeOf: deps.runtimeOf } : {});
    return true;
  } catch (err) {
    return (err as Error).message;
  }
}

/**
 * An account is free again: the Claude sessions its limit stopped go on — the
 * ones the brake paused and the ones Claude ended on `rate_limit` — unless they
 * are gone or already working again. Hosted ones are typed into; for the rest
 * the app gets a request (it sends it into a chat it holds). Counts by action.
 */
export function resumeAfterReset(name: string, now: number = Date.now()): Record<ResumeAction, number> {
  const cfg = configDir("claude", name);
  const ids = resumeCandidates(readGuard(cfg), readEvents(eventFile(ROOT, "claude", name)), now - RESUME_LOOKBACK_MS);
  const counts: Record<ResumeAction, number> = { gone: 0, working: 0, typed: 0, queued: 0 };
  if (ids.length === 0) return counts;
  const live = new Set(liveSessionsHere(cfg).map((s) => s.sessionId));
  const working = new Set(activeSessionsHere(cfg, now).map((s) => s.sessionId));
  const host = TmuxHost.available() ? new TmuxHost(ROOT) : null;
  for (const id of ids) {
    const key = `claude/${name}/${id}`;
    const action = resumeOne(key, { live: live.has(id), working: working.has(id) }, {
      type: (k, text) => {
        if (!host) throw new Error("no hosted sessions here");
        continueInto(host, new InputLeases(ROOT), k, { id: `daemon-${process.pid}`, pid: process.pid, kind: "daemon" }, text);
      },
      queue: (k, text) => void queueResume(k, text, now),
    });
    counts[action]++;
  }
  return counts;
}

/** How far back a `rate_limit` stop counts for the window that just reset: a 5-hour window and its slack. */
export const RESUME_LOOKBACK_MS = 6 * 3_600_000;

/** The "free again" notice, with what happened to the sessions the limit stopped. Pure. */
export function freeAgainMessage(key: string, c: Record<ResumeAction, number> | null): string {
  const base = `${key} is free again — its limit has reset.`;
  if (!c || c.typed + c.queued === 0) return base;
  const parts: string[] = [];
  if (c.typed) parts.push(`${c.typed} session${c.typed === 1 ? "" : "s"} Agent Nexus hosts carried on`);
  if (c.queued) parts.push(c.queued === 1 ? "1 session carries on in the app's chat, or waits for one message in your own terminal" : `${c.queued} sessions carry on in the app's chat, or wait for one message in your own terminal`);
  return `${base} ${parts.join("; ")}.`;
}

/** The live sessions as the executor sees them, the way the app does: a Claude
 *  account is busy while its host registry lists a running session. */
export function liveMoveContext(): MoveContext {
  const host = TmuxHost.available() ? new TmuxHost(ROOT) : null;
  return {
    busy: (account) => {
      const [provider, name] = account.split("/");
      if (provider !== "claude" || !name) return false;
      try {
        return liveSessions(configDir("claude", name)).length > 0;
      } catch {
        return false;
      }
    },
    hosted: (key) => {
      try {
        return !!host?.windowOf(key);
      } catch {
        return false;
      }
    },
    window: (key) => {
      try {
        return host?.windowOf(key) ? key : windowOfSession(key);
      } catch {
        return null;
      }
    },
  };
}

/** The live wiring for {@link watchArmsOnce}: the host registry per claude
 *  profile, the ordinary `rebind` with every guard, and the shared notifier. */
export function armWatchDeps(log: (l: string) => void): ArmWatchDeps {
  return {
    file: armsFile(ROOT),
    liveSessions: (profile) => liveSessions(configDir("claude", profile)),
    rebind: (o) => rebind(o),
    notify: (e) => notify(e),
    activity: (target, action, reason, ok) => {
      appendActivity({ kind: "rebind", target, action, reason, ok });
    },
    continueSession: continueHosted,
    log,
  };
}

/** Watch armed switches on a short timer, one tick at a time. Returns a stop function. */
export function startArmWatcher(deps: ArmWatchDeps, everyMs = ARM_WATCH_MS): () => void {
  let busy = false;
  const timer = setInterval(() => {
    if (busy || !fs.existsSync(deps.file)) return;
    busy = true;
    watchArmsOnce(deps)
      .catch((err: any) => deps.log(`arm watch error: ${String(err?.message ?? err)}`))
      .finally(() => {
        busy = false;
      });
  }, everyMs);
  timer.unref?.();
  return () => clearInterval(timer);
}

export interface RequestRunDeps {
  store: RequestStore;
  run: Runner;
  ctx: MoveContext;
  carryOn: Continuer;
  /** A session's folder, for approvals given under `mcp serve --scope` (src/link/session-folder.ts). */
  folderOf?: (session: string) => string | null;
  notify: (n: { kind: "success" | "error"; title: string; message: string; key: string }) => void;
  log: (l: string) => void;
}

/** One executor pass: carry out every approved request and tell the user. */
export function runRequestsOnce(d: RequestRunDeps): SwitchRequest[] {
  const finished = executeApproved(d.store, d.run, d.ctx, d.carryOn, d.folderOf);
  for (const r of finished) {
    const ok = r.state === "done";
    d.log(`switch request ${r.id}: ${r.state} — ${r.outcome?.detail ?? ""}`);
    d.notify({ kind: ok ? "success" : "error", title: ok ? "Moved" : "Move failed", message: `${r.account} → ${r.decision?.target}: ${r.outcome?.detail ?? ""}`, key: `switch:${r.id}` });
  }
  return finished;
}

/** How often the engine brings every profile up to date with its source
 *  (src/follow.ts). Plugins are only replayed when a source's changed, and a
 *  Desktop update that waited for its app to close is delivered here. */
export const FOLLOW_SYNC_MS = 10 * 60_000;

/** Run `agent-nexus sync --quiet` as a child, one at a time: a plugin install
 *  can take minutes and must not hold up the engine's own loop. */
export function startFollowSync(log: (l: string) => void, everyMs = FOLLOW_SYNC_MS, firstMs = 60_000): () => void {
  let child: ChildProcess | null = null;
  const tick = () => {
    if (child) return;
    child = spawn(process.execPath, [process.argv[1], "sync", "--quiet"], { stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    child.stdout?.on("data", (d) => (out += d));
    child.stderr?.on("data", (d) => (out += d));
    child.on("close", (code) => {
      child = null;
      if (out.trim()) log(`follow sync: ${out.trim()}`);
      if (code !== 0 && code !== null) log(`follow sync exited ${code}`);
    });
    child.on("error", (err) => {
      child = null;
      log(`follow sync error: ${err.message}`);
    });
  };
  const first = setTimeout(tick, firstMs);
  const timer = setInterval(tick, everyMs);
  first.unref?.();
  timer.unref?.();
  return () => {
    clearTimeout(first);
    clearInterval(timer);
  };
}

/** How often the daemon looks for switch requests the user approved. A tick
 *  with no request directory returns at once. */
export const REQUEST_WATCH_MS = 2_000;

/** Carry out approved switch requests (road-to-the-agent-config-link). Only
 *  requests the user approved — in the app, the CLI or agent-config — are run. */
export function startRequestExecutor(log: (l: string) => void, everyMs = REQUEST_WATCH_MS): () => void {
  let busy = false;
  let ticks = 0;
  // Loaded on demand: the folder lookup reaches command modules a light CLI path must not load.
  let folderOf: ((session: string) => string | null) | null = null;
  void import("./link/session-folder.js").then(
    (m) => void (folderOf = m.switchSessionFolder),
    (err: any) => log(`switch request error: ${String(err?.message ?? err)}`),
  );
  const timer = setInterval(() => {
    // No approval runs before the lookup is there: a --scope approval would otherwise fail its re-check.
    if (busy || !folderOf || !fs.existsSync(REQUESTS_DIR)) return;
    busy = true;
    try {
      const store = requestStore();
      runRequestsOnce({ store, run: selfRunner, ctx: liveMoveContext(), carryOn: continueHosted, folderOf, notify, log });
      if (++ticks % 1800 === 0) store.prune();
    } catch (err: any) {
      log(`switch request error: ${String(err?.message ?? err)}`);
    } finally {
      busy = false;
    }
  }, everyMs);
  timer.unref?.();
  return () => clearInterval(timer);
}

// ---------- machine capacity (road-to-a-spawn-the-machine-can-carry 3.1, 3.5) ----------

/** How often the service samples the machine, writes the verdict file and resumes one held start. */
export const CAPACITY_TICK_MS = 2_000;

export interface CapacityTickDeps {
  /** Samples once and writes the verdict file: only the service that owns daemon.pid calls this (3.1). */
  record: () => Promise<void>;
  /** Starts at most one held swarm member (3.5). */
  resume: () => Promise<unknown>;
  log: (l: string) => void;
}

/** One capacity tick: the verdict file first, so the resume reads this tick's verdict. Never throws. */
export async function capacityTickOnce(d: CapacityTickDeps): Promise<void> {
  try {
    await d.record();
  } catch (err: any) {
    d.log(`capacity sample error: ${String(err?.message ?? err)}`);
  }
  try {
    await d.resume();
  } catch (err: any) {
    d.log(`held start error: ${String(err?.message ?? err)}`);
  }
}

/** The real tick: the capacity module and the swarm command, loaded on first use. */
function capacityTickDeps(log: (l: string) => void): CapacityTickDeps {
  let cap: import("./swarm-capacity.js").ServiceCapacity | null = null;
  const capacity = async () => (cap ??= (await import("./swarm-capacity.js")).defaultCapacity());
  let launcher: import("./commands/swarm.js").Launcher | null = null;
  return {
    record: async () => (await capacity()).record(),
    resume: async () => {
      // The verdict is asked here (this process's reservations and debounce); the start itself runs in a child,
      // so a start or a transcript read that hangs never stops this loop (review finding 10).
      const [{ childLauncher, resumeWaiting, runSelf }, c] = await Promise.all([import("./commands/swarm.js"), capacity()]);
      launcher ??= childLauncher({ log });
      await resumeWaiting({ self: runSelf, capacity: c, launcher });
    },
    log,
  };
}

/** Run the capacity tick on its own interval, one tick at a time. Returns a stop function. */
export function startCapacityTick(deps: CapacityTickDeps, everyMs = CAPACITY_TICK_MS): () => void {
  let busy = false;
  const timer = setInterval(() => {
    if (busy) return;
    busy = true;
    void capacityTickOnce(deps).finally(() => (busy = false));
  }, everyMs);
  timer.unref?.();
  return () => clearInterval(timer);
}

// ---------- the loop ----------

interface RunOptions {
  intervalMs?: number;
  log?: (line: string) => void;
  /** Test seam: stop after N cycles (default: run forever). */
  maxCycles?: number;
  /** Test seam: false = do not start the v3 engine (store + protocol socket). */
  engine?: boolean;
  /** Test seam: false = no PR refresh. */
  prs?: boolean;
  /** While the lock is held by a daemon that will step down for this one (an
   *  Agent Switch beside Nexus does within 15 s), wait for it instead of exiting. */
  awaitLock?: { heldByStepper: () => boolean; everyMs?: number; maxMs?: number };
  /** The registered service's own CLI file. `npm uninstall -g` runs no script of
   *  ours, so once that file stays gone the daemon removes its registration (`retire`)
   *  and exits, freeing the lock for Agent Switch. */
  orphan?: { script: string; retire: () => void; everyMs?: number; graceMs?: number; exists?: (p: string) => boolean };
}

/** An `npm install -g` upgrade replaces the CLI file within seconds; an uninstall leaves it gone. */
export const ORPHAN_GRACE_MS = 60_000;

/** When the daemon's own CLI file was first seen gone, or null while it is there. */
export function orphanSince(script: string, since: number | null, now: number, exists: (p: string) => boolean): number | null {
  return exists(script) ? null : (since ?? now);
}

export function orphanDue(since: number | null, now: number, graceMs = ORPHAN_GRACE_MS): boolean {
  return since !== null && now - since >= graceMs;
}

/** One poll cycle: refresh the state cache for the selected profiles. Returns
 *  the number of failures this cycle (for backoff). */
/** One profile's own usage snapshot: Claude from a fresh statusline sample
 *  merged onto `last` (no request) or via its OAuth endpoint, Codex via the live
 *  `wham/usage` read. null when unreadable (counts as a poll failure). The
 *  merge keeps every window `last` had, so the switch and threshold logic never
 *  sees fewer windows than a poll would give it. */
export async function snapshotFor(provider: ProviderId, name: string, log: (l: string) => void, last?: UsageSnapshot, mayPoll = true): Promise<{ snapshot: UsageSnapshot | null; pollFailed?: boolean }> {
  if (provider === "codex") return { snapshot: await readCodexUsage(configDir("codex", name)) };
  const r = await resolveClaudeUsage({
    statusline: servedStatuslineSnapshot(profileDir("claude", name)),
    base: last ?? null,
    now: Date.now(),
    fresh: (s) => statuslineFresh(s),
    pollOnlyMaxAgeMs: POOL_POLL_INTERVAL_MS,
    mayPoll,
    poll: () => queryThenPoll(profileDir("claude", name), configDir("claude", name), true, async () => {
      // An expired access token is the daemon's most common "usage stopped
      // moving" cause — a profile nobody is running never refreshes itself. Let
      // Claude Code refresh it first (cooldown-guarded, no-op while the token is
      // still good) — only while "Keep accounts signed in" allows it.
      const token = usageToken(configDir("claude", name), defaultFreshenDeps(readBinaryPath("claude")), claudeLoginRefreshAllowed(name), (outcome, reason) => {
        refreshOutcomes.set(`claude/${name}`, outcome);
        if (outcome === "unavailable") log(`freshen: claude/${name} — could not start \`claude doctor\` (${reason}; if Claude Code is installed elsewhere, link it in the app)`);
        else if (outcome === "still-expired") log(`freshen: claude/${name} — Claude Code could not refresh the login (sign in again)`);
        else if (outcome === "identity-changed") log(`freshen: claude/${name} — after the refresh the login is not the pinned account (${reason}); see \`agent-nexus accounts check\``);
      });
      if (!token) return null;
      const raw = await fetchUsage(token);
      return raw ? parseUsage(raw) : null;
    }),
  });
  return { snapshot: r.snapshot, pollFailed: r.pollFailed };
}

/** The stored login behind a profile, fingerprinted: Claude's credential
 *  store, Codex's auth.json. Read after a failure, so a refresh the failed
 *  read already triggered counts as the baseline, not as a change. */
function loginStampFor(provider: ProviderId, name: string): string | null {
  if (provider === "claude") return loginStamp(readProfileCredential(configDir("claude", name)));
  try {
    return loginStamp(fs.readFileSync(path.join(configDir(provider, name), "auth.json"), "utf8"));
  } catch {
    return null;
  }
}

/**
 * Opt-in auto-reset (`auto-reset on`): a Codex account that reached its limit
 * gets one banked credit redeemed, at most once per reset cycle — the cycle is
 * recorded BEFORE the call, so a redeem that errors or "succeeds" without
 * clearing the limit is never retried in the same cycle. Returns the snapshot
 * to keep: the re-read one when the redeem went through.
 */
async function maybeAutoRedeem(name: string, snapshot: UsageSnapshot, state: DaemonState, log: (l: string) => void): Promise<UsageSnapshot> {
  if (!readCodexAutoReset()) return snapshot;
  const key = `codex/${name}`;
  const due = autoRedeemDue(snapshot, state.autoRedeemed?.[key]);
  if (!due) return snapshot;
  state.autoRedeemed = { ...(state.autoRedeemed ?? {}), [key]: due.cycle };
  const dir = configDir("codex", name);
  const r = await redeemResetCredit(dir);
  appendActivity({
    kind: "redeem",
    target: key,
    action: r.ok ? "redeemed one banked reset" : `redeem failed: ${r.reason ?? "unknown"}`,
    reason: "limit reached with auto-reset on",
    ok: r.ok,
  });
  if (!r.ok) {
    log(`auto-reset: ${key} at its limit — redeem failed (${r.reason ?? "unknown"}); not retried this cycle`);
    return snapshot;
  }
  log(`auto-reset: ${key} at its limit — redeemed one banked reset (${(snapshot.resetCredits ?? 1) - 1} left)`);
  notify({ kind: "info", title: "Codex reset redeemed", message: `codex/${name} reached its limit — one banked reset was redeemed automatically.`, key: `codex-auto-reset:${key}` });
  const after = await usageAfterRedeem(() => readCodexUsage(dir), snapshot);
  return after && resetReflected(snapshot, after) ? after : snapshot;
}

/**
 * Take a Codex profile's newest session-file limits into the caches when they
 * are newer than the last capture. Reset credits are not in the session file,
 * so the last known count is carried over. Returns the snapshot it kept.
 */
function applyRolloutUsage(name: string, state: DaemonState): UsageSnapshot | null {
  const key = `codex/${name}`;
  const prev = state.profiles[key];
  const since = Date.parse(prev?.capturedAt ?? "");
  const local = rolloutUsage(configDir("codex", name), isNaN(since) ? 0 : since);
  if (!local) return null;
  const snap: UsageSnapshot = { ...local, resetCredits: prev?.resetCredits ?? null };
  state.profiles[key] = snap;
  recordHistorySample(path.join(profileDir("codex", name), "usage-history.json"), snap);
  writeLatestSnapshot(path.join(profileDir("codex", name), LATEST_FILE), snap);
  return snap;
}

interface CycleResult {
  failures: number;
  attempted: number;
}

/** Ask before the limit: open a switch request for each live session of an
 *  account past the ask mark (road-to-the-agent-config-link) — or, earlier,
 *  when it runs out well before its reset while another account would let
 *  room expire (road-to-limits-that-last-the-whole-run). Never moves. */
function raiseSwitchRequests(provider: ProviderId, name: string, snapshot: UsageSnapshot, state: DaemonState, log: (l: string) => void): void {
  try {
    const now = Date.now();
    // The sessions of this account (a takeover's old terminal runs nothing here).
    const sessions = provider === "claude" ? liveSessionsHere(configDir("claude", name)).map((l) => l.sessionId).filter((x): x is string => !!x) : null;
    const busy = (id: string) => {
      const [p, n] = id.split("/");
      return p === "claude" ? liveSessionsHere(configDir("claude", n)).length > 0 : codexProfilesWithSession([n]).has(n);
    };
    const historyOf = (id: string) => readHistory(path.join(profileDir(id.split("/")[0] as ProviderId, id.split("/")[1]), "usage-history.json"));
    const candidates = () => {
      const report = buildLimits({
        now,
        accounts: listAllProfiles().map((p) => ({ provider: p.provider, name: p.name, disabled: isDisabled(p.provider, p.name) })),
        usage: (p, n) => {
          const s = state.profiles[`${p}/${n}`] ?? null;
          const t = s ? Date.parse(s.capturedAt) : NaN;
          return { snapshot: s, capturedMs: isNaN(t) ? null : t };
        },
        threshold: (p, n) => readProtection(p, n).thresholdPct,
        freshMs: FRESH_USAGE_MS,
      });
      return candidatesFor(`${provider}/${name}`, report, busy);
    };
    const account = `${provider}/${name}`;
    const policy = readProtection(provider, name);
    const created = raiseAsks(requestStore(), {
      account,
      sessions,
      snapshot,
      thresholdPct: policy.thresholdPct,
      limitOn: policy.enabled,
      now,
      candidates,
      paceOn: readPaceSuggest(),
      history: historyOf(account),
      busy,
      projected: (id) => {
        const s = state.profiles[id];
        return s ? projectedAtReset(s, historyOf(id), now) : null;
      },
    });
    for (const r of created) {
      if (r.reason.kind === "pace") {
        const spare = r.candidates[0];
        log(`switch request ${r.id}: ${r.account} runs out in ~${r.reason.etaFull} h (${r.reason.window}); ${spare?.target} would lose ${spare?.spareAtReset}% at its reset`);
        notify({ kind: "info", title: "Accounts at different paces", message: `${r.account} runs out in about ${Math.round(r.reason.etaFull ?? 0)} h, before its ${r.reason.window} reset; ${spare?.target} would let ${spare?.spareAtReset}% expire. Open Agent Nexus to move the session.`, key: `switch-pace:${r.account}` });
        continue;
      }
      log(`switch request ${r.id}: ${r.account} at ${r.reason.fill}% of ${r.reason.window}`);
      notify({ kind: "info", title: "Limit near — move?", message: `${r.account} is at ${r.reason.fill}% of its ${r.reason.window} window. Open Agent Nexus to choose where to continue.`, key: `switch-ask:${r.account}` });
    }
  } catch (err: any) {
    log(`switch request error: ${String(err?.message ?? err)}`);
  }
}

async function pollProvider(
  provider: ProviderId,
  state: DaemonState,
  thresholds: Map<string, ThresholdState>,
  notifiedReset: Map<string, string>,
  backoff: Map<string, ProfileBackoff>,
  baseMs: number,
  log: (l: string) => void,
): Promise<CycleResult> {
  const names = listProfiles(provider).filter((n) => !isDisabled(provider, n));
  const active = activeFor(provider);
  const autoSwitch = readAutoSwitch(provider);
  // Codex writes no session pid file; its running processes are read from the
  // process table once per cycle (CODEX_HOME = the profile).
  const codexLive = provider === "codex" ? codexProfilesWithSession(names) : null;
  // A session of the account (as the app counts it); a program left over after its session moved on runs nothing here.
  const isLive = (n: string) =>
    provider === "claude" ? liveSessionsHere(configDir("claude", n)).length > 0 : (codexLive?.has(n) ?? false);
  // Doing something now — a turn running or a prompt waiting — not merely a live
  // process (owner, 2026-12-01). Codex reports no turn state: a live one counts.
  const isActive = (n: string) => (provider === "claude" ? activeSessionsHere(configDir("claude", n)).length > 0 : isLive(n));
  // Every start without a folder rule is balanced across all enabled accounts
  // (dir-resolve.ts), so each one needs fresh numbers — at the pool cadence.
  const pooled = names;
  const lastCaptured = (n: string) => {
    const t = Date.parse(state.profiles[`${provider}/${n}`]?.capturedAt ?? "");
    return isNaN(t) ? null : t;
  };
  const thresholdOf = (n: string) => readProtection(provider, n).thresholdPct;
  const selected = selectPollTargets(names, active, isLive, autoSwitch.enabled, pooled, lastCaptured);
  // An account that sat at its limit until a reset that has now passed is read
  // at once — "free again" should not wait for the 5-minute pool cadence.
  // Backoff still applies: a failing read is not retried every cycle.
  const afterReset = names.filter((n) => !selected.includes(n) && resetPassed(state.profiles[`${provider}/${n}`], thresholdOf(n), Date.now()));
  const due = dueTargets(provider, [...selected, ...afterReset], backoff, Date.now(), (n) => loginStampFor(provider, n));
  // The backoff holds back the poll only: a fresh local statusline sample is still read.
  const localOnly = provider === "claude" ? [...selected, ...afterReset].filter((n) => !due.includes(n) && statuslineFresh(servedStatuslineSnapshot(profileDir("claude", n)))) : [];
  const targets = [...due, ...localOnly];
  let failures = 0;
  const polled: SwitchCandidate[] = [];

  state.notifiedFetchFail = state.notifiedFetchFail ?? {};
  state.fetchFailingSince = state.fetchFailingSince ?? {};
  for (const name of targets) {
    const key = `${provider}/${name}`;
    const mayPoll = !localOnly.includes(name);
    const read = await snapshotFor(provider, name, log, state.profiles[key], mayPoll);
    let snapshot = read.snapshot;
    // A 429 next to a fresh sample still backs off the poll; the sample is used below.
    if (mayPoll) {
      const nextBackoff = snapshot && !read.pollFailed ? undefined : nextProfileBackoff(backoff.get(key), false, baseMs, Date.now(), loginStampFor(provider, name));
      if (nextBackoff) backoff.set(key, nextBackoff);
      else backoff.delete(key);
    }
    if (!snapshot) {
      failures++;
      // Fail-safe: the last-known snapshot in state.profiles[key] is left intact
      // (never overwritten with null). Only an outage is reported, once.
      const since = state.fetchFailingSince[key] ?? (state.fetchFailingSince[key] = new Date().toISOString());
      const notice = state.notifiedFetchFail[key] ? null : fetchFailureNotice(key, Date.parse(since), Date.now());
      if (notice) {
        state.notifiedFetchFail[key] = true;
        notify({ ...notice, key: `fetch-failed:${key}` }, { os: notice.os });
      }
      continue;
    }
    if (provider === "codex") snapshot = await maybeAutoRedeem(name, snapshot, state, log);
    if (freedAfterReset(state.profiles[key], snapshot, thresholdOf(name), Date.now())) {
      log(`reset: ${key} is free again`);
      // The sessions the limit stopped carry on, unless Claude already resumed them itself.
      const resumed = provider === "claude" ? resumeAfterReset(name) : null;
      if (resumed && resumed.typed + resumed.queued > 0) log(`reset: ${key} resumed — typed ${resumed.typed}, handed to the app ${resumed.queued}, already working ${resumed.working}`);
      notify({ kind: "info", title: "Limit reset", message: freeAgainMessage(key, resumed), key: `free-again:${key}` });
    }
    delete state.fetchFailingSince[key];
    if (state.notifiedFetchFail[key]) {
      delete state.notifiedFetchFail[key];
      log(`recovered: ${provider}/${name} usage fetch succeeded again`);
    }
    state.profiles[key] = snapshot;
    polled.push({ name, snapshot });
    // Session protection (per profile, default on at 98 %): the brake on Claude
    // profiles that carry its hooks (synced for every profile below), else a warning.
    const hostWaits = provider === "claude" ? autoContinueState(configDir(provider, name)) : undefined;
    const brake = provider === "claude" && guardHooksInstalled(readSettings(configDir(provider, name)));
    // Only for an account something is running on: an idle one cannot run out mid-turn,
    // and its cycle stays unmarked so the warning still comes once a session starts.
    const pNotice = activeProtectionNotice(isActive(name), key, snapshot, readProtection(provider, name), state.protectionNotified?.[key], hostWaits, brake);
    if (pNotice) {
      state.protectionNotified = { ...(state.protectionNotified ?? {}), [key]: pNotice.cycle };
      log(`protection: ${pNotice.message}`);
      // "info", not "warning": the GUI mutes warnings by default (fetch-failure
      // noise), and a default-on protection notice must actually be seen.
      notify({ kind: "info", title: pNotice.title, message: pNotice.message, key: `protection:${key}` });
    }
    if (isActive(name)) raiseSwitchRequests(provider, name, snapshot, state, log);
    recordHistorySample(path.join(profileDir(provider, name), "usage-history.json"), snapshot);
    writeLatestSnapshot(path.join(profileDir(provider, name), LATEST_FILE), snapshot);
    if (name === active) {
      const prev = thresholds.get(`${provider}/${name}`) ?? {};
      const { crossings, state: next } = detectCrossings(snapshot, prev);
      thresholds.set(`${provider}/${name}`, next);
      for (const c of crossings) {
        log(`threshold: ${provider}/${name} ${c.window} crossed ${c.threshold}% (now ${c.utilization}%)`);
      }
      const tNotice = thresholdNotice(key, crossings, pNotice !== null);
      if (tNotice) notify(tNotice);
    }
  }

  // Codex writes its limits into the session file after every turn: a free,
  // local readout that is newer than any poll while a session works.
  if (provider === "codex") {
    for (const name of names) {
      const local = applyRolloutUsage(name, state);
      if (local && !polled.some((p) => p.name === name)) polled.push({ name, snapshot: local });
    }
  }

  // The protection brake, for every Claude profile from its latest numbers: a
  // threshold or switch changed in Settings, or a reset that passed, counts now.
  if (provider === "claude") {
    for (const name of names) {
      const snap = state.profiles[`${provider}/${name}`];
      const now = Date.now();
      const change = syncGuard(configDir(provider, name), snap ? tripped(name, snap, readProtection(provider, name), now) : null, now);
      if (change) log(`protection: claude/${name} brake ${change}`);
    }
  }

  // Context monitoring is local file I/O only — it must run for the active
  // profile even when the usage API poll failed (expired token, offline).
  if (active) monitorContext(provider, active, state, log);

  const result = { failures, attempted: targets.length };
  if (!autoSwitch.enabled || !active) return result;

  const activeSnap = polled.find((p) => p.name === active)?.snapshot;
  const activeMax = activeSnap ? maxUtilization(activeSnap) : null;
  if (activeMax === null || activeMax < autoSwitch.threshold) return result; // still has headroom

  // Codex only (banked resets are a Codex feature): a reset credit is scarce and
  // redeeming it is the user's call (D3) — the daemon only says one is there,
  // once per reset cycle, and never calls the redeem endpoint itself.
  if (provider === "codex" && activeSnap) {
    const notice = codexResetNotice(active, activeSnap, autoSwitch.threshold, notifiedReset.get(`codex/${active}`));
    if (notice) {
      notifiedReset.set(`codex/${active}`, notice.cycle);
      log(`threshold: codex/${active} over ≥${autoSwitch.threshold}% with a banked reset available → notifying (no automatic redeem)`);
      notify({ kind: "info", title: notice.title, message: notice.message, key: `codex-reset:codex/${active}` });
    }
  }

  // Tag filter: only accounts carrying the configured label are eligible switch
  // targets ("all" = no filter). Lets the operator pool e.g. only Work accounts.
  const eligible = (name: string) => autoSwitch.tag === "all" || labelFor(provider, name) === autoSwitch.tag;
  // Compliance decision is a pure function (decideThresholdAction): it returns
  // notify + a suggested target and NEVER a switch — see the daemon no-auto-switch
  // regression test. pollProvider only turns that decision into log + notify I/O.
  const action = decideThresholdAction(active, polled, autoSwitch, eligible);
  const target = action.suggestedTarget;
  if (action.notify && target) {
    // Compliance: the daemon NEVER switches automatically. It only names the
    // suggested account with the most headroom; switching stays a user
    // interaction (CLI/GUI). No `setActive` call here.
    log(`threshold: ${provider}/${active} out of headroom (≥${autoSwitch.threshold}%) → suggesting ${provider}/${target} (no automatic switch)`);
    // Name the command that opens the limit dialog (claude only — rebind is
    // claude-scoped). Wording only; the notify/suggest DECISION above is unchanged.
    const how = provider === "claude"
      ? "Run `agent-nexus rebind` to switch (no automatic switch)."
      : "Switch manually (no automatic switch).";
    notify({
      kind: "warning",
      title: "Usage limit near",
      message: `${provider}/${active} hit ≥${autoSwitch.threshold}% — suggested profile: ${provider}/${target}. ${how}`,
      key: `limit-near:${provider}/${active}`,
    });
  }
  return result;
}

/** The last delegated refresh outcome per `provider/name`, for the login ledger. */
const refreshOutcomes = new Map<string, FreshenOutcome>();
const loginLedger = new LoginLedger();

/** Write a ledger line for each profile whose login state changed (4.1). Reads
 *  store metadata only, as `auth-status` does. */
async function recordLoginStates(log: (l: string) => void): Promise<void> {
  try {
    const { authStatusFor } = await import("./commands/shared.js");
    const at = new Date().toISOString();
    const profiles = listAllProfiles();
    const codexLive = codexSessionCounts(profiles.filter((p) => p.provider === "codex").map((p) => p.name));
    const lines: LoginLedgerLine[] = profiles.map(({ provider, name }) => {
      const s = authStatusFor(provider, name);
      return {
        at,
        provider,
        profile: name,
        state: s.state,
        liveSessions: provider === "claude" ? liveSessionsHere(configDir("claude", name)).length : provider === "codex" ? (codexLive.get(name) ?? 0) : 0,
        lease: leaseOf(effectiveAccount(provider, name)),
        refreshEndsAt: s.expiresAt,
        lastRefreshOutcome: refreshOutcomes.get(`${provider}/${name}`) ?? null,
      };
    });
    loginLedger.observe(lines);
  } catch (e) {
    log(`login ledger: pass failed (${(e as Error).message})`);
  }
}

/** Restores the service tried and was refused, per running profile (3.3). */
const refusedLeases: RefusedLeases = new Map();

/** A session runs on the profile's config dir; an unreadable process table
 *  counts as live, so a lease is never ended on a guess. */
function claudeLive(name: string): boolean {
  try {
    return liveSessionsHere(configDir("claude", name)).length > 0;
  } catch {
    return true;
  }
}

/** End the leases that are over: the borrowing session is gone, or `endsAt` passed. */
async function endLeases(log: (l: string) => void): Promise<void> {
  try {
    await endLeasesOnce(
      defaultLeaseDeps(log, claudeLive, (target, action, reason) => appendActivity({ kind: "rebind", target, action, reason, ok: true })),
      refusedLeases,
    );
  } catch (e) {
    log(`lease: pass failed (${(e as Error).message})`);
  }
}

async function pollOnce(
  state: DaemonState,
  thresholds: Map<string, ThresholdState>,
  notifiedReset: Map<string, string>,
  backoff: Map<string, ProfileBackoff>,
  baseMs: number,
  log: (l: string) => void,
): Promise<CycleResult> {
  const total: CycleResult = { failures: 0, attempted: 0 };
  // Before the usage reads, so a Codex login refreshed here is read with its new token.
  try {
    await keepAliveSweep(log, (p, name, outcome) => refreshOutcomes.set(`${p}/${name}`, outcome));
  } catch (e) {
    log(`keep-signed-in: sweep failed (${(e as Error).message})`);
  }
  await endLeases(log);
  for (const provider of AUTO_PROVIDERS) {
    const r = await pollProvider(provider, state, thresholds, notifiedReset, backoff, baseMs, log);
    total.failures += r.failures;
    total.attempted += r.attempted;
  }
  await recordLoginStates(log);
  state.lastPoll = new Date().toISOString();
  state.lastError = total.failures > 0 ? `${total.failures} profile(s) failed to poll` : null;
  return total;
}

/**
 * Keep the PR cache fresh for the repos the sessions work in: due repos only
 * (60 s with a live session, 5 min otherwise, doubled when the rate limit runs
 * low), one gh call each. A missing or signed-out gh is logged once per state
 * change, never retried per repo.
 */
let lastPrProblem: string | null = null;
async function refreshPrs(log: (l: string) => void): Promise<void> {
  try {
    if (appHidden(visibilityFile(ROOT))) return; // only the app shows PRs; it asks again when shown
    const { refreshForSessions, sessionsWithGit } = await import("./commands/pr.js");
    const r = refreshForSessions(sessionsWithGit(), false);
    const problem = r.problem ? `${r.problem.message} (${r.problem.fix})` : null;
    if (problem !== lastPrProblem) log(problem ? `PRs off: ${problem}` : "PRs: gh available");
    lastPrProblem = problem;
    for (const e of r.errors) log(`PRs: ${e}`);
  } catch (err: any) {
    log(`PRs: ${err?.message ?? err}`);
  }
}

async function libraryRoundLogged(log: (l: string) => void): Promise<void> {
  try {
    const { libraryRound } = await import("./commands/library.js");
    const r = await libraryRound();
    if (r.autoKept || r.released || r.archived || r.copied || r.pruned) log(`library: ${r.autoKept} auto-kept, ${r.released} released, ${r.archived} archived, ${r.copied} copied to the vault, ${r.pruned} pruned by its retention`);
    if (r.trees.offered.length) log(`library: ${r.trees.offered.length} archived ${r.trees.offered.length === 1 ? "session's tree is" : "sessions' trees are"} offered under Needs you › System`);
    for (const t of r.trees.named) log(`library: ${t.key}'s tree ${t.path} stays: ${t.reason}`);
  } catch (err: any) {
    log(`library: ${err?.message ?? err}`);
  }
}

/** The single-instance lock, waiting while its holder is one that steps down.
 *  Still held after `maxMs`: exit with a failure, so a service manager that
 *  restarts only failed services (systemd `Restart=on-failure`) tries again. */
async function acquireOrAwait(wait: RunOptions["awaitLock"], log: (l: string) => void): Promise<boolean> {
  if (acquireSingleInstance(process.pid)) return true;
  if (!wait?.heldByStepper()) return false;
  log("Agent Switch's daemon still runs; waiting for it to step down.");
  const until = Date.now() + (wait.maxMs ?? 60_000);
  while (Date.now() < until) {
    await new Promise((r) => setTimeout(r, wait.everyMs ?? 2_000));
    if (acquireSingleInstance(process.pid)) return true;
  }
  log("Agent Switch's daemon did not step down; exiting so the service manager starts this one again.");
  process.exitCode = 1;
  return false;
}

/**
 * One daemon line on stdout, which the service manager writes into daemon.log
 * (launchd, the detached start) or the journal (systemd). It passes the store
 * guard first: a credential quoted in an error or a child's output is replaced,
 * and while the guard does not work the line is held in quarantine, not printed.
 */
export function daemonLog(l: string): void {
  console.log(guardDaemonLine(`[daemon] ${new Date().toISOString()} ${l}`));
}

/** What daemon.log gets in place of a line while the credential check does not work. */
export const DAEMON_OUTPUT_WITHHELD = "[daemon] output withheld: the credential check is not working";
/** A line longer than this is checked and written without waiting for its end. */
const DAEMON_LINE_CAP = 64 * 1024;

/**
 * One daemon line through the guard. A credential is replaced; while the check
 * does not work the line is withheld whole and held nowhere: daemon output has
 * no replay, so a quarantine copy would only move the credential to another file.
 */
export function guardDaemonLine(line: string, store = "daemon-log"): string {
  const withheld = DAEMON_OUTPUT_WITHHELD + (line.endsWith("\n") ? "\n" : "");
  try {
    refuseSecrets(store, line);
    return line;
  } catch (err) {
    if (!(err instanceof StoreRefused) || err.refusal.reason !== "secret-found") return withheld;
    // The guard just answered, so this redacts rather than holds; null is withheld all the same.
    return cleanForStore(store, line) ?? withheld;
  }
}

/**
 * The daemon process's stdout and stderr are daemon.log as well (launchd's
 * redirect, the detached start's descriptor), so what the product does not
 * print itself takes the same path through the guard: another module's print,
 * and a crash trace, which Node would otherwise write past process.stderr.
 * Called once by the daemon's entry (service.ts serviceRun), never by a test
 * process or a command.
 */
export function guardProcessOutput(store = "daemon-log"): void {
  let inside = false;
  // One line through the guard. A credential is replaced; while the check does
  // not work the line is withheld whole and held nowhere: daemon output has no
  // replay, so a quarantine copy would only move the credential to another file.
  const guarded = (line: string): string => {
    inside = true;
    try {
      return guardDaemonLine(line, store);
    } finally {
      inside = false;
    }
  };
  const flushers: Array<() => void> = [];
  for (const stream of [process.stdout, process.stderr]) {
    const write = stream.write.bind(stream) as (chunk: unknown, ...rest: unknown[]) => boolean;
    // Whole lines are checked, so a credential split across writes is still one value to the guard.
    const decoder = new StringDecoder("utf8");
    let pending = "";
    const take = (text: string, final: boolean): string => {
      pending += text;
      let out = "";
      for (let nl = pending.indexOf("\n"); nl !== -1; nl = pending.indexOf("\n")) {
        out += guarded(pending.slice(0, nl + 1));
        pending = pending.slice(nl + 1);
      }
      if (pending && (final || pending.length >= DAEMON_LINE_CAP)) {
        out += guarded(pending);
        pending = "";
      }
      return out;
    };
    stream.write = ((chunk: unknown, ...rest: unknown[]) => {
      // The guard's own notice about a hit is written to stderr from inside the check.
      if (inside) return write(chunk, ...rest);
      const out = take(typeof chunk === "string" ? chunk : decoder.write(Buffer.from(chunk as Uint8Array)), false);
      const done = rest.find((r) => typeof r === "function") as (() => void) | undefined;
      if (out) return done ? write(out, done) : write(out);
      // Buffered until its line ends (or withheld): the caller's callback still runs.
      if (done) queueMicrotask(done);
      return true;
    }) as typeof stream.write;
    flushers.push(() => {
      const out = take(decoder.end(), true);
      if (out) write(out);
    });
  }
  process.on("exit", () => {
    for (const flush of flushers) flush();
  });
  const crash = (kind: string) => (err: unknown) => {
    const trace = err instanceof Error ? (err.stack ?? String(err)) : String(err);
    try {
      process.stderr.write(`[daemon] ${new Date().toISOString()} ${kind}: ${trace}\n`);
    } catch {
      // stderr closed: the exit below is all that is left
    }
    process.exit(1);
  };
  process.on("uncaughtException", crash("crashed"));
  process.on("unhandledRejection", crash("unhandled rejection"));
}

/** Run the daemon loop. Single-instance; SIGTERM-clean. */
export async function runDaemon(opts: RunOptions = {}): Promise<void> {
  const log = opts.log ?? daemonLog;
  const baseInterval = Math.max(opts.intervalMs ?? MIN_INTERVAL_MS, MIN_INTERVAL_MS);

  // Asked again once the lock is held: a replace can commit between the two.
  const fenced = () => fenceRefusal(ROOT);
  if (fenced()) {
    log(`not the owner of this state folder — exiting. ${fenced()}`);
    return;
  }
  if (!(await acquireOrAwait(opts.awaitLock, log))) {
    log("another daemon is already running — exiting.");
    return;
  }
  if (fenced()) {
    releaseSingleInstance(process.pid);
    log("not the owner of this state folder — exiting.");
    return;
  }
  let running = true;
  // v3 engine: store + protocol socket. Off (with a log line) where SQLite is missing.
  const engine = opts.engine === false ? null : await startEngine(ROOT, log);
  const gitAbort = new AbortController();
  const stop = () => {
    running = false;
    gitAbort.abort();
    releaseSingleInstance(process.pid);
    log("stopped.");
    void (engine?.stop() ?? Promise.resolve()).finally(() => process.exit(0));
  };
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);
  // The folder can change hands while this runs: a replace started by the other
  // product, which may have missed this daemon. It then leaves within seconds.
  setInterval(() => {
    const reason = fenced();
    if (reason) {
      log(`not the owner of this state folder any more — exiting. ${reason}`);
      stop();
    }
  }, FENCE_CHECK_MS).unref();
  if (opts.orphan) {
    const o = opts.orphan;
    let since: number | null = null;
    setInterval(() => {
      since = orphanSince(o.script, since, Date.now(), o.exists ?? fs.existsSync);
      if (!orphanDue(since, Date.now(), o.graceMs)) return;
      log(`its own CLI ${o.script} is gone (uninstalled) — removing its service registration and exiting.`);
      try {
        o.retire();
      } catch (err: any) {
        log(`could not remove the service registration: ${err?.message ?? err}`);
      }
      stop();
    }, o.everyMs ?? 10_000).unref();
  }

  const state: DaemonState = readDaemonState() ?? {
    lastPoll: null,
    pollIntervalMs: baseInterval,
    profiles: {},
    lastError: null,
  };
  // Load persisted usage-window fired state so crossings do NOT re-fire after a
  // daemon restart within the same window cycle (the pre-existing in-memory gap).
  const checkout = process.argv[1] ? checkoutOf(process.argv[1]) : null;
  const built = checkout ? builtAt(checkout) : null;
  state.engineBuild = checkout && built !== null ? { checkout, builtAt: built } : null;
  const thresholds = new Map<string, ThresholdState>(Object.entries(state.usageThresholds ?? {}));
  // `<provider>/<name>` → the window resets_at we last announced a banked reset
  // for, so the "reset available" notice fires once per cycle, not every poll.
  const notifiedReset = new Map<string, string>();
  const backoff = new Map<string, ProfileBackoff>();
  let consecutiveFailures = 0;
  let cycles = 0;

  // The usage numbers watchers last heard of; `limits` is sent only when one changed.
  let limitsSeen = limitsFingerprint(state.profiles);
  log(`started (pid ${process.pid}, base interval ${baseInterval}ms).`);
  const stopArmWatcher = startArmWatcher(armWatchDeps(log));
  const stopRequestExecutor = startRequestExecutor(log);
  const stopFollowSync = startFollowSync(log);
  // The verdict file's only writer is this process, which owns daemon.pid (spawn roadmap 3.1).
  const stopCapacityTick = startCapacityTick(capacityTickDeps(log));
  const stopEnvironmentAutosweep = startEnvironmentAutosweep(defaultAutosweepDeps(log));
  if (opts.prs !== false) {
    // The first round needs facts too: list the sessions once (each folder a
    // miss, no git) and read their folders before the loop starts.
    const { setGitMissPolicy, refreshGitMemo } = await import("./commands/sessions.js");
    setGitMissPolicy("defer");
    try {
      (await import("./commands/pr.js")).sessionsWithGit(20);
      await refreshGitMemo({ onlyMisses: true, signal: gitAbort.signal });
    } catch (err: any) {
      log(`git warm-up: ${err?.message ?? err}`);
    }
  }
  while (running) {
    try {
      const { failures, attempted } = await pollOnce(state, thresholds, notifiedReset, backoff, baseInterval, log);
      consecutiveFailures = nextConsecutiveFailures(consecutiveFailures, failures, attempted);
      const limitsNow = limitsFingerprint(state.profiles);
      if (limitsNow !== limitsSeen) {
        limitsSeen = limitsNow;
        engine?.notify("limits");
      }
      if (opts.prs !== false) {
        // Git runs off the loop that answers the app: the PR block reads facts
        // the refresh fetched, and folders it meets for the first time are read
        // after it, for the next round.
        const { refreshGitMemo } = await import("./commands/sessions.js");
        await refreshGitMemo({ signal: gitAbort.signal });
        await refreshPrs(log);
        await libraryRoundLogged(log);
        await refreshGitMemo({ onlyMisses: true, signal: gitAbort.signal });
      }
    } catch (err: any) {
      consecutiveFailures++;
      state.lastError = String(err?.message ?? err);
      log(`poll error: ${state.lastError}`);
    }
    const wait = nextIntervalMs(baseInterval, consecutiveFailures);
    state.pollIntervalMs = wait;
    state.usageThresholds = Object.fromEntries(thresholds); // persist for restart
    writeDaemonState(state);

    if (opts.maxCycles !== undefined && ++cycles >= opts.maxCycles) break;
    // Jitter ±10% so many machines don't poll in lockstep.
    const jitter = wait * 0.1 * (Math.random() * 2 - 1);
    await new Promise((r) => setTimeout(r, wait + jitter));
  }
  stopArmWatcher();
  await engine?.stop();
  stopRequestExecutor();
  stopFollowSync();
  stopCapacityTick();
  stopEnvironmentAutosweep();
  releaseSingleInstance(process.pid);
}
