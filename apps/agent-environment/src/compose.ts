// The Compose provider (D5). It reads the project's own model with `docker
// compose config` (no interpolation, so no value of the tree's .env lands in
// the home; only a path field written with a variable is taken from a read with
// the environment's own values), turns it into one environment's model and writes that as
// compose.overlay.json. A Compose override file can add but never take away
// published ports, fixed names or external networks, so the overlay is the
// whole model, not a patch on top of the project's files.
import * as fs from "node:fs";
import * as path from "node:path";

import { refused } from "./errors.js";
import { type Engine, must } from "./engine.js";
import { GATEWAY_SERVICE, gatewayService, type Binding } from "./gateway.js";
import type { Manifest, PackageManager } from "./manifest.js";
import { parseDotenv, type RenderedMount } from "./render.js";
import { readYamlSource } from "./sources.js";
import { dropHostKeys } from "./tree-writes.js";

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
  /** Untouched 1.2–1.3: service → rendered files in the home, mounted read-only at a container path. */
  mounts?: Record<string, RenderedMount[]>;
}

/** The label on a shared download cache: not an environment's, so no removal of one environment touches it. */
export const CACHE_LABEL = `${LABEL}.cache`;
export const cacheVolume = (manager: PackageManager): string => `ae-cache-${manager}`;
export const CACHE_MOUNT = (manager: PackageManager): string => `/ae-cache/${manager}`;
/** The variable each package manager reads its download cache folder from. */
export const CACHE_VARIABLE: Readonly<Record<PackageManager, string>> = { npm: "npm_config_cache", pnpm: "npm_config_store_dir", yarn: "YARN_CACHE_FOLDER", composer: "COMPOSER_CACHE_DIR" };
/** Folders that hold installed dependencies; a main checkout's are never mounted into another tree's environment. */
export const DEPENDENCY_DIRS: readonly string[] = ["node_modules", "vendor", ".pnpm-store"];

/**
 * A bind source or build context under a main checkout moves to that repository's tree (roadmap untouched 2.1).
 * The most specific repository root that holds the path decides, whatever the order of the manifest's keys; when
 * that repository runs from its main checkout the path is its main checkout's. A path inside a tree stands for the
 * same place in that repository's main checkout: Compose resolves `./modules/shared` against the tree it reads the
 * files from, where a nested repository is not checked out, so the nested repository still decides; a path the
 * tree's own repository holds stays. Two repositories with the same root cannot say which tree a path belongs to: refused.
 */
