// Projects (roadmap 1.6; D3, D10, D13, E11, E14). A project is a `project` entry
// keyed by a stable id chosen once, so two machines name it alike. Its origins
// live in `<home>/projects.json`, a map on this machine outside every vault,
// unless projects.origins_travel is on: then they are the entry's `repos:` and
// travel with the vault. The map also holds each checkout's choice of one
// active project, for an origin that several projects claim.
import * as fs from "node:fs";
import * as path from "node:path";

import { parseEntry, type Value } from "./entry.js";
import { refused, usage } from "./errors.js";
import { guardCheck, type GuardInput } from "./guard.js";
import { git, samePath } from "./hand.js";
import { type Env, exists, openHome, plainPath } from "./home.js";
import { canonicalRepos, checkId, DEVICE_NAME, ID } from "./model.js";
import { isCanonicalOrigin } from "./origin.js";
import { setting } from "./settings.js";
import { addEntry, editEntry, type EntryRef, entryFiles, findEntry, type LoadedEntry, listEntries, loadEntry, takeLock, writeGuarded } from "./store.js";
import { listVaults, readableVault, ZONES } from "./vault.js";
import { guardWrite } from "./vendor/secret-guard/index.js";

export const PROJECTS_STORE = "space.projects";
export const PROJECTS_FILE = "projects.json";
export const ORIGINS_TRAVEL = "projects.origins_travel";

export interface Choice {
  readonly origin: string;
  /** The projects that claimed the origin when the choice was made (E11: a change asks again). */
  readonly projects: readonly string[];
  readonly project: string;
  readonly at: string;
}

interface OriginMap {
  /** canonical origin → project ids */
  readonly origins: Record<string, string[]>;
  /** real path of a checkout's work-tree top → its choice */
  readonly active: Record<string, Choice>;
}

const record = <T>(): Record<string, T> => Object.create(null) as Record<string, T>;
const emptyMap = (): OriginMap => ({ origins: record(), active: record() });
const ids = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === "string" && ID.test(x));
const sorted = (v: Iterable<string>): string[] => [...new Set(v)].sort();

export const travels = (env: Env): boolean => setting(env, ORIGINS_TRAVEL) === "on";

/** A map read wrong would name a project for a checkout, so a malformed one refuses rather than reads as empty. */
function parseMap(text: string, file: string): OriginMap {
  const bad = (): Error => refused(`${file} is no project map agent-space wrote; fix it, or delete it and add the origins again (agent-space project add <id> --repos …)`);
  let doc: Record<string, unknown>;
  try {
    doc = JSON.parse(text) as Record<string, unknown>;
  } catch {
    throw bad();
  }
  if (!doc || typeof doc !== "object" || doc.schema !== 1) throw bad();
  const m = emptyMap();
  const o = doc.origins;
  const a = doc.active;
  if (!o || typeof o !== "object" || Array.isArray(o) || !a || typeof a !== "object" || Array.isArray(a)) throw bad();
  for (const [k, v] of Object.entries(o as Record<string, unknown>)) {
    if (!isCanonicalOrigin(k) || !ids(v)) throw bad();
    if (v.length) m.origins[k] = sorted(v);
  }
  for (const [k, v] of Object.entries(a as Record<string, unknown>)) {
    const c = v as Partial<Choice> | null;
    if (!path.isAbsolute(k) || !c || typeof c.origin !== "string" || !isCanonicalOrigin(c.origin) || !ids(c.projects) || typeof c.project !== "string" || !ID.test(c.project) || typeof c.at !== "string") throw bad();
    m.active[k] = { origin: c.origin, projects: sorted(c.projects), project: c.project, at: c.at };
  }
  return m;
}

/** The map of this machine; no home or no file is an empty map. Creates nothing. */
export function readMap(env: Env): OriginMap {
  const root = openHome(env, false);
  if (root === null) return emptyMap();
  const file = plainPath(root, [PROJECTS_FILE], true);
  if (!exists(file)) return emptyMap();
  return parseMap(fs.readFileSync(file, "utf8"), file);
}

function mapText(m: OriginMap): string {
  const origins = record<string[]>();
  for (const k of Object.keys(m.origins).sort()) if (m.origins[k]?.length) origins[k] = sorted(m.origins[k] as string[]);
  const active = record<Choice>();
  for (const k of Object.keys(m.active).sort()) active[k] = m.active[k] as Choice;
  return `${JSON.stringify({ schema: 1, origins, active }, null, 2)}\n`;
}

