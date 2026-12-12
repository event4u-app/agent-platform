/**
 * Crowd ramps (road-to-a-capacity-measured-from-another-machine 3.1, CA1, CA6, CA7):
 * the same visit at stepped sizes, each step an ordinary crowd run asked twice. A ramp
 * starts nothing itself. It asks one child run at a time (`crowd ask` semantics, the
 * same gate and card); the person confirms each child like any crowd run — on a
 * terminal by typing the host back, in the window through its native confirmation —
 * and never through the ramp. When a child ends, the ramp reads its record, decides
 * the step per CA7 and asks the next child, or ends.
 *
 * CA7: a stop condition (CD7) in both repetitions → the step failed; in one of two →
 * unsettled; a stop button, the kill switch, a lost or failed runner, a declined or
 * missing child, or a generator `hold` sample → void. Each of these ends the ramp.
 *
 * Store: `<state root>/crowd-ramps.json` (store-manifest row `crowd-ramps`), schema 1,
 * mode 0600, written under a file lock. It also holds the ramps switch (`on`), off
 * until the person turns it on (`crowd ramp on`). The crowd seam refuses an agent's
 * write to this file. A damaged file reads as ramps off and is never written over.
 * Way out: `crowd ramp off` (ends every open ramp and declines a child waiting for an answer; refuses
 * new ones), `crowd off` (the kill switch ends every ramp), `crowd ramp decline <id>`.
 */

import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";

import { addRun, CROWD_FILE, findRun, readCrowd, updateRun, type CrowdRun, type RunState, type StopReason } from "./crowd-runs.js";
import { CROWD_ERROR_MIN_RESULTS, CROWD_ERROR_SHARE, CROWD_ERROR_WINDOW_MS, CROWD_SLOW_FOR_MS, CROWD_SLOW_STEP_MS, CROWD_TOO_MANY_STATUSES } from "./crowd-stops.js";
import { askDecision, CROWD_CEILING } from "./crowd-target.js";
import { checkVisit } from "./crowd-visit.js";
import { withFileLockSync } from "./locks.js";
import { ROOT } from "./profiles.js";
import { cleanJson } from "./store-guard.js";

export const RAMP_FILE = path.join(ROOT, "crowd-ramps.json");
export const RAMP_SCHEMA = 1;
export const RAMP_ID = /^rp-[0-9]{8}-[0-9a-f]{6}$/;
/** CD10: every step runs twice. */
export const RAMP_REPETITIONS = 2;
/** Ended ramps kept, newest first; open ones are never dropped. */
export const RAMPS_KEPT = 20;
/** Never more steps than this in one ramp. */
export const MAX_RAMP_STEPS = 10;
/** CA6: the default steps (a setting, `crowd settings set rampSteps …`). */
export const DEFAULT_RAMP_STEPS: readonly number[] = Object.freeze([1, 5, 10, 15, 20]);

/** What one child run counted for its step. */
export type ChildOutcome = "held" | "failed" | "void";
/** What a step came to (CA7). */
export type StepKind = "held" | "failed" | "unsettled" | "void";

/** Why a child or a ramp was void, or which stop condition failed it. */
export type RampReason =
  | "error-share"
  | "slow"
  | "too-many"
  | "stopped"
  | "crowd-off"
  | "supervisor-lost"
  | "runner-failed"
  | "ceiling"
  | "generator-hold"
  | "declined"
  | "missing"
  | "ramps-off"
  | "ramp-declined"
  | "ask-refused"
  | "unknown";

export interface RampChild {
  step: number;
  rep: number;
  run: string;
  /** The child's own CD14 hash: the ramp's inputs with the size of this step. */
  hash: string;
  /** Set once the child ended and the ramp read it. */
  outcome?: ChildOutcome;
  reason?: RampReason;
}

export interface RampResult {
  kind: StepKind;
  /** The step the ramp ended at (for `held`: the largest step). */
  step: number;
  reason?: RampReason;
  /** Why a next child could not be asked (`ask-refused`), as the gate said it. */
  note?: string;
}

