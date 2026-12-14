// Sharing in the company network (roadmap Phase 8), built against the threat
// model in docs/contracts/environment.md § Sharing — threat model. A share is a
// person's act for every data class; it binds the gateway's protected listener
// to one interface's address behind a per-share credential, and a share clock
// that always runs takes it back to loopback.
import { createHash, randomBytes } from "node:crypto";
import { execFile } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { requirePerson } from "./caller.js";
import { composeArgs, L, listResources, validateOverlay } from "./compose.js";
import { type ExecResult, must } from "./engine.js";
import { type Deps, loadManifestOr, target, underEnvLock } from "./environment.js";
import { EnvError, failed, refused, usage } from "./errors.js";
import { ALL_INTERFACES, type Binding, GATEWAY_SERVICE, gatewayService, loopback, nginxConf } from "./gateway.js";
import type { GuardInput } from "./guard.js";
import { type Env, layout, openHome, writeGuarded, writeRendered } from "./home.js";
import { BUILT_IN_REAL_SHARE, checkClockValue, type Clock, type ClockSource, deadlineOf, endShare, parseDuration, past } from "./lifetime.js";
import type { Manifest } from "./manifest.js";
import { parseDotenv } from "./render.js";
import { readSettings } from "./settings.js";
import { CONFIRM_ENV, confirmDir, consumeProof, MAX_LIFETIME_MS, type ShareOperation } from "./share-confirm.js";
import { type DataClass, type EnvRecord, mustState, RUNNING, type ShareInfo, writeState } from "./state.js";

export interface NetIf {
  address: string;
  family: string | number;
  internal: boolean;
}

/** The machine's interfaces, as os.networkInterfaces() gives them. */
export type Interfaces = () => Record<string, NetIf[] | undefined>;

/** Runs a host program (not the container engine) read-only: an argument array, a timeout, no shell. */
export interface HostRunner {
  run(bin: string, args: readonly string[]): Promise<ExecResult>;
}

/** Asks the person at the terminal; resolves to what they typed, or null when nobody can answer. */
export type Confirm = (question: string) => Promise<string | null>;

export const SHARE_USER = "ae";
export const SECURE_CONTEXT_NOTICE =
  "Plain HTTP: the address is not a secure context, so browser features that need one (crypto.randomUUID(), the clipboard, service workers) do not work for the person opening it, and the credential and every page travel unencrypted on this network.";

const VIRTUAL = /^(lo\d*|docker|br-|veth|utun|bridge|vmnet|vboxnet|awdl|llw|anpi|gif|stf|tun|tap|virbr|cni|flannel|cali|vethernet|zt|tailscale|wg)/i;

const isV4 = (n: NetIf): boolean => n.family === "IPv4" || n.family === 4;

/** RFC 1918, shared address space (100.64/10), link-local, and the IPv6 unique-local and link-local ranges. */
export function isPrivate(address: string): boolean {
  const v4 = /^(\d+)\.(\d+)\.\d+\.\d+$/.exec(address);
  if (v4) {
    const a = Number(v4[1]);
    const b = Number(v4[2]);
    return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254);
  }
  return /^f[cd][0-9a-f]{2}:|^fe[89ab][0-9a-f]:/i.test(address);
}

const isLoopback = (a: string): boolean => /^127\./.test(a) || a === "::1" || a.toLowerCase() === "localhost";

export interface Chosen {
  address: string;
  interface: string | null;
}

/**
 * The address a share binds to. `given` names an interface or an address one
 * carries, or 0.0.0.0 / :: for every interface; without it, the one private
 * IPv4 address of a non-virtual interface. Never every interface by default.
 */
