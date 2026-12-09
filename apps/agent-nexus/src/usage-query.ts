/**
 * Usage through Claude Code's own control query (`get_usage`), so the usage
 * read needs no token in this app's hands.
 *
 * The profile's Claude Code is started in stream-json mode with
 * `CLAUDE_CONFIG_DIR` set, one control request is written to its stdin — no
 * prompt — and the `control_response` is read. Spiked on 2.1.316: 6.6 s per
 * query. The binary's own SDK calls this request
 * `usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET`, so every answer
 * this module cannot read — a changed shape, an error, a timeout, a missing
 * binary — is "absent" and the caller falls back to the token poll.
 *
 * Because one query costs seconds and a process, it never runs on a render or a
 * hot path: callers without leave to start it read the cached answer only.
 */

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawn } from "node:child_process";

import { readBinaryPath } from "./profiles.js";
import { provider, resolveBinary } from "./providers.js";
import { doctorEnv } from "./token-freshen.js";
import { parseUsage, type UsageSnapshot } from "./usage.js";

export const USAGE_QUERY_FILE = "usage-query.json";
export const USAGE_QUERY_REQUEST_ID = "agent-switch-usage";
/** A successful answer is served this long before Claude Code is asked again. */
export const USAGE_QUERY_FRESH_MS = 5 * 60_000;
/** After an answer that could not be read, no new start for this long. */
export const USAGE_QUERY_RETRY_MS = 30 * 60_000;
/** Bound on everything the query prints; more is not an answer we know. */
const MAX_OUTPUT_BYTES = 1_000_000;
/** Inherited variables that would make Claude Code answer for another login or endpoint. */
const LOGIN_OVERRIDES = ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "CLAUDE_CODE_OAUTH_TOKEN", "ANTHROPIC_BASE_URL"] as const;
/** A Claude Code that ignores the stop request is killed after this long. */
const KILL_GRACE_MS = 2_000;

export interface UsageQueryDeps {
  /** The Claude Code to start; the stream-json flags are appended. */
  command: () => { file: string; args: string[] };
  timeoutMs: number;
  now: () => number;
}

/** Swappable for tests, which start a stand-in instead of Claude Code. */
export const usageQueryDeps: UsageQueryDeps = {
  command: () => ({ file: resolveBinary(provider("claude").binary, readBinaryPath("claude")), args: [] }),
  timeoutMs: 15_000,
  now: Date.now,
};

export function usageQueryRequest(): string {
  return JSON.stringify({ type: "control_request", request_id: USAGE_QUERY_REQUEST_ID, request: { subtype: "get_usage" } }) + "\n";
}

/** The payload of our own successful control response in stream-json output,
 *  or undefined while none has arrived. */
function answerIn(line: string): unknown {
  let msg: any;
  try {
    msg = JSON.parse(line);
  } catch {
    return undefined;
  }
  const r = msg?.type === "control_response" ? msg.response : null;
  if (!r || r.request_id !== USAGE_QUERY_REQUEST_ID) return undefined;
  return r.subtype === "success" ? (r.response ?? null) : null;
}

function snapshotFrom(payload: any, capturedAt: string): UsageSnapshot | null {
  if (!payload || typeof payload !== "object" || payload.rate_limits_available !== true) return null;
  const rl = payload.rate_limits;
  if (!rl || typeof rl !== "object") return null;
  const snap = parseUsage(rl, capturedAt);
  return snap.windows.length > 0 ? snap : null;
}

/** Stream-json output → a snapshot, or null when it holds no answer we can read. */
export function parseUsageQueryOutput(out: string, capturedAt: string = new Date().toISOString()): UsageSnapshot | null {
  for (const line of out.split(/\r?\n/)) {
    const payload = answerIn(line);
    if (payload !== undefined) return snapshotFrom(payload, capturedAt);
  }
  return null;
}

/** Start Claude Code for one profile and ask it for usage once. Never throws;
 *  every failure is null. The process is stopped as soon as it has answered. */
export function runUsageQuery(configDir: string, deps: UsageQueryDeps = usageQueryDeps): Promise<UsageSnapshot | null> {
  return new Promise((resolve) => {
    let settled = false;
    let child: ReturnType<typeof spawn>;
    const done = (snap: UsageSnapshot | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (child) stop(child);
      resolve(snap);
    };
    const timer = setTimeout(() => done(null), deps.timeoutMs);
    try {
      const { file, args } = deps.command();
      // The profile's own login only: no inherited token, key or endpoint override.
      const env = doctorEnv(file, configDir, process.execPath, process.env);
      for (const k of LOGIN_OVERRIDES) delete env[k];
      delete env.CLAUDECODE; // started from inside a session, Claude Code would refuse to run nested
      child = spawn(file, [...args, "-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose"], {
        env,
        // Claude Code reads settings and hooks from the working folder; a usage
        // read must never pick up the project it was run from.
        cwd: os.tmpdir(),
        stdio: ["pipe", "pipe", "ignore"],
        windowsHide: true,
      });
    } catch {
      done(null);
      return;
    }
    let buf = "";
    let seen = 0;
    child.on("error", () => done(null));
    child.on("close", () => done(parseUsageQueryOutput(buf, new Date(deps.now()).toISOString())));
    child.stdin?.on("error", () => done(null));
    child.stdout?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => {
      seen += chunk.length;
      if (seen > MAX_OUTPUT_BYTES) return done(null);
      buf += chunk;
      let nl: number;
      while ((nl = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, nl);
        buf = buf.slice(nl + 1);
        const payload = answerIn(line);
        if (payload !== undefined) return done(snapshotFrom(payload, new Date(deps.now()).toISOString()));
      }
    });
    child.stdin?.write(usageQueryRequest());
  });
}

