/**
 * Which environment a session works in (road-to-environments-started-from-nexus Phase 5). Agent Environment knows no
 * session (its contract § The window): Nexus is where the two meet. An environment belongs to a session when one of
 * its parts lies in the session's folder or holds it, as for the window's card (gui/src/environment-bridge.ts `envForPlace`),
 * here on real paths and with one difference: the nearest part wins before a running one (a tree's own environment, even
 * stopped, over a running one of the checkout holding the tree), since a session works in its tree's copy.
 *
 * What leaves this module is fixed and small: the id, the state, the loopback address and the command that reads the
 * state again. Never a secret name or value, a share address, a bind address or a folder — the record carries all of
 * those, and an agent, an MCP host or a remote device gets none of them from here. Every reading is one
 * `status --json --read-only` (no sweep, nothing written); nothing here starts, extends or shares an environment, and
 * nothing is kept between readings.
 *
 * 5.1: with the setting on (`agent-nexus environment session on`; ships off), a session Nexus starts gets its
 * environment in its variables. Off, or no environment for its folder, the variables are removed, so a session never
 * inherits another session's environment from the process that started it.
 */

import * as fs from "node:fs";
import * as path from "node:path";

import { callEnvironment, READ_TIMEOUT_MS, type EnvironmentDeps, type Unavailable } from "./environment.js";
import { canonical } from "./git-facts.js";
import { withFileLockSync } from "./locks.js";
import { readStored } from "./keep-unknown.js";
import { readState, STATE_FILE, writeState } from "./profiles.js";

/** The session's environment id (`<project>.<tree>`). */
export const SESSION_ENV_ID = "AGENT_NEXUS_ENVIRONMENT";
/** Its address on this machine (loopback only). */
export const SESSION_ENV_URL = "AGENT_NEXUS_ENVIRONMENT_URL";
/** The command that reads its state now. */
export const SESSION_ENV_STATUS = "AGENT_NEXUS_ENVIRONMENT_STATUS";
export const SESSION_ENV_KEYS = [SESSION_ENV_ID, SESSION_ENV_URL, SESSION_ENV_STATUS] as const;

/** A session start waits at most this long for the reading; past it the session starts without. */
export const SESSION_READ_TIMEOUT_MS = Math.min(5_000, READ_TIMEOUT_MS);

/** An id as the product forms it, and safe as a variable's value and inside a command line: no space, no shell character. */
const ENV_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$/;
/** The product's states (its contract § States); anything else is passed on as `unknown`. */
const STATES = new Set(["starting", "ready", "degraded", "failed", "stopped", "parked"]);
const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]"]);

/** One environment as this module reads it: what it may pass on, and the folders it matches by. */
export interface ReadEnvironment {
  id: string;
  state: string;
  url: string | null;
  /** Its parts' folders; used to match, never passed on. */
  dirs: string[];
}

/** What a session, an MCP caller or a remote device is told about an environment. */
export interface PlacedEnvironment {
  id: string;
  state: string;
  url: string | null;
  statusCommand: string;
}

export type FolderEnvironment = { kind: "found"; environment: PlacedEnvironment } | { kind: "none" } | { kind: "absent" } | { kind: "unavailable"; reason: Unavailable };

const RUNNING = new Set(["starting", "ready", "degraded"]);

/** A plain `http://` address on this machine: no credentials, no query, no fragment. Anything else is null. Pure. */
export function loopbackUrl(v: unknown): string | null {
  if (typeof v !== "string" || v === "") return null;
  let u: URL;
  try {
    u = new URL(v);
  } catch {
    return null;
  }
  // The product's address is the root of a port (its contract § Environments); a path could carry anything.
  if (u.protocol !== "http:" || !LOOPBACK.has(u.hostname) || u.username || u.password || u.search || u.hash || u.pathname !== "/") return null;
  return u.toString();
}

/** The environments of a `status --json` answer, each reduced to what this module uses; a malformed one is left out. Pure. */
export function environmentsOf(json: unknown): ReadEnvironment[] {
  const list = (json as { environments?: unknown } | null)?.environments;
  if (!Array.isArray(list)) return [];
  return list.flatMap((raw): ReadEnvironment[] => {
    if (!raw || typeof raw !== "object") return [];
    const e = raw as Record<string, unknown>;
    if (typeof e.id !== "string" || !ENV_ID.test(e.id)) return [];
    const state = typeof e.state === "string" && STATES.has(e.state) ? e.state : "unknown";
    const trees = e.trees && typeof e.trees === "object" && !Array.isArray(e.trees) ? Object.values(e.trees as Record<string, unknown>) : [];
    const dirs = trees.flatMap((t) => {
      const dir = (t as { dir?: unknown } | null)?.dir;
      return typeof dir === "string" && dir !== "" ? [dir] : [];
    });
    return [{ id: e.id, state, url: loopbackUrl(e.url), dirs }];
  });
}

