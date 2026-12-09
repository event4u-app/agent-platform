/**
 * Lifecycle push channel (roadmap: road-to-agent-switch-session-telemetry,
 * Phase 2.5). Installs ADDITIVE, async (non-blocking) Claude Code hooks into a
 * profile's settings.json so the daemon learns *when* things happen
 * (session start/end, real compaction) — the transcript still says *how much*
 * (src/telemetry.ts). Hooks carry no token fields (verified spikes/t6).
 *
 * Safety (share.ts precedent): settings.json is a SHARED, fork-prone link when
 * `share on` is active. All edits here are:
 *   - marker-keyed (`asw_managed: true` on every entry we add) — we only ever
 *     touch our own entries, never the user's other hooks;
 *   - idempotent — installing twice is a no-op;
 *   - fully reversible — `uninstallHooks` removes exactly our entries.
 *
 * The installed command is `agent-switch __hook-event`, which reads the hook's
 * stdin JSON + its own CLAUDE_CONFIG_DIR env (so it maps back to the right
 * profile even under a shared settings.json) and appends one line to the event
 * ring. Zero deps.
 */

import * as fs from "node:fs";
import * as path from "node:path";

import type { ResumeFacts } from "./telemetry.js";

/** The hook events we install. `source`/matcher values confirmed in spikes/t6
 *  (the stdin field is `source`, not `matcher`). `Stop` fires when Claude ends a
 *  turn (finished / now waiting on you); `Notification` fires when it needs your
 *  attention (a permission prompt, or a long idle) — the two session-awareness
 *  signals the pet surfaces. `StopFailure` fires when a turn ends on an API
 *  error; its stdin carries `error` (`rate_limit`, `authentication_failed`, …),
 *  read from the Claude Code 2.1.314 binary. */
export const HOOK_EVENTS = ["SessionStart", "SessionEnd", "PreCompact", "PostCompact", "Stop", "Notification", "StopFailure"] as const;
export type HookEvent = (typeof HOOK_EVENTS)[number];

/** Marker stamped on every entry we add, so uninstall touches only our own. */
export const HOOK_MARKER = "asw_managed";

export const EVENT_RING_CAP = 500;

export interface HookEntry {
  hooks: { type: "command"; command: string; [HOOK_MARKER]?: true }[];
  [HOOK_MARKER]?: true;
}

/** The command Claude runs for each hook — reads stdin + CLAUDE_CONFIG_DIR. */
export function hookCommand(bin = "agent-switch"): string {
  return `${bin} __hook-event`;
}

/** Build the marker-keyed entry for one event. `async: true` = non-blocking. */
export function buildHookEntry(bin = "agent-switch"): HookEntry {
  return {
    [HOOK_MARKER]: true,
    hooks: [{ type: "command", command: hookCommand(bin), [HOOK_MARKER]: true }],
  } as HookEntry & { async?: boolean };
}

type Settings = Record<string, any>;

export function readSettings(configDir: string): Settings {
  try {
    return JSON.parse(fs.readFileSync(path.join(configDir, "settings.json"), "utf8"));
  } catch {
    return {};
  }
}

function writeSettings(configDir: string, settings: Settings): void {
  fs.mkdirSync(configDir, { recursive: true });
  fs.writeFileSync(path.join(configDir, "settings.json"), JSON.stringify(settings, null, 2) + "\n", { mode: 0o600 });
}

function isOurs(entry: any): boolean {
  return !!entry && typeof entry === "object" && entry[HOOK_MARKER] === true;
}

/** Are our hooks present for every event? (idempotency check). Pure. */
export function hooksInstalled(settings: Settings): boolean {
  const hooks = settings.hooks;
  if (!hooks || typeof hooks !== "object") return false;
  return HOOK_EVENTS.every((ev) => Array.isArray(hooks[ev]) && hooks[ev].some(isOurs));
}