export function chooseAddress(ifaces: ReturnType<Interfaces>, given: string | undefined): Chosen {
  const entries = Object.entries(ifaces).flatMap(([name, list]) => (list ?? []).map((n) => ({ name, ...n })));
  if (given !== undefined) {
    if (given === "") throw usage("--interface takes an interface name (en0) or an address");
    if (ALL_INTERFACES.has(given)) return { address: given, interface: null };
    if (isLoopback(given)) throw refused(`${given} is loopback, where the environment listens already; a share names the interface a colleague reaches`);
    const byName = entries.filter((e) => e.name === given && !e.internal);
    if (byName.length) {
      const pick = byName.find(isV4) ?? byName.find((e) => !/^fe[89ab]/i.test(e.address));
      if (!pick) throw refused(`interface ${given} has no address a colleague can reach`);
      return { address: pick.address, interface: given };
    }
    const byAddress = entries.find((e) => e.address === given);
    if (byAddress) return { address: given, interface: byAddress.name };
    throw refused(`no interface is called ${given} or carries that address; candidates: ${candidates(entries) || "none"}`);
  }
  const usable = entries.filter((e) => !e.internal && isV4(e) && !VIRTUAL.test(e.name));
  const priv = usable.filter((e) => isPrivate(e.address));
  if (priv.length === 1) return { address: (priv[0] as NetIf).address, interface: (priv[0] as { name: string }).name };
  if (priv.length === 0) {
    throw refused(
      usable.length
        ? `this machine has no private network address (only ${usable.map((e) => `${e.name} ${e.address}`).join(", ")}); a public address is shared only when named: --interface <name|address>`
        : "this machine has no network address a colleague could reach",
    );
  }
  throw refused(`this machine is on several networks (${priv.map((e) => `${e.name} ${e.address}`).join(", ")}); name the one to share on: --interface <name|address>`);
}

function candidates(entries: readonly (NetIf & { name: string })[]): string {
  return entries
    .filter((e) => !e.internal)
    .map((e) => `${e.name} ${e.address}`)
    .join(", ");
}

export const urlFor = (address: string, port: number): string => `http://${address.includes(":") ? `[${address}]` : address}:${port}/`;

/** The address a person tells a colleague: the chosen one, or for every interface the first private one. */
export function tellAddress(c: Chosen, ifaces: ReturnType<Interfaces>): string {
  if (!ALL_INTERFACES.has(c.address)) return c.address;
  const v4 = Object.entries(ifaces).flatMap(([name, l]) => (l ?? []).filter((n) => !n.internal && isV4(n) && !VIRTUAL.test(name)));
  return (v4.find((n) => isPrivate(n.address)) ?? v4[0])?.address ?? c.address;
}

export interface Credential {
  user: string;
  password: string;
  /** One htpasswd line: the user and a salted SHA-1 nginx reads ({SSHA}). */
  htpasswd: string;
}

/** A fresh credential per share: 144 random bits, so guessing it is not an attack worth a lockout. */
export function newCredential(): Credential {
  const password = randomBytes(18).toString("base64url");
  const salt = randomBytes(8);
  const digest = createHash("sha1").update(password).update(salt).digest();
  return { user: SHARE_USER, password, htpasswd: `${SHARE_USER}:{SSHA}${Buffer.concat([digest, salt]).toString("base64")}\n` };
}

export const credentialFile = (home: string, id: string): string => path.join(layout(home).rendered(id), "share.htpasswd");

export interface ShareClock extends Clock {
  /** The lifetime's deadline cut it short. */
  capped: boolean;
}

/**
 * The share clock: --for → manifest → setting → built-in (2h); a `real`
 * environment without --for gets at most 30m. Never `never`, never past the
 * lifetime's deadline.
 */
export function shareClock(m: Manifest, env: Env, forFlag: string | undefined, dataClass: DataClass, lifetimeDeadline: string | null, now: Date, recorded?: Clock): ShareClock {
  if (forFlag !== undefined) checkClockValue(forFlag, "--for");
  // A value set earlier with `lifetime --share-for` is the environment's own and comes before the defaults.
  const own = recorded?.source === "flag" ? recorded.value : undefined;
  const chain: [ClockSource, string | undefined][] = [["flag", forFlag], ["flag", own], ["manifest", m.lifetime.share], ["setting", readSettings(env).clocks.share], ["built-in", "2h"]];
  let [source, value] = chain.find(([, v]) => v !== undefined) as [ClockSource, string];
  if (value === "never") throw refused(`a share always ends; ${forFlag !== undefined ? "--for" : source === "flag" ? "lifetime --share-for" : `the ${source} share clock`} says never. Give a duration (--for 1h)`);
  // Only --for typed at this share lifts the short clock for real data; a recorded value does not.
  if (dataClass === "real" && forFlag === undefined) {
    const ms = parseDuration(value);
    const until = ms === null ? new Date(value).getTime() - now.getTime() : ms;
    if (until > (parseDuration(BUILT_IN_REAL_SHARE) as number)) {
      value = BUILT_IN_REAL_SHARE;
      source = "built-in";
    }
  }
  let deadline = deadlineOf(value, now) as string;
  if (new Date(deadline).getTime() <= now.getTime()) throw refused(`the share would end at ${deadline}, which has passed`);
  let capped = false;
  if (lifetimeDeadline && new Date(lifetimeDeadline).getTime() < new Date(deadline).getTime()) {
    deadline = lifetimeDeadline;
    capped = true;
  }
  return { value, source, deadline, capped };
}