export function retarget(p: string, trees: OverlayInputs["trees"]): string {
  let from: { main: string; dir: string } | null = null;
  let q = p;
  for (const t of Object.values(trees)) {
    if (t.dir === t.main) continue;
    const rest = below(p, t.dir);
    if (rest !== null && (!from || t.dir.length > from.dir.length)) {
      from = t;
      q = t.main.replace(/[\\/]+$/, "") + rest;
    }
  }
  let best: { key: string; t: { main: string; dir: string }; len: number } | null = null;
  let tie: string | null = null;
  for (const [key, t] of Object.entries(trees)) {
    if (below(q, t.main) === null || below(q, path.join(t.main, ".worktrees")) !== null) continue;
    const len = t.main.replace(/[\\/]+$/, "").length;
    if (!best || len > best.len) {
      best = { key, t, len };
      tie = null;
    } else if (len === best.len && t.dir !== best.t.dir) tie = key;
  }
  if (from && best && best.len === from.main.replace(/[\\/]+$/, "").length) return p;
  if (best && tie) throw refused(`${p} lies in both ${best.key} and ${tie}, whose main checkouts are the same folder; give each repository its own path`, { path: p });
  if (!best) return p;
  if (best.t.dir === best.t.main) return q;
  return best.t.dir + (below(q, best.t.main) as string);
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
  for (const svc of Object.keys(o.manifest.mounts ?? {})) if (!(svc in services) || replaced.has(svc)) throw refused(`mounts.${svc}: the Compose files have no service ${svc}`);
  for (const svc of o.manifest.hostKeys ?? []) if (!(svc in services)) throw refused(`host_keys names ${svc}, which the Compose files do not have`);
  const leftOut = new Set(o.leftOut ?? []);
  if (GATEWAY_SERVICE in services) throw refused(`the Compose files have a service named ${GATEWAY_SERVICE}, the name of the environment's gateway`);

  const nets: Obj = m.networks ?? {};
  const external = new Set(Object.entries(nets).filter(([, v]) => v && (v as Obj).external).map(([k]) => k));
  // Untouched 2.2: an external network becomes one network of this environment, so the services that met over it
  // (by name and by alias) still meet, and nothing outside the environment is on it.
  for (const k of external) nets[k] = {};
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
    // Untouched 2.4: the model's paths are read against main checkouts, so a project's own env files move into the trees too.
    if (s.env_file !== undefined) s.env_file = asArray(s.env_file).map((e) => (typeof e === "string" ? retarget(e, o.trees) : e && typeof e === "object" && typeof (e as Obj).path === "string" ? { ...(e as Obj), path: retarget((e as Obj).path, o.trees) } : e));
    for (const mt of o.mounts?.[name] ?? []) {
      // A mounted file shadows whatever the image or the tree has at that path, read-only, for this environment alone.
      const own = Array.isArray(s.volumes) ? s.volumes.filter((v: Obj) => v?.target !== mt.target) : [];
      s.volumes = [...own, { type: "bind", source: mt.source, target: mt.target, read_only: true, bind: { create_host_path: false } }];
    }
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

  for (const kind of ["secrets", "configs"] as const) for (const v of Object.values((m[kind] ?? {}) as Obj)) if (v && typeof (v as Obj).file === "string") (v as Obj).file = retarget((v as Obj).file, o.trees);

  dropHostKeys(services, o.manifest.hostKeys ?? []);
  checkDependencyMounts(services, o.trees);
  checkOutsideTrees(services, o.trees);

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
  const lost = compareWiring(model, m, new Set([...replaced, ...leftOut]));
  if (lost.length) throw refused(`the environment would not keep the project's wiring: ${lost.join("; ")}; nothing was started`, { problems: lost });
  if (Object.keys(nets).length) m.networks = nets;
  else delete m.networks;
  if (Object.keys(vols).length) m.volumes = vols;
  return m;
}

/** The networks a service sits on: its own list, or Compose's default when it names none. */
function networksOf(s: Obj): string[] {
  if (!s || typeof s !== "object") return [];
  if (typeof s.network_mode === "string" && s.network_mode !== "bridge") return [];
  const n = asList(s.networks);
  return s.networks === undefined || s.networks === null ? ["default"] : n;
}

function aliasesOf(s: Obj, net: string): string[] {
  const v = s?.networks && !Array.isArray(s.networks) ? (s.networks as Obj)[net] : null;
  return v && Array.isArray(v.aliases) ? v.aliases.map(String) : [];
}

/** Every name one service can reach another by (its service name and its aliases), as `from→name`, with the network and the owner. */
function reach(model: Obj): Map<string, { owner: string; network: string }[]> {
  const services: Obj = model.services ?? {};
  const out = new Map<string, { owner: string; network: string }[]>();
  for (const [owner, s] of Object.entries(services)) {
    for (const net of networksOf(s as Obj)) {
      const names = [owner, ...aliasesOf(s as Obj, net)];
      for (const [from, f] of Object.entries(services)) {
        if (from === owner || !networksOf(f as Obj).includes(net)) continue;
        for (const name of names) {
          const k = `${from}→${name}`;
          out.set(k, [...(out.get(k) ?? []), { owner, network: net }]);
        }
      }
    }
  }
  return out;
}

/** The names each service can reach, as `from→name` (untouched 2.3). */
export const reachablePairs = (model: Obj): Set<string> => new Set(reach(model).keys());

/**
 * Untouched 2.3: from the project's resolved model and the overlay, every pair of services that met by a name before
 * still does, and no service joins a network outside the environment. `excluded`: services the environment leaves
 * out on purpose (a switch, or a database the shared server replaces); pairs with them are not counted.
 */
