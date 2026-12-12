// One environment from start to gone: resolving what to start, the run behind
// an operation, stop, start and remove. Commands call these; the work is here.
import * as fs from "node:fs";
import * as path from "node:path";

import { type Caller, requirePerson } from "./caller.js";
import { composeArgs, composeProjectName, type ComposeTarget, labels, listResources, overlay, psServices, readModel, removeLabelled, validateOverlay } from "./compose.js";
import { GATEWAY_SERVICE } from "./gateway.js";
import { connectServer, databaseName, disconnectServer, STRATEGIES } from "./data.js";
import { type Engine, EngineFailure, must } from "./engine.js";
import { busy, EnvError, failed, refused } from "./errors.js";
import { nginxConf } from "./gateway.js";
import type { GuardInput } from "./guard.js";
import { type Env, layout, openHome, withLock, writeGuarded } from "./home.js";
import { BUILT_IN, checkClockValue, checkDuration, type Clock, type Clocks, deadlineOf, endShare, parseDuration, judgeLifetime, type LifetimeRules, resolveClocks, restartLifetime, startRetention } from "./lifetime.js";
import { findManifest, loadManifest, mainRepo, type Manifest, treeOf } from "./manifest.js";
import { activeOp, appendEvent, createOp, type OpEvent, type OpRecord, readOp, removeOp, writeOp } from "./ops.js";
import { probeGateway, probeLink, type HttpProbe } from "./probe.js";
import { type DbCoordinates, readSecrets, removeTreeFiles, renderAll } from "./render.js";
import type { Notifier } from "./notify.js";
import { readSettings } from "./settings.js";
import type { ClockName } from "./manifest.js";
import { portOf, predictSlot, releaseSlot, reserveSlot, slotOf } from "./slots.js";
import { envId, type EnvRecord, listStates, mustState, readState, removeStateDir, RUNNING, writeState } from "./state.js";
import { resolveTrees } from "./trees.js";
import { bindingFor, type Confirm, dropCredential, type HostRunner, type Interfaces } from "./share.js";

export interface Deps {
  engine: Engine;
  now(): Date;
  sleep(ms: number): Promise<void>;
  http: HttpProbe;
  caller: Caller;
  cwd: string;
  guard?: GuardInput;
  /** Starts `agent-environment <args>` detached from this process (up --detach, the supervisor). */
  spawnDetached(args: string[]): number | null;
  /** The machine's network interfaces (default os.networkInterfaces). */
  interfaces?: Interfaces;
  /** Asks the person at the terminal (a real share's confirmation); absent: nobody can be asked. */
  confirm?: Confirm;
  /** Read-only host programs (the firewall's state). */
  host?: HostRunner;
  platform?: string;
  /** The operating system's notification; the supervisor's default is osNotifier(). */
  notifier?: Notifier;
}

export interface Target {
  manifest: Manifest;
  tree: string;
  id: string;
  treeDirs: Record<string, string>;
}

export function resolveTarget(deps: Deps, opts: { manifest?: string; tree?: string | null; treeDirs?: Record<string, string> }): Target {
  const manifest = loadManifest(findManifest(deps.cwd, opts.manifest));
  const tree = opts.tree ?? treeOf(deps.cwd);
  return { manifest, tree, id: envId(manifest.project, tree), treeDirs: opts.treeDirs ?? {} };
}

export interface PlanView {
  id: string;
  project: string;
  tree: string;
  manifest: string;
  slot: number;
  slotReserved: boolean;
  port: number;
  url: string;
  composeProject: string;
  parts: { repository: string; dir: string; source: string }[];
  services: string[];
  routes: { path: string; service: string; port: number }[];
  databases: { name: string; database: string; template: string; server: string }[];
  clocks: Clocks;
  maximum: string | null;
  links: { from: string; to: string }[];
}

/** The opening rules of a project's lifetime (roadmap 3.7). */
export function rulesOf(env: Env, m: Manifest | null): LifetimeRules {
  return { maximum: m?.lifetimeMaximum ?? null, defaultLifetime: m?.lifetime.lifetime ?? readSettings(env).clocks.lifetime ?? BUILT_IN.lifetime };
}

