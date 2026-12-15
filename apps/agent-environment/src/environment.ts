// One environment from start to gone: resolving what to start, the run behind
// an operation, stop, start and remove. Commands call these; the work is here.
import * as fs from "node:fs";
import * as path from "node:path";

import { type Caller, requirePerson } from "./caller.js";
import { CACHE_LABEL, cacheVolume, L, composeArgs, composeFiles, composeProjectName, type ComposeTarget, externalNetworkNotes, labels, listResources, overlay, psServices, readModel, removeLabelled, validateOverlay } from "./compose.js";
import { clientsOn, connectServer, DATA_TIMEOUT_MS, databaseName, disconnectServer, STRATEGIES } from "./data.js";
import { clientWaiting, LeftRunningError, leftWaiting, refuseLeftOn, unreadable, waitFor } from "./in-flight.js";
import { effectsView } from "./effects.js";
import { type Engine, EngineFailure, must } from "./engine.js";
import { busy, EnvError, failed, refused, usage } from "./errors.js";
import { GATEWAY_SERVICE, nginxConf } from "./gateway.js";
import type { GuardInput } from "./guard.js";
import { type Env, layout, openHome, withLock, writeGuarded } from "./home.js";
import { checkFolderPin } from "./root-pin.js";
import { claimOn, claimTargets } from "./removal-claim.js";
import { BUILT_IN, checkClockValue, checkDuration, type Clock, type Clocks, deadlineOf, endShare, parseDuration, judgeLifetime, type LifetimeRules, resolveClocks, restartLifetime, startRetention } from "./lifetime.js";
import { findManifest, loadManifest, mainRepo, type Manifest, treeOf } from "./manifest.js";
import { activeOp, appendEvent, createOp, type OpEvent, type OpRecord, readOp, removeOp, writeOp } from "./ops.js";
import { type CheckProbe, fetchCheck, probeGateway, probeLink, runChecks, type HttpProbe } from "./probe.js";
import type { Notifier } from "./notify.js";
import { type DbCoordinates, readSecrets, removeTreeFiles, renderAll, type RenderedMount, type RenderResult, type TreeFile } from "./render.js";
import { protectedGitState, tripwire } from "./fingerprint.js";
import { containerPathFor, materialize, mountPointsInTrees, placeDeliveries, refuseTreeWrites, stubsFor, treeFilesFor } from "./tree-writes.js";
import { checkSwitchValue, type ChangeReader, gitChanges, meaningsOf, planSelection, resolveSwitches, type SelectionPlan, type SwitchState } from "./selection.js";
import { readSettings } from "./settings.js";
import type { ClockName } from "./manifest.js";
import { portOf, predictSlot, releaseSlot, reserveSlot, slotOf } from "./slots.js";
import type { SshTransport } from "./machine.js";
import { type Weight, weightOfPlan, weightView } from "./weight.js";
import { envId, type EnvRecord, type LinkResult, listStates, type Progress, mustState, readState, removeStateDir, RUNNING, writeState } from "./state.js";
import { dataClassOf, dropTemplates, ensureTemplate, oneOffsIn } from "./template.js";
import { readMarkers } from "./assets.js";
import { buildSources, gitHeads, type HeadReader, mountSources, movedHeads, repositorySources, type SourceRecord } from "./source-record.js";
import { requireTrees, resolveTrees, treeRecord } from "./trees.js";
import { bindingFor, type Confirm, dataClassOf as shareClassOf, dropCredential, type HostRunner, type Interfaces } from "./share.js";
import { confirmDir, consumeProof } from "./share-confirm.js";

export interface Deps {
  /** Tests only: called inside a start once its record is written, before the removal claims are read (tree 4.7). */
  step?: (at: "recorded") => void;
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
  /** How a tree's front-end changes are read (roadmap 6.3); default: git. */
  changes?: ChangeReader;
  /** How another machine is reached (machine.ts); default: ssh. */
  ssh?: SshTransport;
  /** The home whose pins a manifest's folder is checked against (roadmap 5.5a); absent: not checked (tests). */
  pins?: Env;
  /** The folder of this package (machine install sends it). */
  packageDir?: () => string | null;
  /** How a tree's HEAD and uncommitted work are read (1.2); default: git. */
  heads?: HeadReader;
  /** How the project's checks are asked (2.2); default: fetch from this machine. */
  check?: CheckProbe;
}

export interface Target {
  manifest: Manifest;
  tree: string;
  id: string;
  treeDirs: Record<string, string>;
}

export function resolveTarget(deps: Deps, opts: { manifest?: string; tree?: string | null; treeDirs?: Record<string, string> }): Target {
  const file = findManifest(deps.cwd, opts.manifest, deps.pins);
  // A manifest in a pinned environment repository whose folder is another one now is never read (roadmap 5.5a).
  if (deps.pins) checkFolderPin(deps.pins, path.dirname(file));
  const manifest = loadManifest(file);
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
  parts: { repository: string; dir: string; source: string; role: string; missing?: true }[];
  services: string[];
  routes: { path: string; service: string; port: number }[];
  databases: { name: string; database: string; template: string; server: string }[];
  clocks: Clocks;
  maximum: string | null;
  links: { from: string; to: string }[];
  switches: { name: string; kind: string; value: string; values: readonly string[]; source: string; detail: string }[];
  weight: Weight;
  leftOut: string[];
  dependencies: { service: string; manager: string; path: string; cache: string }[];
  dataClass: string;
  dataClassSource: string;
  template: { inputs: string[]; build: string } | null;
  effects: ReturnType<typeof effectsView>;
  /** Untouched 2.2: external networks only one service of the environment joins; their peers lived outside the stack. */
  networks: { network: string; services: string[] }[];
  /** Untouched 1.2: where each file delivery goes, `mount` (a container path) or `tree` (a host tool's file, only where git ignores it). */
  files: { service: string; path: string; how: "mount" | "tree"; target: string | null }[];
  /** Untouched 1.3: the manifest's mounts; a mounted file shadows what the image or the tree has at that path. */
  mounts: { service: string; target: string }[];
  /** Per repository what would run (1.2): folder, origin, HEAD, dirtiness, role. */
  sources: SourceRecord["repositories"];
}

/**
 * A saved record whose required repository runs from its main checkout although the environment is a tree's
 * (a record written before 1.1, or a role changed since): its start by id is refused like a start by tree.
 */
function roleCheck(rec: EnvRecord): string | null {
  if (rec.tree === "main") return null;
  const roles = rolesOf(loadManifestOr(rec));
  const gone = Object.entries(rec.trees).filter(([k, t]) => t.source === "main" && (roles[k] ?? "required") === "required").map(([k]) => k);
  return gone.length ? `${rec.id} would run ${gone.join(", ")} from the main checkout, not from the tree ${rec.tree}; start it from the tree (agent-environment up --tree ${rec.tree}) or mark ${gone.length === 1 ? "the repository" : "them"} role: dependency` : null;
}

/** Each repository's role; a manifest that cannot be read leaves every one required. */
function rolesOf(m: Manifest | null): Record<string, "required" | "dependency"> {
  return m ? Object.fromEntries(Object.entries(m.repositories).map(([k, r]) => [k, r.role ?? "required"])) : {};
}

/** The opening rules of a project's lifetime (roadmap 3.7). */
export function rulesOf(env: Env, m: Manifest | null): LifetimeRules {
  return { maximum: m?.lifetimeMaximum ?? null, defaultLifetime: m?.lifetime.lifetime ?? readSettings(env).clocks.lifetime ?? BUILT_IN.lifetime };
}

