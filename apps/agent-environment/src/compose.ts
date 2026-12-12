// The Compose provider (D5). It reads the project's own model with `docker
// compose config` (no interpolation, so no value of the tree's .env lands in
// the home), turns it into one environment's model and writes that as
// compose.overlay.json. A Compose override file can add but never take away
// published ports, fixed names or external networks, so the overlay is the
// whole model, not a patch on top of the project's files.
import * as fs from "node:fs";
import * as path from "node:path";

import { refused } from "./errors.js";
import { type Engine, must } from "./engine.js";
import { GATEWAY_SERVICE, gatewayService, type Binding } from "./gateway.js";
import type { Manifest, PackageManager } from "./manifest.js";

export const LABEL = "dev.event4u.environment";
export const L = {
  id: `${LABEL}.id`,
  project: `${LABEL}.project`,
  tree: `${LABEL}.tree`,
  slot: `${LABEL}.slot`,
  lifetime: `${LABEL}.lifetime-deadline`,
  retention: `${LABEL}.retention-deadline`,
  share: `${LABEL}.share-deadline`,
  lifetimeValue: `${LABEL}.lifetime`,
  retentionValue: `${LABEL}.retention`,
  shareValue: `${LABEL}.share`,
  manifest: `${LABEL}.manifest`,
} as const;

export interface LabelInputs {
  id: string;
  project: string;
  tree: string;
  slot: number;
  deadlines: { lifetime: string | null; retention: string | null; share: string | null };
  /** The clock values, so sweep can rebuild a lost state file from the labels (roadmap 3.4). */
  values?: { lifetime: string; retention: string; share: string };
  manifest?: string;
}

export function labels(l: LabelInputs): Record<string, string> {
  return {
    [L.id]: l.id,
    [L.project]: l.project,
    [L.tree]: l.tree,
    [L.slot]: String(l.slot),
    [L.lifetime]: l.deadlines.lifetime ?? "none",
    [L.retention]: l.deadlines.retention ?? "none",
    [L.share]: l.deadlines.share ?? "none",
    ...(l.values ? { [L.lifetimeValue]: l.values.lifetime, [L.retentionValue]: l.values.retention, [L.shareValue]: l.values.share } : {}),
    ...(l.manifest ? { [L.manifest]: l.manifest } : {}),
  };
}

export const composeProjectName = (project: string, slot: number): string => `ae-${project}-${slot}`;

type Obj = Record<string, any>;

export interface OverlayInputs {
  manifest: Manifest;
  composeProject: string;
  labels: Record<string, string>;
  envFiles: Record<string, string>;
  envKeys: Record<string, string[]>;
  /** repository key → main checkout and the folder it runs from. */
  trees: Record<string, { main: string; dir: string }>;
  gatewayConf: string;
  binding: Binding;
  /** Services the switches leave out (selection.ts); their Compose dependencies were checked there. */
  leftOut?: readonly string[];
}

/** The label on a shared download cache: not an environment's, so no removal of one environment touches it. */
export const CACHE_LABEL = `${LABEL}.cache`;
export const cacheVolume = (manager: PackageManager): string => `ae-cache-${manager}`;
export const CACHE_MOUNT = (manager: PackageManager): string => `/ae-cache/${manager}`;
/** The variable each package manager reads its download cache folder from. */
export const CACHE_VARIABLE: Readonly<Record<PackageManager, string>> = { npm: "npm_config_cache", pnpm: "npm_config_store_dir", yarn: "YARN_CACHE_FOLDER", composer: "COMPOSER_CACHE_DIR" };
/** Folders that hold installed dependencies; a main checkout's are never mounted into another tree's environment. */
export const DEPENDENCY_DIRS: readonly string[] = ["node_modules", "vendor", ".pnpm-store"];