/** Return a NEW settings object with our hook entries added (idempotent) —
 *  pure, so it is unit-testable without touching disk. Preserves every entry
 *  the user already has; adds ours only where missing. */
export function withHooksInstalled(settings: Settings, bin = "agent-switch"): Settings {
  const next: Settings = { ...settings, hooks: { ...(settings.hooks ?? {}) } };
  for (const ev of HOOK_EVENTS) {
    const existing: any[] = Array.isArray(next.hooks[ev]) ? [...next.hooks[ev]] : [];
    if (!existing.some(isOurs)) existing.push({ ...buildHookEntry(bin), async: true });
    next.hooks[ev] = existing;
  }
  return next;
}

/** Return a NEW settings object with ONLY our entries removed. Pure. Empty
 *  event arrays are dropped; an empty `hooks` object is dropped entirely. */
export function withHooksRemoved(settings: Settings): Settings {
  if (!settings.hooks || typeof settings.hooks !== "object") return settings;
  const hooks: Settings = {};
  for (const [ev, arr] of Object.entries(settings.hooks)) {
    if (!Array.isArray(arr)) { hooks[ev] = arr; continue; }
    const kept = arr.filter((e) => !isOurs(e));
    if (kept.length > 0) hooks[ev] = kept;
  }
  const next: Settings = { ...settings };
  if (Object.keys(hooks).length > 0) next.hooks = hooks;
  else delete next.hooks;
  return next;
}

export function installHooks(configDir: string, bin = "agent-switch"): { changed: boolean } {
  const before = readSettings(configDir);
  if (hooksInstalled(before)) return { changed: false };
  writeSettings(configDir, withHooksInstalled(before, bin));
  return { changed: true };
}

export function uninstallHooks(configDir: string): { changed: boolean } {
  const before = readSettings(configDir);
  const after = withHooksRemoved(before);
  const changed = JSON.stringify(before) !== JSON.stringify(after);
  if (changed) writeSettings(configDir, after);
  return { changed };
}

// ---------- event ring ----------

export interface HookEventRecord {
  event: string; // hook_event_name
  source?: string; // SessionStart matcher: startup|resume|clear|compact
  sessionId?: string;
  /** StopFailure: the error type, never the message body. */
  error?: string;
  /** Notification: `notification_type` (`quota_auto_resume_armed`, …). */
  notificationType?: string;
  /** SessionStart `resume`/`fork` (Claude Code v2.1.251+): numbers and a flag, never content. */
  resume?: { secondsSinceLastResponse?: number; contextTokens?: number; cacheLikelyExpired?: boolean };
  at: string; // ISO
}

/** The resume fields of a SessionStart stdin payload, or undefined when the host sent none. */
export function resumeFields(o: any): HookEventRecord["resume"] {
  if (o?.hook_event_name !== "SessionStart" || typeof o.prompt_cache_likely_expired !== "boolean") return undefined;
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
  return {
    secondsSinceLastResponse: num(o.seconds_since_last_response),
    contextTokens: num(o.context_tokens),
    cacheLikelyExpired: o.prompt_cache_likely_expired,
  };
}

/** The newest resume facts recorded for one session, or null. */
export function resumeFactsFor(events: readonly HookEventRecord[], sessionId: string): ResumeFacts | null {
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i];
    if (e.sessionId === sessionId && e.event === "SessionStart" && e.resume) return { at: e.at, ...e.resume };
  }
  return null;
}

/** The host waiting out a usage limit by itself — the session needs nothing
 *  from the user. `_disabled`, `_stale` and `_offer` do ask something of them. */
const HOST_WAIT_TYPES = new Set(["quota_auto_resume_armed", "quota_auto_resume_fired", "quota_auto_resume_cancelled", "quota_auto_resume_setting"]);

const STOP_REASONS: Record<string, string> = {
  rate_limit: "hit its usage limit",
  authentication_failed: "is signed out",
  oauth_org_not_allowed: "is signed out",
  account_on_hold: "stopped: the account is on hold",
  billing_error: "stopped: the account has a billing problem",
};

