/**
 * Read-only OAuth endpoints for identity verification and usage display.
 *
 * Endpoints and header adopted from claude-swap (oauth.py):
 *   GET https://api.anthropic.com/api/oauth/profile  — account identity
 *   GET https://api.anthropic.com/api/oauth/usage    — 5h/7d windows
 * both with `Authorization: Bearer <accessToken>` and the
 * `anthropic-beta: oauth-2025-04-20` header.
 *
 * This module never refreshes a token. An out-of-band refresh grant rotates the
 * refresh token underneath a running session and would strand Claude Code with
 * a dead one (ADR-004 § Evidence — the rotation is confirmed, not theoretical).
 * A spent access token is instead handed to `token-freshen.ts`, which lets
 * Claude Code refresh its own store; this stays the low-level fetch layer.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { credentialStore } from "./credentials.js";
import { currentVersion } from "./updates.js";

const BETA_HEADER = "oauth-2025-04-20";

/** A Claude profile's live credential via the per-OS store (keychain-then-file
 * on darwin, plaintext file on linux/win32), given its config dir. Claude-only:
 * the OAuth identity/usage endpoints below are Anthropic's. null if unreadable. */
export function readProfileCredential(configDir: string): string | null {
  return credentialStore().read(configDir);
}

export function accessTokenOf(credentials: string): string | null {
  try {
    return JSON.parse(credentials)?.claudeAiOauth?.accessToken ?? null;
  } catch {
    return null;
  }
}

/** The User-Agent every Anthropic request sends: the tool's name and its real version. */
export function userAgent(): string {
  return `agent-switch/${currentVersion()} (+https://github.com/event4u-app/agent-platform)`;
}

function oauthHeaders(token: string): Record<string, string> {
  return {
    Authorization: `Bearer ${token}`,
    "anthropic-beta": BETA_HEADER,
    // Send an honest tool User-Agent. Some clients report the endpoint
    // rate-limits (429) without one; a real UA is good practice regardless.
    "User-Agent": userAgent(),
  };
}

/** How one usage read ended. Only `ok` carries a body; every other outcome is a
 *  reason the caller can name, never a bare null. */
export type UsageRead = (
  | { outcome: "ok"; body: unknown }
  | { outcome: "sign-in-needed" }
  | { outcome: "refused" }
  | { outcome: "throttled"; retryAfterMs: number | null }
  | { outcome: "provider-error"; status: number }
  | { outcome: "offline" }
  | { outcome: "unreadable" }
) & {
  /** When each HTTP request of this read was sent (a retried 429 sends two). */
  sentAt?: number[];
};

export type UsageOutcome = UsageRead["outcome"];

/** A `Retry-After` value in ms: delay-seconds or an HTTP date (a past date is 0). null when absent or unreadable. */
export function parseRetryAfter(value: string | null, now: number = Date.now()): number | null {
  if (value === null) return null;
  const v = value.trim();
  if (/^\d+$/.test(v)) return Number(v) * 1000;
  const at = Date.parse(v);
  if (!/[a-z]/i.test(v) || isNaN(at)) return null;
  return Math.max(0, at - now);
}

/** The longest wait a call sits out itself before retrying once; a longer one is returned to the caller. */
export const IN_CALL_RETRY_MAX_MS = 5_000;

export interface OauthGetOptions {
  /** Test seam for the one in-call wait. */
  sleep?: (ms: number) => Promise<void>;
}

const realSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

async function oauthGet(pathname: string, token: string, opts: OauthGetOptions = {}): Promise<UsageRead> {
  // The usage/profile endpoints rate-limit (429). A call retries at most once,
  // and only when the server asks for IN_CALL_RETRY_MAX_MS or less; any longer
  // wait goes back to the caller, whose attempt record (usage-attempt.ts) holds
  // every reader back until then. Retrying on our own clock only adds load.
  // Every request sent is reported, so the caller counts HTTP requests, not reads.
  const sentAt: number[] = [];
  for (let attempt = 0; ; attempt++) {
    let res: Response;
    try {
      sentAt.push(Date.now());
      res = await fetch(`https://api.anthropic.com${pathname}`, { headers: oauthHeaders(token), signal: AbortSignal.timeout(10_000) });
    } catch {
      return { outcome: "offline", sentAt };
    }
    if (res.status === 429) {
      const retryAfterMs = parseRetryAfter(res.headers.get("retry-after"));
      if (attempt === 0 && retryAfterMs !== null && retryAfterMs <= IN_CALL_RETRY_MAX_MS) {
        await (opts.sleep ?? realSleep)(retryAfterMs);
        continue;
      }
      return { outcome: "throttled", retryAfterMs, sentAt };
    }
    if (res.status === 401) return { outcome: "sign-in-needed", sentAt };
    if (res.status === 403) return { outcome: "refused", sentAt };
    if (!res.ok) return { outcome: "provider-error", status: res.status, sentAt };
    try {
      const body = await res.json();
      return body !== null && typeof body === "object" && !Array.isArray(body) ? { outcome: "ok", body, sentAt } : { outcome: "unreadable", sentAt };
    } catch {
      return { outcome: "unreadable", sentAt };
    }
  }
}