/** A bind source or build context under a main checkout moves to that repository's tree. */
export function retarget(p: string, trees: OverlayInputs["trees"]): string {
  for (const t of Object.values(trees)) {
    if (t.dir === t.main) continue;
    const rest = below(p, t.main);
    if (rest !== null && below(p, path.join(t.main, ".worktrees")) === null) return t.dir + rest;
  }
  return p;
}

/**
 * What follows `base` in `p` (empty, or starting with a separator) when `p` is `base` or below it, else
 * null. Compose prints Windows paths with backslashes and a manifest may carry forward slashes, so for a
 * Windows path either separator counts; Windows compares without case. On macOS and Linux a backslash in
 * a POSIX path is a file-name character, never a separator.
 */
function below(p: string, base: string): string | null {
  const windows = process.platform === "win32" || /^[A-Za-z]:|\\/.test(base);
  const fold = (s: string): string => {
    const f = windows ? s.replace(/\\/g, "/") : s;
    return process.platform === "win32" ? f.toLowerCase() : f;
  };
  const b = base.replace(/[\\/]+$/, "");
  const fp = fold(p);
  const fb = fold(b);
  if (fp !== fb && !fp.startsWith(`${fb}/`)) return null;
  return p.slice(b.length);
}

const asList = (v: unknown): string[] => (Array.isArray(v) ? v.map(String) : v && typeof v === "object" ? Object.keys(v) : []);