const HOST_WAIT_TEXT: Record<string, string> = {
  quota_auto_resume_armed: "is waiting for the limit to reset, then continues by itself",
  quota_auto_resume_fired: "resumed after the limit reset",
  quota_auto_resume_stale: "was waiting for a limit reset, but the wait went stale",
  quota_auto_resume_disabled: "hit the limit and auto-continue is off",
  quota_auto_resume_cancelled: "was waiting for a limit reset; the wait was cancelled",
};

/** What one hook event should tell the user, or null for events that are only
 *  recorded. Pure, so every branch is tested without a hook process. */
export function hookNotice(
  rec: HookEventRecord,
  who: { provider: string; profile: string },
): { kind: "info" | "warning"; title: string; message: string } | null {
  const name = `${who.provider}/${who.profile}`;
  if (rec.event === "StopFailure") {
    const reason = (rec.error && STOP_REASONS[rec.error]) ?? `stopped with an error${rec.error ? ` (${rec.error})` : ""}`;
    return { kind: "warning", title: "Claude stopped", message: `${name} ${reason}.` };
  }
  if (rec.event === "Notification") {
    const wait = rec.notificationType ? HOST_WAIT_TEXT[rec.notificationType] : undefined;
    if (wait) return { kind: rec.notificationType === "quota_auto_resume_fired" ? "info" : "warning", title: "Claude at the limit", message: `${name} ${wait}.` };
    return { kind: "warning", title: "Claude is waiting", message: `${name} needs your input.` };
  }
  if (rec.event === "Stop") return { kind: "info", title: "Claude finished", message: `${name} finished its turn.` };
  return null;
}

export function eventFile(root: string, provider: string, profile: string): string {
  return path.join(root, "events", `${provider}-${profile}.jsonl`);
}

function readLines(file: string): HookEventRecord[] {
  let raw: string;
  try {
    raw = fs.readFileSync(file, "utf8");
  } catch {
    return [];
  }
  const out: HookEventRecord[] = [];
  for (const line of raw.split("\n")) {
    if (!line) continue;
    try {
      out.push(JSON.parse(line));
    } catch {
      // a torn line costs itself, not the file
    }
  }
  return out;
}

/** Which file sits at `.1` right now; a rotation replaces it. */
function generationOf(file: string): string {
  try {
    const st = fs.statSync(file);
    return `${st.ino}:${st.size}:${st.mtimeMs}:${st.birthtimeMs}`;
  } catch {
    return "none";
  }
}

/** Reads of the two files before a reader settles for what it has. */
const READ_TRIES = 3;

/**
 * The last EVENT_RING_CAP records, oldest first: the rotated generation, then
 * the live file. A writer can rotate between the two reads — the live file the
 * reader has not read yet becomes `.1` — so `.1` is checked before and after,
 * and the pair is read again when it changed.
 */
export function readEvents(file: string, seams: { betweenReads?: () => void } = {}): HookEventRecord[] {
  let out: HookEventRecord[] = [];
  for (let attempt = 0; attempt < READ_TRIES; attempt++) {
    const before = generationOf(`${file}.1`);
    const rotated = readLines(`${file}.1`);
    seams.betweenReads?.();
    out = [...rotated, ...readLines(file)];
    if (generationOf(`${file}.1`) === before) break;
  }
  return out.slice(-EVENT_RING_CAP);
}

/**
 * Sessions waiting on the user: their last hook event is `Notification` (a
 * permission prompt, or a long wait for input) or `StopFailure` (the turn died
 * on an error — a limit, a lapsed login) and the transcript has not been
 * written since — a reply or an approval writes to it. `Stop` alone is not
 * waiting: it ends every turn. Neither is the host waiting out a limit by itself.
 */
