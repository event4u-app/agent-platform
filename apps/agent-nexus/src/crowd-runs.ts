/**
 * Crowd runs (road-to-a-crowd-that-asks-before-it-arrives 2.1, 2.2): replayed
 * visits sent at a site by a number of visitors at once. `crowd-runs.json`
 * under the state folder, newest first, beside `swarms.json` (CQ1: "swarm"
 * stays the hosted-agent feature). Each run's evidence goes in its own folder,
 * `crowd-runs/<run id>/`, removed with the run.
 *
 * A record holds where the crowd went (origin and path, never a query, a
 * fragment or user info), how big it was, which visit file and its sha-256,
 * and what happened: no bodies, headers, cookies or secrets. Every write passes
 * the store guard (cleanJson), like swarms.
 *
 * At most one run per target host is starting, running or stopping (2.2); the
 * check and the state change happen under the store's file lock, after runs
 * whose supervisor is gone are ended `supervisor-lost` — but only once their
 * runner group is confirmed gone; until then such a run stays `stopping` and
 * keeps its host.
 *
 * The store fails closed: a file that is damaged, of an unknown schema, or that
 * holds a row that does not read counts as `crowd off`. A damaged or unknown
 * file is moved aside on the next write (which keeps the crowd off until a
 * person turns it on); a file with an unreadable row is never written over, so
 * no row is dropped silently.
 */

import { spawnSync } from "node:child_process";
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";

import { generatorOf, type CrowdGenerator } from "./crowd-generator-record.js";
import { targetMachineOf, type CrowdTargetMachine } from "./crowd-target-machine-record.js";
import type { CrowdTimings } from "./crowd-stops.js";
import { beingReleased } from "./lock-wait.js";
import { STALENESS_MS } from "./locks.js";
import { ROOT, ensureRoot } from "./profiles.js";
import { cleanJson } from "./store-guard.js";
import type { Load, TargetClass } from "./vendor/harness/index.js";

export const CROWD_FILE = path.join(ROOT, "crowd-runs.json");
export const CROWD_SCHEMA = 1;
/** Ended and declined runs beyond this many are trimmed, oldest first, with their evidence. */
export const CROWD_KEPT = 50;
/** Never more runs than this in the file, whatever their state. */
export const CROWD_RUNS_MAX = 200;
/** A start that got no supervisor pid within this long is counted lost. */
export const START_TIMEOUT_MS = 60_000;

export const RUN_ID = /^cr-[0-9]{8}-[0-9a-f]{6}$/;

export type RunState = "asked" | "declined" | "starting" | "running" | "stopping" | "ended";
export type StopReason = "planned-end" | "stopped" | "error-share" | "slow" | "too-many" | "ceiling" | "runner-failed" | "supervisor-lost" | "crowd-off";

export interface CrowdRun {
  id: string;
  /** `hostname[:port]`, lower-case. */
  host: string;
  origin: string;
  /** No query, no fragment. */
  path: string;
  targetClass: TargetClass;
  entry?: string;
  /** null: the entry does not record what it shares (the run asks); []: it records nothing shared. */
  shares: string[] | null;
  /** Every host the visit may reach, the target first. */
  hosts: string[];
  visit: { file: string; sha: string };
  project: string;
  commit: string | null;
  runner: { name: string; version: string | null };
  load: { planned: Load; asRun?: Load };
  state: RunState;
  verdict: { verdict: "run" | "ask" | "refuse"; reason: string };
  askedAt: string;
  answeredAt?: string;
  answeredVia?: "terminal" | "window";
  startedAt?: string;
  endedAt?: string;
  stopReason?: StopReason;
  /** The supervisor's pid. */
  pid?: number;
  /** The runner's process group: the pid of the holder process that leads it. */
  pgid?: number;
  /**
   * The group leader's start time as the OS reports it, read right after the
   * spawn: the group is signalled only while its leader is still this process
   * (a pid alone may have been reused).
   */
  pgidStart?: string;
  /** The supervisor's start time as the OS reports it, beside `pid` (a pid alone may have been reused). */
  pidStart?: string;
  /** Why a run ended the way it did, when the stop reason alone does not say (a refused start, a stalled runner). */
  note?: string;
  /** Requests per path that went through the gate proxy (no query): what the run actually reached. */
  routesHit?: Record<string, number>;
  /** The environment file that declared the host, and when its owner confirmed it (absent for loopback). */
  environment?: { file: string; confirmedAt: string | null };
  evidence?: string;
  /**
   * The machine the crowd was sent from and its room while it ran (capacity roadmap 1.1):
   * facts, the target's resolved addresses and verdict samples. Absent on runs that never
   * started, and on records written before it existed.
   */
  generator?: CrowdGenerator;
  /**
   * The target machine's room over the owner's SSH login (capacity roadmap 2.1), read while
   * the crowd setting `targetRoom` is on; absent while it is off and on older records.
   */
  targetMachine?: CrowdTargetMachine;
  /** The visits the runner recorded and their p50 / p95 (capacity roadmap 1.2); absent when it recorded none. */
  timings?: CrowdTimings;
}

export interface CrowdFile {
  schema: 1;
  off?: { at: string };
  runs: CrowdRun[];
}

export const ACTIVE: readonly RunState[] = ["starting", "running", "stopping"];
export const isActive = (r: Pick<CrowdRun, "state">): boolean => ACTIVE.includes(r.state);
const STATES: readonly RunState[] = ["asked", "declined", ...ACTIVE, "ended"];
const CLASSES: readonly TargetClass[] = ["local", "development", "staging", "production", "unknown"];
const STOPS: readonly StopReason[] = ["planned-end", "stopped", "error-share", "slow", "too-many", "ceiling", "runner-failed", "supervisor-lost", "crowd-off"];
const SHA = /^[0-9a-f]{64}$/;