export function overlay(model: Obj, o: OverlayInputs): Obj {
  const m: Obj = structuredClone(model);
  const services: Obj = m.services ?? {};
  const replaced = new Set(o.manifest.data.databases.map((d) => d.replaces).filter((x): x is string => x !== null));
  for (const r of replaced) if (!(r in services)) throw refused(`data.databases replaces ${r}, which the Compose files do not have`);
  for (const svc of Object.keys(o.manifest.env)) if (!(svc in services) || replaced.has(svc)) throw refused(`env.${svc}: the Compose files have no service ${svc}`);
  for (const r of o.manifest.gateway.routes) if (!(r.service in services) || replaced.has(r.service)) throw refused(`gateway route ${r.path} goes to ${r.service}, which the Compose files do not have`);
  for (const l of o.manifest.links) for (const s of [l.from, l.to]) if (!(s in services) || replaced.has(s)) throw refused(`link ${l.from} → ${l.to}: no service ${s}`);
  for (const c of o.manifest.data.caches) if (!(c in services)) throw refused(`data.caches names ${c}, which the Compose files do not have`);
  for (const svc of Object.keys(o.envFiles)) if (!(svc in services) || replaced.has(svc)) throw refused(`values are rendered for ${svc} (a switch, mail, queues or outbound names it), but the Compose files have no service ${svc}`);
  for (const svc of Object.keys(o.manifest.dependencies)) if (!(svc in services)) throw refused(`dependencies.${svc}: the Compose files have no service ${svc}`);
  for (const svc of [o.manifest.effects.mail?.catcher?.service, o.manifest.effects.outbound.catcher?.service]) if (svc && !(svc in services)) throw refused(`the catcher ${svc} is no service of the Compose files`);
  const leftOut = new Set(o.leftOut ?? []);
  if (GATEWAY_SERVICE in services) throw refused(`the Compose files have a service named ${GATEWAY_SERVICE}, the name of the environment's gateway`);

  const nets: Obj = m.networks ?? {};
  const external = new Set(Object.entries(nets).filter(([, v]) => v && (v as Obj).external).map(([k]) => k));
  for (const k of external) delete nets[k];
  for (const v of Object.values(nets)) {
    if (!v) continue;
    delete (v as Obj).name;
    (v as Obj).labels = { ...((v as Obj).labels ?? {}), ...o.labels };
  }

  for (const name of Object.keys(services)) {
    if (replaced.has(name) || leftOut.has(name)) {
      delete services[name];
      continue;
    }
    const s: Obj = services[name];
    if (s.network_mode === "host") throw refused(`service ${name} uses network_mode: host, which would share this machine's ports with every environment`);
    delete s.container_name;
    delete s.ports;
    delete s.external_links;
    if (s.deploy) delete s.deploy.restart_policy;
    s.restart = "no";
    s.labels = { ...(Array.isArray(s.labels) ? Object.fromEntries(s.labels.map((x: string) => x.split("=", 2))) : (s.labels ?? {})), ...o.labels };
    if (s.depends_on && typeof s.depends_on === "object") {
      if (Array.isArray(s.depends_on)) s.depends_on = s.depends_on.filter((d: string) => !replaced.has(d) && !leftOut.has(d));
      else for (const d of Object.keys(s.depends_on)) if (replaced.has(d) || leftOut.has(d)) delete s.depends_on[d];
    }
    if (s.networks) {
      for (const n of asList(s.networks)) if (external.has(n)) (Array.isArray(s.networks) ? (s.networks = s.networks.filter((x: string) => x !== n)) : delete s.networks[n]);
      if (asList(s.networks).length === 0) {
        s.networks = { default: null };
        nets.default ??= { labels: { ...o.labels } };
      }
    }
    if (Array.isArray(s.volumes)) for (const v of s.volumes) if (v && v.type === "bind" && typeof v.source === "string") v.source = retarget(v.source, o.trees);
    const dep = o.manifest.dependencies[name];
    if (dep) {
      // Installed per environment, downloaded once: the volume is this environment's, the cache every environment's.
      const own = `deps-${name}`;
      const cache = cacheVolume(dep.manager);
      s.volumes = [...(Array.isArray(s.volumes) ? s.volumes.filter((v: Obj) => v?.target !== dep.path && v?.target !== CACHE_MOUNT(dep.manager)) : []), { type: "volume", source: own, target: dep.path, volume: {} }, { type: "volume", source: cache, target: CACHE_MOUNT(dep.manager), volume: {} }];
      (m.volumes ??= {})[own] = { labels: { ...o.labels } };
      m.volumes[cache] = { external: true, name: cache };
      const envVar = CACHE_VARIABLE[dep.manager];
      if (Array.isArray(s.environment)) s.environment = [...s.environment.filter((e: string) => !e.startsWith(`${envVar}=`)), `${envVar}=${CACHE_MOUNT(dep.manager)}`];
      else s.environment = { ...(s.environment ?? {}), [envVar]: CACHE_MOUNT(dep.manager) };
    }
    if (s.build && typeof s.build === "object" && typeof s.build.context === "string") s.build.context = retarget(s.build.context, o.trees);
    if (o.envFiles[name]) {
      const files = Array.isArray(s.env_file) ? s.env_file : s.env_file ? [s.env_file] : [];
      s.env_file = [...files, { path: o.envFiles[name], required: true }];
      if (s.environment && !Array.isArray(s.environment)) for (const k of o.envKeys[name] ?? []) delete s.environment[k];
      else if (Array.isArray(s.environment)) s.environment = s.environment.filter((e: string) => !(o.envKeys[name] ?? []).includes(e.split("=")[0] as string));
    }
  }

  const vols: Obj = m.volumes ?? {};
  for (const v of Object.values(vols)) {
    if (!v || (v as Obj).external) continue;
    delete (v as Obj).name;
    (v as Obj).labels = { ...((v as Obj).labels ?? {}), ...o.labels };
  }

  checkDependencyMounts(services, o.trees);

  const gwNets = new Set<string>();
  for (const r of o.manifest.gateway.routes.filter((x) => !leftOut.has(x.service))) {
    const s = services[r.service] as Obj;
    const n = s.networks ? asList(s.networks) : ["default"];
    for (const x of n) gwNets.add(x);
  }
  if (gwNets.has("default")) nets.default ??= { labels: { ...o.labels } };
  services[GATEWAY_SERVICE] = gatewayService({ image: o.manifest.gateway.image, confFile: o.gatewayConf, binding: o.binding, networks: [...gwNets].sort(), labels: o.labels });

  m.name = o.composeProject;
  m.services = services;
  if (Object.keys(nets).length) m.networks = nets;
  else delete m.networks;
  if (Object.keys(vols).length) m.volumes = vols;
  return m;
}