export interface CrowdRamp {
  id: string;
  createdAt: string;
  host: string;
  origin: string;
  path: string;
  targetClass: CrowdRun["targetClass"];
  entry?: string;
  project: string;
  visit: { file: string; sha: string };
  /** Extra hosts (`--allow-host`), as asked; every child is asked with them. */
  allowHosts: string[];
  seconds: number;
  steps: number[];
  /** CA1: CD14's inputs with the size replaced by the step list. */
  hash: string;
  ceiling: { maxVisitors: number; maxSeconds: number };
  state: "open" | "ended";
  children: RampChild[];
  result?: RampResult;
  endedAt?: string;
}

export interface RampFile {
  schema: 1;
  /** The ramps switch: absent is off (the default). */
  on?: { at: string };
  ramps: CrowdRamp[];
}

/** Where a ramp reads and writes; tests pass their own files through this parameter only. */
export interface RampFiles {
  rampFile?: string;
  crowdFile?: string;
}

// ---- pure rules ------------------------------------------------------------------

/** CD7's pass conditions, as a run is judged by them: part of every hash. */
export const PASS_CONDITIONS = Object.freeze({
  errorShare: CROWD_ERROR_SHARE,
  errorWindowMs: CROWD_ERROR_WINDOW_MS,
  errorMinResults: CROWD_ERROR_MIN_RESULTS,
  slowStepMs: CROWD_SLOW_STEP_MS,
  slowForMs: CROWD_SLOW_FOR_MS,
  tooMany: [...CROWD_TOO_MANY_STATUSES],
});

const sha = (v: unknown): string => crypto.createHash("sha256").update(JSON.stringify(v)).digest("hex");

/** CD14 for one child (`size`) or for a ramp (`steps`): visit, crowd model, size or steps, pass conditions. Pure. */
export function workloadHash(o: { visitSha: string; seconds: number } & ({ size: number } | { steps: readonly number[] })): string {
  const size = "size" in o ? { visitors: o.size } : { steps: [...o.steps] };
  return sha({ cd14: 1, visit: o.visitSha, model: "closed", seconds: o.seconds, ...size, pass: PASS_CONDITIONS });
}

/** Steps from `1,5,10`: whole numbers from 1, rising, at most {@link MAX_RAMP_STEPS}, none above the crowd ceiling. Pure. */
export function parseSteps(raw: unknown, ceiling: number = CROWD_CEILING.maxVisitors): { steps: number[] } | { refused: string } {
  if (typeof raw !== "string" || !/^\s*[0-9]+(\s*,\s*[0-9]+)*\s*$/.test(raw)) return { refused: "ramp steps are whole numbers separated by commas, e.g. 1,5,10,15,20" };
  const steps = raw.split(",").map((s) => Number(s.trim()));
  if (steps.length > MAX_RAMP_STEPS) return { refused: `a ramp has at most ${MAX_RAMP_STEPS} steps` };
  for (const [i, n] of steps.entries()) {
    if (!Number.isSafeInteger(n) || n < 1) return { refused: `ramp step ${n} is not a number of visitors from 1` };
    if (n > ceiling) return { refused: `ramp step ${n} is above the crowd ceiling of ${ceiling} visitors; a ramp never goes above it` };
    if (i > 0 && n <= steps[i - 1]!) return { refused: "ramp steps must rise, each larger than the one before" };
  }
  return { steps };
}

const FAILURES: readonly StopReason[] = ["error-share", "slow", "too-many"];

/** What an ended child counted for (CA7), or null while it is asked or active. Pure. */
export function childOutcome(run: Pick<CrowdRun, "state" | "stopReason" | "generator"> | null): { outcome: ChildOutcome; reason?: RampReason } | null {
  if (!run) return { outcome: "void", reason: "missing" };
  if (run.state === "declined") return { outcome: "void", reason: "declined" };
  if (run.state !== "ended") return null;
  // A generator short of room makes every number of the run the generator's as much as the site's.
  if (run.generator?.samples.some((s) => s.verdict === "hold")) return { outcome: "void", reason: "generator-hold" };
  if (run.stopReason === "planned-end") return { outcome: "held" };
  if (run.stopReason && FAILURES.includes(run.stopReason)) return { outcome: "failed", reason: run.stopReason as RampReason };
  return { outcome: "void", reason: (run.stopReason as RampReason | undefined) ?? "unknown" };
}