/**
 * The data class sharing reads: the record's (roadmap 7.5, written at every
 * start: the manifest's data.class, else derived from the data source). With no
 * class declared, sharing keeps `real` as its default: it trusts a derived
 * `synthetic` only for data built from the seed (data.template); "no databases"
 * proves nothing about what caches and queues hold. A record without a class
 * (written before a start, or rebuilt from labels) counts as `real`.
 * `declared`: the manifest names the class itself.
 */
export function dataClassOf(rec: Pick<EnvRecord, "dataClass" | "dataClassSource">, m: Manifest | null): { dataClass: DataClass; declared: boolean; source: string } {
  const declared = (m?.data.class ?? null) !== null;
  if (!rec.dataClass) return { dataClass: "real", declared: false, source: "no data class is recorded for this environment, so it counts as real" };
  if (rec.dataClass === "synthetic" && !declared && !m?.data.template) return { dataClass: "real", declared: false, source: "the manifest declares no data.class and the data is not built from the seed, so it counts as real" };
  return { dataClass: rec.dataClass, declared, source: rec.dataClassSource ?? (declared ? "the manifest's data.class" : "derived") };
}

const TRUTHY = /^(1|true|yes|on)$/i;

/** The manifest's debug keys that are on in the rendered values or the overlay's own environment (roadmap 8.4). */
export function debugOn(env: Env, rec: EnvRecord, m: Manifest | null): string[] {
  if (!m?.debugKeys.length) return [];
  const home = openHome(env, false);
  if (!home) return [];
  const keys = new Set(m.debugKeys);
  const out = new Set<string>();
  const dir = layout(home).rendered(rec.id);
  if (fs.existsSync(dir)) {
    for (const f of fs.readdirSync(dir).filter((x) => x.endsWith(".env") && x !== "compose.env")) {
      const values = parseDotenv(fs.readFileSync(path.join(dir, f), "utf8"));
      for (const [k, v] of Object.entries(values)) if (keys.has(k) && TRUTHY.test(v.trim())) out.add(`${f.slice(0, -4)}: ${k}=${v}`);
    }
  }
  try {
    const model = JSON.parse(fs.readFileSync(layout(home).overlay(rec.id), "utf8")) as { services?: Record<string, { environment?: unknown }> };
    for (const [svc, s] of Object.entries(model.services ?? {})) {
      const e = s.environment;
      const pairs: [string, string][] = Array.isArray(e) ? e.map((x: string) => [x.split("=")[0] as string, x.slice(x.indexOf("=") + 1)]) : Object.entries((e ?? {}) as Record<string, unknown>).map(([k, v]) => [k, String(v ?? "")]);
      for (const [k, v] of pairs) if (keys.has(k) && TRUTHY.test(v.trim())) out.add(`${svc}: ${k}=${v}`);
    }
  } catch {
    // no overlay yet: nothing runs to show a debug page
  }
  return [...out].sort();
}

const debugWarning = (on: readonly string[]): string =>
  `debug pages are on (${on.join(", ")}): a colleague who triggers an error sees stack traces and configuration. Turn them off in the manifest's values, then agent-environment up.`;

/** Writes the gateway for `binding` into the overlay and recreates only the gateway. */
async function rebind(env: Env, deps: Deps, rec: EnvRecord, m: Manifest, binding: Binding, shareDeadline: string | null, guard: GuardInput = deps.guard): Promise<void> {
  const home = openHome(env) as string;
  const t = target(env, rec, m);
  const conf = layout(home).gatewayConf(rec.id);
  writeGuarded("environment.gateway", conf, nginxConf(m.gateway.routes, { auth: binding.shared ? { realm: `agent-environment ${rec.id}` } : null }), guard);
  const model = JSON.parse(fs.readFileSync(t.overlay, "utf8")) as { services: Record<string, any> };
  const was = model.services[GATEWAY_SERVICE] ?? {};
  const labels = { ...(was.labels ?? {}), [L.share]: shareDeadline ?? "none" };
  model.services[GATEWAY_SERVICE] = gatewayService({ image: m.gateway.image, confFile: conf, binding, networks: Object.keys(was.networks ?? { default: null }), labels });
  writeGuarded("environment.overlay", t.overlay, `${JSON.stringify(model, null, 2)}\n`, guard);
  await validateOverlay(deps.engine, t, rec.id);
  await must(deps.engine, composeArgs(t, "up", "-d", "--no-deps", "--force-recreate", GATEWAY_SERVICE), `binding the gateway of ${rec.id} to ${binding.address}`, { timeoutMs: 300_000 });
}