/** What `up` would start, under which names and on which port; writes nothing. */
export function plan(env: Env, deps: Deps, t: Target, forFlag: string | undefined, services: string[]): PlanView {
  const existing = readState(env, t.id);
  const reserved = slotOf(env, t.id);
  const slot = reserved ?? predictSlot(env, t.id);
  const port = existing?.port ?? portOf(env, slot);
  const trees = resolveTrees(t.manifest, t.tree, t.treeDirs, deps.cwd);
  const clocks = existing && forFlag === undefined ? restartLifetime(existing.clocks, deps.now()) : resolveClocks({ flag: forFlag ? { lifetime: forFlag } : {}, manifest: t.manifest.lifetime, setting: readSettings(env).clocks, maximum: t.manifest.lifetimeMaximum }, deps.now());
  return {
    id: t.id,
    project: t.manifest.project,
    tree: t.tree,
    manifest: t.manifest.file,
    slot,
    slotReserved: reserved !== null,
    port,
    url: `http://127.0.0.1:${port}/`,
    composeProject: composeProjectName(t.manifest.project, slot),
    parts: Object.entries(trees).map(([repository, v]) => ({ repository, dir: v.dir, source: v.source })),
    services,
    routes: t.manifest.gateway.routes.map((r) => ({ path: r.path, service: r.service, port: r.port })),
    databases: t.manifest.data.databases.map((d) => ({ name: d.name, database: databaseName(t.manifest.project, slot, d.name), template: t.manifest.data.server?.template ?? "", server: t.manifest.data.server?.container ?? "" })),
    clocks,
    maximum: t.manifest.lifetimeMaximum,
    links: t.manifest.links.map((l) => ({ from: l.from, to: l.to })),
  };
}

export interface Begun {
  op: OpRecord;
  joined: boolean;
  record: EnvRecord;
}

/**
 * Starts an `up` (or `start`) for an environment, or joins the one already
 * running for it. Reserves the slot and writes the state before any engine call.
 */
export async function begin(env: Env, deps: Deps, kind: "up" | "start", t: Target | null, id: string, forFlag: string | undefined): Promise<Begun> {
  const home = openHome(env) as string;
  return withLock(layout(home).envLock(id), { what: `environment ${id}`, waitMs: 15_000 }, async () => {
    const now = deps.now();
    const existing = readState(env, id);
    const running = activeOp(env, existing?.op ?? null, now, deps.guard);
    if (running && existing) {
      if (running.kind === "up" || running.kind === "start") return { op: running, joined: true, record: existing };
      throw busy(`${id} is being ${running.kind === "stop" ? "stopped" : "removed"} (operation ${running.id}); try again when it is done`);
    }
    if (forFlag !== undefined) {
      checkClockValue(forFlag, "--for");
      const m = t?.manifest ?? (existing ? loadManifestOr(existing) : null);
      judgeLifetime(deps.caller, rulesOf(env, m), { started: now.toISOString(), current: null, extensions: 0 }, deadlineOf(forFlag, now), now);
    }
    let rec: EnvRecord;
    if (existing) {
      const clocks = forFlag === undefined ? restartLifetime(existing.clocks, now) : resolveClocks({ flag: { lifetime: forFlag }, manifest: {}, setting: {} }, now);
      if (forFlag !== undefined) {
        clocks.retention = existing.clocks.retention;
        clocks.share = existing.clocks.share;
        clocks.retention.deadline = null;
      }
      rec = { ...existing, clocks, state: "starting", reason: null, trees: t && t.id === id ? resolveTrees(t.manifest, t.tree, t.treeDirs, deps.cwd) : existing.trees };
    } else {
      if (!t) throw failed(`no environment ${id}`);
      const slot = await reserveSlot(env, id, now, deps.guard);
      const port = portOf(env, slot);
      const trees = resolveTrees(t.manifest, t.tree, t.treeDirs, deps.cwd);
      rec = {
        schema: 1,
        id,
        project: t.manifest.project,
        tree: t.tree,
        slot,
        port,
        composeProject: composeProjectName(t.manifest.project, slot),
        manifest: t.manifest.file,
        url: `http://127.0.0.1:${port}/`,
        state: "starting",
        reason: null,
        trees,
        clocks: resolveClocks({ flag: forFlag ? { lifetime: forFlag } : {}, manifest: t.manifest.lifetime, setting: readSettings(env).clocks, maximum: t.manifest.lifetimeMaximum }, now),
        databases: [],
        files: [],
        secretKeys: [],
        links: [],
        switches: Object.fromEntries(Object.entries(t.manifest.switches).map(([k, v]) => [k, v.default])),
        bind: { address: "127.0.0.1", shared: false },
        share: null,
        op: null,
        created: now.toISOString(),
        updated: now.toISOString(),
      };
    }
    const op = createOp(env, kind, id, now, deps.guard);
    rec = writeState(env, { ...rec, op: op.id }, now, deps.guard);
    return { op, joined: false, record: rec };
  });
}