/** A step's result from its decided children, or null while a repetition is still owed. Pure. */
export function stepResult(children: readonly Pick<RampChild, "outcome" | "reason">[]): { kind: StepKind; reason?: RampReason } | null {
  const done = children.filter((c) => c.outcome);
  const v = done.find((c) => c.outcome === "void");
  if (v) return { kind: "void", reason: v.reason };
  if (done.length < RAMP_REPETITIONS) return null;
  const failed = done.filter((c) => c.outcome === "failed");
  if (failed.length === done.length) return { kind: "failed", reason: failed[0]!.reason };
  if (failed.length > 0) return { kind: "unsettled", reason: failed[0]!.reason };
  return { kind: "held" };
}

/** The next child a ramp owes, or the result it ends with. Pure. */
export function nextOf(ramp: Pick<CrowdRamp, "steps" | "children">): { step: number; rep: number } | { result: RampResult } {
  for (const step of ramp.steps) {
    const mine = ramp.children.filter((c) => c.step === step);
    const r = stepResult(mine);
    if (r === null) return { step, rep: mine.length + 1 };
    if (r.kind !== "held") return { result: { kind: r.kind, step, ...(r.reason ? { reason: r.reason } : {}) } };
  }
  return { result: { kind: "held", step: ramp.steps[ramp.steps.length - 1]! } };
}

// ---- the store -------------------------------------------------------------------------

const empty = (): RampFile => ({ schema: 1, ramps: [] });
const str = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);
const posInt = (v: unknown): number | undefined => (Number.isSafeInteger(v) && (v as number) > 0 ? (v as number) : undefined);
const HEX64 = /^[0-9a-f]{64}$/;
const REASONS: readonly RampReason[] = ["error-share", "slow", "too-many", "stopped", "crowd-off", "supervisor-lost", "runner-failed", "ceiling", "generator-hold", "declined", "missing", "ramps-off", "ramp-declined", "ask-refused", "unknown"];
const KINDS: readonly StepKind[] = ["held", "failed", "unsettled", "void"];
const reasonOf = (v: unknown): { reason?: RampReason } => (REASONS.includes(v as RampReason) ? { reason: v as RampReason } : {});

function childOf(v: any): RampChild | null {
  if (!v || typeof v !== "object" || typeof v.run !== "string" || !/^cr-[0-9]{8}-[0-9a-f]{6}$/.test(v.run)) return null;
  const step = posInt(v.step);
  const rep = posInt(v.rep);
  if (!step || !rep || typeof v.hash !== "string" || !HEX64.test(v.hash)) return null;
  const outcome = v.outcome === "held" || v.outcome === "failed" || v.outcome === "void" ? (v.outcome as ChildOutcome) : undefined;
  return { step, rep, run: v.run, hash: v.hash, ...(outcome ? { outcome, ...reasonOf(v.reason) } : {}) };
}