export function compareWiring(before: Obj, after: Obj, excluded: ReadonlySet<string>): string[] {
  const out: string[] = [];
  const now = reach(after);
  for (const [k, via] of reach(before)) {
    const [from, name] = k.split("→") as [string, string];
    if (excluded.has(from) || via.every((v) => excluded.has(v.owner))) continue;
    if (!(from in (after.services ?? {}))) continue;
    // The same service must still answer: another one that happens to carry the name is not the same wiring.
    const owners = new Set((now.get(k) ?? []).map((v) => v.owner));
    const lost = [...new Set(via.filter((v) => !excluded.has(v.owner) && !owners.has(v.owner)).map((v) => v.owner))];
    for (const owner of lost) out.push(`${from} can no longer reach ${name}${owner === name ? "" : ` at ${owner}`} (they met on ${[...new Set(via.filter((v) => v.owner === owner).map((v) => v.network))].join(", ")})`);
  }
  const nets: Obj = after.networks ?? {};
  for (const [name, s] of Object.entries((after.services ?? {}) as Obj)) {
    for (const n of networksOf(s as Obj)) if ((nets[n] as Obj | undefined)?.external) out.push(`${name} joins ${n}, a network outside the environment`);
    if (typeof (s as Obj)?.network_mode === "string" && (s as Obj).network_mode.startsWith("container:")) out.push(`${name} shares the network of the container ${(s as Obj).network_mode.slice(10)}, which is outside the environment`);
  }
  return out;
}

/**
 * Untouched 2.2: an external network that only one service of the environment joins was expected to bring peers from
 * outside the project's stack; the environment's copy of it has none, so plan names it.
 */