/** The binding a start uses: the share while it is alive and its credential exists, else loopback. */
export function bindingFor(env: Env, rec: EnvRecord, now: Date): { binding: Binding; share: ShareInfo | null } {
  const home = openHome(env) as string;
  const s = rec.share ?? null;
  const file = credentialFile(home, rec.id);
  if (s && !past(s.until, now) && fs.existsSync(file)) return { binding: { address: s.address, port: rec.port, shared: true, authFile: file }, share: s };
  return { binding: loopback(rec.port), share: null };
}

/** Deletes a share's credential; the caller writes the state. */
export function dropCredential(env: Env, id: string): void {
  const home = openHome(env, false);
  if (home) fs.rmSync(credentialFile(home, id), { force: true });
}

export interface ShareOptions {
  forFlag?: string;
  iface?: string;
  by: string;
  /** Confirmed in a window (roadmap 8.7): the proof is consumed instead of the terminal prompt. */
  fromWindow?: boolean;
  /** AGENT_ENVIRONMENT_SHARE_CONFIRM as read at start. */
  token?: string;
}

export interface ShareResult {
  id: string;
  url: string;
  address: string;
  interface: string | null;
  user: string;
  password: string;
  until: string;
  by: string;
  dataClass: DataClass;
  dataClassDeclared: boolean;
  notices: string[];
  warnings: string[];
  probe: string;
}

/** A value of --for / --share-for that is an absolute time, never a duration a later run would recompute. */
export function isAbsoluteTime(v: string | undefined): v is string {
  return v !== undefined && v !== "never" && parseDuration(v) === null && !Number.isNaN(Date.parse(v));
}

/** What a share of `rec` would be now: everything that can refuse runs here, before anything is bound. */
interface Proposed {
  m: Manifest;
  dataClass: DataClass;
  declared: boolean;
  classSource: string;
  clock: ShareClock;
  chosen: Chosen;
  url: string;
}

function propose(env: Env, deps: Deps, rec: EnvRecord, o: Pick<ShareOptions, "forFlag" | "iface">, now: Date): Proposed {
  const m = loadManifestOr(rec);
  if (!m) throw refused(`the manifest of ${rec.id} (${rec.manifest}) cannot be read`);
  const { dataClass, declared, source: classSource } = dataClassOf(rec, m);
  const clock = shareClock(m, env, o.forFlag, dataClass, rec.clocks.lifetime.deadline, now, rec.clocks.share);
  const ifaces = (deps.interfaces ?? (os.networkInterfaces as Interfaces))();
  const chosen = chooseAddress(ifaces, o.iface);
  return { m, dataClass, declared, classSource, clock, chosen, url: urlFor(tellAddress(chosen, ifaces), rec.port) };
}

const shareable = (rec: EnvRecord): boolean => RUNNING.includes(rec.state) && rec.state !== "starting";

export interface SharePreview {
  id: string;
  operation: ShareOperation;
  dataClass: DataClass;
  dataClassDeclared: boolean;
  /** The resolved bind address, never only an interface name. */
  address: string;
  interface: string | null;
  url: string;
  /** The absolute deadline the act would set, after every cap. */
  until: string;
  capped: boolean;
  /** The running share's deadline, or null. */
  current: string | null;
  /** What the dialog was shown for: the run (share) or the running share (share-for); the proof names it. */
  instance: string;
  confirm: { dir: string; env: typeof CONFIRM_ENV; maxAgeMs: number };
}

/** The run a share is for: when it started, the record's creation when no start is recorded (roadmap 8.7). */
export const runInstance = (rec: EnvRecord): string => rec.clocks.lifetime.started || rec.created;

/** The least time a share confirmed in a window has left when its proof is used. */
export const WINDOW_MIN_LEFT_MS = 60_000;

const confirmInfo = (env: Env): SharePreview["confirm"] => ({ dir: confirmDir(env), env: CONFIRM_ENV, maxAgeMs: MAX_LIFETIME_MS });