export function target(env: Env, rec: EnvRecord, m: Manifest): ComposeTarget {
  const home = openHome(env) as string;
  const repo = m.compose.repository;
  return {
    composeProject: rec.composeProject,
    overlay: layout(home).overlay(rec.id),
    envFile: path.join(layout(home).rendered(rec.id), "compose.env"),
    projectDir: repo ? (rec.trees[repo]?.dir ?? m.dir) : m.dir,
  };
}

/** The non-external networks of a written overlay, by the names the engine gives them. */
function overlayNetworks(file: string, composeProject: string): string[] {
  try {
    const model = JSON.parse(fs.readFileSync(file, "utf8")) as { networks?: Record<string, { external?: boolean } | null> };
    return Object.entries(model.networks ?? {})
      .filter(([, v]) => !v?.external)
      .map(([k]) => `${composeProject}_${k}`);
  } catch {
    return [];
  }
}

function serverPassword(m: Manifest): string | null {
  const s = m.data.server;
  if (!s?.passwordSecret) return null;
  const main = m.repositories[m.compose.repository ?? mainRepo(m)]?.path ?? m.dir;
  return readSecrets(main, [s.passwordSecret], "data.server.password_secret")[s.passwordSecret] as string;
}

export type Emit = (e: OpEvent) => void;

