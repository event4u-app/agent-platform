// The template database (roadmap 7.1): built once from the project's seed, by a
// one-off container of an environment's own model, and built again when the
// content of its inputs (seeders, migrations, schema) changes. Its name carries
// the key, so two trees with different migrations each get the template their
// content makes, and an environment's database is a copy of the right one.
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";

import { composeArgs, type ComposeTarget } from "./compose.js";
import { type DbContext, STRATEGIES } from "./data.js";
import { type Engine, must } from "./engine.js";
import { refused } from "./errors.js";
import { type OneOff, oneOffWaiting, runningOneOffs, type Waiting } from "./in-flight.js";
import type { GuardInput } from "./guard.js";
import { type Env, openHome, readJson, withLock, writeGuarded } from "./home.js";
import { type DataClass, type Manifest, mainRepo } from "./manifest.js";

/** Built templates kept per project; older ones are dropped when a newer one is built. */
export const KEEP_TEMPLATES = 3;

export interface TemplateEntry {
  key: string;
  database: string;
  built: string;
  by: string;
}

export interface TemplateStore {
  schema: 1;
  project: string;
  templates: TemplateEntry[];
}

const files = (p: string): string[] => {
  let st: fs.Stats;
  try {
    st = fs.statSync(p);
  } catch {
    return [];
  }
  if (st.isFile()) return [p];
  if (!st.isDirectory()) return [];
  return fs
    .readdirSync(p)
    .sort()
    .flatMap((e) => files(path.join(p, e)));
};

/** sha256 over every input file's path (relative, with /) and content, in a fixed order. */
export function templateKey(m: Manifest, trees: Readonly<Record<string, { dir: string }>>): { key: string; files: number; dir: string } {
  const t = m.data.template;
  if (!t) throw refused("the manifest has no data.template");
  const repoKey = t.repository ?? m.compose.repository ?? mainRepo(m);
  const dir = trees[repoKey]?.dir ?? m.repositories[repoKey]?.path ?? m.dir;
  const h = createHash("sha256");
  let n = 0;
  for (const input of t.inputs) {
    const list = files(path.join(dir, input));
    if (!list.length) throw refused(`data.template.inputs: ${input} is not in ${dir}`);
    for (const f of list) {
      h.update(`${path.relative(dir, f).split(path.sep).join("/")}\0`);
      h.update(fs.readFileSync(f));
      h.update("\0");
      n++;
    }
  }
  return { key: h.digest("hex"), files: n, dir };
}

export const templateDatabase = (base: string, key: string): string => `${base}_${key.slice(0, 10)}`;

function storeFile(env: Env, project: string): string {
  const home = openHome(env) as string;
  return path.join(home, "templates", `${project}.json`);
}

export function readTemplates(env: Env, project: string): TemplateStore {
  return readJson<TemplateStore>(storeFile(env, project)) ?? { schema: 1, project, templates: [] };
}

export interface EnsureInput {
  env: Env;
  engine: Engine;
  manifest: Manifest;
  trees: Readonly<Record<string, { dir: string }>>;
  compose: ComposeTarget;
  password: string | null;
  envId: string;
  now(): Date;
  guard?: GuardInput;
  /**
   * Two-environments 1.5: waits for (or refuses on) a docker command a killed process left running that names the
   * template's database, before the template is read, dropped or built; 1.6: and for what `seeds` finds, a seed
   * container still running on it. Absent: nothing is waited for.
   */
  waitLeft?: (database: string, seeds: () => Promise<Waiting[]>) => Promise<void>;
}

export interface Ensured {
  database: string;
  key: string;
  built: boolean;
  dropped: string[];
  /** Two-environments 1.2: the server held this template with no record of a finished build (one cut off); it was dropped first. */
  unfinished: boolean;
}

/**
 * The template for the inputs as they are now: the existing one when the
 * server still has it, else an empty database the build service fills. A
 * failed build leaves no template behind. One build per project at a time.
 */