/** The real path of an absolute path as written: `..` after a link is resolved on disk, not by name. */
function onDisk(p: string): string {
  try {
    return fs.realpathSync.native(p);
  } catch {
    return canonical(p);
  }
}

function key(p: string, platform: NodeJS.Platform, real: (p: string) => string): string {
  const win = platform === "win32";
  const resolved = win ? path.win32.resolve(p.replace(/\//g, "\\")) : path.isAbsolute(p) ? p : path.resolve(p);
  const r = real(resolved);
  return win ? r.replace(/\//g, "\\").replace(/\\+$/, "").toLowerCase() : r.length > 1 ? r.replace(/\/+$/, "") : r;
}

/**
 * The environment of a folder: the one whose part is the folder or the nearest part holding it; among those at the same
 * depth a running one first. Compared by real paths (links resolved), on Windows without case. Pure over `real`.
 */
export function placeOf(envs: readonly ReadEnvironment[], cwd: string, platform: NodeJS.Platform = process.platform, real: (p: string) => string = onDisk): ReadEnvironment | null {
  if (!cwd) return null;
  const sep = platform === "win32" ? "\\" : "/";
  const here = key(cwd, platform, real);
  let best: { env: ReadEnvironment; depth: number } | null = null;
  for (const e of envs) {
    for (const d of e.dirs) {
      const part = key(d, platform, real);
      if (here !== part && !here.startsWith(part.endsWith(sep) ? part : `${part}${sep}`)) continue;
      const depth = part.length;
      const better = !best || depth > best.depth || (depth === best.depth && RUNNING.has(e.state) && !RUNNING.has(best.env.state));
      if (better) best = { env: e, depth };
    }
  }
  return best?.env ?? null;
}

export function placed(e: ReadEnvironment): PlacedEnvironment {
  return { id: e.id, state: e.state, url: e.url, statusCommand: `agent-environment status ${e.id} --json --read-only` };
}

/** One read-only `status --json` and the environment of `cwd` in it. Starts nothing, writes nothing. */
export function environmentForFolder(cwd: string, deps: EnvironmentDeps = {}): FolderEnvironment {
  if (!cwd) return { kind: "none" };
  const r = callEnvironment(["status", "--json", "--read-only"], { timeoutMs: SESSION_READ_TIMEOUT_MS, ...deps });
  if (r.kind === "absent") return r;
  if (r.kind === "unavailable") return r;
  if (r.exit !== 0) return { kind: "unavailable", reason: "failed" };
  if (!Array.isArray(r.json.environments)) return { kind: "unavailable", reason: "not-json" };
  const e = placeOf(environmentsOf(r.json), cwd);
  return e ? { kind: "found", environment: placed(e) } : { kind: "none" };
}

/**
 * The collision check (road-to-environments-that-leave-the-project-untouched 3.3): a service alias that more than one
 * Compose project, or a container started by hand, answers to on one network, so a client on it may reach either.
 * Only engine names leave here — alias, network, holders, services — never a folder, an address or a detail text.
 */
export interface Collision {
  alias: string;
  network: string;
  /** The holders: Compose project names, `container <name>` for one outside every Compose project. */
  projects: string[];
  services: string[];
}

export type CollisionReading =
  /** `check` null: no environment for the folder, so nothing was asked. `off`: the project's `doctor: { collisions: false }`. */
  | { kind: "read"; environment: string | null; check: "on" | "off" | null; collisions: Collision[] }
  | { kind: "absent" }
  | { kind: "unavailable"; reason: Unavailable };

/** An engine name (network, alias, Compose project, container, service), with the `container ` prefix the product writes. */
const ENGINE_NAME = /^[A-Za-z0-9][A-Za-z0-9 ._-]{0,199}$/;
const MAX_COLLISIONS = 50;

const names = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && ENGINE_NAME.test(x)) : []);

/** The `alias-collision` findings of a `doctor --json` answer that `envId` is among, reduced to engine names. Pure. */
export function collisionsOf(json: unknown, envId: string): Collision[] {
  const findings = (json as { findings?: unknown } | null)?.findings;
  if (!Array.isArray(findings)) return [];
  const out: Collision[] = [];
  for (const raw of findings) {
    if (!raw || typeof raw !== "object") continue;
    const f = raw as Record<string, unknown>;
    if (f.check !== "alias-collision" || !Array.isArray(f.environments) || !f.environments.includes(envId)) continue;
    if (typeof f.alias !== "string" || !ENGINE_NAME.test(f.alias) || typeof f.network !== "string" || !ENGINE_NAME.test(f.network)) continue;
    out.push({ alias: f.alias, network: f.network, projects: names(f.projects), services: names(f.services) });
    if (out.length >= MAX_COLLISIONS) break;
  }
  return out;
}

/**
 * The collisions of the environment of `cwd`: one read-only `status --json` to place it, then `doctor --collisions
 * --json` run in `cwd`, so the project's manifest decides whether the check is on. Starts, writes and reads no
 * credential; without an environment for the folder the doctor is not asked.
 */
export function collisionsForFolder(cwd: string, deps: EnvironmentDeps = {}): CollisionReading {
  const place = environmentForFolder(cwd, deps);
  if (place.kind === "absent" || place.kind === "unavailable") return place;
  if (place.kind === "none") return { kind: "read", environment: null, check: null, collisions: [] };
  const id = place.environment.id;
  const r = callEnvironment(["doctor", "--collisions", "--json"], { timeoutMs: READ_TIMEOUT_MS, ...deps, cwd });
  if (r.kind === "absent" || r.kind === "unavailable") return r;
  // doctor exits 1 on a finding; that is a reading, not a failure. Anything without the check's state is.
  const check = r.json.collisions;
  // An engine it could not read is no clean result: `engine` names why.
  if ((r.exit !== 0 && r.exit !== 1) || (check !== "on" && check !== "off") || (r.json.engine !== null && r.json.engine !== undefined)) return { kind: "unavailable", reason: "failed" };
  return { kind: "read", environment: id, check, collisions: check === "on" ? collisionsOf(r.json, id) : [] };
}

/** The variables a session gets for its environment; none without one. Pure. */
export function sessionEnvironmentVars(e: PlacedEnvironment | null): Record<string, string> {
  if (!e) return {};
  return { [SESSION_ENV_ID]: e.id, ...(e.url ? { [SESSION_ENV_URL]: e.url } : {}), [SESSION_ENV_STATUS]: e.statusCommand };
}

/** Whether a session Nexus starts gets its environment in its variables; ships off. */
export function readSessionEnvironmentSetting(): boolean {
  return (readStored(STATE_FILE) as { environmentSession?: unknown } | undefined)?.environmentSession === true;
}

export function setSessionEnvironmentSetting(on: boolean): void {
  withFileLockSync(STATE_FILE, () => {
    const state = readState();
    state.environmentSession = on;
    writeState(state, [["environmentSession"]]);
  });
}

export interface SessionEnvironmentOptions {
  enabled?: () => boolean;
  deps?: EnvironmentDeps;
}

/**
 * A session's variables: `base` without any inherited environment variable of this module, then, with the setting on,
 * those of the environment of `cwd`. A failed reading starts the session without them. Never changes `base`.
 */
export function withSessionEnvironment<T extends Record<string, string | undefined>>(base: T, cwd: string, o: SessionEnvironmentOptions = {}): T {
  const out = { ...base } as Record<string, string | undefined>;
  for (const k of SESSION_ENV_KEYS) delete out[k];
  let on = false;
  try {
    on = (o.enabled ?? readSessionEnvironmentSetting)();
  } catch {
    on = false;
  }
  if (!on) return out as T;
  const r = environmentForFolder(cwd, o.deps);
  return (r.kind === "found" ? { ...out, ...sessionEnvironmentVars(r.environment) } : out) as T;
}

/**
 * The same as an overlay to spread over a started process's variables: every key present, `undefined` where there is
 * none (Node's spawn leaves an `undefined` value out, so an inherited one is removed).
 */
export function sessionEnvironmentOverlay(cwd: string, o: SessionEnvironmentOptions = {}): Record<string, string | undefined> {
  const env = withSessionEnvironment({} as Record<string, string | undefined>, cwd, o);
  return Object.fromEntries(SESSION_ENV_KEYS.map((k) => [k, env[k]]));
}

/** For a tmux window (`new-window -e NAME=value`), which can set a variable but not remove it: empty where there is none. */
export function tmuxEnvironmentOverlay(cwd: string, o: SessionEnvironmentOptions = {}): Record<string, string> {
  const env = sessionEnvironmentOverlay(cwd, o);
  return Object.fromEntries(SESSION_ENV_KEYS.map((k) => [k, env[k] ?? ""]));
}