/** Read, change and write the map under its lock, through the guarded write path (0600). */
function updateMap(env: Env, change: (m: OriginMap) => void): OriginMap {
  const root = openHome(env, true) as string;
  const file = plainPath(root, [PROJECTS_FILE], true);
  const lock = takeLock(root, file, "project map");
  try {
    const m = exists(file) ? parseMap(fs.readFileSync(file, "utf8"), file) : emptyMap();
    change(m);
    writeGuarded({
      store: PROJECTS_STORE,
      file,
      text: mapText(m),
      guard: guardWrite,
      root,
      beforeRename: () => {
        if (!lock.owns()) throw refused("another writer took the project map's lock over; nothing written");
      },
    });
    return m;
  } finally {
    lock.release();
  }
}

/**
 * Run before an entry is written whose origins go to the map: a map that cannot
 * be read, or origins the guard refuses, stop the command before the entry lands.
 */
export function checkOrigins(env: Env, origins: readonly string[]): void {
  if (!origins.length) return;
  readMap(env);
  guardCheck(PROJECTS_STORE, origins.join("\n"), guardWrite);
}

/** Takes `origins` of `id` out of the map again (localize's roll-back). */
function removeOrigins(env: Env, id: string, origins: readonly string[]): void {
  if (!origins.length) return;
  updateMap(env, (m) => {
    for (const o of origins) {
      m.origins[o] = (m.origins[o] ?? []).filter((x) => x !== id);
      if (!m.origins[o]?.length) delete m.origins[o];
    }
  });
}

/** A project id: an entry id that is no Windows device name and not "none", the sentinel of no active project. */
export function checkProjectId(id: string): string {
  checkId(id);
  if (DEVICE_NAME.test(id)) throw refused(`${id} is a device name on Windows; choose another project id`);
  if (id === "none") throw refused(`none means no active project; choose another project id`);
  return id;
}

export function addOrigins(env: Env, id: string, origins: readonly string[]): void {
  if (!origins.length) return;
  updateMap(env, (m) => {
    for (const o of origins) m.origins[o] = sorted([...(m.origins[o] ?? []), id]);
  });
}

/** The origins the local map gives `id`. */
export function localOrigins(m: OriginMap, id: string): string[] {
  return Object.keys(m.origins)
    .filter((o) => m.origins[o]?.includes(id))
    .sort();
}

/** origin → project ids, from the `repos:` of every readable project entry of every vault. */
function entryOrigins(env: Env): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  for (const v of listVaults(env)) {
    for (const zone of ZONES) {
      let files: string[];
      try {
        files = entryFiles(v, zone);
      } catch {
        continue; // doctor reports a broken vault
      }
      for (const file of files) {
        let f: Readonly<Record<string, Value>>;
        try {
          f = parseEntry(fs.readFileSync(file, "utf8")).fields;
        } catch {
          continue;
        }
        if (f.kind !== "project" || typeof f.id !== "string" || !Array.isArray(f.repos)) continue;
        for (const r of f.repos) if (typeof r === "string") out.set(r, new Set([...(out.get(r) ?? []), f.id]));
      }
    }
  }
  return out;
}

/** The projects that claim `origin`: the local map and the entries' `repos:`. */
export function claims(env: Env, origin: string, m = readMap(env)): string[] {
  return sorted([...(m.origins[origin] ?? []), ...(entryOrigins(env).get(origin) ?? [])]);
}

/** The real path of the top of the Git work tree `arg` lies in. */
export function checkoutOf(arg: string): string {
  const abs = path.resolve(arg);
  if (!exists(abs)) throw refused(`--repo ${abs} does not exist`);
  const real = fs.realpathSync.native(abs);
  if (!fs.statSync(real).isDirectory()) throw refused(`--repo ${abs} is not a folder`);
  const r = git(real, ["rev-parse", "--show-toplevel"]);
  if (r.status !== 0 || !r.stdout.trim()) throw refused(`--repo ${abs} is not in a Git work tree`);
  const top = fs.realpathSync.native(r.stdout.trim());
  // core.worktree can name another folder as the top; the checkout is only one that holds the given path.
  const rel = path.relative(top, real);
  if (rel.startsWith("..") || path.isAbsolute(rel)) throw refused(`--repo ${abs} is not inside its Git work tree ${top} (core.worktree points elsewhere)`);
  return top;
}

/** The canonical origin of a checkout's remote `origin`, from the repository's own config; null without one. */
export function checkoutOrigin(top: string): string | null {
  const r = git(top, ["config", "--local", "--get", "remote.origin.url"]);
  if (r.status !== 0 || !r.stdout.trim()) return null;
  return canonicalRepos([r.stdout.trim()])[0] ?? null;
}

const canonical = (raw: string): string => {
  const c = canonicalRepos([raw]);
  if (c.length !== 1) throw usage("--origin takes one remote URL");
  return c[0] as string;
};

function choiceKey(m: OriginMap, checkout: string): string | undefined {
  return Object.keys(m.active).find((k) => samePath(k, checkout));
}