const real = (p: string): string => {
  try {
    return fs.realpathSync.native(p);
  } catch {
    return p;
  }
};

/**
 * Roadmap 6.4: a service of a repository that runs from a tree never gets the
 * main checkout's installed dependencies, also not through a symlink in the
 * tree. Refused with the mount and the way out.
 */
export function checkDependencyMounts(services: Obj, trees: OverlayInputs["trees"]): void {
  const mains = Object.values(trees).filter((t) => t.dir !== t.main).map((t) => real(t.main));
  if (!mains.length) return;
  const problems: string[] = [];
  for (const [name, s] of Object.entries(services)) {
    for (const v of Array.isArray(s?.volumes) ? s.volumes : []) {
      if (v?.type !== "bind" || typeof v.source !== "string") continue;
      const src = real(v.source);
      for (const main of mains) {
        const rel = path.relative(main, src);
        if (rel.startsWith("..") || path.isAbsolute(rel)) continue;
        const first = rel.split(path.sep)[0] as string;
        if (DEPENDENCY_DIRS.includes(first)) problems.push(`${name} would mount ${src}, the main checkout's installed dependencies, at ${v.target}`);
      }
    }
  }
  if (problems.length) throw refused(`${problems.join("; ")}; an environment of a tree installs its own: declare dependencies.<service> with its manager and path`, { problems });
}

/** What a validated overlay must hold: no published port but the gateway's, our labels everywhere. */
export function checkOverlay(model: Obj, id: string): string[] {
  const out: string[] = [];
  for (const [name, s] of Object.entries((model.services ?? {}) as Obj)) {
    if (name !== GATEWAY_SERVICE && Array.isArray(s.ports) && s.ports.length) out.push(`service ${name} still publishes a port`);
    if (s.container_name) out.push(`service ${name} still has a fixed container name`);
    const l = s.labels ?? {};
    if ((Array.isArray(l) ? l.find((x: string) => x.startsWith(`${L.id}=`))?.split("=")[1] : l[L.id]) !== id) out.push(`service ${name} carries no ownership label`);
  }
  for (const [kind, coll] of [["network", model.networks], ["volume", model.volumes]] as const) {
    for (const [name, v] of Object.entries((coll ?? {}) as Obj)) {
      if (v?.external) {
        if (kind === "network") out.push(`network ${name} is external`);
        continue;
      }
      if (v?.labels?.[L.id] !== id) out.push(`${kind} ${name} carries no ownership label`);
    }
  }
  return out;
}

export interface ComposeTarget {
  composeProject: string;
  overlay: string;
  envFile: string;
  projectDir: string;
}

export const composeArgs = (t: ComposeTarget, ...rest: string[]): string[] => ["compose", "-p", t.composeProject, "-f", t.overlay, "--env-file", t.envFile, "--project-directory", t.projectDir, ...rest];

/** The project's own model, read by Compose without interpolation. */
export async function readModel(engine: Engine, files: readonly string[], projectDir: string, envFile: string): Promise<Obj> {
  const args = ["compose", ...files.flatMap((f) => ["-f", f]), "--env-file", envFile, "--project-directory", projectDir, "config", "--format", "json", "--no-interpolate"];
  const out = await must(engine, args, "reading the Compose files");
  try {
    return JSON.parse(out) as Obj;
  } catch {
    throw refused("docker compose config gave no JSON model");
  }
}

/** The overlay as Compose reads it back, interpolated, so the check sees what would start. */
export async function validateOverlay(engine: Engine, t: ComposeTarget, id: string): Promise<void> {
  const out = await must(engine, composeArgs(t, "config", "--format", "json"), "checking the generated model");
  let model: Obj;
  try {
    model = JSON.parse(out) as Obj;
  } catch {
    throw refused("docker compose config gave no JSON model for the overlay");
  }
  const problems = checkOverlay(model, id);
  if (problems.length) throw refused(`the generated model is not isolated: ${problems.join("; ")}; nothing was started`, { problems });
}