export function externalNetworkNotes(model: Obj, excluded: ReadonlySet<string>): { network: string; services: string[] }[] {
  const nets: Obj = model.networks ?? {};
  const out: { network: string; services: string[] }[] = [];
  for (const [n, v] of Object.entries(nets)) {
    if (!(v as Obj | null)?.external) continue;
    const on = Object.entries((model.services ?? {}) as Obj).filter(([k, s]) => !excluded.has(k) && networksOf(s as Obj).includes(n)).map(([k]) => k).sort();
    if (on.length === 1) out.push({ network: n, services: on });
  }
  return out;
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

/**
 * Side-by-side 2.1: a path in a repository's `.worktrees` folder that is in no tree (since untouched 2.4 only a path that
 * names that folder, as relative paths resolve against main checkouts) mounts nothing of what the project meant, and the
 * engine would create the folder in the main checkout. Refused with the path and the way out.
 */
function checkOutsideTrees(services: Obj, trees: OverlayInputs["trees"]): void {
  const problems: string[] = [];
  const stray = (p: string): boolean =>
    Object.values(trees).some((t) => below(p, path.join(t.main, ".worktrees")) !== null) && !Object.values(trees).some((t) => t.dir !== t.main && below(p, t.dir) !== null);
  for (const [name, s] of Object.entries(services)) {
    for (const v of Array.isArray(s?.volumes) ? s.volumes : []) if (v?.type === "bind" && typeof v.source === "string" && stray(v.source)) problems.push(`${name} would mount ${v.source} at ${v.target}`);
    if (typeof s?.build?.context === "string" && stray(s.build.context)) problems.push(`${name} would build from ${s.build.context}`);
  }
  if (problems.length) throw refused(`${problems.join("; ")}: that is a repository's .worktrees folder but no tree; name the place in the repository itself (mapped into each environment's tree) or a folder outside the repositories (mounted as given, shared by every environment)`, { problems });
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

/** A Compose file as it is read: `file` is the copy read, `main` the folder its relative paths resolve against. */
export interface ComposeFile {
  file: string;
  main: string;
}

/** The main checkout of the most specific repository that holds `p` (never a path in its `.worktrees` folder), or null. */
function rootOf(p: string, trees: OverlayInputs["trees"]): string | null {
  let best: string | null = null;
  for (const t of Object.values(trees)) {
    if (below(p, t.main) === null || below(p, path.join(t.main, ".worktrees")) !== null) continue;
    if (best === null || t.main.replace(/[\\/]+$/, "").length > best.replace(/[\\/]+$/, "").length) best = t.main;
  }
  return best;
}

/**
 * Untouched 2.4: the manifest's Compose files as Compose reads them. A name is resolved against `base` (the compose
 * repository's main checkout, or the manifest's folder); the repository that holds the result owns the file, so its
 * relative paths resolve against that repository's main checkout, as in the developer's checkout. With `intoTrees`
 * (a compose repository is named) the file is read from that repository's tree. A file in no repository of the
 * manifest is read where it is, its paths against `base`.
 */
export function composeFiles(names: readonly string[], base: string, trees: OverlayInputs["trees"], intoTrees: boolean): ComposeFile[] {
  return names.map((n) => {
    const p = path.resolve(base, n);
    return { file: intoTrees ? retarget(p, trees) : p, main: rootOf(p, trees) ?? base };
  });
}

/** The container path of a volume as a Compose file writes it (`src:/target[:mode]`, or the long form); a `${…}` holds no separator. */
export function volumeTarget(v: unknown): string | null {
  if (v && typeof v === "object") return typeof (v as Obj).target === "string" ? (v as Obj).target : null;
  if (typeof v !== "string") return null;
  const parts: string[] = [];
  let cur = "";
  let depth = 0;
  for (let i = 0; i < v.length; i++) {
    const ch = v[i] as string;
    if (ch === "$" && v[i + 1] === "{") depth++;
    else if (ch === "}" && depth > 0) depth--;
    if (ch === ":" && depth === 0) {
      parts.push(cur);
      cur = "";
    } else cur += ch;
  }
  parts.push(cur);
  // A Windows drive letter (`C:\x:/target`) is part of the source.
  if (parts.length > 2 && /^[A-Za-z]$/.test(parts[0] as string) && /^[\\/]/.test(parts[1] as string)) parts.splice(0, 2, `${parts[0]}:${parts[1]}`);
  return (parts.length === 1 ? parts[0] : parts[1]) ?? null;
}

const envPath = (e: unknown): string | null => (typeof e === "string" ? e : e && typeof e === "object" && typeof (e as Obj).path === "string" ? (e as Obj).path : null);
const asArray = (v: unknown): unknown[] => (Array.isArray(v) ? v : v === undefined || v === null ? [] : [v]);
const hasVariable = (v: unknown): boolean => typeof v === "string" && v.includes("$");

/** One place in the model that holds a path: how to read it from a model, write it into one, and whose file wrote it. */
interface PathSlot {
  get(m: Obj): unknown;
  set(m: Obj, v: unknown): void;
  /** The path inside the value read, to see whether it was written with a variable. */
  pathOf(v: unknown): unknown;
  owner(): string | null;
}

/**
 * Untouched 2.4: the paths of the project's model — bind sources (and a volume given by a variable, which Compose reads
 * as a named volume until the variable is resolved), build contexts, env files, and the files of secrets and configs —
 * each with the file that wrote it. Files are parsed only when they come from more than one repository; the last file
 * in Compose's order that sets the field owns it, as Compose's own merge decides.
 */
function pathSlots(model: Obj, files: readonly ComposeFile[], reads: ReadonlyMap<string, Obj>): PathSlot[] {
  const several = new Set(files.map((f) => f.main)).size > 1;
  const raw = several ? files.map((f) => ({ main: f.main, data: (readYamlSource(f.file)?.data ?? {}) as Obj })) : [];
  const last = (pick: (d: Obj) => boolean): string | null => {
    for (let i = raw.length - 1; i >= 0; i--) if (pick((raw[i] as { data: Obj }).data)) return (raw[i] as { main: string }).main;
    return null;
  };
  const svcOf = (d: Obj, s: string): Obj | null => (d?.services && typeof d.services === "object" ? ((d.services as Obj)[s] ?? null) : null);
  const has = (o: Obj | null, k: string): boolean => !!o && typeof o === "object" && Object.prototype.hasOwnProperty.call(o, k);
  const out: PathSlot[] = [];
  for (const [svc, s] of Object.entries((model.services ?? {}) as Obj)) {
    for (const v of Array.isArray(s?.volumes) ? (s.volumes as Obj[]) : []) {
      const target = v?.target;
      if (typeof target !== "string") continue;
      const find = (m: Obj): Obj | undefined => (Array.isArray(m?.services?.[svc]?.volumes) ? (m.services[svc].volumes as Obj[]).find((x) => x?.target === target) : undefined);
      out.push({
        get: find,
        set: (m, nv) => {
          const list = m.services[svc].volumes as Obj[];
          const i = list.findIndex((x) => x?.target === target);
          if (i >= 0 && nv) list[i] = nv as Obj;
        },
        pathOf: (x) => (x as Obj | undefined)?.source,
        owner: () => last((d) => asArray(svcOf(d, svc)?.volumes).some((x) => volumeTarget(x) === target)) ?? last((d) => has(svcOf(d, svc), "volumes")),
      });
    }
    if (s?.build && typeof s.build === "object" && typeof s.build.context === "string") {
      // Compose merges `build` key by key: the context is the last file's that sets it (`build: <path>` sets only it).
      const sets = (b: unknown): boolean => typeof b === "string" || (!!b && typeof b === "object" && has(b as Obj, "context"));
      out.push({
        get: (m) => m?.services?.[svc]?.build?.context,
        set: (m, nv) => {
          if (typeof nv === "string") m.services[svc].build.context = nv;
        },
        pathOf: (x) => x,
        owner: () => last((d) => sets(svcOf(d, svc)?.build)) ?? last((d) => has(svcOf(d, svc), "build")),
      });
    }
    asArray(s?.env_file).forEach((_, i) => {
      out.push({
        get: (m) => asArray(m?.services?.[svc]?.env_file)[i],
        set: (m, nv) => {
          const list = asArray(m.services[svc].env_file);
          if (nv !== undefined && i < list.length) {
            list[i] = nv;
            m.services[svc].env_file = list;
          }
        },
        pathOf: envPath,
        // Compose appends every file's env files: the entry is the one a file's own name resolves to from its folder.
        owner: () => {
          for (let k = raw.length - 1; k >= 0; k--) {
            const f = raw[k] as { main: string; data: Obj };
            const got = envPath(asArray(reads.get(f.main)?.services?.[svc]?.env_file)[i]);
            if (got !== null && asArray(svcOf(f.data, svc)?.env_file).some((e) => {
              const n = envPath(e);
              return n !== null && !hasVariable(n) && path.resolve(f.main, n) === got;
            })) return f.main;
          }
          return last((d) => has(svcOf(d, svc), "env_file"));
        },
      });
    });
  }
  for (const kind of ["secrets", "configs"] as const) {
    for (const [name, v] of Object.entries((model[kind] ?? {}) as Obj)) {
      if (!v || typeof (v as Obj).file !== "string") continue;
      // A later file may add only labels to the definition: the file is the last one's that sets `file`.
      out.push({
        get: (m) => m?.[kind]?.[name]?.file,
        set: (m, nv) => {
          if (typeof nv === "string") m[kind][name].file = nv;
        },
        pathOf: (x) => x,
        owner: () => last((d) => has(((d?.[kind] ?? {}) as Obj)[name] ?? null, "file")),
      });
    }
  }
  return out;
}

/**
 * The project's own model, read by Compose without interpolation (untouched 2.4). Each file's relative paths resolve
 * against its own repository's main checkout (`ComposeFile.main`): Compose resolves every file against one project
 * folder, so the files are read once per such folder and every path is taken from the read of the file that wrote
 * it. A path written with a variable is taken from a read with the environment's values (`envFile`), so
 * `${JS:-../javascript}` is the bind mount it stands for and `file: ${KEY_FILE}` the file it names; nothing else of
 * that read is kept. The paths are mapped into the trees afterwards by the overlay, as every other path.
 */
export async function readModel(engine: Engine, files: readonly ComposeFile[], envFile: string): Promise<Obj> {
  const read = async (main: string, interpolate: boolean): Promise<Obj> => {
    const args = ["compose", ...files.flatMap((f) => ["-f", f.file]), "--env-file", envFile, "--project-directory", main, "config", "--format", "json", ...(interpolate ? [] : ["--no-interpolate"])];
    // Compose lets a variable of the calling process win over --env-file; the environment's own values must decide.
    const out = await must(engine, args, interpolate ? "reading the Compose files' paths with the environment's values" : "reading the Compose files", interpolate ? { env: envValues() } : undefined);
    try {
      return JSON.parse(out) as Obj;
    } catch {
      throw refused("docker compose config gave no JSON model");
    }
  };
  const envValues = (): Record<string, string> => {
    try {
      return parseDotenv(fs.readFileSync(envFile, "utf8"));
    } catch {
      return {};
    }
  };
  const first = (files[0] as ComposeFile).main;
  const reads = new Map<string, Obj>();
  for (const f of files) if (!reads.has(f.main)) reads.set(f.main, await read(f.main, false));
  const model = structuredClone(reads.get(first) as Obj);
  const valued = new Map<string, Obj>();
  for (const slot of pathSlots(model, files, reads)) {
    const owner = reads.size > 1 ? (slot.owner() ?? first) : first;
    let v = slot.get(reads.get(owner) as Obj);
    if (hasVariable(slot.pathOf(v))) {
      if (!valued.has(owner)) valued.set(owner, await read(owner, true));
      const w = slot.get(valued.get(owner) as Obj);
      if (w !== undefined) v = w;
    }
    if (v !== undefined) slot.set(model, structuredClone(v));
  }
  return model;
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