/** The account's profile, or null whatever the reason (rebind and status only need the body). */
export async function fetchProfile(token: string, opts: OauthGetOptions = {}): Promise<any | null> {
  const read = await oauthGet("/api/oauth/profile", token, opts);
  return read.outcome === "ok" ? read.body : null;
}

/** One usage read, typed. Readers go through `readUsageGated` (usage-attempt.ts), which records it. */
export function fetchUsage(token: string, opts: OauthGetOptions = {}): Promise<UsageRead> {
  return oauthGet("/api/oauth/usage", token, opts);
}

export type AuthState = "ok" | "expired" | "no-credential" | "unknown";

/** Classify an HTTP status (null = network/timeout failure) into an auth state.
 *  Pure — the testable core of `checkAuth`. 401/403 = credential present but
 *  rejected (login expired); 2xx = valid; anything else / no response = unknown
 *  (offline, transient, or an API change) — NEVER reported as "expired". */
export function classifyAuthStatus(status: number | null): Exclude<AuthState, "no-credential"> {
  if (status === null) return "unknown";
  if (status === 401 || status === 403) return "expired";
  if (status >= 200 && status < 300) return "ok";
  return "unknown";
}

/** Read-only login check for a Claude profile: is the stored credential still
 *  accepted by Anthropic? Never writes or refreshes a token. "no-credential"
 *  when nothing is stored; otherwise the classified profile-endpoint probe. */
export async function checkAuth(configDir: string): Promise<AuthState> {
  const creds = readProfileCredential(configDir);
  const token = creds ? accessTokenOf(creds) : null;
  if (!token) return "no-credential";
  let status: number | null = null;
  try {
    const res = await fetch("https://api.anthropic.com/api/oauth/profile", {
      headers: oauthHeaders(token),
      signal: AbortSignal.timeout(10_000),
    });
    status = res.status;
  } catch {
    status = null;
  }
  return classifyAuthStatus(status);
}

// Usage parsing/formatting moved to usage.ts (richer per-model + routines +
// thresholds). api.ts stays the low-level fetch layer.

// ---------------------------------------------------------------------------
// Process detection — adopted from claude-swap (process_detection.py): Claude
// Code writes session PID files to <config>/sessions/{pid}.json and IDE
// lockfiles to <config>/ide/{port}.lock. Reading them is the same mechanism
// Claude Code uses internally. Best-effort: absence of files ≠ proof of no
// session on older versions.
// ---------------------------------------------------------------------------

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err: any) {
    return err?.code === "EPERM"; // exists, not ours
  }
}

/** One live Claude Code process, as its own registry file describes it. The
 *  file's content is internal to Claude Code, so every field but `pid` is
 *  optional and an unreadable file degrades to the pid alone. */
export interface LiveSession {
  pid: number;
  sessionId: string | null;
  /** The host's own word for the state (`idle`, `busy`, `shell`, …), verbatim. */
  status: string | null;
  statusUpdatedAt: number | null;
}

function readRegistryFile(file: string): Omit<LiveSession, "pid"> {
  const none = { sessionId: null, status: null, statusUpdatedAt: null };
  try {
    const o = JSON.parse(fs.readFileSync(file, "utf8"));
    if (!o || typeof o !== "object") return none;
    return {
      sessionId: typeof o.sessionId === "string" && o.sessionId ? o.sessionId : null,
      status: typeof o.status === "string" && o.status ? o.status : null,
      statusUpdatedAt: typeof o.statusUpdatedAt === "number" ? o.statusUpdatedAt : null,
    };
  } catch {
    return none;
  }
}

/** Live Claude Code sessions on a profile's config dir: `sessions/<pid>.json`
 *  whose pid is alive, with what the file says about the session. */
export function liveSessions(configDir: string): LiveSession[] {
  const sessionsDir = path.join(configDir, "sessions");
  let entries: string[];
  try {
    entries = fs.readdirSync(sessionsDir);
  } catch {
    return [];
  }
  const out: LiveSession[] = [];
  for (const entry of entries) {
    const m = /^(\d+)\.json$/.exec(entry);
    if (!m) continue;
    const pid = Number(m[1]);
    if (pidAlive(pid)) out.push({ pid, ...readRegistryFile(path.join(sessionsDir, entry)) });
  }
  return out;
}

/** PIDs of live Claude Code sessions running on a profile's config dir. */
export function liveSessionPids(configDir: string): number[] {
  return liveSessions(configDir).map((s) => s.pid);
}
