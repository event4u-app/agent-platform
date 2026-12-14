// One state file per environment, keyed (project, tree). The file decides what
// is reserved; the engine's labels decide what runs.
import { createHash } from "node:crypto";
import * as fs from "node:fs";

import { notFoundEnv } from "./errors.js";
import { type Env, layout, openHome, readJson, writeGuarded } from "./home.js";
import type { GuardInput } from "./guard.js";
import type { Clocks } from "./lifetime.js";
import type { DataClass, DbEngine } from "./manifest.js";
import type { SwitchSource } from "./selection.js";
import type { AssetMarker } from "./assets.js";
import type { CheckResult } from "./probe.js";
import type { SourceRecord } from "./source-record.js";

export type EnvState = "starting" | "ready" | "degraded" | "failed" | "stopped" | "parked";
export const RUNNING: readonly EnvState[] = ["starting", "ready", "degraded"];

export type TreeSource = "flag" | "tree" | "main";

export interface LinkResult {
  from: string;
  to: string;
  ok: boolean | null;
  detail: string;
}

export interface EnvRecord {
  schema: 1;
  id: string;
  project: string;
  tree: string;
  slot: number;
  port: number;
  composeProject: string;
  manifest: string;
  url: string;
  state: EnvState;
  reason: string | null;
  trees: Record<string, { dir: string; source: TreeSource }>;
  /** What runs (road-to-an-environment-that-says-what-it-runs 1.2): per repository its folder, origin, HEAD, dirtiness and role; per bind and build the tree it maps to; per build its digests. Absent on a record written before. */
  sources?: SourceRecord;
  /** Folders an earlier start used that this start leaves, named until it ends (tree 4.7): a removal keeps them meanwhile. */
  holding?: string[];
  clocks: Clocks;
  databases: { name: string; database: string; engine: DbEngine; server: string }[];
  /** Files this environment keeps in a tree: written ones and empty mount points (untouched 1.2); `kind` absent = written. */
  files: { path: string; sha256: string; kind?: "file" | "stub-file" | "stub-dir" }[];
  /** The names of the secrets rendered, never their values. */
  secretKeys: string[];
  links: LinkResult[];
  /** 1.4: per dev server the commit and time its built assets come from, read through the gateway. */
  assets?: AssetMarker[];
  /** 2.2: every link and the gateway answered (today's probe), with when. Absent on a record written before. */
  reachable?: { ok: boolean; at: string; detail: string };
  /** 2.2: every required check the manifest names passed; null: the manifest names none ("not checked"). Absent on a record written before. */
  verified?: { ok: boolean; at: string; checks: CheckResult[]; detail: string } | null;
  /** switch → its state: on|off, off|shared|own (a part with its own stack), built|watch (a dev server). */
  switches: Record<string, string>;
  /** switch → where its state came from: the manifest's default, the tree's changes, or a person's switch. */
  switchSources?: Record<string, { source: SwitchSource; detail: string }>;
  /** Main-stack containers joined to this environment's networks (stacks in shared). */
  joined?: string[];
  /** Roadmap 7.5: synthetic or real, from the data source; `dataClassSource` says why. */
  dataClass?: DataClass;
  dataClassSource?: string;
  /** Roadmap 7.1: the template the databases were copied from, and how. */
  template?: { database: string; key: string | null; copy: string | null; createdAt?: string; source?: "seed" | "server-template" } | null;
  /** Where the gateway listens; 127.0.0.1 until shared. */
  bind: { address: string; shared: boolean };
  /** The running share (roadmap Phase 8), null or absent when not shared. */
  share?: ShareInfo | null;
  op: string | null;
  /**
   * Two-environments 1.2: the acts the running start finished (`reserve`, then its steps), and the start before it when
   * that one was cut off (`from`). Removed when a start ends; present on a record whose operation no longer runs, it is a
   * start cut off there, and the next one continues from this record.
   */
  progress?: Progress;
  /** Two-environments 1.2: a database copy begun and not yet known to be whole; the next start checks it before trusting it. */
  copying?: { database: string; from: string; op: string; at: string }[];
  /** Set when sweep wrote this record again from the engine's labels (roadmap 3.4). */
  rebuilt?: string;
  created: string;
  updated: string;
}

export type { DataClass };

export interface Progress {
  op: string;
  done: string[];
  at: string;
  from?: { op: string; done: string[]; at: string };
}

export interface ShareInfo {
  address: string;
  /** The interface the address was on when shared; null for every interface. */
  interface: string | null;
  url: string;
  /** The login name of the person who shared it. */
  by: string;
  since: string;
  until: string;
  dataClass: DataClass;
  /** Whether the data class came from the manifest or was assumed (none declared). */
  dataClassDeclared: boolean;
  user: string;
}

/** `<project>.<tree>`; a tree name outside [a-z0-9-] gets a slug and a short hash. */
export function envId(project: string, tree: string): string {
  const slug = tree.toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "tree";
  const exact = slug === tree;
  return exact ? `${project}.${slug}` : `${project}.${slug}-${createHash("sha256").update(tree).digest("hex").slice(0, 6)}`;
}

export const ENV_ID = /^[a-z0-9][a-z0-9-]{0,39}\.[a-z0-9][a-z0-9-]{0,47}$/;

export function readState(env: Env, id: string): EnvRecord | null {
  const home = openHome(env, false);
  if (!home || !ENV_ID.test(id)) return null;
  return readJson<EnvRecord>(layout(home).state(id));
}

export function mustState(env: Env, id: string): EnvRecord {
  const s = readState(env, id);
  if (!s) throw notFoundEnv(id);
  return s;
}

export function writeState(env: Env, rec: EnvRecord, now: Date, guard?: GuardInput): EnvRecord {
  const home = openHome(env) as string;
  const next = { ...rec, updated: now.toISOString() };
  writeGuarded("environment.state", layout(home).state(rec.id), `${JSON.stringify(next, null, 2)}\n`, guard);
  return next;
}

export function listStates(env: Env): EnvRecord[] {
  const home = openHome(env, false);
  if (!home) return [];
  const dir = layout(home).environments;
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isDirectory() && ENV_ID.test(e.name))
    .map((e) => readJson<EnvRecord>(layout(home).state(e.name)))
    .filter((s): s is EnvRecord => s !== null)
    .sort((a, b) => a.id.localeCompare(b.id));
}

export function removeStateDir(env: Env, id: string): void {
  const home = openHome(env, false);
  if (!home || !ENV_ID.test(id)) return;
  fs.rmSync(layout(home).env(id), { recursive: true, force: true });
}