/** The facts a share would have now (roadmap 8.7): read only, for every caller; no sweep, no lock, no write. */
export function previewShare(env: Env, deps: Deps, id: string, o: Pick<ShareOptions, "forFlag" | "iface">): SharePreview {
  const rec = mustState(env, id);
  if (!shareable(rec)) throw refused(`${id} is ${rec.state}; only a running environment is shared (agent-environment start ${id})`);
  const now = deps.now();
  const p = propose(env, deps, rec, o, now);
  if (Date.parse(p.clock.deadline as string) <= now.getTime()) throw refused(`${id}'s lifetime ended at ${p.clock.deadline}; there is nothing left to share (agent-environment lifetime ${id} --extend <d>)`);
  return { id, operation: "share", dataClass: p.dataClass, dataClassDeclared: p.declared, address: p.chosen.address, interface: p.chosen.interface, url: p.url, until: p.clock.deadline as string, capped: p.clock.capped, current: rec.share?.until ?? null, instance: runInstance(rec), confirm: confirmInfo(env) };
}

/** The facts a lengthening of the running share would have now (`lifetime --share-for --preview`); only while shared. */
export function previewShareFor(env: Env, deps: Deps, id: string, value: string): SharePreview {
  checkClockValue(value, "--share-for");
  const rec = mustState(env, id);
  const s = rec.share;
  if (!s) throw refused(`${id} is not shared; only a running share is lengthened (agent-environment share ${id} --preview)`);
  if (value === "never") throw refused(`${id} is shared, and a share always ends; give a duration (--share-for 1h)`);
  let until = deadlineOf(value, deps.now()) as string;
  let capped = false;
  const life = rec.clocks.lifetime.deadline;
  if (life !== null && Date.parse(life) < Date.parse(until)) {
    until = life;
    capped = true;
  }
  const { dataClass, declared } = dataClassOf(rec, loadManifestOr(rec));
  return { id, operation: "share-for", dataClass, dataClassDeclared: declared, address: s.address, interface: s.interface, url: s.url, until, capped, current: s.until, instance: s.since, confirm: confirmInfo(env) };
}

const everyInterface = (id: string, address: string): string =>
  `a window never shares on every interface (${address}); it names one address. agent-environment share ${id} --interface ${address} at a terminal binds every interface`;

/**
 * The share clock a share leaves behind. A window's absolute deadline is this
 * share's alone: the setting (value, source) stays, so it never outlives the
 * share as a time that has passed (roadmap 8.7).
 */
function shareSetting(rec: EnvRecord, clock: ShareClock, until: string, fromWindow: boolean | undefined): Clock {
  return fromWindow ? { ...rec.clocks.share, deadline: until } : { ...rec.clocks.share, value: clock.value, source: clock.source, deadline: until };
}