export interface Resource {
  kind: "container" | "volume" | "network";
  name: string;
  id: string;
  labels: Record<string, string>;
  state?: string;
  /** Containers: the engine's ports text, e.g. 127.0.0.1:47100->80/tcp. */
  ports?: string;
}

function parseLines(out: string): Obj[] {
  const t = out.trim();
  if (!t) return [];
  if (t.startsWith("[")) return JSON.parse(t) as Obj[];
  return t.split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l) as Obj);
}

export const parseLabels = (v: unknown): Record<string, string> => {
  if (v && typeof v === "object") return v as Record<string, string>;
  const out: Record<string, string> = {};
  for (const part of String(v ?? "").split(",")) {
    const eq = part.indexOf("=");
    if (eq > 0) out[part.slice(0, eq)] = part.slice(eq + 1);
  }
  return out;
};

/** Containers, volumes and networks; with `owned`, only those carrying the ownership label (optionally of one environment). */
/** The containers alone (one engine call): what runs. */
export async function listContainers(engine: Engine, filter: { owned: boolean; id?: string }): Promise<Resource[]> {
  const f = filter.owned ? ["--filter", `label=${L.id}${filter.id ? `=${filter.id}` : ""}`] : [];
  return parseLines(await must(engine, ["ps", "-a", ...f, "--format", "{{json .}}"], "listing containers")).map((r) => ({ kind: "container" as const, name: String(r.Names ?? r.Name ?? ""), id: String(r.ID ?? r.Id ?? ""), labels: parseLabels(r.Labels), state: String(r.State ?? ""), ports: String(r.Ports ?? "") }));
}

export async function listResources(engine: Engine, filter: { owned: boolean; id?: string }): Promise<Resource[]> {
  const f = filter.owned ? ["--filter", `label=${L.id}${filter.id ? `=${filter.id}` : ""}`] : [];
  const out: Resource[] = await listContainers(engine, filter);
  for (const r of parseLines(await must(engine, ["volume", "ls", ...f, "--format", "{{json .}}"], "listing volumes"))) {
    out.push({ kind: "volume", name: String(r.Name ?? ""), id: String(r.Name ?? ""), labels: parseLabels(r.Labels) });
  }
  for (const r of parseLines(await must(engine, ["network", "ls", ...f, "--format", "{{json .}}"], "listing networks"))) {
    out.push({ kind: "network", name: String(r.Name ?? ""), id: String(r.ID ?? r.Name ?? ""), labels: parseLabels(r.Labels) });
  }
  return out;
}

/** The services of an environment and their state, from Compose. */
export async function psServices(engine: Engine, t: ComposeTarget): Promise<{ service: string; state: string; health: string }[]> {
  const r = await engine.run(composeArgs(t, "ps", "-a", "--format", "json"));
  if (r.code !== 0) return [];
  return parseLines(r.stdout).map((x) => ({ service: String(x.Service ?? ""), state: String(x.State ?? ""), health: String(x.Health ?? "") }));
}

/** Removes every labelled resource of `id` that Compose left (or that outlived its state). */
export async function removeLabelled(engine: Engine, id: string, withVolumes: boolean): Promise<Resource[]> {
  const left = await listResources(engine, { owned: true, id });
  const removed: Resource[] = [];
  for (const kind of ["container", "network", "volume"] as const) {
    if (kind === "volume" && !withVolumes) continue;
    const of = left.filter((r) => r.kind === kind);
    if (!of.length) continue;
    const args = kind === "container" ? ["rm", "-f", ...of.map((r) => r.id)] : [kind, "rm", ...of.map((r) => r.name)];
    await must(engine, args, `removing ${kind}s of ${id}`);
    removed.push(...of);
  }
  return removed;
}