/** The work behind an up or start operation. Never throws: the outcome is in the state and the operation record. */
export async function runUp(env: Env, deps: Deps, id: string, opId: string, emit: Emit): Promise<EnvRecord> {
  const home = openHome(env) as string;
  let rec = mustState(env, id);
  const step = (name: string, status: OpEvent["status"], detail = ""): void => emit(appendEvent(env, { op: opId, at: deps.now().toISOString(), step: name, status, detail }, deps.guard));
  const finish = (state: OpRecord["state"], error: string | null): void => {
    const op = readOp(env, opId);
    if (op) writeOp(env, { ...op, state, ended: deps.now().toISOString(), error }, deps.guard);
  };
  let current = "load";
  try {
    const m = loadManifest(rec.manifest);
    const trees = Object.fromEntries(Object.entries(rec.trees).map(([k, v]) => [k, { dir: v.dir }]));
    const server = m.data.server;
    const dbs: DbCoordinates[] = m.data.databases.map((d) => ({ name: d.name, database: databaseName(rec.project, rec.slot, d.name), host: server?.container ?? "", port: server ? STRATEGIES[server.engine].port : 0 }));

    current = "render";
    step(current, "start");
    const rendered = renderAll(
      { manifest: m, coords: { id, project: rec.project, tree: rec.tree, slot: rec.slot, port: rec.port, url: rec.url, composeProject: rec.composeProject }, databases: dbs, switches: rec.switches, trees },
      layout(home).rendered(id),
      rec.files,
      deps.guard,
    );
    rec = writeState(env, { ...rec, files: rendered.treeFiles, secretKeys: [...new Set(rendered.secretKeys)].sort() }, deps.now(), deps.guard);
    step(current, "done", `${Object.keys(rendered.envFiles).length} env file(s) in the home${rendered.treeFiles.length ? `, ${rendered.treeFiles.length} in trees` : ""}; ${rec.secretKeys.length} secret key(s) by name`);

    current = "model";
    step(current, "start");
    const t = target(env, rec, m);
    const composeDir = m.compose.repository ? (rec.trees[m.compose.repository]?.dir ?? m.dir) : m.dir;
    const model = await readModel(deps.engine, m.compose.files.map((f) => path.resolve(composeDir, f)), composeDir, t.envFile);
    const conf = layout(home).gatewayConf(id);
    const bound = bindingFor(env, rec, deps.now());
    if (!bound.share && (rec.share || rec.bind.shared)) {
      dropCredential(env, id);
      rec = writeState(env, { ...rec, bind: { address: "127.0.0.1", shared: false }, share: null, clocks: endShare(rec.clocks) }, deps.now(), deps.guard);
    }
    writeGuarded("environment.gateway", conf, nginxConf(m.gateway.routes, { auth: bound.share ? { realm: `agent-environment ${id}` } : null }), deps.guard);
    const repoTrees = Object.fromEntries(Object.entries(m.repositories).map(([k, r]) => [k, { main: fs.existsSync(r.path) ? fs.realpathSync.native(r.path) : r.path, dir: rec.trees[k]?.dir ?? r.path }]));
    // The labels carry the share deadline and the overlay the share's binding, so a
    // recreated gateway stays shared (lane A's relabel edits this overlay in place).
    const lab = labelsOf(rec);
    const ov = overlay(model, { manifest: m, composeProject: rec.composeProject, labels: lab, envFiles: rendered.envFiles, envKeys: rendered.keys, trees: repoTrees, gatewayConf: conf, binding: bound.binding });
    writeGuarded("environment.overlay", t.overlay, `${JSON.stringify(ov, null, 2)}\n`, deps.guard);
    await validateOverlay(deps.engine, t, id);
    step(current, "done", `${Object.keys(ov.services).length} service(s), gateway on 127.0.0.1:${rec.port}${bound.share ? `, shared on ${bound.share.address} until ${bound.share.until}` : ""}`);

    current = "create";
    step(current, "start");
    await must(deps.engine, composeArgs(t, "up", "--no-start", "--remove-orphans"), "creating the containers", { timeoutMs: 1_800_000 });
    step(current, "done");

    if (server && m.data.databases.length) {
      current = "data";
      step(current, "start");
      const password = serverPassword(m);
      for (const n of overlayNetworks(t.overlay, rec.composeProject)) await connectServer(deps.engine, server.container, n);
      const strategy = STRATEGIES[server.engine];
      const made: string[] = [];
      for (const d of dbs) {
        const ctx = { engine: deps.engine, server, database: d.database, password };
        if (!(await strategy.exists(ctx))) {
          await strategy.create(ctx);
          made.push(d.database);
        }
      }
      rec = writeState(env, { ...rec, databases: dbs.map((d) => ({ name: d.name, database: d.database, engine: server.engine, server: server.container })) }, deps.now(), deps.guard);
      step(current, "done", made.length ? `created ${made.join(", ")} from ${server.template}` : "databases exist already");
    }

    current = "start";
    step(current, "start");
    await must(deps.engine, composeArgs(t, "up", "-d", "--remove-orphans"), "starting the containers", { timeoutMs: 1_800_000 });
    step(current, "done");

    current = "probe";
    step(current, "start");
    const clock = { now: deps.now, sleep: deps.sleep };
    const results = [];
    for (const l of m.links) {
      const r = await probeLink(deps.engine, t, l, clock);
      results.push(r);
      step(current, "info", `${l.from} → ${l.to}: ${r.ok ? "answered" : `broken (${r.detail})`}`);
    }
    const gw = await probeGateway(deps.http, rec.url, clock);
    results.push(gw);
    step(current, "info", `gateway ${rec.url}: ${gw.ok ? gw.detail : `broken (${gw.detail})`}`);
    const broken = results.filter((r) => !r.ok);
    rec = writeState(env, { ...rec, links: results, state: broken.length ? "degraded" : "ready", reason: broken.length ? `broken: ${broken.map((b) => `${b.from} → ${b.to}`).join(", ")}` : null }, deps.now(), deps.guard);
    step(current, broken.length ? "failed" : "done", broken.length ? (rec.reason as string) : `ready at ${rec.url}`);
    finish(broken.length ? "failed" : "done", broken.length ? rec.reason : null);
    return rec;
  } catch (e) {
    const msg = e instanceof EngineFailure || e instanceof EnvError ? e.message : `unexpected: ${(e as Error).message}`;
    step(current, "failed", msg);
    rec = writeState(env, { ...mustState(env, id), state: "failed", reason: `${current}: ${msg}` }, deps.now(), deps.guard);
    finish("failed", msg);
    return rec;
  }
}

export async function underEnvLock<T>(env: Env, deps: Deps, id: string, fn: (rec: EnvRecord) => Promise<T>): Promise<T> {
  const home = openHome(env) as string;
  return withLock(layout(home).envLock(id), { what: `environment ${id}`, waitMs: 15_000 }, async () => {
    const rec = mustState(env, id);
    const running = activeOp(env, rec.op, deps.now(), deps.guard);
    if (running) throw busy(`${id} has operation ${running.id} (${running.kind}) running; agent-environment up ${id} follows it`);
    return fn(rec);
  });
}

