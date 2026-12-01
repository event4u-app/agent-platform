/**
 * Sign-in requests: `login` run outside the app asks the app to sign the
 * account in, in the app's own sign-in window. One JSON file per request in
 * `<root>/sign-in-requests/`; the app takes an open one (`sign-in-request
 * take`), runs its sign-in dialog and writes the outcome (`… finish`), which
 * the waiting `login` reads and reports.
 *
 * States: open → taken → done, or open → expired / cancelled. A request names
 * a provider and a profile only — never a token or an e-mail.
 */

import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { ROOT } from "./profiles.js";
import { type ProviderId, isProviderId } from "./providers.js";

/** An open request older than this is not taken: an app started much later must not sign in by surprise. */
export const PICKUP_WINDOW_MS = 2 * 60_000;

export type SignInOutcome = "verified" | "wrong-account" | "unfinished" | "cancelled" | "error";
const OUTCOMES: readonly SignInOutcome[] = ["verified", "wrong-account", "unfinished", "cancelled", "error"];

export interface SignInRequest {
  id: string;
  provider: ProviderId;
  name: string;
  state: "open" | "taken" | "done" | "expired" | "cancelled";
  createdAt: string;
  takenAt?: string;
  finishedAt?: string;
  outcome?: SignInOutcome;
}

const ID_RE = /^[0-9a-f]{16}$/;
const NAME_RE = /^[A-Za-z0-9._][A-Za-z0-9._-]{0,127}$/;

export function requestsDir(): string {
  return path.join(ROOT, "sign-in-requests");
}

function fileOf(id: string): string | null {
  return ID_RE.test(id) ? path.join(requestsDir(), `${id}.json`) : null;
}

function parse(raw: unknown): SignInRequest | null {
  const r = (raw ?? {}) as Record<string, unknown>;
  if (typeof r.id !== "string" || !ID_RE.test(r.id)) return null;
  if (typeof r.provider !== "string" || !isProviderId(r.provider)) return null;
  if (typeof r.name !== "string" || !NAME_RE.test(r.name)) return null;
  if (!["open", "taken", "done", "expired", "cancelled"].includes(r.state as string)) return null;
  if (typeof r.createdAt !== "string" || Number.isNaN(Date.parse(r.createdAt))) return null;
  const out: SignInRequest = { id: r.id, provider: r.provider, name: r.name, state: r.state as SignInRequest["state"], createdAt: r.createdAt };
  if (typeof r.takenAt === "string") out.takenAt = r.takenAt;
  if (typeof r.finishedAt === "string") out.finishedAt = r.finishedAt;
  if (OUTCOMES.includes(r.outcome as SignInOutcome)) out.outcome = r.outcome as SignInOutcome;
  return out;
}

function write(req: SignInRequest): void {
  fs.mkdirSync(requestsDir(), { recursive: true, mode: 0o700 });
  const file = fileOf(req.id)!;
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(req, null, 2) + "\n", { mode: 0o600 });
  fs.renameSync(tmp, file);
}

export function readRequest(id: string): SignInRequest | null {
  const file = fileOf(id);
  if (!file) return null;
  try {
    return parse(JSON.parse(fs.readFileSync(file, "utf8")));
  } catch {
    return null;
  }
}

export function createRequest(provider: ProviderId, name: string, now: number = Date.now()): SignInRequest {
  if (!NAME_RE.test(name)) throw new Error(`not a profile name: ${name}`);
  const req: SignInRequest = { id: crypto.randomBytes(8).toString("hex"), provider, name, state: "open", createdAt: new Date(now).toISOString() };
  write(req);
  return req;
}

/** The app's side: every open request still inside the pick-up window, marked taken. Stale ones expire. */
export function takeOpenRequests(now: number = Date.now()): SignInRequest[] {
  let names: string[];
  try {
    names = fs.readdirSync(requestsDir()).filter((f) => f.endsWith(".json"));
  } catch {
    return [];
  }
  const taken: SignInRequest[] = [];
  for (const f of names.sort()) {
    const req = readRequest(f.slice(0, -5));
    if (!req || req.state !== "open") continue;
    if (now - Date.parse(req.createdAt) > PICKUP_WINDOW_MS) {
      write({ ...req, state: "expired" });
      continue;
    }
    const next: SignInRequest = { ...req, state: "taken", takenAt: new Date(now).toISOString() };
    write(next);
    taken.push(next);
  }
  return taken;
}

/** The app's side: the outcome of a taken request. False when there is no such taken request. */
export function finishRequest(id: string, outcome: SignInOutcome, now: number = Date.now()): boolean {
  if (!OUTCOMES.includes(outcome)) return false;
  const req = readRequest(id);
  if (!req || req.state !== "taken") return false;
  write({ ...req, state: "done", outcome, finishedAt: new Date(now).toISOString() });
  return true;
}

/** The CLI gives up on a request nobody took. */
export function cancelRequest(id: string): void {
  const req = readRequest(id);
  if (req && req.state === "open") write({ ...req, state: "cancelled" });
}

export function exitCodeFor(outcome: SignInOutcome): number {
  return outcome === "verified" ? 0 : outcome === "wrong-account" ? 4 : 1;
}

export interface WaitDeps {
  now: () => number;
  sleep: (ms: number) => Promise<void>;
  stepMs: number;
}

const realWait: WaitDeps = { now: Date.now, sleep: (ms) => new Promise((r) => setTimeout(r, ms)), stepMs: 500 };

/** Poll `probe` until it returns a value or `timeoutMs` passes (null then). */
export async function waitFor<T>(probe: () => T | null, timeoutMs: number, d: WaitDeps = realWait): Promise<T | null> {
  const end = d.now() + timeoutMs;
  for (;;) {
    const v = probe();
    if (v !== null) return v;
    if (d.now() >= end) return null;
    await d.sleep(d.stepMs);
  }
}

/** The app polls `take` every few seconds; each poll leaves this mark, so `login` knows a running app will answer. */
const ALIVE_FILE = () => path.join(requestsDir(), "app-alive");
export const ALIVE_MS = 15_000;

export function noteAppAlive(now: number = Date.now()): void {
  fs.mkdirSync(requestsDir(), { recursive: true, mode: 0o700 });
  fs.writeFileSync(ALIVE_FILE(), String(now), { mode: 0o600 });
}

export function appAlive(now: number = Date.now()): boolean {
  try {
    const at = Number(fs.readFileSync(ALIVE_FILE(), "utf8"));
    return Number.isFinite(at) && now - at <= ALIVE_MS;
  } catch {
    return false;
  }
}

export const APP_BUNDLE_ID = "com.event4u.agent-nexus";

/** An installed app bundle `open -b` can start (macOS only), or null. */
export function installedAppBundle(home: string = process.env.HOME ?? ""): string | null {
  if (process.platform !== "darwin") return null;
  for (const dir of ["/Applications", path.join(home, "Applications")]) {
    for (const name of ["Agent Nexus.app", "agent-nexus.app"]) {
      const p = path.join(dir, name);
      if (fs.existsSync(path.join(p, "Contents", "Info.plist"))) return p;
    }
  }
  return null;
}

/** Whether `login` from a plain terminal hands the sign-in to the app. Off with AGENT_NEXUS_APP_SIGNIN=off. */
export function signInViaApp(env: NodeJS.ProcessEnv = process.env, now: number = Date.now()): "running" | "installed" | null {
  if (env.AGENT_NEXUS_APP_SIGNIN === "off") return null;
  if (appAlive(now)) return "running";
  return installedAppBundle(env.HOME) ? "installed" : null;
}
