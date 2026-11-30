/**
 * Keep a Claude profile's OAuth access token usable for the read-only usage /
 * profile endpoints — WITHOUT agent-switch ever touching the credential store.
 *
 * The problem: a stored access token lives ~8h, the refresh token ~3 weeks.
 * agent-switch reads the credential and calls the OAuth endpoints with whatever
 * access token is in the store. Once that token expires the endpoints 401 and
 * usage silently freezes on the last cached numbers — for exactly the profiles
 * the operator is NOT actively using, which is the whole point of the readout.
 * Starting Claude Code on the profile "fixes" it, because Claude Code refreshes.
 *
 * The mechanism: let Claude Code do the refresh. `claude doctor` is a LOCAL
 * health check — it runs no completion and consumes no quota — but it goes
 * through Claude Code's auth path, so an expired token is refreshed first,
 * under Claude Code's own lock, into Claude Code's own store. Verified against
 * CC 2.1.x (2026-07-25): with `expiresAt` in the past, `claude doctor` rotates
 * BOTH the access and the refresh token and moves `expiresAt` ~8h out.
 *
 * Why not the refresh grant ourselves: that rotation is precisely the hazard the
 * Phase-4 lock recorded — an out-of-band grant invalidates the refresh token a
 * live session still holds. Delegating honours that lock instead of reopening
 * it: agent-switch stays read-only outside `rebind` (ADR-003), and the one
 * process allowed to rotate the token family is the one that owns it. Full
 * rationale, evidence, and the rejected alternatives: ADR-004.
 */

import { spawnSync } from "node:child_process";
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { accessTokenOf, liveSessionPids, readProfileCredential } from "./api.js";
import { ROOT, configDir, readJson, readKeepSignedIn, sharesDefaultLogin } from "./profiles.js";
import { readPinAt } from "./account-pin.js";
import { resolveBinary } from "./providers.js";

/** Treat a token as spent this close to `expiresAt` — mirrors Claude Code's own
 *  5-minute refresh buffer, so we never race it into a just-expired window. */
export const EXPIRY_BUFFER_MS = 5 * 60 * 1000;

/** Minimum gap between two freshen attempts for one profile. A truly dead login
 *  (refresh token expired / revoked) cannot be healed by retrying, and the GUI
 *  re-reads usage every few seconds — without this floor a dead profile would
 *  spawn `claude doctor` on every cycle. */
export const FRESHEN_COOLDOWN_MS = 10 * 60 * 1000;

/** How long to let Claude Code's health check run before giving up on it. The
 *  observed run is a few seconds; this is a stuck-process guard, and it bounds
 *  how long a daemon poll cycle can stall on one profile. */
const FRESHEN_TIMEOUT_MS = 30_000;

/** `expiresAt` (epoch ms) out of a credential blob; null when absent/unparseable. */
export function tokenExpiresAt(credentials: string | null): number | null {
  if (!credentials) return null;
  try {
    const v = JSON.parse(credentials)?.claudeAiOauth?.expiresAt;
    return typeof v === "number" ? v : null;
  } catch {
    return null;
  }
}

/**
 * Is this credential's access token spent (or about to be)? Pure — the testable
 * core. A credential we cannot read or whose `expiresAt` we cannot parse is NOT
 * reported as expired: we have no evidence it is, and spawning Claude Code on a
 * guess is worse than one failed read.
 */
export function needsFreshen(credentials: string | null, now: number, bufferMs: number = EXPIRY_BUFFER_MS): boolean {
  const exp = tokenExpiresAt(credentials);
  if (exp === null) return false;
  return exp - now <= bufferMs;
}

/** Injectable side-effects so the decision logic is unit-testable without IO. */
export interface FreshenDeps {
  now: () => number;
  readCredential: (configDir: string) => string | null;
  /** Last freshen attempt for this config dir (epoch ms), 0 when never. */
  readLastAttempt: (configDir: string) => number;
  recordAttempt: (configDir: string, at: number) => void;
  /** Run Claude Code's health check against this config dir. A string = could
   *  not run it at all, and why (binary missing, spawn failure) — never a
   *  verdict on the refresh itself, which is judged by re-reading the credential. */
  runHealthCheck: (configDir: string) => true | string;
  cooldownMs: number;
  bufferMs: number;
  /** The e-mail the profile is pinned to (`account.json`), null when unpinned. */
  pinnedEmail?: (configDir: string) => string | null;
  /** The account the store resolves to after the refresh — Claude Code's stamp. */
  storeEmail?: (configDir: string) => string | null;
}