/** Ask the process to stop; kill it if it is still there after the grace, and let
 *  go of it so it never holds this process open. */
function stop(child: ReturnType<typeof spawn>): void {
  const gone = () => child.exitCode !== null || child.signalCode !== null;
  try {
    child.stdin?.destroy();
    child.stdout?.destroy();
    if (!gone()) child.kill();
  } catch {
    /* already gone */
  }
  if (gone()) return;
  const t = setTimeout(() => {
    try {
      if (!gone()) child.kill("SIGKILL");
    } catch {
      /* already gone */
    }
  }, KILL_GRACE_MS);
  child.once("exit", () => clearTimeout(t));
  child.unref();
}

interface CachedAnswer {
  v: 1;
  /** When Claude Code was last asked (ISO). */
  at: string;
  snapshot: UsageSnapshot | null;
}

function readCache(file: string): CachedAnswer | null {
  try {
    const c = JSON.parse(fs.readFileSync(file, "utf8"));
    if (c?.v !== 1 || typeof c.at !== "string" || Number.isNaN(Date.parse(c.at))) return null;
    const s = c.snapshot;
    if (s !== null && !(s && Array.isArray(s.windows) && typeof s.capturedAt === "string")) return null;
    return c as CachedAnswer;
  } catch {
    return null;
  }
}

/** Write the answer, unless the profile folder is gone, or this is a failure and
 *  another process has written since `startedMs`. */
function writeCache(file: string, c: CachedAnswer, startedMs: number): void {
  try {
    if (!fs.existsSync(path.dirname(file))) return;
    const other = readCache(file);
    if (!c.snapshot && other && Date.parse(other.at) >= startedMs) return;
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(c), { mode: 0o600 });
    fs.renameSync(tmp, file);
  } catch {
    /* the next read asks again */
  }
}

/** A window whose reset time has passed: the cached numbers say nothing about now. */
function resetPassed(snap: UsageSnapshot, nowMs: number): boolean {
  return snap.windows.some((w) => w.resetsAt !== null && Date.parse(w.resetsAt) <= nowMs);
}

/** One start per profile at a time within this process. */
const inFlight = new Map<string, Promise<UsageSnapshot | null>>();

/**
 * The control query's answer for one profile: a fresh cached answer, else —
 * with `mayStart` and outside the hold-off after a failure — a new query, whose
 * result (answer or failure) is cached in `<profileDir>/usage-query.json`.
 * null = the source is absent.
 */
export async function controlQueryUsage(profileDir: string, configDir: string, mayStart: boolean, deps: UsageQueryDeps = usageQueryDeps): Promise<UsageSnapshot | null> {
  const file = path.join(profileDir, USAGE_QUERY_FILE);
  const cached = readCache(file);
  const age = cached ? deps.now() - Date.parse(cached.at) : Infinity;
  if (cached?.snapshot && age >= 0 && age < USAGE_QUERY_FRESH_MS && !resetPassed(cached.snapshot, deps.now())) return cached.snapshot;
  if (!mayStart) return null;
  if (cached && !cached.snapshot && age >= 0 && age < USAGE_QUERY_RETRY_MS) return null;
  const running = inFlight.get(file);
  if (running) return running;
  const startedMs = deps.now();
  const p = runUsageQuery(configDir, deps).then((snapshot) => {
    writeCache(file, { v: 1, at: new Date(deps.now()).toISOString(), snapshot }, startedMs);
    return snapshot;
  });
  inFlight.set(file, p);
  try {
    return await p;
  } finally {
    inFlight.delete(file);
  }
}

/** The usage behind the statusline: the control query, then the token poll as
 *  the last fallback (kept until the query has held across Claude Code versions). */
export async function queryThenPoll(
  profileDir: string,
  configDir: string,
  mayStart: boolean,
  tokenPoll: () => Promise<UsageSnapshot | null>,
  deps: UsageQueryDeps = usageQueryDeps,
): Promise<UsageSnapshot | null> {
  return (await controlQueryUsage(profileDir, configDir, mayStart, deps)) ?? tokenPoll();
}