/** What `up` would start, under which names and on which port; writes nothing. */
export function plan(env: Env, deps: Deps, t: Target, forFlag: string | undefined, services: string[], model: Record<string, Record<string, unknown>> = {}, switchFlags: Record<string, string> = {}, networks: Record<string, unknown> = {}): PlanView {
  const existing = readState(env, t.id);
  const reserved = slotOf(env, t.id);
  const slot = reserved ?? predictSlot(env, t.id);
  const port = existing?.port ?? portOf(env, slot);
  const trees = resolveTrees(t.manifest, t.tree, t.treeDirs, deps.cwd);
  const sw = resolveSwitches(t.manifest, existing ? { values: existing.switches, sources: existing.switchSources ?? {} } : null, trees, switchFlags, deps.changes ?? gitChanges);
  const switchRows = Object.entries(t.manifest.switches).map(([name, s]) => ({ name, kind: s.kind, value: sw.values[name] as string, values: s.values, source: sw.sources[name]?.source ?? "default", detail: sw.sources[name]?.detail ?? "" }));
  const sel = planSelection(t.manifest, model, sw.values);
  const dc = dataClassOf(t.manifest);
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
    parts: Object.entries(trees).map(([repository, v]) => ({ repository, dir: v.dir, source: v.source, role: v.role, ...(v.missing ? { missing: true } : {}) })),
    services: services.filter((x) => !sel.leftOut.includes(x)),
    routes: t.manifest.gateway.routes.filter((r) => !sel.leftOut.includes(r.service)).map((r) => ({ path: r.path, service: r.service, port: r.port })),
    databases: t.manifest.data.databases.map((d) => ({ name: d.name, database: databaseName(t.manifest.project, slot, d.name), template: t.manifest.data.server?.template ?? "", server: t.manifest.data.server?.container ?? "" })),
    clocks,
    maximum: t.manifest.lifetimeMaximum,
    links: t.manifest.links.filter((l) => !sel.leftOut.includes(l.from) && !sel.leftOut.includes(l.to)).map((l) => ({ from: l.from, to: l.to })),
    switches: switchRows,
    weight: weightView(weightOfPlan(switchRows)),
    leftOut: sel.leftOut,
    dependencies: Object.entries(t.manifest.dependencies).map(([service, d]) => ({ service, manager: d.manager, path: d.path, cache: cacheVolume(d.manager) })),
    dataClass: dc.class,
    dataClassSource: dc.source,
    template: t.manifest.data.template ? { inputs: t.manifest.data.template.inputs, build: `${t.manifest.data.template.build.service}: ${t.manifest.data.template.build.command.join(" ")}` } : null,
    effects: effectsView(t.manifest),
    networks: externalNetworkNotes({ services: model, networks }, new Set([...sel.leftOut, ...t.manifest.data.databases.map((d) => d.replaces).filter((x): x is string => x !== null)])),
    files: Object.entries(t.manifest.env).flatMap(([service, spec]) => {
      if (spec.deliver.kind !== "file") return [];
      const base = spec.repository ? (trees[spec.repository]?.dir ?? t.manifest.dir) : t.manifest.dir;
      const treePath = path.join(base, spec.deliver.path);
      const composeDir = t.manifest.compose.repository ? (trees[t.manifest.compose.repository]?.dir ?? t.manifest.dir) : t.manifest.dir;
      const target = spec.deliver.host ? null : containerPathFor({ volumes: longVolumes(model[service]?.volumes, composeDir) }, treePath);
      return [{ service, path: treePath, how: target === null ? ("tree" as const) : ("mount" as const), target }];
    }),
    mounts: Object.entries(t.manifest.mounts).flatMap(([service, list]) => list.map((x) => ({ service, target: x.target }))),
    sources: repositorySources(treeRecord(trees), rolesOf(t.manifest), deps.heads ?? gitHeads),
  };
}