/** Shares an environment in the network (roadmap 8.1, 8.2, 8.7). Every step that can refuse runs before anything is bound. */
export async function shareEnv(env: Env, deps: Deps, id: string, o: ShareOptions): Promise<ShareResult> {
  // A person first, for every path, before any proof is read.
  requirePerson(deps.caller, "sharing an environment in the network");
  if (o.fromWindow && !o.token) throw refused(`the window's confirmation is missing; confirm the share in the window, or run agent-environment share ${id} at a terminal`, { needs: "confirmation" });
  if (o.fromWindow && o.iface !== undefined && ALL_INTERFACES.has(o.iface)) throw refused(everyInterface(id, o.iface), { needs: "confirmation" });
  const pre = mustState(env, id);
  if (!shareable(pre)) throw refused(`${id} is ${pre.state}; only a running environment is shared (agent-environment start ${id})`);
  if (!loadManifestOr(pre)) throw refused(`the manifest of ${id} (${pre.manifest}) cannot be read`);
  const now = deps.now();
  // The terminal path asks on the facts read now; the window path reads them only under the lock.
  const asked = o.fromWindow ? null : propose(env, deps, pre, o, now);

  if (asked && asked.dataClass === "real") {
    const q = `${id} holds data of class real${asked.declared ? "" : ` (${asked.classSource})`}: customer data may be on its pages.
It would be reachable at ${asked.url} over plain HTTP: the pages and the credential travel unencrypted on this network.
The share ends at ${asked.clock.deadline}${asked.clock.capped ? " (the environment's lifetime ends then)" : ""}.
Type ${id} to share it, anything else to stop: `;
    const answer = deps.confirm ? await deps.confirm(q) : null;
    if (answer === null) throw refused(`${id} holds real data; sharing it needs the confirmation typed at a terminal, and none could be asked here`, { needs: "confirmation" });
    if (answer.trim() !== id) throw refused(`not confirmed; ${id} stays on 127.0.0.1`, { needs: "confirmation" });
  }

  const cred = newCredential();

  return underEnvLock(env, deps, id, async (rec) => {
    if (!shareable(rec)) throw refused(`${id} is ${rec.state}; only a running environment is shared`);
    let p = asked as Proposed;
    if (o.fromWindow) {
      // Recomputed from the record read under the lock; the proof must name exactly these facts.
      const at = deps.now();
      try {
        p = propose(env, deps, rec, o, at);
      } catch (e) {
        if (e instanceof EnvError) throw refused(`${e.message}; the window's confirmation no longer holds, ${id} stays on 127.0.0.1`, { needs: "confirmation" });
        throw e;
      }
      if (ALL_INTERFACES.has(p.chosen.address)) throw refused(everyInterface(id, p.chosen.address), { needs: "confirmation" });
      const until = p.clock.deadline as string;
      // The proof's age is judged when it is used, not when the facts were first read.
      const consumedAt = deps.now().getTime();
      const check = consumeProof({ operation: "share", env: id, dataClass: p.dataClass, address: p.chosen.address, until, instance: runInstance(rec) }, o.token, { dir: confirmDir(env), now: consumedAt });
      if ("refused" in check) throw refused(`${check.refused}; ${id} stays on 127.0.0.1`, { needs: "confirmation" });
      if (Date.parse(until) - consumedAt < WINDOW_MIN_LEFT_MS) throw refused(`the share would end at ${until}, less than ${WINDOW_MIN_LEFT_MS / 1000} s from now; confirm again in the window; ${id} stays on 127.0.0.1`, { needs: "confirmation" });
    }
    const { m, chosen, url, clock, dataClass, declared } = p;
    const notices = [SECURE_CONTEXT_NOTICE];
    if (ALL_INTERFACES.has(chosen.address)) notices.push(`bound to every interface (${chosen.address}): every network this machine is on reaches it, behind the credential; your own browser needs it too`);
    else notices.push(`everyone on the network of ${chosen.interface ?? chosen.address} reaches ${url}; only the credential keeps them out`);
    if (!ALL_INTERFACES.has(chosen.address) && !isPrivate(chosen.address)) notices.push(`${chosen.address} is not a private address: the share may be reachable beyond this network`);
    if (clock.capped) notices.push(`the share ends with the environment's lifetime at ${clock.deadline}`);

    const home = openHome(env) as string;
    const file = credentialFile(home, id);
    writeRendered(file, cred.htpasswd);
    const binding: Binding = { address: chosen.address, port: rec.port, shared: true, authFile: file };
    const share: ShareInfo = { address: chosen.address, interface: chosen.interface, url, by: o.by, since: now.toISOString(), until: clock.deadline as string, dataClass, dataClassDeclared: declared, user: cred.user };
    try {
      await rebind(env, deps, rec, m, binding, share.until);
    } catch (e) {
      dropCredential(env, id);
      await rebind(env, deps, rec, m, loopback(rec.port), null).catch(() => {});
      throw e;
    }
    // The share asks for access, or it goes back to loopback: fail closed.
    const probeUrl = ALL_INTERFACES.has(chosen.address) ? `http://127.0.0.1:${rec.port}/` : url;
    const pr = await deps.http(probeUrl, 5000);
    const status = Number(/HTTP (\d+)/.exec(pr.detail)?.[1] ?? 0);
    if (status && status !== 401) {
      dropCredential(env, id);
      await rebind(env, deps, rec, m, loopback(rec.port), null);
      throw failed(`${url} answered ${pr.detail} without asking for access; the share was taken back to 127.0.0.1`);
    }
    // A confirmed deadline that passed while Compose rebound the gateway: never listen past what the person saw.
    if (o.fromWindow && deps.now().getTime() >= Date.parse(share.until)) {
      dropCredential(env, id);
      await rebind(env, deps, rec, m, loopback(rec.port), null);
      throw failed(`the share's deadline ${share.until} passed while the gateway was rebound; the share was taken back to 127.0.0.1 (confirm again in the window)`);
    }
    const warnings: string[] = [];
    if (!status) warnings.push(`this machine could not reach ${url} (${pr.detail}); a firewall may block it (agent-environment doctor reads its state)`);
    const on = debugOn(env, rec, m);
    if (on.length) warnings.push(debugWarning(on));
    writeState(env, { ...rec, bind: { address: chosen.address, shared: true }, share, clocks: { ...rec.clocks, share: shareSetting(rec, clock, share.until, o.fromWindow) } }, now, deps.guard);
    return { id, url, address: chosen.address, interface: chosen.interface, user: cred.user, password: cred.password, until: share.until, by: o.by, dataClass, dataClassDeclared: declared, notices, warnings, probe: pr.detail };
  });
}