export interface StopResult {
  id: string;
  state: string;
  retentionDeadline: string | null;
}

/** Stops the containers; slot, data and address stay. `reason` says who stopped it. */
export async function stopEnv(env: Env, deps: Deps, id: string, reason: string): Promise<StopResult> {
  return underEnvLock(env, deps, id, async (rec) => {
    const now = deps.now();
    if (rec.state !== "stopped" && rec.state !== "parked") {
      const m = loadManifestOr(rec);
      if (m && fs.existsSync(target(env, rec, m).overlay)) await must(deps.engine, composeArgs(target(env, rec, m), "stop"), `stopping ${id}`, { timeoutMs: 300_000 });
      else if (rec.rebuilt) {
        // A record rebuilt from labels may have no overlay: stop what carries its label.
        const running = (await listResources(deps.engine, { owned: true, id })).filter((r) => r.kind === "container" && r.state === "running");
        if (running.length) await must(deps.engine, ["stop", ...running.map((r) => r.id)], `stopping ${id}`, { timeoutMs: 300_000 });
      }
    }
    const clocks = endShare(rec.state === "stopped" || rec.state === "parked" ? rec.clocks : startRetention(rec.clocks, now));
    // A stop ends a share: a start never reopens the network on its own.
    dropCredential(env, id);
    const next = writeState(env, { ...rec, state: rec.state === "parked" ? "parked" : "stopped", reason, clocks, bind: { address: "127.0.0.1", shared: false }, share: null }, now, deps.guard);
    return { id, state: next.state, retentionDeadline: next.clocks.retention.deadline };
  });
}

export function loadManifestOr(rec: EnvRecord): Manifest | null {
  try {
    return loadManifest(rec.manifest);
  } catch {
    return null;
  }
}

export interface RemoveResult {
  id: string;
  data: boolean;
  removed: { containers: string[]; networks: string[]; volumes: string[]; databases: string[]; files: string[]; slot: number | null };
  kept: { volumes: boolean; databases: string[]; files: string[]; slot: number | null };
}

/**
 * Removes an environment. Without `data`: containers, networks, the gateway and
 * the rendered files go; volumes, databases and the slot stay (state parked).
 * With `data` (a person's act): everything, and the slot is free again.
 */
export async function removeEnv(env: Env, deps: Deps, id: string, data: boolean, caller: Caller | null): Promise<RemoveResult> {
  if (data && caller) requirePerson(caller, "a removal that deletes data (--data)");
  const home = openHome(env) as string;
  return underEnvLock(env, deps, id, async (rec) => {
    const m = loadManifestOr(rec);
    const out: RemoveResult = { id, data, removed: { containers: [], networks: [], volumes: [], databases: [], files: [], slot: null }, kept: { volumes: !data, databases: [], files: [], slot: null } };
    const ov = layout(home).overlay(id);
    if (m && fs.existsSync(ov)) {
      const t = target(env, rec, m);
      if (m.data.server) for (const n of overlayNetworks(ov, rec.composeProject)) await disconnectServer(deps.engine, m.data.server.container, n);
      await must(deps.engine, composeArgs(t, "down", "--remove-orphans", ...(data ? ["-v"] : [])), `removing ${id}`, { timeoutMs: 600_000 });
    }
    for (const r of await removeLabelled(deps.engine, id, data)) {
      const list = r.kind === "container" ? out.removed.containers : r.kind === "network" ? out.removed.networks : out.removed.volumes;
      list.push(r.name);
    }
    if (data) {
      const server = m?.data.server;
      for (const d of rec.databases) {
        if (!server || server.container !== d.server) {
          out.kept.databases.push(d.database);
          continue;
        }
        await STRATEGIES[d.engine].drop({ engine: deps.engine, server, database: d.database, password: m ? serverPassword(m) : null });
        out.removed.databases.push(d.database);
      }
    } else out.kept.databases.push(...rec.databases.map((d) => d.database));
    const tf = removeTreeFiles(rec.files);
    out.removed.files.push(...tf.removed);
    out.kept.files.push(...tf.kept);
    fs.rmSync(layout(home).rendered(id), { recursive: true, force: true });
    fs.rmSync(ov, { force: true });
    fs.rmSync(path.dirname(layout(home).gatewayConf(id)), { recursive: true, force: true });
    if (data) {
      await releaseSlot(env, id, deps.guard);
      out.removed.slot = rec.slot;
      for (const op of opsOf(env, id)) removeOp(env, op);
      removeStateDir(env, id);
    } else {
      out.kept.slot = rec.slot;
      writeState(env, { ...rec, state: "parked", reason: "removed without its data", bind: { address: "127.0.0.1", shared: false }, share: null, files: tf.kept.map((p) => rec.files.find((f) => f.path === p)).filter((f): f is { path: string; sha256: string } => !!f), links: [], op: null, clocks: endShare(startRetention(rec.clocks, deps.now())) }, deps.now(), deps.guard);
    }
    return out;
  });
}