/** The attempt-stamp file for a config dir. Keyed by hash so the path stays
 *  flat and filesystem-safe, and lives in agent-switch's own root — never
 *  inside Claude Code's config dir. */
function attemptStampFile(configDir: string): string {
  const digest = crypto.createHash("sha256").update(configDir.normalize("NFC"), "utf8").digest("hex").slice(0, 12);
  return path.join(ROOT, "freshen", `${digest}`);
}

/** Cooldown state is a FILE, not a module variable: the GUI reads usage by
 *  spawning a fresh `agent-switch status --json` per profile, so an in-process
 *  map would reset on every read and defeat the floor entirely. */
export function readLastAttemptFile(configDir: string): number {
  try {
    const n = Number(fs.readFileSync(attemptStampFile(configDir), "utf8").trim());
    return Number.isFinite(n) ? n : 0;
  } catch {
    return 0;
  }
}

export function recordAttemptFile(configDir: string, at: number): void {
  const file = attemptStampFile(configDir);
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    fs.writeFileSync(file, String(at));
  } catch {
    /* best-effort: a missing stamp only costs an extra attempt */
  }
}

/**
 * The PATH `claude doctor` runs with: the resolved binary's dir and this node's
 * dir ahead of the inherited PATH. An npm-installed `claude` is a
 * `#!/usr/bin/env node` script, and the service's minimal PATH has no node.
 */
export function doctorPath(bin: string, execPath: string, inherited: string | undefined): string {
  const dirs = [path.isAbsolute(bin) ? path.dirname(bin) : null, path.dirname(execPath), ...(inherited ?? "").split(path.delimiter)];
  return [...new Set(dirs.filter((d): d is string => !!d))].join(path.delimiter);
}

/** Env vars that make Claude Code authenticate with something other than the
 *  profile's own store, or talk to another endpoint — a refresh under them
 *  would not be the profile's. */
const REFRESH_ENV_DROPPED = ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "CLAUDE_CODE_OAUTH_TOKEN", "ANTHROPIC_BASE_URL", "CLAUDE_CONFIG_DIR"] as const;

/**
 * The environment `claude doctor` runs with. DISABLE_AUTOUPDATER: a background
 * health check must never reinstall Claude Code — npm updates racing each
 * other can leave no install at all.
 */
export function doctorEnv(bin: string, configDir: string, execPath: string, inherited: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...inherited };
  for (const k of REFRESH_ENV_DROPPED) delete env[k];
  return { ...env, CLAUDE_CONFIG_DIR: configDir, PATH: doctorPath(bin, execPath, inherited.PATH), DISABLE_AUTOUPDATER: "1" };
}

/**
 * `claude doctor` against one profile's config dir. stdout/stderr are dropped —
 * this is a side-effect call, not a readout. Any completed run returns true;
 * whether the token actually got refreshed is decided by re-reading the store.
 */
function runClaudeDoctor(configDir: string, linkedBinary: string | null): true | string {
  const bin = resolveBinary("claude", linkedBinary);
  const res = spawnSync(bin, ["doctor"], {
    env: doctorEnv(bin, configDir, process.execPath, process.env),
    // Claude Code reads settings from the CWD; run it somewhere neutral so a
    // project's config can never influence a background health check.
    cwd: os.tmpdir(),
    stdio: "ignore",
    timeout: FRESHEN_TIMEOUT_MS,
  });
  if (res.error) return `${bin}: ${(res.error as NodeJS.ErrnoException).code ?? res.error.message}`;
  return true;
}

export function defaultFreshenDeps(linkedBinary: string | null = null): FreshenDeps {
  return {
    now: () => Date.now(),
    readCredential: readProfileCredential,
    readLastAttempt: readLastAttemptFile,
    recordAttempt: recordAttemptFile,
    runHealthCheck: (configDir) => runClaudeDoctor(configDir, linkedBinary),
    cooldownMs: FRESHEN_COOLDOWN_MS,
    bufferMs: EXPIRY_BUFFER_MS,
    // account.json sits beside the profile's config dir.
    pinnedEmail: (configDir) => readPinAt(path.dirname(configDir))?.email ?? null,
    storeEmail: (configDir) => {
      const e = readJson(path.join(configDir, ".claude.json"))?.oauthAccount?.emailAddress;
      return typeof e === "string" && e ? e : null;
    },
  };
}