export interface UnshareResult {
  id: string;
  url: string;
  shared: false;
  was: ShareInfo | null;
}

/** Back to loopback; open to every caller. The engine is asked only when the gateway runs. */
export async function unshareEnv(env: Env, deps: Deps, id: string, still?: (rec: EnvRecord) => boolean): Promise<UnshareResult> {
  return underEnvLock(env, deps, id, async (rec) => {
    const was = rec.share ?? null;
    const m = loadManifestOr(rec);
    const home = openHome(env) as string;
    dropCredential(env, id);
    let next: EnvRecord = { ...rec, bind: { address: "127.0.0.1", shared: false }, share: null, clocks: endShare(rec.clocks) };
    if (rec.bind.shared || was) {
      if (RUNNING.includes(rec.state) && m && fs.existsSync(layout(home).overlay(id))) await rebind(env, deps, rec, m, loopback(rec.port), null);
      else if (await stopSharedGateway(deps, id)) {
        // No overlay to recreate it from (a record rebuilt from labels): fail closed, the gateway stops.
        next = { ...next, state: RUNNING.includes(rec.state) ? "degraded" : rec.state, reason: `the gateway listened off loopback with no overlay to bind it back from, so it was stopped; agent-environment up ${id} starts it on 127.0.0.1` };
      }
    }
    writeState(env, next, deps.now(), deps.guard);
    return { id, url: rec.url, shared: false, was };
  }, still, 15_000, false);
}

/** Stops the running gateway container(s) carrying `id`'s label; whether one ran. */
async function stopSharedGateway(deps: Deps, id: string): Promise<boolean> {
  const gws = (await listResources(deps.engine, { owned: true, id })).filter((r) => r.kind === "container" && r.state === "running" && (r.labels["com.docker.compose.service"] === GATEWAY_SERVICE || r.name.includes(`-${GATEWAY_SERVICE}-`)));
  if (gws.length) await must(deps.engine, ["stop", ...gws.map((r) => r.id)], `stopping the shared gateway of ${id}`, { timeoutMs: 300_000 });
  return gws.length > 0;
}

/** Warnings about a running share, recomputed on every read (roadmap 8.4, 8.6). */
export function shareWarnings(env: Env, deps: Pick<Deps, "interfaces">, rec: EnvRecord): string[] {
  const s = rec.share;
  if (!s) return [];
  const out: string[] = [];
  const on = debugOn(env, rec, loadManifestOr(rec));
  if (on.length) out.push(debugWarning(on));
  const a = addressCheck(s, (deps.interfaces ?? (os.networkInterfaces as Interfaces))());
  if (!a.ok) out.push(a.detail);
  return out;
}

export interface Check {
  check: string;
  ok: boolean;
  detail: string;
}

/** Whether the shared address is still on this machine, and on the same interface. */
export function addressCheck(s: ShareInfo, ifaces: ReturnType<Interfaces>): Check {
  if (ALL_INTERFACES.has(s.address)) return { check: "address", ok: true, detail: `every interface (${s.address})` };
  const owner = Object.entries(ifaces).find(([, l]) => (l ?? []).some((n) => n.address === s.address));
  if (owner) {
    if (s.interface && owner[0] !== s.interface) return { check: "address", ok: false, detail: `wrong interface: ${s.address} moved from ${s.interface} to ${owner[0]}; agent-environment share again on the network you mean` };
    return { check: "address", ok: true, detail: `${s.address} on ${owner[0]}` };
  }
  const now = s.interface ? (ifaces[s.interface] ?? []).filter((n) => !n.internal && isV4(n)).map((n) => n.address) : [];
  if (now.length) return { check: "address", ok: false, detail: `changed address: ${s.interface} is ${now.join(", ")} now, the share listens on ${s.address}, which no colleague reaches any more; agent-environment share again` };
  return { check: "address", ok: false, detail: `the address is gone: no interface carries ${s.address} (another network, or offline); agent-environment unshare, then share on the network you are on` };
}