function rampOf(v: any): CrowdRamp | null {
  if (!v || typeof v !== "object" || typeof v.id !== "string" || !RAMP_ID.test(v.id)) return null;
  if (v.state !== "open" && v.state !== "ended") return null;
  const seconds = posInt(v.seconds);
  const steps = Array.isArray(v.steps) ? v.steps.filter((n: unknown) => posInt(n)) : [];
  if (!seconds || !steps.length || steps.length !== v.steps.length || typeof v.hash !== "string" || !HEX64.test(v.hash)) return null;
  if (typeof v.host !== "string" || typeof v.origin !== "string" || typeof v.path !== "string" || typeof v.project !== "string") return null;
  // Steps rise within the ceiling; each child is one known step and repetition, once (review 7: a store cannot manufacture a held step).
  if (steps.some((n: number, i: number) => n > CROWD_CEILING.maxVisitors || (i > 0 && n <= steps[i - 1]))) return null;
  const children = Array.isArray(v.children) ? v.children.map(childOf) : [];
  if (children.some((c: RampChild | null) => c === null)) return null;
  const seen = new Set<string>();
  for (const c of children as RampChild[]) {
    if (!steps.includes(c.step) || c.rep > RAMP_REPETITIONS || seen.has(`${c.step}/${c.rep}`) || seen.has(c.run)) return null;
    seen.add(`${c.step}/${c.rep}`).add(c.run);
  }
  const r = v.result;
  const result: RampResult | undefined =
    r && typeof r === "object" && KINDS.includes(r.kind) && posInt(r.step) ? { kind: r.kind, step: r.step, ...reasonOf(r.reason), ...(typeof r.note === "string" && r.note ? { note: r.note.slice(0, 300) } : {}) } : undefined;
  return {
    id: v.id,
    createdAt: str(v.createdAt) ?? "",
    host: v.host.toLowerCase(),
    origin: v.origin,
    path: v.path,
    targetClass: ["local", "development", "staging", "production", "unknown"].includes(v.targetClass) ? v.targetClass : "unknown",
    ...(typeof v.entry === "string" ? { entry: v.entry } : {}),
    project: v.project,
    visit: { file: str(v.visit?.file) ?? "", sha: typeof v.visit?.sha === "string" && HEX64.test(v.visit.sha) ? v.visit.sha : "" },
    allowHosts: Array.isArray(v.allowHosts) ? v.allowHosts.filter((h: unknown): h is string => typeof h === "string") : [],
    seconds,
    steps,
    hash: v.hash,
    ceiling: { maxVisitors: posInt(v.ceiling?.maxVisitors) ?? CROWD_CEILING.maxVisitors, maxSeconds: posInt(v.ceiling?.maxSeconds) ?? CROWD_CEILING.maxSeconds },
    state: v.state,
    children: children as RampChild[],
    ...(result ? { result } : {}),
    ...(typeof v.endedAt === "string" ? { endedAt: v.endedAt } : {}),
  };
}

/** A ramp store with a row or a shape that does not read: nothing is written over it, and ramps count as off. */
export class RampStoreInvalid extends Error {
  constructor(readonly file: string) {
    super(`crowd: ${file} could not be read as a ramp store, so ramps count as off and nothing was written over it; move the file away to start over`);
    this.name = "RampStoreInvalid";
  }
}

function parse(text: string): { doc: RampFile; ok: boolean } {
  let raw: any;
  try {
    raw = JSON.parse(text);
  } catch {
    return { doc: empty(), ok: false };
  }
  if (!raw || typeof raw !== "object" || raw.schema !== RAMP_SCHEMA || !Array.isArray(raw.ramps)) return { doc: empty(), ok: false };
  const rows = (raw.ramps as unknown[]).map(rampOf);
  const ramps = rows.filter((r): r is CrowdRamp => r !== null);
  return { doc: { schema: 1, ...(typeof raw.on?.at === "string" ? { on: { at: raw.on.at } } : {}), ramps }, ok: ramps.length === rows.length };
}

/** The ramp store. Missing reads as empty with ramps off; one that does not read whole reads with ramps off (fail closed). */
export function readRamps(file: string = RAMP_FILE): RampFile {
  let text: string;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch {
    return empty();
  }
  const { doc, ok } = parse(text);
  if (ok) return doc;
  const { on: _off, ...rest } = doc;
  return rest;
}

export function findRamp(id: string, file: string = RAMP_FILE): CrowdRamp | null {
  return readRamps(file).ramps.find((r) => r.id === id) ?? null;
}

/** The ramp `run` belongs to, with its place in it. */
export function rampOfRun(runId: string, file: string = RAMP_FILE): { ramp: CrowdRamp; child: RampChild } | null {
  for (const ramp of readRamps(file).ramps) {
    const child = ramp.children.find((c) => c.run === runId);
    if (child) return { ramp, child };
  }
  return null;
}

/** Every ended ramp beyond {@link RAMPS_KEPT}, oldest first, is dropped; an open one never is. Pure. */
export function keptRamps(ramps: readonly CrowdRamp[]): CrowdRamp[] {
  let room = RAMPS_KEPT;
  return ramps.filter((r) => r.state === "open" || room-- > 0);
}