function opsOf(env: Env, id: string): string[] {
  const home = openHome(env, false);
  if (!home || !fs.existsSync(layout(home).ops)) return [];
  return fs
    .readdirSync(layout(home).ops)
    .filter((f) => f.endsWith(".json"))
    .map((f) => f.slice(0, -5))
    .filter((op) => readOp(env, op)?.env === id);
}

export interface StatusView extends EnvRecord {
  services: { service: string; state: string; health: string }[] | null;
}

export async function statusOf(env: Env, deps: Deps, rec: EnvRecord, live: boolean): Promise<StatusView> {
  let services: StatusView["services"] = null;
  if (live && RUNNING.includes(rec.state)) {
    const m = loadManifestOr(rec);
    if (m) services = await psServices(deps.engine, target(env, rec, m));
  }
  return { ...rec, services };
}

export const allStates = listStates;

/** The environment a command names: `<project>.<tree>` as given, else the one of this folder. */
export function pickId(deps: Deps, given: string | undefined, opts: { manifest?: string; tree?: string | null }): string {
  if (given !== undefined) return given;
  return resolveTarget(deps, opts).id;
}

export async function logs(env: Env, deps: Deps, rec: EnvRecord, service: string | undefined, tail: number): Promise<string> {
  const m = loadManifestOr(rec);
  if (!m) throw refused(`the manifest of ${rec.id} (${rec.manifest}) cannot be read`);
  const t = target(env, rec, m);
  if (!fs.existsSync(t.overlay)) throw refused(`${rec.id} has no containers (state ${rec.state})`);
  return must(deps.engine, composeArgs(t, "logs", "--no-color", "--tail", String(tail), ...(service ? [service] : [])), `reading the logs of ${rec.id}`);
}

/** The ownership labels of a record, with its deadlines and clock values as they are now. */
export function labelsOf(rec: EnvRecord): Record<string, string> {
  const c = rec.clocks;
  return labels({ id: rec.id, project: rec.project, tree: rec.tree, slot: rec.slot, deadlines: { lifetime: c.lifetime.deadline, retention: c.retention.deadline, share: rec.share?.until ?? c.share.deadline }, values: { lifetime: c.lifetime.value, retention: c.retention.value, share: c.share.value }, manifest: rec.manifest });
}

/**
 * Carries changed deadlines to the engine: the labels of every service in the
 * overlay are rewritten and the gateway alone is recreated, so its labels are
 * the current ones (sweep reads them when the state file is lost). The other
 * services take the new labels at their next start; networks and volumes keep
 * those of their creation, since Compose refuses a changed label on them.
 */
async function relabel(env: Env, deps: Deps, rec: EnvRecord): Promise<boolean> {
  const m = loadManifestOr(rec);
  if (!m || !RUNNING.includes(rec.state)) return false;
  const t = target(env, rec, m);
  if (!fs.existsSync(t.overlay)) return false;
  const model = JSON.parse(fs.readFileSync(t.overlay, "utf8")) as { services: Record<string, { labels?: Record<string, string> }> };
  const lab = labelsOf(rec);
  for (const svc of Object.values(model.services)) svc.labels = { ...(svc.labels ?? {}), ...lab };
  writeGuarded("environment.overlay", t.overlay, `${JSON.stringify(model, null, 2)}\n`, deps.guard);
  await must(deps.engine, composeArgs(t, "up", "-d", "--no-deps", GATEWAY_SERVICE), `relabelling the gateway of ${rec.id}`, { timeoutMs: 300_000 });
  return true;
}