// ---- reading -------------------------------------------------------------------

const str = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);
const strs = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
const int = (v: unknown): number | undefined => (Number.isInteger(v) && (v as number) > 0 ? (v as number) : undefined);

/** origin without user info; anything that is not an http(s) origin reads as empty. */
function originOf(v: unknown): string {
  try {
    const u = new URL(String(v));
    return u.protocol === "http:" || u.protocol === "https:" ? u.origin : "";
  } catch {
    return "";
  }
}

/** A note is a sentence, not a log. */
export const MAX_NOTE = 300;
/** Routes kept on a record, most hit first. */
export const MAX_ROUTES = 200;

/** Requests per path: paths without a query or fragment, counts as positive integers, at most {@link MAX_ROUTES}. */
export function routesOf(v: unknown): Record<string, number> | undefined {
  if (!v || typeof v !== "object" || Array.isArray(v)) return undefined;
  const sums = new Map<string, number>();
  for (const [k, n] of Object.entries(v as Record<string, unknown>)) {
    if (!Number.isInteger(n) || (n as number) <= 0) continue;
    const p = pathOf(k).slice(0, 200);
    sums.set(p, (sums.get(p) ?? 0) + (n as number));
  }
  if (!sums.size) return undefined;
  return Object.fromEntries([...sums].sort((a, b) => b[1] - a[1]).slice(0, MAX_ROUTES));
}

const pathOf = (v: unknown): string => (typeof v === "string" ? v.replace(/[?#].*$/s, "") || "/" : "/");

function loadOf(v: any): Load | undefined {
  if (!v || typeof v !== "object") return undefined;
  const visitors = int(v.visitors);
  const seconds = typeof v.seconds === "number" && v.seconds > 0 ? v.seconds : undefined;
  if (!visitors || !seconds) return undefined;
  // Writes are never offered in this lane (CQ6): a stored `true` reads as what it claims, for the card to show.
  return { visitors, model: v.model === "open" ? "open" : "closed", seconds, estimatedRequests: Number.isInteger(v.estimatedRequests) && v.estimatedRequests >= 0 ? v.estimatedRequests : 0, writes: v.writes === true };
}

function timingsOfRecord(v: any): CrowdTimings | undefined {
  if (!v || typeof v !== "object") return undefined;
  const visits = int(v.visits);
  const ok = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n) && n >= 0;
  return visits && ok(v.p50Ms) && ok(v.p95Ms) ? { visits, p50Ms: v.p50Ms, p95Ms: v.p95Ms } : undefined;
}

/** One stored run with only its known fields; anything else (a body, headers) is dropped. */
function runOf(v: any): CrowdRun | null {
  if (!v || typeof v !== "object" || typeof v.id !== "string" || !RUN_ID.test(v.id) || !STATES.includes(v.state)) return null;
  const planned = loadOf(v.load?.planned);
  if (!planned || typeof v.host !== "string") return null;
  const asRun = loadOf(v.load?.asRun);
  const verdict = v.verdict && ["run", "ask", "refuse"].includes(v.verdict.verdict) ? { verdict: v.verdict.verdict, reason: str(v.verdict.reason) ?? "" } : { verdict: "ask" as const, reason: "" };
  return {
    id: v.id,
    host: v.host.toLowerCase(),
    origin: originOf(v.origin),
    path: pathOf(v.path),
    targetClass: CLASSES.includes(v.targetClass) ? v.targetClass : "unknown",
    ...(typeof v.entry === "string" ? { entry: v.entry } : {}),
    // Missing, [] and a listed `shares` are three states (CQ7): never `?? []`.
    shares: Array.isArray(v.shares) ? strs(v.shares) : null,
    hosts: strs(v.hosts).map((h) => h.toLowerCase()),
    visit: { file: str(v.visit?.file) ?? "", sha: typeof v.visit?.sha === "string" && SHA.test(v.visit.sha) ? v.visit.sha : "" },
    project: str(v.project) ?? "",
    commit: typeof v.commit === "string" ? v.commit : null,
    runner: { name: str(v.runner?.name) ?? "", version: typeof v.runner?.version === "string" ? v.runner.version : null },
    load: { planned, ...(asRun ? { asRun } : {}) },
    state: v.state,
    verdict,
    askedAt: str(v.askedAt) ?? "",
    ...(typeof v.answeredAt === "string" ? { answeredAt: v.answeredAt } : {}),
    ...(v.answeredVia === "terminal" || v.answeredVia === "window" ? { answeredVia: v.answeredVia } : {}),
    ...(typeof v.startedAt === "string" ? { startedAt: v.startedAt } : {}),
    ...(typeof v.endedAt === "string" ? { endedAt: v.endedAt } : {}),
    ...(STOPS.includes(v.stopReason) ? { stopReason: v.stopReason } : {}),
    ...(int(v.pid) ? { pid: v.pid } : {}),
    ...(int(v.pgid) ? { pgid: v.pgid } : {}),
    ...(typeof v.pgidStart === "string" && v.pgidStart ? { pgidStart: v.pgidStart } : {}),
    ...(typeof v.pidStart === "string" && v.pidStart ? { pidStart: v.pidStart } : {}),
    ...(typeof v.note === "string" && v.note ? { note: v.note.slice(0, MAX_NOTE) } : {}),
    ...(routesOf(v.routesHit) ? { routesHit: routesOf(v.routesHit)! } : {}),
    ...(v.environment && typeof v.environment.file === "string"
      ? { environment: { file: v.environment.file, confirmedAt: typeof v.environment.confirmedAt === "string" ? v.environment.confirmedAt : null } }
      : {}),
    ...(typeof v.evidence === "string" ? { evidence: v.evidence } : {}),
    ...(generatorOf(v.generator) ? { generator: generatorOf(v.generator)! } : {}),
    ...(targetMachineOf(v.targetMachine) ? { targetMachine: targetMachineOf(v.targetMachine)! } : {}),
    ...(timingsOfRecord(v.timings) ? { timings: timingsOfRecord(v.timings)! } : {}),
  };
}

/** What a stored text holds, and what is wrong with it: not JSON or not a crowd file, another schema, or rows that do not read. */
function parse(text: string): { doc: CrowdFile; trouble: null | "damaged" | "schema" | "rows" } {
  let raw: any;
  try {
    raw = JSON.parse(text);
  } catch {
    return { doc: empty(), trouble: "damaged" };
  }
  if (!raw || typeof raw !== "object" || !Array.isArray(raw.runs)) return { doc: empty(), trouble: "damaged" };
  const rows = (raw.runs as unknown[]).map(runOf);
  const runs = rows.filter((r): r is CrowdRun => r !== null);
  const doc: CrowdFile = { schema: 1, ...(typeof raw.off?.at === "string" ? { off: { at: raw.off.at } } : {}), runs };
  if (raw.schema !== CROWD_SCHEMA) return { doc, trouble: "schema" };
  return { doc, trouble: runs.length === rows.length ? null : "rows" };
}

const empty = (): CrowdFile => ({ schema: 1, runs: [] });

/** The off flag a store in trouble reads with: since the file changed last. */
function offSince(file: string): { at: string } {
  try {
    return { at: fs.statSync(file).mtime.toISOString() };
  } catch {
    return { at: new Date().toISOString() };
  }
}

/**
 * The store. A missing file reads as empty; one that cannot be read, is
 * damaged, of another schema or holds a row that does not read reads with the
 * crowd off (fail closed), keeping every row that does read.
 */
export function readCrowd(file: string = CROWD_FILE): CrowdFile {
  let text: string;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "ENOENT" ? empty() : { ...empty(), off: offSince(file) };
  }
  const { doc, trouble } = parse(text);
  return trouble ? { ...doc, off: doc.off ?? offSince(file) } : doc;
}

export function findRun(id: string, file: string = CROWD_FILE): CrowdRun | null {
  return readCrowd(file).runs.find((r) => r.id === id) ?? null;
}

/** A store file that exists but could not be read: nothing is written over it. */
export class CrowdStoreUnreadable extends Error {
  constructor(readonly file: string, code: string) {
    super(`crowd: ${file} could not be read (${code}), so nothing was written over it; fix its permissions or move it away`);
    this.name = "CrowdStoreUnreadable";
  }
}

/** A store file with a row that does not read: it is not written over, so no row is dropped. */
export class CrowdStoreInvalid extends Error {
  constructor(readonly file: string) {
    super(`crowd: ${file} holds a run that could not be read, so nothing was written over it and the crowd counts as off; move the file away to start over`);
    this.name = "CrowdStoreInvalid";
  }
}

/** An evidence folder that would lie outside the state folder (a symlinked `crowd-runs`). */
export class CrowdEvidenceOutside extends Error {
  constructor(readonly dir: string) {
    super(`crowd: the evidence folder ${dir} is a symlink or lies outside the state folder, so it is not used`);
    this.name = "CrowdEvidenceOutside";
  }
}

/** A write the guard held because it was not working: nothing was saved. */
export class CrowdNotSaved extends Error {
  constructor() {
    super("crowd: the credential check is not working, so nothing was saved");
    this.name = "CrowdNotSaved";
  }
}

/**
 * Missing reads as empty; unreadable refuses; a row that does not read refuses
 * ({@link CrowdStoreInvalid}); not a crowd file, or another schema, is moved
 * aside (`crowd-runs.json.broken-<time>`) and the write starts from an empty
 * store with the crowd off, so a person turns it on again.
 */
function readForWrite(file: string): { doc: CrowdFile; text: string | null } {
  let text: string;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code ?? "unknown error";
    if (code === "ENOENT") return { doc: empty(), text: null };
    throw new CrowdStoreUnreadable(file, code);
  }
  const { doc, trouble } = parse(text);
  if (trouble === null) return { doc, text };
  if (trouble === "rows") throw new CrowdStoreInvalid(file);
  const at = new Date();
  fs.renameSync(file, `${file}.broken-${at.toISOString().replace(/[:.]/g, "-")}`);
  return { doc: { ...empty(), off: { at: at.toISOString() } }, text: null };
}