/** The ramp store changed while this writer held its lock (the lock was taken over as stale): nothing is written over it. */
export class RampLockLost extends Error {
  constructor(readonly file: string) {
    super(`crowd: ${file} changed while it was being written (another writer took the lock), so nothing was written over it; try again`);
    this.name = "RampLockLost";
  }
}

/** Child runs asked inside the write in progress: declined again if that write does not land (review 2). */
let askedInWrite: { runs: string[]; crowdFile: string } | null = null;

const textOf = (file: string): string | null => {
  try {
    return fs.readFileSync(file, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw e;
  }
};

/**
 * Reads, changes and writes the ramp store under its lock; `change` may mutate the document.
 * The rename happens only while the file is still the text this writer read (a writer that
 * paused past the lock's staleness and lost it to another writes nothing). A child run asked
 * inside a write that does not land is declined, so no asked run is left without its ramp.
 */
export function withRamps<T>(file: string, change: (doc: RampFile) => T, io: Pick<RampIo, "beforeCommit"> = {}, crowdFile: string = CROWD_FILE): T {
  const asked = { runs: [] as string[], crowdFile };
  const outer = askedInWrite;
  askedInWrite = asked;
  try {
    return withRampsLocked(file, change, io);
  } catch (e) {
    for (const id of asked.runs) {
      try {
        updateRun(id, (x) => (x.state === "asked" ? { ...x, state: "declined", note: "its ramp could not be saved" } : x), asked.crowdFile);
      } catch {
        console.error(`crowd: ${id} was asked for a ramp that was not saved and could not be declined; decline it: agent-nexus crowd answer ${id} --decline`);
      }
    }
    throw e;
  } finally {
    askedInWrite = outer;
  }
}

function withRampsLocked<T>(file: string, change: (doc: RampFile) => T, io: Pick<RampIo, "beforeCommit">): T {
  return withFileLockSync(file, () => {
    let text: string | null = null;
    try {
      text = fs.readFileSync(file, "utf8");
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw new RampStoreInvalid(file);
    }
    let doc = empty();
    if (text !== null) {
      const p = parse(text);
      if (!p.ok) throw new RampStoreInvalid(file);
      doc = p.doc;
    }
    const out = change(doc);
    const clean = cleanJson("crowd-ramps", { schema: RAMP_SCHEMA, ...(doc.on ? { on: doc.on } : {}), ramps: keptRamps(doc.ramps) });
    if (clean === null) throw new Error("crowd: the credential check is not working, so the ramp was not saved");
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    const tmp = `${file}.${process.pid}-${crypto.randomBytes(4).toString("hex")}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(clean, null, 2) + "\n", { mode: 0o600, flag: "wx" });
    try {
      io.beforeCommit?.();
      if (textOf(file) !== text) throw new RampLockLost(file);
      fs.renameSync(tmp, file);
    } catch (e) {
      fs.rmSync(tmp, { force: true });
      throw e;
    }
    return out;
  });
}

// ---- asking a child ----------------------------------------------------------------------

/** The visit check at ask time (crowd 3.1): the file's own bytes. */
function visitRefused(project: string, file: string): string | null {
  let source: string;
  try {
    source = fs.readFileSync(path.join(project, ...file.split("/")), "utf8");
  } catch (e) {
    return `--visit ${file} could not be read (${(e as NodeJS.ErrnoException).code ?? String(e)})`;
  }
  const v = checkVisit(source);
  return "refused" in v ? `--visit ${file} is refused: ${v.refused}` : null;
}

export interface RampIo {
  now?: () => Date;
  /** Test seam: runs before the ramp store's commit checks (a writer that pauses there, or fails). */
  beforeCommit?: () => void;
  /** The project's commit (tests pass one; default `git rev-parse HEAD`). */
  commit?: (project: string) => string | null;
}

/** One child of `ramp` at `step`, as a crowd ask decides it now: the same gate, the same card. */
function decideChild(ramp: Pick<CrowdRamp, "origin" | "path" | "project" | "visit" | "allowHosts" | "seconds">, step: number, io: RampIo): { run: CrowdRun } | { refused: string } {
  const d = askDecision(
    {
      url: `${ramp.origin}${ramp.path}`,
      visitors: String(step),
      seconds: String(ramp.seconds),
      visit: ramp.visit.file,
      allowHosts: ramp.allowHosts,
      project: ramp.project,
      cwd: ramp.project,
    },
    { now: (io.now ?? (() => new Date()))(), ...(io.commit ? { commit: io.commit } : {}) },
  );
  if ("refused" in d) return d;
  const why = visitRefused(d.run.project, d.run.visit.file);
  return why ? { refused: why } : d;
}

/** Asks the child `step`/`rep` of an open ramp in `doc`; on a refusal the ramp ends void. Mutates `doc`'s ramp. */
function askChild(ramp: CrowdRamp, step: number, rep: number, files: Required<RampFiles>, io: RampIo): void {
  const end = (reason: RampReason, note?: string) => endRamp(ramp, { kind: "void", step, reason, ...(note ? { note } : {}) }, io);
  const d = decideChild(ramp, step, io);
  if ("refused" in d) return end("ask-refused", d.refused);
  // A ramp compares its steps only within one hash: the child must be asked with what the ramp was.
  const r = d.run;
  if (r.visit.sha !== ramp.visit.sha || r.targetClass !== ramp.targetClass || r.entry !== ramp.entry || r.host !== ramp.host)
    return end("ask-refused", "the visit file or the target's class changed since the ramp was asked; ask a new ramp");
  const added = addRun(r, files.crowdFile);
  if ("refused" in added) return end("ask-refused", added.refused);
  askedInWrite?.runs.push(added.run.id);
  ramp.children.push({ step, rep, run: added.run.id, hash: workloadHash({ visitSha: ramp.visit.sha, seconds: ramp.seconds, size: step }) });
}

/** Declines an asked child; false when it was answered (started) in the meantime and is no longer asked (review 4). */
function declineChild(id: string, crowdFile: string, io: RampIo): boolean {
  const r = updateRun(id, (x) => (x.state === "asked" ? { ...x, state: "declined", answeredAt: (io.now ?? (() => new Date()))().toISOString() } : x), crowdFile);
  return r === null || r.state === "declined";
}

function endRamp(ramp: CrowdRamp, result: RampResult, io: RampIo): void {
  ramp.state = "ended";
  ramp.result = result;
  ramp.endedAt = (io.now ?? (() => new Date()))().toISOString();
}

const files = (f: RampFiles): Required<RampFiles> => ({ rampFile: f.rampFile ?? RAMP_FILE, crowdFile: f.crowdFile ?? CROWD_FILE });

// ---- asking a ramp ---------------------------------------------------------------------

export interface RampAsk {
  url: unknown;
  seconds: unknown;
  visit: unknown;
  /** `--steps`, or undefined for the setting. */
  steps: unknown;
  allowHosts: string[];
  project: string;
  cwd: string;
}

/**
 * `crowd ramp ask`: checks every step through the crowd gate first (each refusal is
 * the gate's, with its number), then records the ramp and asks its first child. Nothing
 * starts: the child waits for the person's answer like any crowd run.
 */
export function askRamp(input: RampAsk, defaultSteps: readonly number[], f: RampFiles = {}, io: RampIo = {}): { ramp: CrowdRamp } | { refused: string } {
  const fs_ = files(f);
  const store = readRamps(fs_.rampFile);
  if (!store.on) return { refused: "ramps are off (the default): turn them on with `agent-nexus crowd ramp on` from your own terminal" };
  if (readCrowd(fs_.crowdFile).off) return { refused: "crowd is off (crowd off): asks and starts are refused until `agent-nexus crowd on` from a terminal or the Agent Nexus window" };
  const parsed = input.steps === undefined ? parseSteps(defaultSteps.join(",")) : parseSteps(input.steps);
  if ("refused" in parsed) return parsed;
  const { steps } = parsed;
  const now = (io.now ?? (() => new Date()))();
  // Every step through the gate before anything is written: a ramp the gate would refuse at step 20 is refused now.
  let first: CrowdRun | null = null;
  for (const step of steps) {
    const d = askDecision(
      { url: input.url, visitors: String(step), seconds: input.seconds, visit: input.visit, allowHosts: input.allowHosts, project: input.project, cwd: input.cwd },
      { now, commit: io.commit ?? (() => null) },
    );
    if ("refused" in d) return { refused: steps.length > 1 ? `step ${step}: ${d.refused}` : d.refused };
    first ??= d.run;
  }
  const r = first!;
  const why = visitRefused(r.project, r.visit.file);
  if (why) return { refused: why };
  const id = `rp-${now.toISOString().slice(0, 10).replace(/-/g, "")}-${crypto.randomBytes(3).toString("hex")}`;
  const ramp: CrowdRamp = {
    id,
    createdAt: now.toISOString(),
    host: r.host,
    origin: r.origin,
    path: r.path,
    targetClass: r.targetClass,
    ...(r.entry !== undefined ? { entry: r.entry } : {}),
    project: r.project,
    visit: { ...r.visit },
    allowHosts: r.hosts.slice(1),
    seconds: r.load.planned.seconds,
    steps,
    hash: workloadHash({ visitSha: r.visit.sha, seconds: r.load.planned.seconds, steps }),
    ceiling: { maxVisitors: CROWD_CEILING.maxVisitors, maxSeconds: CROWD_CEILING.maxSeconds },
    state: "open",
    children: [],
  };
  return withRamps(
    fs_.rampFile,
    (doc) => {
    if (!doc.on) return { refused: "ramps are off (the default): turn them on with `agent-nexus crowd ramp on` from your own terminal" };
    askChild(ramp, steps[0]!, 1, fs_, { ...io, now: () => now });
    if (ramp.state === "ended") return { refused: ramp.result?.note ?? "the first step could not be asked" };
    doc.ramps = [ramp, ...doc.ramps.filter((x) => x.id !== ramp.id)];
    return { ramp: structuredClone(ramp) };
    },
    io,
    fs_.crowdFile,
  );
}

// ---- moving a ramp on ----------------------------------------------------------------------

/** Advances one open ramp in `doc` by what its children's records say now. Mutates the ramp. */
function advanceIn(ramp: CrowdRamp, rampsOn: boolean, f: Required<RampFiles>, io: RampIo): void {
  if (ramp.state !== "open") return;
  const crowdOff = !!readCrowd(f.crowdFile).off;
  for (let guard = 0; guard < MAX_RAMP_STEPS * RAMP_REPETITIONS + 2 && ramp.state === "open"; guard++) {
    const last = ramp.children[ramp.children.length - 1];
    if (last && !last.outcome) {
      const run = findRun(last.run, f.crowdFile);
      const o = childOutcome(run);
      if (o === null) {
        // Waiting for the person's answer while the kill switch or the ramps switch is off: the ramp ends here.
        if (run?.state === "asked" && (crowdOff || !rampsOn)) {
          // Started by the person since it was read: it runs, and the ramp waits for its end.
          if (!declineChild(run.id, f.crowdFile, io)) return;
          last.outcome = "void";
          last.reason = crowdOff ? "crowd-off" : "ramps-off";
          continue;
        }
        return;
      }
      last.outcome = o.outcome;
      if (o.reason) last.reason = o.reason;
      else delete last.reason;
      continue;
    }
    const next = nextOf(ramp);
    if ("result" in next) return endRamp(ramp, next.result, io);
    if (crowdOff || !rampsOn) return endRamp(ramp, { kind: "void", step: next.step, reason: crowdOff ? "crowd-off" : "ramps-off" }, io);
    askChild(ramp, next.step, next.rep, f, io);
    return;
  }
}

/** Advances every open ramp (or only `id`): reads its children, decides steps, asks the next child or ends it. */
export function advanceRamps(f: RampFiles = {}, io: RampIo = {}, id?: string): CrowdRamp[] {
  const fs_ = files(f);
  const store = readRamps(fs_.rampFile);
  if (!store.ramps.some((r) => r.state === "open" && (id === undefined || r.id === id))) return store.ramps;
  return withRamps(
    fs_.rampFile,
    (doc) => {
      for (const ramp of doc.ramps) if (id === undefined || ramp.id === id) advanceIn(ramp, !!doc.on, fs_, io);
      return structuredClone(doc.ramps);
    },
    io,
    fs_.crowdFile,
  );
}

/** After a crowd run ended or was answered: moves on the ramp it belongs to, if any. Never throws. */
export function advanceRampOfRun(runId: string, f: RampFiles = {}, io: RampIo = {}): void {
  try {
    const of = rampOfRun(runId, files(f).rampFile);
    if (of && of.ramp.state === "open") advanceRamps(f, io, of.ramp.id);
  } catch (e) {
    console.error(`crowd: the ramp of ${runId} was not moved on (${e instanceof Error ? e.message : String(e)}); \`crowd ramp list\` tries again`);
  }
}

/**
 * `crowd ramp decline <id>`: ends an open ramp. A child waiting for an answer is
 * declined; a child that is starting or running is not touched here (stop it with
 * `crowd stop`, which also ends the ramp).
 */
export function declineRamp(id: string, f: RampFiles = {}, io: RampIo = {}): { ramp: CrowdRamp } | { refused: string } {
  const fs_ = files(f);
  return withRamps(fs_.rampFile, (doc) => {
    const ramp = doc.ramps.find((r) => r.id === id);
    if (!ramp) return { refused: `no crowd ramp ${id}` };
    if (ramp.state !== "open") return { refused: `${id} has ended already` };
    const last = ramp.children[ramp.children.length - 1];
    const run = last && !last.outcome ? findRun(last.run, fs_.crowdFile) : null;
    if (run && run.state !== "asked" && childOutcome(run) === null)
      return { refused: `${id}'s step ${last!.step} is ${run.state} (${run.id}); stop it first (agent-nexus crowd stop ${run.id}), which ends the ramp` };
    if (run && run.state === "asked") {
      if (!declineChild(run.id, fs_.crowdFile, io)) return { refused: `${run.id} was just started; stop it first (agent-nexus crowd stop ${run.id}), which ends the ramp` };
      last!.outcome = "void";
      last!.reason = "ramp-declined";
    }
    endRamp(ramp, { kind: "void", step: last?.step ?? ramp.steps[0]!, reason: "ramp-declined" }, io);
    return { ramp: structuredClone(ramp) };
  });
}

/**
 * The ramps switch. Off ends every open ramp now (review 5: turning ramps on again never revives
 * one): a child waiting for an answer is declined; a child already running is a crowd run and
 * goes on until it ends or is stopped (`crowd stop`), but its ramp asks nothing more.
 */
export function setRampsOn(on: boolean, f: RampFiles = {}, io: RampIo = {}): CrowdRamp[] {
  const fs_ = files(f);
  return withRamps(
    fs_.rampFile,
    (doc) => {
      if (on) doc.on = doc.on ?? { at: (io.now ?? (() => new Date()))().toISOString() };
      else delete doc.on;
      if (!on)
        for (const ramp of doc.ramps) {
          advanceIn(ramp, false, fs_, io);
          if (ramp.state !== "open") continue;
          const last = ramp.children[ramp.children.length - 1];
          endRamp(ramp, { kind: "void", step: last?.step ?? ramp.steps[0]!, reason: "ramps-off" }, io);
        }
      return structuredClone(doc.ramps);
    },
    io,
    fs_.crowdFile,
  );
}

/** After the kill switch: every open ramp ends (a child waiting for an answer is declined). */
export function endRampsOnCrowdOff(f: RampFiles = {}, io: RampIo = {}): CrowdRamp[] {
  return advanceRamps(f, io);
}

/** Every open ramp's children that are asked: they belong to the ramp, so `crowd list` can say so. */
export function rampRunIndex(ramps: readonly CrowdRamp[]): Map<string, { ramp: string; step: number; rep: number; steps: number[] }> {
  const m = new Map<string, { ramp: string; step: number; rep: number; steps: number[] }>();
  for (const r of ramps) for (const c of r.children) m.set(c.run, { ramp: r.id, step: c.step, rep: c.rep, steps: [...r.steps] });
  return m;
}

export type { RunState };