export interface ProjectOf {
  readonly origin: string | null;
  readonly projects: string[];
  /** One project id, or "none": an origin in several projects without a valid choice is never a union (D10). */
  readonly active: string;
  readonly checkout: string | null;
  readonly choice: { readonly project: string; readonly origin: string; readonly at: string; readonly stale: boolean } | null;
}

function resolve(env: Env, m: OriginMap, origin: string | null, checkout: string | null): ProjectOf {
  const projects = origin === null ? [] : claims(env, origin, m);
  const key = checkout === null ? undefined : choiceKey(m, checkout);
  const c = key === undefined ? undefined : m.active[key];
  const stale = c === undefined || c.origin !== origin || c.projects.join("\0") !== projects.join("\0") || !projects.includes(c.project);
  const active = projects.length === 1 ? (projects[0] as string) : projects.length > 1 && c !== undefined && !stale ? c.project : "none";
  return { origin, projects, active, checkout, choice: c === undefined ? null : { project: c.project, origin: c.origin, at: c.at, stale } };
}

/** `project of`: the projects of an origin and the one active for a checkout. */
export function projectOf(env: Env, o: { origin?: string; repo?: string }): ProjectOf {
  if (o.origin === undefined && o.repo === undefined) throw usage("project of needs --origin <url> or --repo <path>");
  const origin = o.origin === undefined ? undefined : canonical(o.origin);
  const checkout = o.repo === undefined ? null : checkoutOf(o.repo);
  const from = origin ?? (checkout === null ? null : checkoutOrigin(checkout));
  if (from === null) throw refused(`${checkout} has no remote origin; give --origin <url>`);
  return resolve(env, readMap(env), from, checkout);
}

/** `project use <id>`: the owner's choice for one checkout, stored in the map; the checkout is not touched. */
export function useProject(env: Env, id: string, o: { origin?: string; repo?: string }): ProjectOf {
  checkId(id);
  const checkout = checkoutOf(o.repo ?? process.cwd());
  const origin = o.origin !== undefined ? canonical(o.origin) : checkoutOrigin(checkout);
  if (origin === null) throw refused(`${checkout} has no remote origin; give --origin <url>`);
  const projects = claims(env, origin);
  if (!projects.includes(id)) throw refused(`project ${id} does not claim ${origin}; projects for it: ${projects.join(", ") || "none"} (agent-space project add ${id} --repos <url> adds it)`);
  const m = updateMap(env, (map) => {
    const old = choiceKey(map, checkout);
    if (old !== undefined) delete map.active[old];
    map.active[checkout] = { origin, projects, project: id, at: new Date().toISOString() };
  });
  return resolve(env, m, origin, checkout);
}

/** `project use --clear`: the way out of a choice. */
export function clearChoice(env: Env, o: { origin?: string; repo?: string }): ProjectOf & { cleared: boolean } {
  const checkout = checkoutOf(o.repo ?? process.cwd());
  const origin = o.origin !== undefined ? canonical(o.origin) : checkoutOrigin(checkout);
  let m = readMap(env);
  const cleared = choiceKey(m, checkout) !== undefined;
  if (cleared) {
    m = updateMap(env, (map) => {
      const k = choiceKey(map, checkout);
      if (k !== undefined) delete map.active[k];
    });
  }
  return { ...resolve(env, m, origin, checkout), cleared };
}

/** `project forget <id>`: removes the project from the local map (its origins and the choices of it). */
export function forgetProject(env: Env, id: string): { project: string; origins: string[]; choices: number } {
  checkId(id);
  const before = readMap(env);
  const origins = localOrigins(before, id);
  const choices = Object.values(before.active).filter((c) => c.project === id).length;
  if (origins.length || choices) {
    updateMap(env, (m) => {
      for (const o of Object.keys(m.origins)) {
        m.origins[o] = (m.origins[o] ?? []).filter((x) => x !== id);
        if (!m.origins[o]?.length) delete m.origins[o];
      }
      for (const [k, c] of Object.entries(m.active)) if (c.project === id) delete m.active[k];
    });
  }
  return { project: id, origins, choices };
}

export interface ProjectView {
  readonly id: string;
  readonly vault: string;
  readonly zone: string;
  readonly title: string;
  readonly state: string;
  /** local: this machine's map; vault: the entry's repos:, which travel with the vault. */
  readonly origins: { readonly local: string[]; readonly vault: string[] };
}

export function projectView(e: LoadedEntry, m: OriginMap): ProjectView {
  const f = e.parsed.fields;
  const repos = Array.isArray(f.repos) ? f.repos.filter((r): r is string => typeof r === "string") : [];
  return {
    id: e.id,
    vault: e.vault.name,
    zone: e.zone,
    title: typeof f.title === "string" ? f.title : "",
    state: typeof f.state === "string" ? f.state : "",
    origins: { local: localOrigins(m, e.id), vault: sorted(repos) },
  };
}