export async function ensureTemplate(i: EnsureInput): Promise<Ensured> {
  const m = i.manifest;
  const t = m.data.template;
  const server = m.data.server;
  if (!t || !server) throw refused("the manifest has no data.template");
  const { key } = templateKey(m, i.trees);
  const database = templateDatabase(server.template, key);
  const strategy = STRATEGIES[server.engine];
  const ctx = (db: string): DbContext => ({ engine: i.engine, server, database: db, template: database, password: i.password });
  const file = storeFile(i.env, m.project);
  return withLock(`${file}.lock`, { what: `the template of ${m.project}`, waitMs: 30 * 60_000 }, async () => {
    // A build cut off with its process may still run its seed against the database (another environment's, too), and
    // one whose client died as well leaves the seed container running in the engine (1.6).
    await i.waitLeft?.(database, () => seedsOn(i.engine, t.build, database));
    const store = readTemplates(i.env, m.project);
    const exists = await strategy.exists(ctx(database));
    if (store.templates.some((e) => e.key === key) && exists) return { database, key, built: false, dropped: [], unfinished: false };
    // The store is written only once a build finished: a template the server holds without it was cut off, never trusted.
    const unfinished = exists && !store.templates.some((e) => e.key === key);
    if (exists) await strategy.drop(ctx(database));
    await strategy.createEmpty(ctx(database));
    try {
      await must(i.engine, composeArgs(i.compose, "run", "--rm", "--no-deps", "-T", "-e", `${t.build.databaseKey}=${database}`, t.build.service, ...t.build.command), `building the template ${database} with ${t.build.service}`, { timeoutMs: BUILD_TIMEOUT_MS });
    } catch (e) {
      await strategy.drop(ctx(database)).catch(() => undefined);
      throw e;
    }
    const entries = [{ key, database, built: i.now().toISOString(), by: i.envId }, ...store.templates.filter((e) => e.key !== key)];
    const dropped: string[] = [];
    for (const old of entries.slice(KEEP_TEMPLATES)) {
      await strategy.drop(ctx(old.database));
      dropped.push(old.database);
    }
    writeGuarded("environment.templates", file, `${JSON.stringify({ schema: 1, project: m.project, templates: entries.slice(0, KEEP_TEMPLATES) } satisfies TemplateStore, null, 2)}\n`, i.guard);
    return { database, key, built: true, dropped, unfinished };
  });
}

/** The time a template build is given (its `docker compose run`). */
export const BUILD_TIMEOUT_MS = 1_800_000;

/** The template database a one-off container of the build service was given (`<database_key>=<database>`), or null. */
export function seedOf(c: OneOff, build: { service: string; databaseKey: string }): string | null {
  if (c.service !== build.service) return null;
  const e = c.env.find((x) => x.startsWith(`${build.databaseKey}=`));
  return e ? e.slice(build.databaseKey.length + 1) : null;
}

/**
 * Two-environments 1.6: the seed containers still running on `database`. A group kill or a broken pipe ends a build's
 * `docker compose run` client while the one-off container it began runs on in the engine, connected to the server over
 * the network: no command record and no client in the server container shows it. So the engine is asked: a running
 * one-off container of the build service, in any Compose project (another environment of the project may have begun
 * the build), given `<database_key>=<database>`. It is given the build's time from the moment it began.
 */
export async function seedsOn(engine: Engine, build: { service: string; databaseKey: string }, database: string): Promise<Waiting[]> {
  const all = (await runningOneOffs(engine, [`com.docker.compose.service=${build.service}`])) ?? [];
  return all.filter((c) => seedOf(c, build) === database).map((c) => oneOffWaiting(c, BUILD_TIMEOUT_MS, database));
}

/**
 * The one-off containers still running in an environment's own Compose project (a seed or a named action whose
 * `docker compose run` client died): a start waits for them before it acts (Compose would make the project's networks
 * again under them), and the other acts refuse on them. Each is given the longest time a start gives a command. An
 * engine that does not answer lists nothing here: the act meets it in its own calls.
 */
export async function oneOffsIn(engine: Engine, composeProject: string, build: { service: string; databaseKey: string } | null): Promise<Waiting[]> {
  const all = (await runningOneOffs(engine, [`com.docker.compose.project=${composeProject}`], true)) ?? [];
  return all.map((c) => oneOffWaiting(c, BUILD_TIMEOUT_MS, build ? seedOf(c, build) : null));
}

/** Drops every built template of a project (its last environment went with its data). */
export async function dropTemplates(env: Env, engine: Engine, m: Manifest, password: string | null): Promise<string[]> {
  const server = m.data.server;
  const file = storeFile(env, m.project);
  if (!server || !fs.existsSync(file)) return [];
  return withLock(`${file}.lock`, { what: `the template of ${m.project}`, waitMs: 60_000 }, async () => {
    const out: string[] = [];
    for (const e of readTemplates(env, m.project).templates) {
      await STRATEGIES[server.engine].drop({ engine, server, database: e.database, password });
      out.push(e.database);
    }
    fs.rmSync(file, { force: true });
    return out;
  });
}

/**
 * Roadmap 7.5: synthetic when the data is built from the seed or the manifest
 * says so, none to speak of without databases; otherwise real, because a
 * template made by hand may be a copy of production and real is the safe guess.
 */
export function dataClassOf(m: Manifest): { class: DataClass; source: string } {
  if (m.data.class) return { class: m.data.class, source: "the manifest's data.class" };
  if (!m.data.databases.length) return { class: "synthetic", source: "no databases" };
  if (m.data.template) return { class: "synthetic", source: "built from the seed (data.template)" };
  return { class: "real", source: `a template made outside agent-environment (${m.data.server?.template}); data.class: synthetic says otherwise` };
}