/**
 * The store changed while this writer held its lock: another writer took the
 * lock (a lock older than its staleness limit is taken over) and wrote. Nothing
 * was written over it — the other writer's document (a `crowd off`, say) stays.
 */
export class CrowdLockLost extends Error {
  constructor(readonly file: string) {
    super(`crowd: ${file} changed while it was being written (another writer took the lock), so nothing was written over it; try again`);
    this.name = "CrowdLockLost";
  }
}

/** The store's text as it is now, null when there is none. */
function currentText(file: string): string | null {
  try {
    return fs.readFileSync(file, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw e;
  }
}

// ---- evidence --------------------------------------------------------------------

/** Where every run's evidence folder lives: beside the store. */
export const evidenceRoot = (file: string = CROWD_FILE): string => path.join(path.dirname(file), "crowd-runs");

/** One run's evidence folder; only a run id is accepted, so no path leads out of the root. */
export function evidenceDir(id: string, file: string = CROWD_FILE): string {
  if (!RUN_ID.test(id)) throw new Error(`${JSON.stringify(id.slice(0, 40))} is not a crowd run id`);
  return path.join(evidenceRoot(file), id);
}

/**
 * The evidence root as a real path under the store's own folder (the state
 * folder, for the default store): refused when `crowd-runs` is a symlink or not
 * a folder. Missing is fine (it is made on demand).
 */
function realEvidenceRoot(file: string): string {
  const root = path.join(fs.realpathSync.native(path.dirname(file)), "crowd-runs");
  let st: fs.Stats;
  try {
    st = fs.lstatSync(root);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return root;
    throw e;
  }
  if (st.isSymbolicLink() || !st.isDirectory()) throw new CrowdEvidenceOutside(root);
  return root;
}

/** A run's evidence folder that already holds something: it is not reused, so no planted file is written through. */
export class CrowdEvidenceUsed extends Error {
  constructor(readonly dir: string) {
    super(`crowd: the evidence folder ${dir} already exists and is not empty, so it is not used; remove it to start this run`);
    this.name = "CrowdEvidenceUsed";
  }
}

/**
 * Creates the run's evidence folder (mode 0700) under the real evidence root
 * and returns it. The folder is made here, not reused: an existing empty
 * folder is accepted, one that holds anything, a symlink, or anything that is
 * not a folder is refused.
 */
export function makeEvidence(id: string, file: string = CROWD_FILE): string {
  if (!RUN_ID.test(id)) throw new Error(`${JSON.stringify(id.slice(0, 40))} is not a crowd run id`);
  const root = realEvidenceRoot(file);
  fs.mkdirSync(root, { recursive: true, mode: 0o700 });
  const dir = path.join(root, id);
  try {
    fs.mkdirSync(dir, { mode: 0o700 });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
    const st = fs.lstatSync(dir);
    if (st.isSymbolicLink() || !st.isDirectory()) throw new CrowdEvidenceOutside(dir);
    if (fs.readdirSync(dir).length) throw new CrowdEvidenceUsed(dir);
  }
  if (fs.lstatSync(dir).isSymbolicLink() || path.dirname(fs.realpathSync.native(dir)) !== root) throw new CrowdEvidenceOutside(dir);
  return dir;
}

const EVIDENCE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
/** O_NOFOLLOW where the platform has it (not on Windows, where crowd runs are refused). */
export const NOFOLLOW: number = fs.constants.O_NOFOLLOW ?? 0;
/** O_NONBLOCK where the platform has it: opening a FIFO planted in place of a file does not wait for a writer. */
export const NONBLOCK: number = fs.constants.O_NONBLOCK ?? 0;

/**
 * Writes a new file into an evidence folder: a plain name only, created here
 * (`wx`, never an existing file) and never through a symlink (O_NOFOLLOW).
 */
export function writeEvidenceFile(dir: string, name: string, text: string): void {
  if (!EVIDENCE_NAME.test(name)) throw new Error(`crowd: ${JSON.stringify(name.slice(0, 40))} is not a plain name for an evidence file`);
  const file = path.join(dir, name);
  const fd = fs.openSync(file, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | NOFOLLOW, 0o600);
  let mine: fs.BigIntStats;
  try {
    mine = fs.fstatSync(fd, { bigint: true });
  } catch (e) {
    // Nothing written: the empty file stays, the descriptor does not.
    fs.closeSync(fd);
    throw e;
  }
  const ours = (): boolean => {
    try {
      const st = fs.lstatSync(file, { bigint: true });
      return st.isFile() && st.dev === mine.dev && st.ino === mine.ino;
    } catch {
      return false;
    }
  };
  // `dir` is a real path (makeEvidence): a parent swapped for a link since then
  // changes its real path, and the file just made is then not written into.
  const inside = (): boolean => {
    try {
      return fs.realpathSync.native(dir) === dir && ours();
    } catch {
      return false;
    }
  };
  let written = false;
  try {
    if (!inside()) throw new CrowdEvidenceOutside(dir);
    fs.writeFileSync(fd, text);
    if (!inside()) throw new CrowdEvidenceOutside(dir);
    written = true;
  } finally {
    if (!written) {
      try {
        fs.ftruncateSync(fd, 0);
      } catch {
        /* removed below */
      }
      if (ours()) fs.rmSync(file, { force: true });
    }
    fs.closeSync(fd);
  }
}

/** Removes a run's evidence folder; a failure is said, never swallowed, and nothing is removed through a symlink. */
function dropEvidence(id: string, file: string): void {
  let dir = evidenceDir(id, file);
  try {
    dir = path.join(realEvidenceRoot(file), id);
    fs.rmSync(dir, { recursive: true, force: true });
  } catch (e) {
    console.error(`crowd: could not remove the evidence folder ${dir} (${e instanceof CrowdEvidenceOutside ? "symlink or outside the state folder" : ((e as NodeJS.ErrnoException).code ?? String(e))}); remove it by hand`);
  }
}

// ---- writing ---------------------------------------------------------------------

const terminal = (r: CrowdRun): boolean => r.state === "ended" || r.state === "declined";

/**
 * What retention keeps, newest first: every run not ended or declined — never
 * dropped, whatever their number — and the newest {@link CROWD_KEPT} that are. Pure.
 */
export function kept(runs: readonly CrowdRun[]): CrowdRun[] {
  let room = CROWD_KEPT;
  return runs.filter((r) => !terminal(r) || room-- > 0);
}

// ---- the store's lock ------------------------------------------------------------------

/** A lock older than this counts as abandoned and is taken over (the same limit as locks.ts). */
export const LOCK_STALE_MS = STALENESS_MS;
const LOCK_WAIT_MS = 9_000;
/** The file in the lock folder that names its holder: a random token and the holder's pid. */
const LOCK_OWNER = "owner";

interface LockOwner {
  token: string;
  pid: number;
}

function readOwner(lockDir: string): LockOwner | null {
  let fd: number;
  try {
    fd = fs.openSync(path.join(lockDir, LOCK_OWNER), fs.constants.O_RDONLY | NOFOLLOW | NONBLOCK);
  } catch {
    return null;
  }
  try {
    if (!fs.fstatSync(fd).isFile()) return null;
    const v = JSON.parse(fs.readFileSync(fd, "utf8"));
    return v && typeof v.token === "string" && Number.isInteger(v.pid) && v.pid > 0 ? { token: v.token, pid: v.pid } : null;
  } catch {
    return null;
  } finally {
    fs.closeSync(fd);
  }
}

/** Removes a lock folder (its owner file, then the folder); a lock someone else holds by then is theirs to lose. */
function dropLock(lockDir: string): void {
  try {
    fs.unlinkSync(path.join(lockDir, LOCK_OWNER));
  } catch {
    // no owner file (another implementation's lock, or one being made)
  }
  try {
    fs.rmdirSync(lockDir);
  } catch {
    // gone already, or another writer made it again meanwhile
  }
}

/**
 * The crowd store's own lock: a folder at `<file>.lock` (mkdir is the mutex,
 * like locks.ts) holding an `owner` file with a random token and this
 * process's pid. A lock older than {@link LOCK_STALE_MS}, or whose owner pid
 * is dead (a writer that crashed while holding it), is taken over. The holder
 * checks with {@link ownsLock} that the lock is still its own as the last step
 * before it commits a write: a writer that paused long enough to have its lock
 * taken over writes nothing. Only crowd-runs.ts locks this file.
 */
function acquireLock(file: string): { dir: string; token: string } {
  const dir = `${file}.lock`;
  const token = crypto.randomBytes(16).toString("hex");
  const deadline = Date.now() + LOCK_WAIT_MS;
  const nap = new Int32Array(new SharedArrayBuffer(4));
  fs.mkdirSync(path.dirname(file), { recursive: true });
  for (;;) {
    try {
      fs.mkdirSync(dir, { mode: 0o700 });
    } catch (e) {
      if (beingReleased(e)) {
        if (Date.now() > deadline) throw new Error(`timed out waiting for the lock at ${dir}`);
        Atomics.wait(nap, 0, 0, 10 + Math.floor(Math.random() * 15));
        continue;
      }
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
      let stale = false;
      try {
        stale = Date.now() - fs.lstatSync(dir).mtimeMs > LOCK_STALE_MS;
      } catch {
        continue;
      }
      const owner = readOwner(dir);
      if (stale || (owner && owner.pid !== process.pid && !pidAlive(owner.pid))) {
        dropLock(dir);
        continue;
      }
      if (Date.now() > deadline) throw new Error(`timed out waiting for the lock at ${dir}`);
      Atomics.wait(nap, 0, 0, 10 + Math.floor(Math.random() * 15));
      continue;
    }
    try {
      const fd = fs.openSync(path.join(dir, LOCK_OWNER), fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | NOFOLLOW, 0o600);
      try {
        fs.writeFileSync(fd, JSON.stringify({ token, pid: process.pid }));
      } finally {
        fs.closeSync(fd);
      }
    } catch {
      // Taken over between the mkdir and the owner file: try again.
      continue;
    }
    return { dir, token };
  }
}

/** Whether the lock folder still names this holder. */
function ownsLock(lock: { dir: string; token: string }): boolean {
  return readOwner(lock.dir)?.token === lock.token;
}

function releaseLock(lock: { dir: string; token: string }): void {
  if (ownsLock(lock)) dropLock(lock.dir);
}

/**
 * Reads, changes and writes the store under its lock; `change` may mutate the
 * document. Also returns the store as written. Every slow step (the guard, the
 * temp file) comes first; the last synchronous steps are: this writer still
 * holds the lock, the file on disk is still the text it read, then the rename.
 * Either check failing is {@link CrowdLockLost}, and nothing is written.
 */
function locked<T>(file: string, change: (doc: CrowdFile) => T, hooks: CrowdWriteHooks = {}): { out: T; saved: CrowdFile } {
  const lock = acquireLock(file);
  let tmp: string | null = null;
  try {
    const { doc, text: read } = readForWrite(file);
    const before = [...doc.runs];
    const out = change(doc);
    const runs = kept(doc.runs);
    const clean = cleanJson("crowd-runs", { schema: CROWD_SCHEMA, ...(doc.off ? { off: doc.off } : {}), runs });
    if (clean === null) throw new CrowdNotSaved();
    if (file === CROWD_FILE) ensureRoot();
    const text = JSON.stringify(clean, null, 2) + "\n";
    tmp = `${file}.${process.pid}-${crypto.randomBytes(4).toString("hex")}.tmp`;
    const fd = fs.openSync(tmp, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | NOFOLLOW, 0o600);
    try {
      fs.writeFileSync(fd, text);
    } finally {
      fs.closeSync(fd);
    }
    hooks.beforeCommit?.();
    // The lock is a folder another writer takes over once it looks abandoned; a document
    // read before such a takeover is never written over what that writer saved.
    if (!ownsLock(lock) || currentText(file) !== read) throw new CrowdLockLost(file);
    fs.renameSync(tmp, file);
    tmp = null;
    const left = new Set(runs.map((r) => r.id));
    for (const r of before) if (!left.has(r.id)) dropEvidence(r.id, file);
    return { out, saved: parse(text).doc };
  } finally {
    if (tmp !== null) {
      try {
        fs.unlinkSync(tmp);
      } catch {
        // already gone
      }
    }
    releaseLock(lock);
  }
}

/** Test seams for a write; only tests pass them, through this parameter. */
export interface CrowdWriteHooks {
  /** Runs between the temp file's write and the commit checks (a writer that pauses there). */
  beforeCommit?: () => void;
}

/** Reads, changes and writes the store under its lock; `change` may mutate the document. */
export function withCrowd<T>(file: string, change: (doc: CrowdFile) => T, hooks: CrowdWriteHooks = {}): T {
  return locked(file, change, hooks).out;
}

/** Whether a pid still runs (EPERM: it runs as someone else). */
export function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** Whether any process of a POSIX process group still runs (on Windows: whether the pid does). */
export function groupAlive(pgid: number): boolean {
  if (process.platform === "win32") return pidAlive(pgid);
  try {
    process.kill(-pgid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

/**
 * A process's start time as the OS reports it, the identity that goes with
 * its pid: `/proc/<pid>/stat` field 22 on Linux, `ps -o lstart=` elsewhere.
 * null when it cannot be read (the process is gone, or there is no `ps`).
 */
export function processStart(pid: number): string | null {
  if (!Number.isInteger(pid) || pid <= 0) return null;
  if (process.platform === "linux") {
    try {
      const stat = fs.readFileSync(`/proc/${pid}/stat`, "utf8");
      // The fields after the command name (which may hold spaces) start at field 3; field 22 is the start time.
      const start = stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19];
      return start && /^\d+$/.test(start) ? `linux:${start}` : null;
    } catch {
      return null;
    }
  }
  if (process.platform === "win32") return null;
  const r = spawnSync("ps", ["-o", "lstart=", "-p", String(pid)], { encoding: "utf8", timeout: 5000, env: { ...process.env, LC_ALL: "C", TZ: "UTC" } });
  const out = (r.stdout ?? "").trim();
  return r.status === 0 && out ? `ps:${out}` : null;
}

/**
 * A run's runner group: `gone` (never started, or no process of the group is
 * left), `ours` (alive, and its leader is still the process recorded at the
 * spawn), or `unconfirmed` (alive, but its leader is gone or is another
 * process: it may not be this run's, so it is not signalled).
 */
export type GroupCheck = "gone" | "ours" | "unconfirmed";

export function checkGroup(r: Pick<CrowdRun, "pgid" | "pgidStart">): GroupCheck {
  if (r.pgid === undefined || !groupAlive(r.pgid)) return "gone";
  if (!r.pgidStart) return "unconfirmed";
  return processStart(r.pgid) === r.pgidStart ? "ours" : "unconfirmed";
}

// ---- the run's processes outside its group -----------------------------------------

/**
 * Where the holder writes the run's descendants (pid, group, start time) while
 * they are alive: Playwright starts Chromium detached, in a group of its own,
 * which the runner group's signals do not reach. Replaced by rename, read
 * without following a symlink.
 */
export const PROCS_FILE = "procs.json";
const MAX_TRACKED = 4096;

export interface Tracked {
  pid: number;
  pgid: number;
  start: string;
}

export interface ProcessRow {
  pid: number;
  ppid: number;
  pgid: number;
  start: string;
}

/**
 * Every process with its parent, group and start time (the same identity as
 * {@link processStart}): `/proc` on Linux, one `ps -A` elsewhere. null when it
 * cannot be read.
 */
export function processTable(): Map<number, ProcessRow> | null {
  if (process.platform === "win32") return null;
  const out = new Map<number, ProcessRow>();
  if (process.platform === "linux") {
    let names: string[];
    try {
      names = fs.readdirSync("/proc");
    } catch {
      return null;
    }
    for (const n of names) {
      if (!/^\d+$/.test(n)) continue;
      try {
        const stat = fs.readFileSync(`/proc/${n}/stat`, "utf8");
        const f = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
        out.set(Number(n), { pid: Number(n), ppid: Number(f[1]), pgid: Number(f[2]), start: `linux:${f[19]}` });
      } catch {
        // gone while being read
      }
    }
    return out;
  }
  const r = spawnSync("ps", ["-A", "-o", "pid=,ppid=,pgid=,lstart="], { encoding: "utf8", timeout: 5000, maxBuffer: 1 << 24, env: { ...process.env, LC_ALL: "C", TZ: "UTC" } });
  if (r.status !== 0 || !r.stdout) return null;
  for (const line of r.stdout.split("\n")) {
    const m = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S.*?)\s*$/.exec(line);
    if (m) out.set(Number(m[1]), { pid: Number(m[1]), ppid: Number(m[2]), pgid: Number(m[3]), start: `ps:${m[4]}` });
  }
  return out;
}

/** The descendants the holder recorded for a run; a missing, symlinked or damaged file reads as none. */
export function readTracked(evidence: string | undefined): Tracked[] {
  if (!evidence) return [];
  let fd: number;
  try {
    fd = fs.openSync(path.join(evidence, PROCS_FILE), fs.constants.O_RDONLY | NOFOLLOW);
  } catch {
    return [];
  }
  try {
    const raw = JSON.parse(fs.readFileSync(fd, "utf8"));
    if (!Array.isArray(raw)) return [];
    const out: Tracked[] = [];
    for (const v of raw.slice(0, MAX_TRACKED)) {
      if (v && Number.isInteger(v.pid) && v.pid > 1 && Number.isInteger(v.pgid) && v.pgid > 0 && typeof v.start === "string" && v.start && v.pid !== process.pid)
        out.push({ pid: v.pid, pgid: v.pgid, start: v.start });
    }
    return out;
  } catch {
    return [];
  } finally {
    fs.closeSync(fd);
  }
}

/** The recorded descendants that are still the same processes (pid and start time). */
export function trackedAlive(list: readonly Tracked[], table: Map<number, ProcessRow> | null = list.length ? processTable() : null): Tracked[] {
  if (!list.length) return [];
  return list.filter((t) => (table ? table.get(t.pid)?.start === t.start : processStart(t.pid) === t.start));
}

/**
 * Where the holder writes its own pid and start time as its first act, before
 * it starts the runner (created here, never through a symlink): a supervisor
 * that dies between the spawn and the publication of the group leaves a
 * `starting` row with its evidence folder but no group, and this file is how a
 * stop or a reap finds the group anyway.
 */
export const HOLDER_FILE = "holder.json";

/** The holder's identity from a run's evidence folder; a missing, symlinked, non-regular or damaged file reads as none. */
export function readHolder(evidence: string | undefined): { pid: number; start: string } | null {
  if (!evidence) return null;
  let fd: number;
  try {
    fd = fs.openSync(path.join(evidence, HOLDER_FILE), fs.constants.O_RDONLY | NOFOLLOW | NONBLOCK);
  } catch {
    return null;
  }
  try {
    if (!fs.fstatSync(fd).isFile()) return null;
    const v = JSON.parse(fs.readFileSync(fd, "utf8"));
    return v && Number.isInteger(v.pid) && v.pid > 1 && v.pid !== process.pid && typeof v.start === "string" && v.start ? { pid: v.pid, start: v.start } : null;
  } catch {
    return null;
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * A run's group as recorded, or — for a row whose group was never published —
 * the one its holder named in {@link HOLDER_FILE}. Signalling it stays bound
 * to the leader's identity (pid and start time), as for a published group.
 */
export function groupOf<T extends Pick<CrowdRun, "pgid" | "pgidStart" | "evidence">>(r: T): T {
  if (r.pgid !== undefined) return r;
  const h = readHolder(r.evidence);
  return h ? { ...r, pgid: h.pid, pgidStart: h.start } : r;
}

/**
 * A run's processes: its runner group as {@link checkGroup} sees it (the
 * holder's own record standing in for an unpublished group), and when that
 * group is gone, the descendants the holder recorded outside it — any of them
 * still alive is `ours` (identity-checked), so the run is not ended yet.
 */
export function checkRun(r: Pick<CrowdRun, "pgid" | "pgidStart" | "evidence">): GroupCheck {
  const g = checkGroup(groupOf(r));
  if (g !== "gone") return g;
  return trackedAlive(readTracked(r.evidence)).length ? "ours" : "gone";
}

/** Whether a run's supervisor is gone: its pid is dead, or now belongs to another process (another start time). */
export function supervisorGone(r: Pick<CrowdRun, "pid" | "pidStart">, alive: (pid: number) => boolean = pidAlive, startOf: ((pid: number) => string | null) | null = processStart): boolean {
  if (r.pid === undefined) return false;
  if (!alive(r.pid)) return true;
  // null: `alive` already compared the identity (a snapshot read before the lock).
  if (!r.pidStart || startOf === null) return false;
  // A start time that cannot be read (Windows, or ps failing) proves nothing: the live pid is
  // kept as the supervisor, so its run keeps its host rather than being taken for lost.
  const now = startOf(r.pid);
  return now !== null && now !== r.pidStart;
}

/**
 * Finds every active run whose supervisor is gone: its pid is dead or another
 * process's (see {@link supervisorGone}), or a start got no supervisor within
 * {@link START_TIMEOUT_MS}. A run whose processes are confirmed gone is ended;
 * one whose processes may still be alive is only marked `stopping` (it keeps
 * its host) until they are ended and verified gone. Mutates `doc`; returns the
 * lost runs so the caller can end their processes.
 */
export function markLostRuns(
  doc: CrowdFile,
  alive: (pid: number) => boolean = pidAlive,
  now: Date = new Date(),
  group: (r: CrowdRun) => GroupCheck = checkRun,
  startOf: ((pid: number) => string | null) | null = processStart,
): CrowdRun[] {
  const lost: CrowdRun[] = [];
  for (const r of doc.runs) {
    if (!isActive(r)) continue;
    const gone = r.pid !== undefined ? supervisorGone(r, alive, startOf) : now.getTime() - Date.parse(r.answeredAt ?? r.askedAt) > START_TIMEOUT_MS;
    if (!gone) continue;
    // A stop already asked for (`stopped`, `crowd-off`) is the reason; otherwise the supervisor was lost.
    r.stopReason = r.stopReason ?? "supervisor-lost";
    if (group(r) === "gone") {
      r.state = "ended";
      r.endedAt = now.toISOString();
    } else {
      r.state = "stopping";
    }
    lost.push({ ...r });
  }
  return lost;
}

/**
 * What the lost-run check needs, read before the lock (a `ps` or `/proc` read
 * is not done while the store is locked): per active run, whether its
 * supervisor is alive and how its processes look. A run that is not in the
 * snapshot, or whose pid or group changed since, counts as alive (not lost):
 * the safe side, it keeps its host.
 */
export interface Liveness {
  alive: (pid: number) => boolean;
  startOf: null;
  group: (r: CrowdRun) => GroupCheck;
}

export function livenessSnapshot(doc: CrowdFile): Liveness {
  const seen = new Map<string, { gone: boolean; group: GroupCheck; pid?: number; pgid?: number }>();
  for (const r of doc.runs) {
    if (!isActive(r)) continue;
    seen.set(r.id, { gone: supervisorGone(r), group: checkRun(r), ...(r.pid !== undefined ? { pid: r.pid } : {}), ...(r.pgid !== undefined ? { pgid: r.pgid } : {}) });
  }
  const pidGone = new Map<number, boolean>();
  for (const [, v] of seen) if (v.pid !== undefined) pidGone.set(v.pid, v.gone);
  return {
    // Only a pid the snapshot saw gone counts as gone; identity was part of that look.
    alive: (pid) => pidGone.get(pid) !== true,
    startOf: null,
    group: (r) => {
      const v = seen.get(r.id);
      return v && v.pid === r.pid && v.pgid === r.pgid ? v.group : "unconfirmed";
    },
  };
}

/**
 * The places a host occupies: `hostname:port`, lower-case, with every loopback
 * name (`localhost`, 127.0.0.0/8, `[::1]`) as `loopback:<port>` — one
 * destination however it is spelled. A host without a port is reachable on 80
 * and 443, so it occupies both. Pure.
 */
export function hostKeys(host: string): string[] {
  const h = host.trim().toLowerCase();
  const m = /^(\[[^\]]*\]|[^:]*)(?::(\d+))?$/.exec(h);
  const name = m ? m[1]! : h;
  const ports = m && m[2] !== undefined ? [String(Number(m[2]))] : ["80", "443"];
  const loopback = name === "localhost" || name === "[::1]" || name === "::1" || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(name) || name.endsWith(".localhost");
  return ports.map((p) => `${loopback ? "loopback" : name}:${p}`);
}

/** Every place a run occupies: its target and every extra host. Pure. */
export function runKeys(r: Pick<CrowdRun, "host" | "hosts">): Set<string> {
  return new Set([r.host, ...r.hosts].flatMap(hostKeys));
}

const OFF = "crowd is off (crowd off): asks and starts are refused until `agent-nexus crowd on` from a terminal or the Agent Nexus window";

/**
 * A new run at the top; refused while the crowd is off, or while
 * {@link CROWD_RUNS_MAX} runs are open. An id already taken gets a fresh one
 * (a stored run is never replaced). Returns the run as stored (cleaned).
 */
export function addRun(run: CrowdRun, file: string = CROWD_FILE): { run: CrowdRun } | { refused: string } {
  const { out, saved } = locked(file, (doc): { id: string } | { refused: string } => {
    if (doc.off) return { refused: OFF };
    if (doc.runs.filter((r) => !terminal(r)).length >= CROWD_RUNS_MAX) return { refused: `${CROWD_RUNS_MAX} crowd runs are open; decline or remove some first` };
    let id = run.id;
    for (let i = 0; doc.runs.some((r) => r.id === id); i++) {
      if (i >= 20) return { refused: "no free crowd run id; try again" };
      id = `${run.id.slice(0, "cr-YYYYMMDD-".length)}${crypto.randomBytes(3).toString("hex")}`;
    }
    doc.runs = [{ ...run, id }, ...doc.runs];
    return { id };
  });
  if ("refused" in out) return out;
  const stored = saved.runs.find((r) => r.id === out.id);
  return stored ? { run: stored } : { refused: "the run was not kept" };
}

/** Changes one stored run under the lock; a run that is gone stays gone. */
export function updateRun(id: string, change: (r: CrowdRun) => CrowdRun, file: string = CROWD_FILE): CrowdRun | null {
  return withCrowd(file, (doc) => {
    const i = doc.runs.findIndex((r) => r.id === id);
    if (i < 0) return null;
    doc.runs[i] = change(doc.runs[i]!);
    return doc.runs[i]!;
  });
}

/** Takes a run off with its evidence folder; a run that is starting, running or stopping stays. */
export function removeRun(id: string, file: string = CROWD_FILE): "removed" | "missing" | "active" {
  return withCrowd(file, (doc) => {
    const r = doc.runs.find((x) => x.id === id);
    if (!r) return "missing";
    if (isActive(r)) return "active";
    doc.runs = doc.runs.filter((x) => x.id !== id);
    // `write` removes the evidence of every run that left the file.
    return "removed";
  });
}

/** The kill switch's flag. */
export function setOff(off: boolean, file: string = CROWD_FILE, now: Date = new Date()): void {
  withCrowd(file, (doc) => {
    if (off) doc.off = doc.off ?? { at: now.toISOString() };
    else delete doc.off;
  });
}

/**
 * The start's claim (2.2): under the lock, ends lost runs, then moves `id`
 * from asked to starting when the crowd is on and no other run holds its host.
 */
/** Whether two asked rows carry the same ask: target, hosts, load, visit, project, class and entry. */
function sameAsked(a: CrowdRun, b: CrowdRun): boolean {
  const pick = (r: CrowdRun) => JSON.stringify([r.host, r.origin, r.path, r.hosts, r.load.planned, r.visit, r.project, r.targetClass, r.entry ?? null, r.shares, r.environment ?? null]);
  return pick(a) === pick(b);
}

export function claimHost(
  id: string,
  o: { file?: string; alive?: (pid: number) => boolean; group?: (r: CrowdRun) => GroupCheck; via: "terminal" | "window"; now?: Date; expect?: CrowdRun },
): { run: CrowdRun; lost: CrowdRun[] } | { refused: string; lost: CrowdRun[] } {
  const now = o.now ?? new Date();
  const file = o.file ?? CROWD_FILE;
  // Liveness is read before the lock; under it only the snapshot is consulted.
  const live = o.alive || o.group ? null : livenessSnapshot(readCrowd(file));
  return withCrowd(file, (doc) => {
    const lost = live ? markLostRuns(doc, live.alive, now, live.group, live.startOf) : markLostRuns(doc, o.alive ?? pidAlive, now, o.group ?? checkRun);
    if (doc.off) return { refused: OFF, lost };
    const r = doc.runs.find((x) => x.id === id);
    if (!r) return { refused: `no crowd run ${id}`, lost };
    if (r.state !== "asked") return { refused: `${id} is ${r.state}; only an asked run can be started, and a new ask is a new run`, lost };
    // The row the caller checked (and the person confirmed) is the row started: nothing it was asked with may differ now.
    if (o.expect && !sameAsked(o.expect, r)) return { refused: `${id} changed since it was confirmed; it stays asked (ask again for a new card)`, lost };
    const mine = runKeys(r);
    const busy = doc.runs.find((x) => x.id !== id && isActive(x) && [...runKeys(x)].some((k) => mine.has(k)));
    if (busy) {
      const orphan = lost.some((x) => x.id === busy.id);
      return {
        refused: orphan
          ? `${r.host} still has the runner of ${busy.id}, whose supervisor is gone and whose processes are not confirmed ended; stop it first (agent-nexus crowd stop ${busy.id})`
          : `${r.host} shares a destination with a run that is ${busy.state} (${busy.id}, on ${[busy.host, ...busy.hosts.slice(1)].join(", ")}); one run per destination at a time`,
        lost,
      };
    }
    r.state = "starting";
    r.answeredAt = now.toISOString();
    r.answeredVia = o.via;
    return { run: { ...r }, lost };
  });
}