export interface LifetimeChange {
  /** --for: a new lifetime value (and, while it runs, a new deadline from now). */
  lifetime?: string;
  /** --extend: moves the running deadline by a duration; the value stays for the next start. */
  extend?: string;
  /** --keep: the retention value (and, while it runs, its deadline from now). */
  retention?: string;
  /** --share-for: the share value (and, while shared, its deadline from now). */
  share?: string;
}

export interface LifetimeView {
  id: string;
  state: string;
  clocks: Clocks;
  maximum: string | null;
  defaultLifetime: string;
  changed: ClockName[];
  relabelled: boolean;
}

/** Reads, or changes, an environment's three clocks under its lock (roadmap 3.1, 3.7). */
export async function changeLifetime(env: Env, deps: Deps, id: string, change: LifetimeChange): Promise<LifetimeView> {
  if (change.lifetime !== undefined) checkClockValue(change.lifetime, "--for");
  if (change.extend !== undefined) checkDuration(change.extend, "--extend");
  if (change.retention !== undefined) checkClockValue(change.retention, "--keep");
  if (change.share !== undefined) checkClockValue(change.share, "--share-for");
  const view = (rec: EnvRecord, changed: ClockName[], relabelled: boolean): LifetimeView => {
    const r = rulesOf(env, loadManifestOr(rec));
    return { id: rec.id, state: rec.state, clocks: rec.clocks, maximum: r.maximum, defaultLifetime: r.defaultLifetime, changed, relabelled };
  };
  if (Object.values(change).every((v) => v === undefined)) return view(mustState(env, id), [], false);
  return underEnvLock(env, deps, id, async (rec) => {
    const now = deps.now();
    const rules = rulesOf(env, loadManifestOr(rec));
    const c: Clocks = { lifetime: { ...rec.clocks.lifetime }, retention: { ...rec.clocks.retention }, share: { ...rec.clocks.share } };
    const changed: ClockName[] = [];
    const running = c.lifetime.deadline !== null && RUNNING.includes(rec.state);
    const run = { started: c.lifetime.started ?? null, current: c.lifetime.deadline, extensions: c.lifetime.extensions ?? 0 };
    if (change.lifetime !== undefined || change.extend !== undefined) {
      if (change.extend !== undefined && !running) throw refused(`${id} is not running (state ${rec.state}), so there is no deadline to extend; agent-environment up ${id} --for <d> starts it with a lifetime`);
      const next = change.extend !== undefined ? new Date(Date.parse(c.lifetime.deadline as string) + (parseDuration(change.extend) as number)).toISOString() : deadlineOf(change.lifetime as string, now);
      const j = judgeLifetime(deps.caller, rules, running ? run : { started: now.toISOString(), current: null, extensions: 0 }, next, now);
      if (change.lifetime !== undefined) c.lifetime = { ...c.lifetime, value: change.lifetime, source: "flag" };
      if (running) c.lifetime = { ...c.lifetime, deadline: next, extensions: run.extensions + (j.extension ? 1 : 0) };
      changed.push("lifetime");
    }
    for (const [k, v, what] of [["retention", change.retention, "a retention of never"], ["share", change.share, "a share of never"]] as const) {
      if (v === undefined) continue;
      if (v === "never") requirePerson(deps.caller, what);
      const clock: Clock = c[k];
      const runs = k === "retention" ? clock.deadline !== null : !!rec.share;
      c[k] = { ...clock, value: v, source: "flag", deadline: runs ? deadlineOf(v, now) : clock.deadline };
      changed.push(k);
    }
    // A running share keeps its binding; its clock is the share's deadline, and it
    // never runs past the lifetime (roadmap 8.2). Lengthening it is a person's act,
    // as sharing is; shortening it, or the lifetime, is open to everyone.
    let share = rec.share ?? null;
    if (share) {
      if (change.share === "never") throw refused(`${id} is shared, and a share always ends; give a duration (--share-for 1h), or agent-environment unshare ${id}`);
      let until = change.share !== undefined ? (c.share.deadline as string) : share.until;
      if (c.lifetime.deadline !== null && Date.parse(c.lifetime.deadline) < Date.parse(until)) until = c.lifetime.deadline;
      if (Date.parse(until) > Date.parse(share.until)) requirePerson(deps.caller, "keeping a share open longer");
      share = { ...share, until };
      c.share = { ...c.share, deadline: until };
    }
    const next = writeState(env, { ...rec, clocks: c, share }, now, deps.guard);
    const relabelled = await relabel(env, deps, next);
    return view(next, changed, relabelled);
  });
}