/** Compose's short volume syntax (`./api:/app`) as the long form plan compares against, sources resolved from `dir`. */
function longVolumes(v: unknown, dir: string): Record<string, unknown>[] {
  if (!Array.isArray(v)) return [];
  return v.flatMap((x) => {
    if (x && typeof x === "object") {
      const o = x as Record<string, unknown>;
      return o.type === "bind" && typeof o.source === "string" ? [{ ...o, source: path.resolve(dir, o.source) }] : [o];
    }
    if (typeof x !== "string") return [];
    const parts = x.split(":");
    const src = parts.length >= 2 && /^[A-Za-z]$/.test(parts[0] as string) ? `${parts.shift()}:${parts.shift()}` : (parts.shift() as string);
    const target = parts[0];
    if (!target) return [];
    const bind = src.startsWith(".") || src.startsWith("/") || src.startsWith("~") || /^[A-Za-z]:/.test(src);
    return [bind ? { type: "bind", source: path.resolve(dir, src), target } : { type: "volume", source: src, target }];
  });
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
export async function begin(env: Env, deps: Deps, kind: "up" | "start", t: Target | null, id: string, forFlag: string | undefined, switchFlags: Record<string, string> = {}): Promise<Begun> {
  const home = openHome(env) as string;
  return withLock(layout(home).envLock(id), { what: `environment ${id}`, waitMs: 15_000 }, async () => {
    const now = deps.now();
    const existing = readState(env, id);
    // The record as read, for a start refused below (tree 4.7): what follows changes parts of `existing` in place.
    const before = existing ? structuredClone(existing) : null;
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
      let trees = existing.trees;
      if (t && t.id === id) {
        const resolved = resolveTrees(t.manifest, t.tree, t.treeDirs, deps.cwd);
        requireTrees(t.manifest, t.tree, resolved);
        trees = treeRecord(resolved);
      }
      else if (roleCheck(existing)) throw usage(roleCheck(existing) as string);
      rec = { ...existing, clocks, state: "starting", reason: null, trees };
    } else {
      if (!t) throw failed(`no environment ${id}`);
      const resolved = resolveTrees(t.manifest, t.tree, t.treeDirs, deps.cwd);
      requireTrees(t.manifest, t.tree, resolved);
      const trees = treeRecord(resolved);
      const slot = await reserveSlot(env, id, now, deps.guard);
      const port = portOf(env, slot);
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
        switches: {},
        switchSources: {},
        bind: { address: "127.0.0.1", shared: false },
        share: null,
        op: null,
        created: now.toISOString(),
        updated: now.toISOString(),
      };
    }
    if (Object.keys(switchFlags).length) {
      const values = { ...rec.switches };
      const sources = { ...(rec.switchSources ?? {}) };
      for (const [k, v] of Object.entries(switchFlags)) {
        values[k] = v;
        sources[k] = { source: "hand", detail: "set with --switch" };
      }
      rec = { ...rec, switches: values, switchSources: sources };
    }
    // What runs (1.2): read now, before the start; runUp reads it again before the containers start.
    const roleManifest = t && t.id === id ? t.manifest : existing ? loadManifestOr(existing) : null;
    rec = { ...rec, sources: { repositories: repositorySources(rec.trees, rolesOf(roleManifest), deps.heads ?? gitHeads), mounts: rec.sources?.mounts ?? [], builds: rec.sources?.builds ?? [], plannedAt: now.toISOString() } };
    // Tree 4.7: where Agent Nexus's removal claim on each folder would be, found now; read after the record is written,
    // so a removal that reads status after its claim sees this start, or this start sees the claim (or the tree gone).
    const targets = Object.values(rec.trees).flatMap((tr) => claimTargets(tr.dir));
    // A folder the environment leaves stays named until this start ends, so a removal never sees it unnamed meanwhile.
    const kept = new Set(Object.values(rec.trees).map((tr) => tr.dir));
    // Accumulated: a retry after a failed move still holds what the start before it held.
    const holding = existing ? [...new Set([...(existing.holding ?? []), ...Object.values(existing.trees).map((tr) => tr.dir)])].filter((d) => !kept.has(d)) : [];
    const plain: EnvRecord = { ...rec };
    delete plain.holding;
    const op = createOp(env, kind, id, now, deps.guard);
    // 1.2: a progress left on the record is a start cut off (a start that ended removed it); this one continues from it.
    const cut = existing?.progress;
    const progress: Progress = { op: op.id, done: ["reserve"], at: now.toISOString(), ...(cut ? { from: { op: cut.op, done: cut.done, at: cut.at } } : {}) };
    rec = writeState(env, { ...plain, op: op.id, progress, ...(holding.length ? { holding } : {}) }, now, deps.guard);
    deps.step?.("recorded");
    const refusal = targets.map((tg) => claimOn(tg, now)).find((why) => why !== null);
    if (refusal) {
      // The record first, then the operation: a start cut off in between leaves a running operation whose process is
      // gone, which every reader settles as failed, never a `starting` record no reader repairs.
      if (before) writeState(env, before, now, deps.guard);
      else {
        removeStateDir(env, id);
        await releaseSlot(env, id, deps.guard);
      }
      writeOp(env, { ...op, state: "failed", ended: now.toISOString(), error: refusal }, deps.guard);
      throw busy(`${id} is not started: ${refusal}`);
    }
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

/**
 * The environment's networks Compose makes again on the next create: one of its own (its id label) whose labels
 * differ from the overlay's (the lifetime's deadline is one). A network that does not exist yet has nothing on it; one
 * another stack owns under that name is never touched (Compose refuses it).
 */
async function remadeNetworks(engine: Engine, ov: { networks?: Record<string, { external?: boolean; labels?: Record<string, string> } | null> }, composeProject: string, envId: string): Promise<string[]> {
  const out: string[] = [];
  for (const [k, v] of Object.entries(ov.networks ?? {})) {
    if (v?.external) continue;
    const name = `${composeProject}_${k}`;
    const r = await engine.run(["network", "inspect", name, "--format", "{{json .Labels}}"]);
    if (r.code !== 0) continue;
    let have: Record<string, string> | null = null;
    try {
      have = JSON.parse(r.stdout.trim() || "null") as Record<string, string> | null;
    } catch {
      have = null;
    }
    if (have?.[L.id] !== envId) continue;
    if (Object.entries(v?.labels ?? {}).some(([key, val]) => have[key] !== val)) out.push(name);
  }
  return out;
}

function serverPassword(m: Manifest): string | null {
  const s = m.data.server;
  if (!s?.passwordSecret) return null;
  const main = m.repositories[m.compose.repository ?? mainRepo(m)]?.path ?? m.dir;
  return readSecrets(main, [s.passwordSecret], "data.server.password_secret")[s.passwordSecret] as string;
}

export type Emit = (e: OpEvent) => void;

const TRIP = "the shared Git state changed";
const tripMessage = (paths: readonly string[], stopped = true): string => `${TRIP} while the environment started (${paths.join(", ")}); ${stopped ? "the environment is stopped, " : ""}nothing was restored; check what wrote there before starting it again`;

const dbCoordinates = (m: Manifest, rec: EnvRecord): DbCoordinates[] => {
  const server = m.data.server;
  return m.data.databases.map((d) => ({ name: d.name, database: databaseName(rec.project, rec.slot, d.name), host: server?.container ?? "", port: server ? STRATEGIES[server.engine].port : 0 }));
};

interface Prepared {
  t: ComposeTarget;
  model: Record<string, any>;
  sel: SelectionPlan;
  rendered: RenderResult;
  ov: Record<string, any>;
  gatewayConf: string;
  /** Untouched 1.2: what this start keeps in the trees (recorded before it is made) and the tree files to write. */
  treeRecord: TreeFile[];
  stubs: TreeFile[];
  treeFiles: (TreeFile & { text: string })[];
}

/** Each repository's main checkout and the folder this environment runs it from. */
const repositoryTrees = (m: Manifest, rec: EnvRecord): Record<string, { main: string; dir: string }> =>
  Object.fromEntries(Object.entries(m.repositories).map(([k, r]) => [k, { main: fs.existsSync(r.path) ? fs.realpathSync.native(r.path) : r.path, dir: rec.trees[k]?.dir ?? r.path }]));

/** The manifest's Compose files: named from the compose repository's main checkout, each read with its own repository's paths (untouched 2.4). */
function projectFiles(m: Manifest, trees: Record<string, { main: string; dir: string }>) {
  const repo = m.compose.repository;
  return composeFiles(m.compose.files, repo ? (trees[repo]?.main ?? m.dir) : m.dir, trees, repo !== null);
}

/** The project's services as Compose read them, without the ones a shared database server replaces. */
const ownServices = (m: Manifest, model: Record<string, any>): Record<string, any> => {
  const replaced = new Set(m.data.databases.map((d) => d.replaces));
  return Object.fromEntries(Object.entries((model.services ?? {}) as Record<string, any>).filter(([k]) => !replaced.has(k)));
};

/**
 * Render the values for `sw`, read the project's model, refuse an impossible
 * selection, and build the overlay and the gateway's routes (nothing written
 * but the rendered env files). `model` may be given when it was read already.
 */
async function prepare(env: Env, deps: Deps, rec: EnvRecord, m: Manifest, sw: SwitchState, model?: Record<string, any>, onRendered?: (r: RenderResult) => void): Promise<Prepared> {
  const home = openHome(env) as string;
  const t = target(env, rec, m);
  let sel: SelectionPlan | null = model ? planSelection(m, ownServices(m, model), sw.values) : null;
  const trees = Object.fromEntries(Object.entries(rec.trees).map(([k, v]) => [k, { dir: v.dir }]));
  const rendered = renderAll(
    { manifest: m, coords: { id: rec.id, project: rec.project, tree: rec.tree, slot: rec.slot, port: rec.port, url: rec.url, composeProject: rec.composeProject }, databases: dbCoordinates(m, rec), switches: sw.values, meanings: meaningsOf(m, sw.values), trees },
    layout(home).rendered(rec.id),
  );
  onRendered?.(rendered);
  const repoTrees = repositoryTrees(m, rec);
  model ??= await readModel(deps.engine, projectFiles(m, repoTrees), t.envFile);
  sel ??= planSelection(m, ownServices(m, model), sw.values);
  // The labels carry the clocks and the share deadline, the binding the running share:
  // a start and a switch recreate the gateway still shared (roadmap 8.2).
  const lab = labelsOf(rec);
  const bound = bindingFor(env, rec, deps.now());
  const conf = layout(home).gatewayConf(rec.id);
  const leftOut = new Set(sel.leftOut);
  const ovInputs = { manifest: m, composeProject: rec.composeProject, labels: lab, envFiles: rendered.envFiles, envKeys: rendered.keys, trees: repoTrees, gatewayConf: conf, binding: bound.binding, leftOut: sel.leftOut };
  // Untouched 1.2: a file delivery is mounted where a bind mount of its service holds its path (decided on the
  // overlay's moved bind sources), else it is a tree file for a host tool; mounts of the manifest join it.
  const placed = placeDeliveries(overlay(model, { ...ovInputs, mounts: rendered.mounts }), rendered.deliveries);
  const mounts: Record<string, RenderedMount[]> = { ...rendered.mounts };
  for (const [svc, list] of Object.entries(placed.mounts)) mounts[svc] = [...(mounts[svc] ?? []), ...list];
  const ov = overlay(model, { ...ovInputs, mounts });
  const treeDirs = Object.values(rec.trees).map((tr) => tr.dir);
  const stubbed = stubsFor(mountPointsInTrees(ov, treeDirs));
  const dirOf = (d: { treePath: string }): string => path.dirname(d.treePath);
  const written = treeFilesFor(placed.tree, dirOf, rec.files);
  refuseTreeWrites([...stubbed.refusals, ...written.refusals]);
  const fresh = new Map<string, TreeFile>();
  for (const f of rec.files) fresh.set(f.path, f);
  for (const f of [...stubbed.stubs, ...written.files]) fresh.set(f.path, { path: f.path, sha256: f.sha256, kind: f.kind ?? "file" });
  return { t, model, sel, rendered, ov, gatewayConf: nginxConf(m.gateway.routes.filter((r) => !leftOut.has(r.service)), { auth: bound.share ? { realm: `agent-environment ${rec.id}` } : null }), treeRecord: [...fresh.values()], stubs: stubbed.stubs, treeFiles: written.files };
}

/** Joins (and leaves) main-stack containers to the environment's networks, like the database server. */
async function syncJoins(deps: Deps, overlayFile: string, composeProject: string, before: readonly string[], after: readonly string[]): Promise<void> {
  const nets = overlayNetworks(overlayFile, composeProject);
  for (const c of before.filter((x) => !after.includes(x))) for (const n of nets) await disconnectServer(deps.engine, c, n);
  for (const c of after) for (const n of nets) await connectServer(deps.engine, c, n);
}

/** Shared download caches (roadmap 6.4): created once, labelled as caches, never as an environment's. */
async function ensureCaches(deps: Deps, m: Manifest): Promise<void> {
  for (const mgr of new Set(Object.values(m.dependencies).map((d) => d.manager))) {
    await must(deps.engine, ["volume", "create", "--label", `${CACHE_LABEL}=${mgr}`, cacheVolume(mgr)], `making the shared ${mgr} cache`);
  }
}

/** The work behind an up or start operation. Never throws: the outcome is in the state and the operation record. */
export async function runUp(env: Env, deps: Deps, id: string, opId: string, emit: Emit): Promise<EnvRecord> {
  const home = openHome(env) as string;
  let rec = mustState(env, id);
  const event = (name: string, status: OpEvent["status"], detail = ""): void => emit(appendEvent(env, { op: opId, at: deps.now().toISOString(), step: name, status, detail }, deps.guard));
  // 1.2: each finished step is recorded on the state as it ends, so a start cut off after it is continued from the record.
  const step = (name: string, status: OpEvent["status"], detail = ""): void => {
    event(name, status, detail);
    if (status !== "done") return;
    const cur = mustState(env, id);
    const pr = cur.progress?.op === opId ? cur.progress : { op: opId, done: [], at: deps.now().toISOString() };
    rec = writeState(env, { ...rec, progress: { ...pr, done: [...pr.done, name] } }, deps.now(), deps.guard);
  };
  const finish = (state: OpRecord["state"], error: string | null): void => {
    // A start that ended (ready, degraded or failed) leaves no progress: only a cut-off one does.
    const cur = readState(env, id);
    if (cur?.progress) {
      const done: EnvRecord = { ...cur };
      delete done.progress;
      writeState(env, done, deps.now(), deps.guard);
    }
    const op = readOp(env, opId);
    if (op) writeOp(env, { ...op, state, ended: deps.now().toISOString(), error }, deps.guard);
  };
  let current = "load";
  let gitBefore: Map<string, ReturnType<typeof protectedGitState>> | null = null;
  const trip = (): string[] => (gitBefore ? tripwire(gitBefore, new Map([...gitBefore.keys()].map((d) => [d, protectedGitState(d)] as const))) : []);
  const from = rec.progress?.op === opId ? rec.progress.from : undefined;
  try {
    if (from) event("resume", "info", `operation ${from.op} was cut off after ${from.done.join(", ")} (${from.at}); this start continues from the record: slot ${rec.slot}, its trees, files and databases are kept, and every step checks what is there before it acts`);
    const m = loadManifest(rec.manifest);
    const server = m.data.server;
    const dbs = dbCoordinates(m, rec);
    // 1.5: a docker command a killed process left running against this Compose project or a database of it is waited
    // for before anything here acts, and never run beside: no second command meets it.
    current = "wait";
    // 1.6: and a one-off container of the project whose `docker compose run` client died with it (a template build's
    // seed): the engine still runs it on the project's network, which the create would make again under it.
    await waitFor(id, async () => [...leftWaiting(env, deps.now(), rec.composeProject, [...new Set([...dbs.map((d) => d.database), ...databasesOf(rec)])]), ...(await oneOffsIn(deps.engine, rec.composeProject, m.data.template?.build ?? null))], deps, (l) => event("wait", "info", l));
    current = "load";
    const sw = resolveSwitches(m, { values: rec.switches, sources: rec.switchSources ?? {} }, rec.trees, {}, deps.changes ?? gitChanges);
    const dc = dataClassOf(m);
    rec = writeState(env, { ...rec, switches: sw.values, switchSources: sw.sources, dataClass: dc.class, dataClassSource: dc.source }, deps.now(), deps.guard);

    // The tripwire (untouched 1.1): the shared Git state of every tree, read now and again once the containers ran.
    gitBefore = new Map(Object.values(rec.trees).map((tr) => [tr.dir, protectedGitState(tr.dir)] as const));

    current = "render";
    step(current, "start");
    const bound = bindingFor(env, rec, deps.now());
    if (!bound.share && (rec.share || rec.bind.shared)) {
      dropCredential(env, id);
      rec = writeState(env, { ...rec, bind: { address: "127.0.0.1", shared: false }, share: null, clocks: endShare(rec.clocks) }, deps.now(), deps.guard);
    }
    const switched = Object.entries(sw.values).map(([k, v]) => `${k} ${v}`);
    const p = await prepare(env, deps, rec, m, sw, undefined, (r) => {
      rec = writeState(env, { ...rec, secretKeys: [...new Set(r.secretKeys)].sort() }, deps.now(), deps.guard);
      step(current, "done", `${Object.keys(r.envFiles).length} env file(s) in the home${r.deliveries.length ? `, ${r.deliveries.length} file deliver${r.deliveries.length === 1 ? "y" : "ies"}` : ""}; ${rec.secretKeys.length} secret key(s) by name${switched.length ? `; ${switched.join(", ")}` : ""}`);
      current = "model";
      step(current, "start");
    });
    // Recorded first, then made: a crash in between leaves a record `remove` reads, never a file nobody owns.
    rec = writeState(env, { ...rec, files: p.treeRecord }, deps.now(), deps.guard);
    const made = materialize(p.stubs, p.treeFiles, deps.guard);
    if (made.notOurs.length) rec = writeState(env, { ...rec, files: rec.files.filter((f) => !made.notOurs.includes(f.path)) }, deps.now(), deps.guard);
    writeGuarded("environment.gateway", layout(home).gatewayConf(id), p.gatewayConf, deps.guard);
    writeGuarded("environment.overlay", p.t.overlay, `${JSON.stringify(p.ov, null, 2)}\n`, deps.guard);
    await validateOverlay(deps.engine, p.t, id);
    rec = writeState(env, { ...rec, sources: withRendered(rec, p.ov.services) }, deps.now(), deps.guard);
    step(current, "done", `${Object.keys(p.ov.services).length} service(s), gateway on 127.0.0.1:${rec.port}${bound.share ? `, shared on ${bound.share.address} until ${bound.share.until}` : ""}${p.sel.leftOut.length ? `; left out by switches: ${p.sel.leftOut.join(", ")}` : ""}`);

    current = "create";
    step(current, "start");
    await ensureCaches(deps, m);
    // Compose makes a network again when its labels changed, and the lifetime's deadline is one, so on every start. A
    // container joined from outside (a database server the manifest or the record names, a main-stack join) keeps it in
    // use and the start fails; they leave first, as before `down`, and join again below (syncJoins, the data step).
    // Only from a network Compose makes again: an unchanged one keeps its endpoints, so a repeated `up` takes nothing away.
    const outside = [...new Set([...(server ? [server.container] : []), ...rec.databases.map((d) => d.server), ...(rec.joined ?? [])])];
    const left: [container: string, network: string][] = [];
    for (const n of outside.length ? await remadeNetworks(deps.engine, p.ov, rec.composeProject, id) : []) for (const c of outside) if (await disconnectServer(deps.engine, c, n)) left.push([c, n]);
    try {
      await must(deps.engine, composeArgs(p.t, "up", "--no-start", "--remove-orphans"), "creating the containers", { timeoutMs: 1_800_000 });
      // Recorded before they join: a start cut off in between still names them, so the next one lets them leave.
      rec = writeState(env, { ...rec, joined: [...new Set([...(rec.joined ?? []), ...p.sel.joins])] }, deps.now(), deps.guard);
      await syncJoins(deps, p.t.overlay, rec.composeProject, rec.joined ?? [], p.sel.joins);
    } catch (e) {
      // Containers of the start before may still run: exactly what left joins again, and what cannot is named.
      const lost: string[] = [];
      for (const [c, n] of left) await connectServer(deps.engine, c, n).catch(() => lost.push(`${c} on ${n}`));
      if (lost.length) step(current, "info", `not joined again after the failure: ${lost.join(", ")}`);
      throw e;
    }
    rec = writeState(env, { ...rec, joined: p.sel.joins }, deps.now(), deps.guard);
    step(current, "done", p.sel.joins.length ? `joined from the main stack: ${p.sel.joins.join(", ")}` : "");

    if (server && m.data.databases.length) {
      current = "data";
      step(current, "start");
      const password = serverPassword(m);
      for (const n of overlayNetworks(p.t.overlay, rec.composeProject)) await connectServer(deps.engine, server.container, n);
      let source = server.template;
      let key: string | null = null;
      let note = "";
      if (m.data.template) {
        const e = await ensureTemplate({ env, engine: deps.engine, manifest: m, trees: rec.trees, compose: p.t, password, envId: id, now: deps.now, guard: deps.guard, waitLeft: (db, seeds) => waitFor(id, async () => [...leftWaiting(env, deps.now(), null, [db]), ...(await seeds())], deps, (l) => step(current, "info", l)) });
        source = e.database;
        key = e.key;
        const why = e.unfinished ? `an earlier build of ${e.database} did not finish (no record of it); dropped it and ` : "";
        note = e.built ? `${why}built the template ${e.database} from the seed${e.dropped.length ? ` (dropped ${e.dropped.join(", ")})` : ""}; ` : `the template ${e.database} is current; `;
      }
      const strategy = STRATEGIES[server.engine];
      const made: string[] = [];
      const said: string[] = [];
      let copy: string | null = rec.template?.copy ?? null;
      const marks = (list: NonNullable<EnvRecord["copying"]>): EnvRecord => {
        const next: EnvRecord = { ...rec, copying: list };
        if (!list.length) delete next.copying;
        return writeState(env, next, deps.now(), deps.guard);
      };
      for (const d of dbs) {
        const ctx = { engine: deps.engine, server, database: d.database, template: source, password };
        const mark = (rec.copying ?? []).find((c) => c.database === d.database);
        const others = (rec.copying ?? []).filter((c) => c.database !== d.database);
        // 1.5: the client of a copy that was cut off may still work in the server container (it outlives its docker
        // exec); the copy is checked, dropped or made again only once it is gone.
        if (mark) {
          let unread = false;
          await waitFor(id, async () => (await clientsOn(ctx))?.map((c) => clientWaiting(server.container, d.database, c, Date.parse(mark.at) + DATA_TIMEOUT_MS)) ?? ((unread = true), []), deps, (l) => step(current, "info", l));
          // Said, not refused: a server that cannot be read would otherwise never let its environment start or go.
          if (unread) step(current, "info", unreadable(server.container, d.database));
        }
        if (await strategy.exists(ctx)) {
          if (!mark) continue;
          // 1.2: a copy that was cut off is checked against what it was copied from, never trusted and never copied blindly again.
          const w = await strategy.whole({ ...ctx, template: mark.from });
          if (w.whole) {
            said.push(`checked: the copy into ${d.database} cut off by operation ${mark.op} is whole (${w.detail}); kept`);
            rec = marks(others);
            continue;
          }
          said.push(`made again: the copy from ${mark.from} cut off by operation ${mark.op} at ${mark.at} is not whole (${w.detail})`);
          await strategy.drop(ctx);
        }
        // Recorded first, then made: a start cut off while it copies leaves the mark the next start checks.
        rec = marks([...others, { database: d.database, from: source, op: opId, at: deps.now().toISOString() }]);
        copy = await strategy.create(ctx);
        made.push(d.database);
        rec = marks(others);
      }
      // 4.1: where the data came from and when; a database that existed keeps the time it was made.
      // Databases that existed keep the record of what they were copied from; a record from before 4.1 says no time rather than a wrong one.
      const kept = rec.template;
      const template = made.length || !kept ? { database: source, key, copy, createdAt: deps.now().toISOString(), source: (m.data.template ? "seed" : "server-template") as "seed" | "server-template" } : kept;
      rec = writeState(env, { ...rec, databases: dbs.map((d) => ({ name: d.name, database: d.database, engine: server.engine, server: server.container })), template }, deps.now(), deps.guard);
      step(current, "done", `${note}${said.length ? `${said.join("; ")}; ` : ""}${made.length ? `created ${made.join(", ")} from ${source} (${copy})` : "databases exist already"}`);
    }

    current = "start";
    step(current, "start");
    // A tree whose HEAD moved since the plan is planned again (1.2): the start runs what the record names.
    const heads = repositorySources(rec.trees, rolesOf(m), deps.heads ?? gitHeads);
    const moved = movedHeads(rec.sources?.repositories ?? [], heads);
    let started = p;
    if (moved.length) {
      step(current, "info", `HEAD moved in ${moved.join(", ")} since the plan; planned again`);
      started = await prepare(env, deps, rec, m, sw);
      writeGuarded("environment.gateway", layout(home).gatewayConf(id), started.gatewayConf, deps.guard);
      writeGuarded("environment.overlay", started.t.overlay, `${JSON.stringify(started.ov, null, 2)}\n`, deps.guard);
      await validateOverlay(deps.engine, started.t, id);
    }
    rec = writeState(env, { ...rec, sources: { ...withRendered(rec, started.ov.services), repositories: heads, plannedAt: moved.length ? deps.now().toISOString() : (rec.sources?.plannedAt ?? deps.now().toISOString()) } }, deps.now(), deps.guard);
    await must(deps.engine, composeArgs(started.t, "up", "-d", "--remove-orphans"), "starting the containers", { timeoutMs: 1_800_000 });
    rec = writeState(env, { ...rec, sources: { ...(rec.sources as SourceRecord), builds: await withImages(deps, started.t, (rec.sources as SourceRecord).builds) } }, deps.now(), deps.guard);
    step(current, "done");

    current = "probe";
    step(current, "start");
    rec = await probeAll(env, deps, rec, m, started.t, started.sel, (d) => step(current, "info", d));
    // Read after readiness too: a service that writes there while it comes up is caught as well.
    const tripped = trip();
    if (tripped.length) {
      // Decision U-D4: the run stops, the evidence stays, the paths are named, nothing is restored on its own.
      await must(deps.engine, composeArgs(started.t, "stop"), "stopping after a change to the shared Git state", { timeoutMs: 300_000 });
      throw refused(tripMessage(tripped), { paths: tripped });
    }
    step(current, rec.state === "ready" ? "done" : "failed", rec.state === "ready" ? `ready at ${rec.url}` : (rec.reason as string));
    finish(rec.state === "ready" ? "done" : "failed", rec.state === "ready" ? null : rec.reason);
    return rec;
  } catch (e) {
    if (e instanceof LeftRunningError) {
      // 1.5: refused beside a command still running; nothing of it was touched. The record stays one a start continues
      // from: refused before it acted, the cut-off start's progress is put back, so the next start says what it continues.
      step(current, "failed", e.message);
      const cur: EnvRecord = { ...mustState(env, id), state: "failed", reason: `${current}: ${e.message}` };
      if (current === "wait" && from) cur.progress = { op: from.op, done: from.done, at: from.at };
      rec = writeState(env, cur, deps.now(), deps.guard);
      const op = readOp(env, opId);
      if (op) writeOp(env, { ...op, state: "failed", ended: deps.now().toISOString(), error: e.message }, deps.guard);
      return rec;
    }
    let msg = e instanceof EngineFailure || e instanceof EnvError ? e.message : `unexpected: ${(e as Error).message}`;
    // A start that failed after changing the shared Git state still names it; nothing was restored.
    const tripped = msg.startsWith(TRIP) ? [] : trip();
    if (tripped.length) msg = `${msg}; ${tripMessage(tripped, false)}`;
    step(current, "failed", msg);
    // A failed start keeps `holding`: containers of the earlier start may still use those folders until a stop or a start.
    rec = writeState(env, { ...mustState(env, id), state: "failed", reason: `${current}: ${msg}` }, deps.now(), deps.guard);
    finish("failed", msg);
    return rec;
  }
}

/** The record's sources with the rendered services' binds, build contexts and build inputs. */
function withRendered(rec: EnvRecord, services: Record<string, any>): SourceRecord {
  const trees = Object.fromEntries(Object.entries(rec.trees).map(([k, v]) => [k, { dir: v.dir }]));
  return { repositories: rec.sources?.repositories ?? [], plannedAt: rec.sources?.plannedAt ?? new Date(0).toISOString(), mounts: mountSources(services, trees), builds: buildSources(services) };
}

/** The image each built service's container runs (1.3); a service the engine does not name keeps null. */
async function withImages(deps: Deps, t: ComposeTarget, builds: SourceRecord["builds"]): Promise<SourceRecord["builds"]> {
  if (!builds.length) return builds;
  try {
    const ps = await deps.engine.run(composeArgs(t, "ps", "-a", "--format", "json"));
    if (ps.code !== 0) return builds;
    const rows = ps.stdout.trim().startsWith("[") ? (JSON.parse(ps.stdout) as Record<string, unknown>[]) : ps.stdout.split("\n").filter(Boolean).map((l) => JSON.parse(l) as Record<string, unknown>);
    const ids = new Map(rows.map((r) => [String(r.Service ?? ""), String(r.ID ?? "")]));
    const out = [];
    for (const b of builds) {
      const cid = ids.get(b.service);
      if (!cid) {
        out.push(b);
        continue;
      }
      const i = await deps.engine.run(["inspect", "--format", "{{.Image}}", cid]);
      const image = i.code === 0 && /^sha256:[0-9a-f]{64}$/.test(i.stdout.trim()) ? i.stdout.trim() : null;
      out.push({ ...b, image });
    }
    return out;
  } catch {
    return builds;
  }
}

/** Probes the links between parts that run, then the gateway; ready only when every one answered. */
async function probeAll(env: Env, deps: Deps, rec: EnvRecord, m: Manifest, t: ComposeTarget, sel: Pick<SelectionPlan, "leftOut">, info: (detail: string) => void): Promise<EnvRecord> {
  const clock = { now: deps.now, sleep: deps.sleep };
  const results = [];
  for (const l of m.links) {
    if (sel.leftOut.includes(l.from) || sel.leftOut.includes(l.to)) continue;
    const r = await probeLink(deps.engine, t, l, clock);
    results.push(r);
    info(`${l.from} → ${l.to}: ${r.ok ? "answered" : `broken (${r.detail})`}`);
  }
  const gw = await probeGateway(deps.http, rec.url, clock);
  results.push(gw);
  info(`gateway ${rec.url}: ${gw.ok ? gw.detail : `broken (${gw.detail})`}`);
  const broken = results.filter((r) => !r.ok);
  const at = deps.now().toISOString();
  // Three statements (2.2): reachable is today's probe; verified is the project's own checks, run only on a reachable environment.
  const reachable = { ok: broken.length === 0, at, detail: broken.length ? `broken: ${broken.map((b) => `${b.from} → ${b.to}`).join(", ")}` : `every link and the gateway answered` };
  let verified: EnvRecord["verified"] = null;
  if (m.checks.length) {
    if (!reachable.ok) verified = { ok: false, at, checks: [], detail: "not checked: the environment is not reachable" };
    else {
      const checks = await runChecks(deps.check ?? fetchCheck, rec.url, m.checks, clock);
      for (const c of checks) info(`check ${c.path}: ${c.ok ? c.detail : `failed (${c.detail})`}${c.required ? "" : " (optional)"}`);
      const red = checks.filter((c) => c.required && !c.ok);
      verified = { ok: red.length === 0, at: deps.now().toISOString(), checks, detail: red.length ? `failed: ${red.map((c) => `${c.path} (${c.detail})`).join(", ")}` : `${checks.filter((c) => c.required).length} required check(s) passed` };
    }
  }
  // 1.4: which commit the built assets come from, read through the gateway once; a watcher is never read.
  const assets = reachable.ok ? await readMarkers(deps.check ?? fetchCheck, rec.url, m, rec.switches, rec.sources?.repositories ?? []) : [];
  for (const a of assets) if (a.state !== "watch") info(`assets ${a.switch}: ${a.detail}`);
  const failedChecks = verified && !verified.ok && reachable.ok ? verified.checks.filter((c) => c.required && !c.ok) : [];
  const state = !reachable.ok || failedChecks.length ? "degraded" : "ready";
  const reason = !reachable.ok ? reachable.detail : failedChecks.length ? `check failed: ${failedChecks.map((c) => `${c.path} (${c.detail})`).join(", ")}` : null;
  return writeState(env, { ...rec, holding: undefined, links: results, reachable, verified, ...(assets.length ? { assets } : {}), state, reason }, deps.now(), deps.guard);
}

/** Every database an environment owns or a cut-off start of it began to copy. */
const databasesOf = (rec: EnvRecord): string[] => [...new Set([...rec.databases.map((d) => d.database), ...(rec.copying ?? []).map((c) => c.database)])];

/** A step decided on a record read before the lock no longer holds for the record read under it (another process changed it). */
export class NoLongerDue extends Error {
  constructor(readonly id: string) {
    super(`${id} changed since it was read; nothing was done`);
  }
}

/** `still`: checked first on the record read under the lock; false throws NoLongerDue and nothing runs. */
/**
 * `gate` (default on): refuses while a docker command left running by a process that is gone names the environment's
 * Compose project or one of its databases (two-environments 1.5). Off only for a record-only write and for ending a
 * share, which never waits on a start's command (a share ends on time).
 */
export async function underEnvLock<T>(env: Env, deps: Deps, id: string, fn: (rec: EnvRecord) => Promise<T>, still?: (rec: EnvRecord) => boolean, waitMs = 15_000, gate = true): Promise<T> {
  const home = openHome(env) as string;
  return withLock(layout(home).envLock(id), { what: `environment ${id}`, waitMs }, async () => {
    const rec = mustState(env, id);
    if (still && !still(rec)) throw new NoLongerDue(id);
    const running = activeOp(env, rec.op, deps.now(), deps.guard);
    if (running) throw busy(`${id} has operation ${running.id} (${running.kind}) running; agent-environment up ${id} follows it`);
    if (gate) {
      refuseLeftOn(id, leftWaiting(env, deps.now(), rec.composeProject, databasesOf(rec)));
      // 1.6: a one-off container of the project whose client died (a template build's seed) still runs in the engine.
      refuseLeftOn(id, await oneOffsIn(deps.engine, rec.composeProject, loadManifestOr(rec)?.data.template?.build ?? null));
      // A copy's client may work on in the server container after its docker exec died (review of 1.5).
      const server = loadManifestOr(rec)?.data.server;
      if (server) {
        for (const database of databasesOf(rec)) {
          const ctx = { engine: deps.engine, server, database, password: null };
          refuseLeftOn(id, ((await clientsOn(ctx)) ?? []).map((c) => clientWaiting(server.container, database, c, 0)));
        }
      }
    }
    return fn(rec);
  });
}

export interface StopResult {
  id: string;
  state: string;
  retentionDeadline: string | null;
}

/** Stops the containers; slot, data and address stay. `reason` says who stopped it. */
export async function stopEnv(env: Env, deps: Deps, id: string, reason: string, still?: (rec: EnvRecord) => boolean): Promise<StopResult> {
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
    const next = writeState(env, { ...rec, holding: undefined, state: rec.state === "parked" ? "parked" : "stopped", reason, clocks, bind: { address: "127.0.0.1", shared: false }, share: null }, now, deps.guard);
    return { id, state: next.state, retentionDeadline: next.clocks.retention.deadline };
  }, still);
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
export async function removeEnv(env: Env, deps: Deps, id: string, data: boolean, caller: Caller | null, still?: (rec: EnvRecord) => boolean): Promise<RemoveResult> {
  if (data && caller) requirePerson(caller, "a removal that deletes data (--data)");
  const home = openHome(env) as string;
  return underEnvLock(env, deps, id, async (rec) => {
    const m = loadManifestOr(rec);
    const out: RemoveResult = { id, data, removed: { containers: [], networks: [], volumes: [], databases: [], files: [], slot: null }, kept: { volumes: !data, databases: [], files: [], slot: null } };
    const ov = layout(home).overlay(id);
    if (m && fs.existsSync(ov)) {
      const t = target(env, rec, m);
      for (const c of [...(m.data.server ? [m.data.server.container] : []), ...(rec.joined ?? [])]) for (const n of overlayNetworks(ov, rec.composeProject)) await disconnectServer(deps.engine, c, n);
      await must(deps.engine, composeArgs(t, "down", "--remove-orphans", ...(data ? ["-v"] : [])), `removing ${id}`, { timeoutMs: 600_000 });
    }
    for (const r of await removeLabelled(deps.engine, id, data)) {
      const list = r.kind === "container" ? out.removed.containers : r.kind === "network" ? out.removed.networks : out.removed.volumes;
      list.push(r.name);
    }
    // A start cut off during its copy recorded the database only as begun (`copying`): it is removed with the rest.
    const begun = (rec.copying ?? []).filter((c) => !rec.databases.some((d) => d.database === c.database));
    const server0 = m?.data.server;
    const owned = [...rec.databases, ...(server0 ? begun.map((c) => ({ name: c.database, database: c.database, engine: server0.engine, server: server0.container })) : [])];
    if (data) {
      const server = m?.data.server;
      for (const d of owned) {
        if (!server || server.container !== d.server) {
          out.kept.databases.push(d.database);
          continue;
        }
        await STRATEGIES[d.engine].drop({ engine: deps.engine, server, database: d.database, password: m ? serverPassword(m) : null });
        out.removed.databases.push(d.database);
      }
    } else out.kept.databases.push(...owned.map((d) => d.database));
    const tf = removeTreeFiles(rec.files);
    out.removed.files.push(...tf.removed);
    out.kept.files.push(...tf.kept);
    fs.rmSync(layout(home).rendered(id), { recursive: true, force: true });
    fs.rmSync(path.join(layout(home).env(id), "probe"), { recursive: true, force: true });
    fs.rmSync(ov, { force: true });
    fs.rmSync(path.dirname(layout(home).gatewayConf(id)), { recursive: true, force: true });
    if (data) {
      await releaseSlot(env, id, deps.guard);
      out.removed.slot = rec.slot;
      for (const op of opsOf(env, id)) removeOp(env, op);
      removeStateDir(env, id);
      // The project's last environment takes its built templates with it: no environment is left to copy them.
      if (m && !listStates(env).some((s) => s.project === rec.project)) out.removed.databases.push(...(await dropTemplates(env, deps.engine, m, serverPassword(m))));
    } else {
      out.kept.slot = rec.slot;
      writeState(env, { ...rec, holding: undefined, state: "parked", reason: "removed without its data", bind: { address: "127.0.0.1", shared: false }, share: null, files: tf.kept.map((p) => rec.files.find((f) => f.path === p)).filter((f): f is { path: string; sha256: string } => !!f), links: [], op: null, clocks: endShare(startRetention(rec.clocks, deps.now())) }, deps.now(), deps.guard);
    }
    return out;
  }, still);
}

export interface SwitchResult {
  id: string;
  switch: string;
  value: string;
  was: string;
  /** False when the environment does not run: the value is kept for its next start. */
  applied: boolean;
  /** Parts recreated because their rendered values or their definition changed. */
  restarted: string[];
  started: string[];
  stopped: string[];
  state: string;
}

/**
 * Roadmap 6.1–6.3: sets one switch. On a running environment the selection is
 * checked first (an impossible one changes nothing), then only the parts whose
 * rendered values or definition changed are recreated, the parts the switch now
 * runs are started and the ones it leaves out are removed.
 */
export async function switchEnv(env: Env, deps: Deps, id: string, name: string, value: string): Promise<SwitchResult> {
  const home = openHome(env) as string;
  return underEnvLock(env, deps, id, async (rec) => {
    const m = loadManifestOr(rec);
    if (!m) throw refused(`the manifest of ${id} (${rec.manifest}) cannot be read`);
    checkSwitchValue(m, name, value);
    const was = rec.switches[name] ?? m.switches[name]?.default ?? "";
    const prev: SwitchState = { values: { ...rec.switches }, sources: { ...(rec.switchSources ?? {}) } };
    const sw = resolveSwitches(m, { values: { ...rec.switches, [name]: value }, sources: { ...prev.sources, [name]: { source: "hand", detail: "switched by hand" } } }, rec.trees, { [name]: value }, deps.changes ?? gitChanges);
    sw.sources[name] = { source: "hand", detail: "switched by hand" };
    const base = { id, switch: name, value, was, restarted: [] as string[], started: [] as string[], stopped: [] as string[] };
    const ovFile = layout(home).overlay(id);
    if (!RUNNING.includes(rec.state) || !fs.existsSync(ovFile)) {
      const next = writeState(env, { ...rec, switches: sw.values, switchSources: sw.sources }, deps.now(), deps.guard);
      return { ...base, applied: false, state: next.state };
    }
    const t = target(env, rec, m);
    const model = await readModel(deps.engine, projectFiles(m, repositoryTrees(m, rec)), t.envFile);
    planSelection(m, ownServices(m, model), sw.values);
    const read = (f: string): string | null => {
      try {
        return fs.readFileSync(f, "utf8");
      } catch {
        return null;
      }
    };
    const renderedDir = layout(home).rendered(id);
    const oldEnv = Object.fromEntries(fs.existsSync(renderedDir) ? fs.readdirSync(renderedDir).filter((f) => f.endsWith(".env")).map((f) => [f.slice(0, -4), read(path.join(renderedDir, f))]) : []);
    const oldOv = JSON.parse(read(ovFile) ?? "{}") as Record<string, any>;
    const oldConf = read(layout(home).gatewayConf(id));
    // Untouched 1.2–1.3: a mounted file's text counts like an env file's (the bind keeps its path, its content changes).
    const mountTexts = (ov: Record<string, any>, svc: string): string =>
      JSON.stringify(((ov.services?.[svc]?.volumes ?? []) as Record<string, any>[]).filter((v) => v?.type === "bind" && typeof v.source === "string" && v.source.startsWith(renderedDir)).map((v) => [v.target, read(v.source)]));
    const oldMounts = Object.fromEntries(Object.keys(oldOv.services ?? {}).map((x) => [x, mountTexts(oldOv, x)]));
    const p = await prepare(env, deps, rec, m, sw, model);
    rec = writeState(env, { ...rec, files: p.treeRecord }, deps.now(), deps.guard);
    const made = materialize(p.stubs, p.treeFiles, deps.guard);
    if (made.notOurs.length) rec = writeState(env, { ...rec, files: rec.files.filter((f) => !made.notOurs.includes(f.path)) }, deps.now(), deps.guard);
    const oldSvc = (oldOv.services ?? {}) as Record<string, unknown>;
    const newSvc = p.ov.services as Record<string, unknown>;
    const stopped = Object.keys(oldSvc).filter((x) => !(x in newSvc)).sort();
    const started = Object.keys(newSvc).filter((x) => !(x in oldSvc)).sort();
    const restarted = Object.keys(newSvc)
      .filter((x) => x in oldSvc)
      .filter((x) => {
        if (x === GATEWAY_SERVICE) return oldConf !== p.gatewayConf || JSON.stringify(oldSvc[x]) !== JSON.stringify(newSvc[x]);
        const envNow = p.rendered.envFiles[x] ? read(p.rendered.envFiles[x] as string) : null;
        return (oldEnv[x] ?? null) !== envNow || JSON.stringify(oldSvc[x]) !== JSON.stringify(newSvc[x]) || oldMounts[x] !== mountTexts(p.ov, x);
      })
      .sort();
    if (stopped.length) await must(deps.engine, composeArgs(t, "rm", "--stop", "--force", ...stopped), `removing ${stopped.join(", ")}`, { timeoutMs: 300_000 });
    writeGuarded("environment.gateway", layout(home).gatewayConf(id), p.gatewayConf, deps.guard);
    writeGuarded("environment.overlay", ovFile, `${JSON.stringify(p.ov, null, 2)}\n`, deps.guard);
    await validateOverlay(deps.engine, t, id);
    await syncJoins(deps, ovFile, rec.composeProject, rec.joined ?? [], p.sel.joins);
    if (started.length) await must(deps.engine, composeArgs(t, "up", "-d", "--no-deps", ...started), `starting ${started.join(", ")}`, { timeoutMs: 1_800_000 });
    if (restarted.length) await must(deps.engine, composeArgs(t, "up", "-d", "--no-deps", "--force-recreate", ...restarted), `recreating ${restarted.join(", ")}`, { timeoutMs: 1_800_000 });
    let next = writeState(env, { ...rec, switches: sw.values, switchSources: sw.sources, joined: p.sel.joins, files: rec.files }, deps.now(), deps.guard);
    // The source record follows the stack the switch left (1.2–1.3): binds, builds and the images now running.
    const heads = repositorySources(next.trees, rolesOf(m), deps.heads ?? gitHeads);
    const sources = { ...withRendered(next, p.ov.services), repositories: heads, plannedAt: deps.now().toISOString() };
    next = writeState(env, { ...next, sources: { ...sources, builds: await withImages(deps, t, sources.builds) } }, deps.now(), deps.guard);
    next = await probeAll(env, deps, next, m, t, p.sel, () => {});
    return { ...base, applied: true, restarted, started, stopped, state: next.state };
  });
}

export interface RepairResult {
  id: string;
  service: string;
  /** The parts recreated: the one named. */
  recreated: string[];
  state: string;
  reason: string | null;
  links: LinkResult[];
}

/**
 * Two-environments 1.2: one part of a running environment is recreated from the overlay its start wrote, without its
 * dependencies; the other parts, the databases and the volumes stay, nothing is rendered or seeded again. Then the links,
 * the gateway and the project's checks are read again, as a start reads them.
 */
export async function repairEnv(env: Env, deps: Deps, id: string, service: string): Promise<RepairResult> {
  const home = openHome(env) as string;
  return underEnvLock(env, deps, id, async (rec) => {
    const ovFile = layout(home).overlay(id);
    if ((rec.state !== "ready" && rec.state !== "degraded") || !fs.existsSync(ovFile)) {
      throw refused(rec.state === "failed" ? `${id} is failed (${rec.reason ?? "its start failed"}); agent-environment up ${id} continues its start from its record` : `${id} is ${rec.state}; repair works on a running environment (agent-environment start ${id} starts it)`);
    }
    const m = loadManifestOr(rec);
    if (!m) throw refused(`the manifest of ${id} (${rec.manifest}) cannot be read`);
    const ov = JSON.parse(fs.readFileSync(ovFile, "utf8")) as { services?: Record<string, unknown> };
    const parts = Object.keys(ov.services ?? {}).sort();
    if (!parts.includes(service)) throw usage(`${id} runs no part ${service}; its parts: ${parts.join(", ")}`);
    const t = target(env, rec, m);
    await must(deps.engine, composeArgs(t, "up", "-d", "--no-deps", "--force-recreate", service), `recreating ${service} of ${id}`, { timeoutMs: 1_800_000 });
    let next = rec;
    if (rec.sources) next = writeState(env, { ...rec, sources: { ...rec.sources, builds: await withImages(deps, t, rec.sources.builds) } }, deps.now(), deps.guard);
    // A part a switch left out is not in the overlay: its links are not read, as a start does not read them.
    const leftOut = [...new Set(m.links.flatMap((l) => [l.from, l.to]))].filter((x) => !parts.includes(x));
    next = await probeAll(env, deps, next, m, t, { leftOut }, () => {});
    return { id, service, recreated: [service], state: next.state, reason: next.reason, links: next.links };
  });
}

export interface ResetResult {
  id: string;
  databases: { database: string; from: string; copy: string }[];
  template: { database: string; built: boolean };
}

/** Roadmap 7.6: the databases become a fresh copy of the template (rebuilt first when the seed changed). A person's act. */
export async function resetEnv(env: Env, deps: Deps, id: string, caller: Caller): Promise<ResetResult> {
  requirePerson(caller, "reset (it replaces the environment's data with a fresh copy of the template)");
  const home = openHome(env) as string;
  return underEnvLock(env, deps, id, async (rec) => {
    const m = loadManifestOr(rec);
    if (!m) throw refused(`the manifest of ${id} (${rec.manifest}) cannot be read`);
    const server = m.data.server;
    if (!server || !m.data.databases.length) throw refused(`${id} has no databases to reset (the manifest names no data.databases)`);
    const password = serverPassword(m);
    const t = target(env, rec, m);
    let source = server.template;
    let built = false;
    let key: string | null = null;
    if (m.data.template) {
      if (!fs.existsSync(layout(home).overlay(id))) throw refused(`${id} is ${rec.state}; its template is built by its own containers, so start it first (agent-environment start ${id})`);
      for (const n of overlayNetworks(t.overlay, rec.composeProject)) await connectServer(deps.engine, server.container, n);
      const e = await ensureTemplate({ env, engine: deps.engine, manifest: m, trees: rec.trees, compose: t, password, envId: id, now: deps.now, guard: deps.guard, waitLeft: async (db, seeds) => refuseLeftOn(id, [...leftWaiting(env, deps.now(), null, [db]), ...(await seeds())]) });
      source = e.database;
      built = e.built;
      key = e.key;
    }
    const strategy = STRATEGIES[server.engine];
    const out: ResetResult["databases"] = [];
    for (const d of dbCoordinates(m, rec)) {
      const ctx = { engine: deps.engine, server, database: d.database, template: source, password };
      await strategy.drop(ctx);
      out.push({ database: d.database, from: source, copy: await strategy.create(ctx) });
    }
    const dc = dataClassOf(m);
    writeState(env, { ...rec, databases: dbCoordinates(m, rec).map((d) => ({ name: d.name, database: d.database, engine: server.engine, server: server.container })), template: { database: source, key, copy: out[0]?.copy ?? null, createdAt: deps.now().toISOString(), source: m.data.template ? "seed" : "server-template" }, dataClass: dc.class, dataClassSource: dc.source }, deps.now(), deps.guard);
    return { id, databases: out, template: { database: source, built } };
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
  /** With --services: the values each switch takes; null when not live or no manifest. */
  switchValues?: Record<string, readonly string[]> | null;
}

export async function statusOf(env: Env, deps: Deps, rec: EnvRecord, live: boolean): Promise<StatusView> {
  let services: StatusView["services"] = null;
  let switchValues: Record<string, readonly string[]> | null = null;
  if (live && RUNNING.includes(rec.state)) {
    const m = loadManifestOr(rec);
    if (m) {
      services = await psServices(deps.engine, target(env, rec, m));
      switchValues = Object.fromEntries(Object.entries(m.switches).map(([name, s]) => [name, s.values]));
    }
  }
  return live ? { ...rec, services, switchValues } : { ...rec, services };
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

/**
 * Reads, or changes, an environment's three clocks under its lock (roadmap 3.1,
 * 3.7). `window`: a lengthening of the running share confirmed in a window
 * (8.7); a person first, then the proof, consumed against the facts read under
 * the lock, before anything is written.
 */
export async function changeLifetime(env: Env, deps: Deps, id: string, change: LifetimeChange, window?: { token: string | undefined }): Promise<LifetimeView> {
  if (change.lifetime !== undefined) checkClockValue(change.lifetime, "--for");
  if (change.extend !== undefined) checkDuration(change.extend, "--extend");
  if (change.retention !== undefined) checkClockValue(change.retention, "--keep");
  if (change.share !== undefined) checkClockValue(change.share, "--share-for");
  if (window) {
    requirePerson(deps.caller, "keeping a share open longer");
    if (!window.token) throw refused(`the window's confirmation is missing; confirm the lengthening in the window, or run agent-environment lifetime ${id} --share-for <d> yourself`, { needs: "confirmation" });
  }
  const view = (rec: EnvRecord, changed: ClockName[], relabelled: boolean): LifetimeView => {
    const r = rulesOf(env, loadManifestOr(rec));
    return { id: rec.id, state: rec.state, clocks: rec.clocks, maximum: r.maximum, defaultLifetime: r.defaultLifetime, changed, relabelled };
  };
  if (Object.values(change).every((v) => v === undefined)) return view(mustState(env, id), [], false);
  return underEnvLock(env, deps, id, async (rec) => {
    if (window && !rec.share) throw refused(`${id} is not shared; a window confirms only the lengthening of a running share`, { needs: "confirmation" });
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
      const deadline = runs ? deadlineOf(v, now) : clock.deadline;
      // A window's absolute deadline belongs to this share alone; the share setting stays (roadmap 8.7).
      c[k] = window && k === "share" ? { ...clock, deadline } : { ...clock, value: v, source: "flag", deadline };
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
      if (window) {
        const facts = { operation: "share-for" as const, env: id, dataClass: shareClassOf(rec, loadManifestOr(rec)).dataClass, address: share.address, until, instance: share.since };
        // The proof's age is judged when it is used, not when the lock was taken.
        const check = consumeProof(facts, window.token, { dir: confirmDir(env), now: deps.now().getTime() });
        if ("refused" in check) throw refused(`${check.refused}; the share of ${id} keeps its deadline ${share.until}`, { needs: "confirmation" });
      }
      if (Date.parse(until) > Date.parse(share.until)) requirePerson(deps.caller, "keeping a share open longer");
      share = { ...share, until };
      c.share = { ...c.share, deadline: until };
    }
    const next = writeState(env, { ...rec, clocks: c, share }, now, deps.guard);
    const relabelled = await relabel(env, deps, next);
    return view(next, changed, relabelled);
  });
}