/** The first vault other than `except` that has an entry `id`; null when none has. */
export function vaultWithEntry(env: Env, id: string, except?: string): string | null {
  for (const v of listVaults(env)) {
    if (v.name === except) continue;
    if (ZONES.some((z) => exists(path.join(v.dir, z, `${id}.md`)))) return v.name;
  }
  return null;
}

/** The entry `id` of `vault`, or null when the vault has none. */
function existing(env: Env, vault: string, id: string): LoadedEntry | null {
  const v = readableVault(env, vault);
  if (v === null || !ZONES.some((z) => exists(path.join(v.dir, z, `${id}.md`)))) return null;
  return loadEntry(findEntry(env, vault, id) as EntryRef);
}

function loadProject(env: Env, vault: string, id: string): LoadedEntry {
  const e = loadEntry(findEntry(env, vault, checkId(id)));
  if (e.parsed.fields.kind !== "project") throw refused(`${id} is a ${String(e.parsed.fields.kind)} entry, not a project`);
  return e;
}

/**
 * `project add <id>`: the project entry with the stable id `id` (the same id on
 * every machine), or, when it is there already, more origins for it.
 */
export function addProject(o: { env: Env; vault: string; id: string; title?: string; repos?: readonly string[]; guard: GuardInput; falsePositive?: readonly number[] }): { already: boolean; project: ProjectView } {
  const id = checkProjectId(o.id);
  const origins = o.repos === undefined ? [] : canonicalRepos([...o.repos]);
  const travel = travels(o.env);
  if (!travel) checkOrigins(o.env, origins);
  const have = existing(o.env, o.vault, id);
  if (have !== null) {
    if (have.parsed.fields.kind !== "project") throw refused(`${id} is a ${String(have.parsed.fields.kind)} entry in vault ${o.vault}, not a project`);
    if (origins.length && travel) {
      const repos = Array.isArray(have.parsed.fields.repos) ? (have.parsed.fields.repos as Value[]).map(String) : [];
      editEntry({ env: o.env, vault: o.vault, id, change: { set: { repos: sorted([...repos, ...origins]) } }, guard: o.guard, ifHash: have.hash, owner: true, falsePositive: o.falsePositive });
    } else {
      addOrigins(o.env, id, origins);
    }
    return { already: true, project: projectView(loadProject(o.env, o.vault, id), readMap(o.env)) };
  }
  const elsewhere = vaultWithEntry(o.env, id, o.vault);
  if (elsewhere !== null) throw refused(`vault ${elsewhere} has an entry ${id} already; a project id names one project across every vault`);
  if (o.title === undefined || o.title === "") throw usage(`project add ${id} needs --title: there is no project ${id} in vault ${o.vault} yet`);
  const e = addEntry({ env: o.env, vault: o.vault, id, kind: "project", title: o.title, repos: travel ? origins : undefined, guard: o.guard, falsePositive: o.falsePositive });
  if (!travel) addOrigins(o.env, id, origins);
  return { already: false, project: projectView(e, readMap(o.env)) };
}

export function listProjects(env: Env, vault: string): ProjectView[] {
  const m = readMap(env);
  return listEntries(env, vault, { kind: "project" }).entries.map((s) => projectView(loadEntry(findEntry(env, vault, s.id)), m));
}

export function showProject(env: Env, vault: string, id: string): { project: ProjectView; entry: LoadedEntry } {
  const e = loadProject(env, vault, id);
  return { project: projectView(e, readMap(env)), entry: e };
}

/** `project localize <id>`: moves the entry's `repos:` into this machine's map, then removes it from the entry. */
export function localizeProject(env: Env, vault: string, id: string, guard: GuardInput): { moved: string[]; project: ProjectView } {
  const e = loadProject(env, vault, id);
  const repos = Array.isArray(e.parsed.fields.repos) ? sorted((e.parsed.fields.repos as Value[]).map(String)) : [];
  if (e.parsed.fields.repos !== undefined) {
    // Map first, so no origin is ever in neither place; taken out again when the edit fails.
    const had = localOrigins(readMap(env), id);
    const added = repos.filter((r) => !had.includes(r));
    addOrigins(env, id, repos);
    try {
      editEntry({ env, vault, id, change: { unset: ["repos"] }, guard, ifHash: e.hash, owner: true });
    } catch (err) {
      removeOrigins(env, id, added);
      throw err;
    }
  }
  return { moved: repos, project: projectView(loadProject(env, vault, id), readMap(env)) };
}

/** A project id from a title, when one comes out valid (the interview proposes it, so two machines agree). */
export function projectSlug(title: string): string | undefined {
  const s = title
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64)
    .replace(/-+$/, "");
  return ID.test(s) && !DEVICE_NAME.test(s) && s !== "none" ? s : undefined;
}