/** Why a freshen attempt did not happen / how it ended — for logs and tests. */
export type FreshenOutcome = "not-needed" | "cooling-down" | "unavailable" | "refreshed" | "still-expired" | "identity-changed";

/** Called with the outcome, plus why the health check could not run when it is "unavailable". */
export type OnFreshenOutcome = (outcome: FreshenOutcome, reason?: string) => void;

function freshen(configDir: string, deps: FreshenDeps): { outcome: FreshenOutcome; reason?: string } {
  const creds = deps.readCredential(configDir);
  if (!needsFreshen(creds, deps.now(), deps.bufferMs)) return { outcome: "not-needed" };
  if (deps.now() - deps.readLastAttempt(configDir) < deps.cooldownMs) return { outcome: "cooling-down" };
  deps.recordAttempt(configDir, deps.now());
  const ran = deps.runHealthCheck(configDir);
  if (ran !== true) return { outcome: "unavailable", reason: ran };
  if (needsFreshen(deps.readCredential(configDir), deps.now(), deps.bufferMs)) return { outcome: "still-expired" };
  const pin = deps.pinnedEmail?.(configDir) ?? null;
  const now = pin ? (deps.storeEmail?.(configDir) ?? null) : null;
  if (pin && now && pin.toLowerCase() !== now.toLowerCase()) return { outcome: "identity-changed", reason: `the store now names ${now}, not ${pin}` };
  return { outcome: "refreshed" };
}

/**
 * Make sure the store behind `configDir` holds a usable access token, letting
 * Claude Code refresh it when it does not. Idempotent, cooldown-guarded, and a
 * no-op when the token is still good.
 */
export function freshenToken(configDir: string, deps: FreshenDeps = defaultFreshenDeps()): FreshenOutcome {
  return freshen(configDir, deps).outcome;
}

/**
 * The access token to call the OAuth endpoints with — freshened first when it
 * has expired. Returns whatever the store holds afterwards (null when there is
 * no readable credential at all); a freshen that could not heal the login just
 * means the caller's read fails as it did before.
 */
export function freshAccessToken(
  configDir: string,
  deps: FreshenDeps = defaultFreshenDeps(),
  onOutcome?: OnFreshenOutcome,
): string | null {
  const { outcome, reason } = freshen(configDir, deps);
  onOutcome?.(outcome, reason);
  const creds = deps.readCredential(configDir);
  return creds ? accessTokenOf(creds) : null;
}

/**
 * May agent-switch have Claude Code refresh this profile's login? Pure — the
 * testable core of "Keep accounts signed in". Never with the setting off; never
 * for a login shared with the default install (whichever side refreshes first
 * signs the other out); never while a session runs on the profile — that
 * session's Claude Code refreshes its own login, and a second refresher only
 * adds a race.
 */
export function loginRefreshAllowed(o: { keepSignedIn: boolean; sharesDefaultLogin: boolean; liveSession: boolean }): boolean {
  return o.keepSignedIn && !o.sharesDefaultLogin && !o.liveSession;
}

/** {@link loginRefreshAllowed} for a Claude profile, read from disk. */
export function claudeLoginRefreshAllowed(name: string): boolean {
  return loginRefreshAllowed({
    keepSignedIn: readKeepSignedIn(),
    sharesDefaultLogin: sharesDefaultLogin("claude", name),
    liveSession: liveSessionPids(configDir("claude", name)).length > 0,
  });
}

/**
 * The token for a usage read. With `mayRefresh` (see
 * {@link claudeLoginRefreshAllowed}) a spent token is refreshed first; without
 * it the stored token is used only while it is still valid.
 */
export function usageToken(
  configDir: string,
  deps: FreshenDeps,
  mayRefresh: boolean,
  onOutcome?: OnFreshenOutcome,
): string | null {
  if (mayRefresh) return freshAccessToken(configDir, deps, onOutcome);
  const creds = deps.readCredential(configDir);
  return creds && !needsFreshen(creds, deps.now(), deps.bufferMs) ? accessTokenOf(creds) : null;
}