/** The checks doctor runs for one shared environment (roadmap 8.6). */
export async function shareChecks(deps: Pick<Deps, "interfaces" | "http">, rec: EnvRecord): Promise<Check[]> {
  const s = rec.share;
  if (!s) return [];
  const a = addressCheck(s, (deps.interfaces ?? (os.networkInterfaces as Interfaces))());
  const out = [a];
  if (!a.ok) return out;
  const p = await deps.http(ALL_INTERFACES.has(s.address) ? `http://127.0.0.1:${rec.port}/` : urlFor(s.address, rec.port), 5000);
  const status = Number(/HTTP (\d+)/.exec(p.detail)?.[1] ?? 0);
  if (status === 401) out.push({ check: "asks-for-access", ok: true, detail: "answers 401 without the credential" });
  else if (status) out.push({ check: "asks-for-access", ok: false, detail: `answers ${p.detail} without the credential; agent-environment unshare ${rec.id} now` });
  else out.push({ check: "asks-for-access", ok: false, detail: `no answer from this machine (${p.detail}); the gateway is down or a firewall blocks it` });
  return out;
}

export interface Firewall {
  platform: string;
  state: "on" | "off" | "unknown";
  detail: string;
}

/** The firewall's state, read only; this product never changes it (roadmap 8.6). */
export async function readFirewall(host: HostRunner, platform: string): Promise<Firewall> {
  const ask = async (bin: string, args: string[]): Promise<string | null> => {
    try {
      const r = await host.run(bin, args);
      return r.code === 0 ? `${r.stdout}\n${r.stderr}` : null;
    } catch {
      return null;
    }
  };
  if (platform === "darwin") {
    const g = await ask("/usr/libexec/ApplicationFirewall/socketfilterfw", ["--getglobalstate"]);
    if (g === null) return { platform, state: "unknown", detail: "socketfilterfw did not answer" };
    if (/disabled|State = 0/i.test(g)) return { platform, state: "off", detail: "the application firewall is off" };
    const block = await ask("/usr/libexec/ApplicationFirewall/socketfilterfw", ["--getblockall"]);
    // "Firewall has block all state set to enabled." (older releases: "Block all ENABLED!")
    const all = block !== null && /block all state set to enabled|block all enabled/i.test(block);
    return {
      platform,
      state: "on",
      detail: all
        ? "the application firewall is on and blocks all incoming connections: no colleague reaches a share until that is relaxed (System Settings → Network → Firewall); this product changes nothing there"
        : "the application firewall is on: a colleague reaches a share only if it lets the container engine accept incoming connections (System Settings → Network → Firewall → Options); this product changes nothing there",
    };
  }
  if (platform === "linux") {
    const ufw = await ask("ufw", ["status"]);
    if (ufw !== null && /Status:\s*active/i.test(ufw)) return { platform, state: "on", detail: "ufw is active: a colleague reaches a share only if ufw allows the port; this product changes nothing there" };
    if (ufw !== null && /Status:\s*inactive/i.test(ufw)) return { platform, state: "off", detail: "ufw is inactive" };
    const fwd = await ask("firewall-cmd", ["--state"]);
    if (fwd !== null && /^running/m.test(fwd)) return { platform, state: "on", detail: "firewalld is running: a colleague reaches a share only if its zone allows the port; this product changes nothing there" };
    if (fwd !== null) return { platform, state: "off", detail: "firewalld is not running" };
    return { platform, state: "unknown", detail: "neither ufw nor firewall-cmd answered without root; the engine's own rules usually let a published port through" };
  }
  if (platform === "win32") {
    const n = await ask("netsh", ["advfirewall", "show", "allprofiles", "state"]);
    if (n === null) return { platform, state: "unknown", detail: "netsh did not answer" };
    return /State\s+ON/i.test(n)
      ? { platform, state: "on", detail: "Windows Defender Firewall is on: a colleague reaches a share only if it allows the engine's port; this product changes nothing there" }
      : { platform, state: "off", detail: "Windows Defender Firewall is off" };
  }
  return { platform, state: "unknown", detail: `no firewall reading for ${platform}` };
}

export const hostRunner: HostRunner = {
  run(bin, args) {
    return new Promise((resolve) => {
      execFile(bin, [...args], { timeout: 5000, windowsHide: true }, (err, stdout, stderr) => {
        const code = err ? (typeof (err as { code?: unknown }).code === "number" ? (err as { code: number }).code : 127) : 0;
        resolve({ code, stdout: String(stdout ?? ""), stderr: String(stderr ?? "") });
      });
    });
  },
};