export function waitingSessions(events: readonly HookEventRecord[], mtimeMs: (sessionId: string) => number | null): Map<string, string> {
  const last = new Map<string, HookEventRecord>();
  for (const e of events) if (e.sessionId) last.set(e.sessionId, e);
  // sessionId → when it started waiting.
  const out = new Map<string, string>();
  for (const [id, e] of last) {
    const written = mtimeMs(id);
    // Two seconds of slack: the notification and the transcript line that led to it land together.
    const asks = e.event === "StopFailure" || (e.event === "Notification" && !(e.notificationType && HOST_WAIT_TYPES.has(e.notificationType)));
    if (asks && written !== null && Date.parse(e.at) + 2000 >= written) out.set(id, e.at);
  }
  return out;
}

/** The live file rotates once it reaches this size — about EVENT_RING_CAP records. */
export const ROTATE_BYTES = EVENT_RING_CAP * 256;
/** A rotation lock older than this was left by a crashed writer. */
const STALE_LOCK_MS = 5_000;

/**
 * Append one event as a single O_APPEND write of one short line, so
 * concurrent hook processes never overwrite each other. Size is bounded by
 * rotation, not by rewriting: past `rotateBytes` one writer takes
 * `<file>.rotate.lock`, renames the live file to `<file>.1` (dropping the
 * generation before it) and goes on; a writer that finds the lock held skips
 * the rotation. A file cut off mid-line gets a line break first, so the new
 * record never glues onto the broken one.
 */
export function appendEvent(file: string, rec: HookEventRecord, opts: { rotateBytes?: number } = {}): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const rotateBytes = opts.rotateBytes ?? ROTATE_BYTES;
  let size = 0;
  const fd = fs.openSync(file, "a+", 0o600); // a+: appends only, and the last byte is readable
  try {
    size = fs.fstatSync(fd).size;
    let lead = "";
    if (size > 0) {
      const last = Buffer.alloc(1);
      fs.readSync(fd, last, 0, 1, size - 1);
      if (last[0] !== 0x0a) lead = "\n";
    }
    const line = lead + JSON.stringify(rec) + "\n";
    fs.writeSync(fd, line);
    size += Buffer.byteLength(line);
  } finally {
    fs.closeSync(fd);
  }
  if (size >= rotateBytes) rotate(file, rotateBytes);
}

function takeRotateLock(lock: string): boolean {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      fs.closeSync(fs.openSync(lock, "wx", 0o600));
      return true;
    } catch {
      try {
        if (Date.now() - fs.statSync(lock).mtimeMs < STALE_LOCK_MS) return false;
        fs.unlinkSync(lock);
      } catch {
        // gone in between: try once more
      }
    }
  }
  return false;
}

function rotate(file: string, rotateBytes: number): void {
  const lock = `${file}.rotate.lock`;
  if (!takeRotateLock(lock)) return;
  try {
    // Another writer may have rotated between our append and the lock.
    if (fs.statSync(file).size < rotateBytes) return;
    // Atomic: a writer that opened the old file finishes its line in `.1`.
    fs.renameSync(file, `${file}.1`);
  } catch {
    // rotation is housekeeping; the next append tries again
  } finally {
    try {
      fs.unlinkSync(lock);
    } catch {
      // already gone
    }
  }
}

/** Map a running claude's CLAUDE_CONFIG_DIR back to {provider, profile} using
 *  the agent-switch layout `<ROOT>/<provider>/<name>/config`. Returns null when
 *  the dir is not an agent-switch profile config dir. */
export function profileFromConfigDir(configDir: string, root: string): { provider: string; profile: string } | null {
  const rel = path.relative(root, configDir);
  const parts = rel.split(path.sep);
  // expected: <provider>/<name>/config
  if (parts.length === 3 && parts[2] === "config" && !parts[0].startsWith("..")) {
    return { provider: parts[0], profile: parts[1] };
  }
  return null;
}
