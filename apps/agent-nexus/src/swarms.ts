/**
 * Swarms the person started: one task handed to several agents at once, and
 * the comparisons run over what they produced. `swarms.json` under the state
 * folder, newest first. A swarm is written before its first member starts and
 * again as each member lands, so a start that stops half-way still shows which
 * sessions exist.
 *
 * Schema 2 (road-to-a-swarm-judged-by-its-work 1.1, D8): ids, shas, labels and
 * choices only. The task is kept as its sha-256 (`taskSha`) and read back from
 * a member's own transcript; a comparison's note goes into the comparing
 * session's prompt and is never stored. A schema-1 file (which held the prompt
 * and the notes) is rewritten without them by {@link migrateSwarms}.
 */

import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";

import { PLAIN_CHOICE } from "./choice-token.js";
import { withFileLockSync } from "./locks.js";
import { ROOT, ensureRoot } from "./profiles.js";
import { isProviderId, type ProviderId } from "./providers.js";
import { cleanJson } from "./store-guard.js";

export const SWARMS_FILE = path.join(ROOT, "swarms.json");
export const SWARMS_SCHEMA = 2;
/** Finished swarms beyond this are trimmed, oldest first. */
export const SWARMS_KEPT = 50;
/** Running swarms are kept past {@link SWARMS_KEPT}; beyond this many the oldest go anyway, so the file stays bounded. */
export const SWARMS_CEILING = 200;

export type MemberState = "planned" | "started" | "failed";
export type EvaluationMode = "council" | "arena" | "panel";

export interface SwarmMemberRecord {
  tool: ProviderId;
  model: string;
  effort: string;
  account: string | null;
  state: MemberState;
  /** The hosted session's key, once started. */
  key?: string;
  /** Where it runs: its own worktree, or the swarm's folder. */
  cwd?: string;
  /** When its window started (the host's record), to find a Codex member's own thread. */
  startedAt?: string;
  /** A Codex member's own conversation (`codex/<account>/<thread>`): Codex names its thread itself, so `key` is the window's. */
  thread?: string;
  /** The commit its folder was on when it started (3.1): its change is the patch against this. */
  startSha?: string;
  error?: string;
}

export interface SwarmEvaluation {
  mode: EvaluationMode;
  at: string;
  key?: string;
  /** Started with `--partial`: the members (1-based) that were not done or gone. */
  missing?: number[];
  error?: string;
}

/** Where a swarm's bundle is and how its labels map to members (3.2): `order[k]` is the member index behind label k. */
export interface SwarmBundleKey {
  dir: string;
  seed: string;
  order: number[];
  at: string;
}

export interface Swarm {
  id: string;
  createdAt: string;
  folder: string;
  /** sha-256 of the task every member got; the text itself is never stored. */
  taskSha: string;
  worktree: boolean;
  members: SwarmMemberRecord[];
  evaluations: SwarmEvaluation[];
  bundle?: SwarmBundleKey;
  /** The comparison mode picked at the start (a saved line-up's, or the dialog's): one of three words, never free text. The card opens on it. */
  compare?: EvaluationMode;
  /** The member the owner took (4.7): its 1-based number, the same as `missing` and `swarm status`'s `n`, and when. Nothing else is learned from it. */
  taken?: { member: number; at: string };
  /** Set by `swarm end --yes`: the swarm no longer runs, so retention may trim it. */
  endedAt?: string;
}

/** The sha-256 of a task, as stored. Pure. */
export const taskSha = (task: string): string => crypto.createHash("sha256").update(task, "utf8").digest("hex");

const str = (v: unknown, d = ""): string => (typeof v === "string" ? v : d);
const MODES: readonly EvaluationMode[] = ["council", "arena", "panel"];
const STATES: readonly MemberState[] = ["planned", "started", "failed"];
const SHA = /^[0-9a-f]{7,64}$/;

const choice = (v: unknown): string => (typeof v === "string" && PLAIN_CHOICE.test(v) ? v : "");

function memberOf(v: any): SwarmMemberRecord | null {
  if (!v || typeof v !== "object" || !isProviderId(v.tool)) return null;
  return {
    tool: v.tool,
    // A model or level that is not one word may be text meant for elsewhere: it is read as the tool's default.
    model: choice(v.model),
    effort: choice(v.effort),
    account: typeof v.account === "string" ? v.account : null,
    state: STATES.includes(v.state) ? v.state : "failed",
    ...(typeof v.key === "string" ? { key: v.key } : {}),
    ...(typeof v.cwd === "string" ? { cwd: v.cwd } : {}),
    ...(typeof v.startedAt === "string" ? { startedAt: v.startedAt } : {}),
    ...(typeof v.thread === "string" ? { thread: v.thread } : {}),
    ...(typeof v.startSha === "string" && SHA.test(v.startSha) ? { startSha: v.startSha } : {}),
    ...(typeof v.error === "string" ? { error: v.error } : {}),
  };
}

function evaluationOf(v: any): SwarmEvaluation | null {
  if (!v || typeof v !== "object" || !MODES.includes(v.mode)) return null;
  const missing = Array.isArray(v.missing) ? v.missing.filter((n: unknown) => Number.isInteger(n) && (n as number) > 0) : [];
  return { mode: v.mode, at: str(v.at), ...(typeof v.key === "string" ? { key: v.key } : {}), ...(missing.length ? { missing } : {}), ...(typeof v.error === "string" ? { error: v.error } : {}) };
}

function bundleOf(v: any, members: number): SwarmBundleKey | undefined {
  if (!v || typeof v !== "object" || typeof v.dir !== "string" || typeof v.seed !== "string" || !Array.isArray(v.order)) return undefined;
  const order = v.order.filter((n: unknown) => Number.isInteger(n) && (n as number) >= 0 && (n as number) < members);
  return { dir: v.dir, seed: v.seed, order, at: str(v.at) };
}

function takenOf(v: any, members: number): { member: number; at: string } | undefined {
  if (!v || typeof v !== "object" || !Number.isInteger(v.member) || v.member < 1 || v.member > members || typeof v.at !== "string") return undefined;
  return { member: v.member, at: v.at };
}

function swarmOf(v: any): Swarm | null {
  if (!v || typeof v !== "object" || typeof v.id !== "string" || !v.id) return null;
  const members = (Array.isArray(v.members) ? v.members : []).map(memberOf).filter((m: SwarmMemberRecord | null): m is SwarmMemberRecord => m !== null);
  const bundle = bundleOf(v.bundle, members.length);
  const taken = takenOf(v.taken, members.length);
  const compare = v.compare === "council" || v.compare === "arena" || v.compare === "panel" ? (v.compare as EvaluationMode) : undefined;
  return {
    id: v.id,
    createdAt: str(v.createdAt),
    folder: str(v.folder),
    // Schema 1 kept the prompt itself: only its sha survives the read.
    taskSha: typeof v.taskSha === "string" && SHA.test(v.taskSha) ? v.taskSha : typeof v.prompt === "string" ? taskSha(v.prompt) : "",
    worktree: v.worktree === true,
    members,
    evaluations: (Array.isArray(v.evaluations) ? v.evaluations : []).map(evaluationOf).filter((e: SwarmEvaluation | null): e is SwarmEvaluation => e !== null),
    ...(bundle ? { bundle } : {}),
    ...(compare ? { compare } : {}),
    ...(taken ? { taken } : {}),
    ...(typeof v.endedAt === "string" ? { endedAt: v.endedAt } : {}),
  };
}

/** Every swarm, newest first; a missing or broken file reads as none. */
export function readSwarms(file: string = SWARMS_FILE): Swarm[] {
  try {
    const raw = JSON.parse(fs.readFileSync(file, "utf8"));
    if (!Array.isArray(raw?.swarms)) return [];
    return raw.swarms.map(swarmOf).filter((s: Swarm | null): s is Swarm => s !== null);
  } catch {
    return [];
  }
}

/** A store file that exists but could not be read (1.4): nothing is written over it. */
export class SwarmStoreUnreadable extends Error {
  constructor(readonly file: string, code: string) {
    super(`swarms: ${file} could not be read (${code}), so nothing was written over it; fix its permissions or move it away`);
    this.name = "SwarmStoreUnreadable";
  }
}

/**
 * The swarms a write builds on. A file that is missing reads as none; one that
 * exists but cannot be read refuses the write ({@link SwarmStoreUnreadable});
 * one that reads but is not a swarm file is moved aside
 * (`swarms.json.broken-<time>`) rather than overwritten.
 */
function readForWrite(file: string): Swarm[] {
  let text: string;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code ?? "unknown error";
    if (code === "ENOENT") return [];
    throw new SwarmStoreUnreadable(file, code);
  }
  try {
    const raw = JSON.parse(text);
    if (Array.isArray(raw?.swarms)) return readSwarms(file);
  } catch {
    // Not JSON: kept aside below.
  }
  fs.renameSync(file, `${file}.broken-${new Date().toISOString().replace(/[:.]/g, "-")}`);
  return [];
}

/** A swarm write the guard held because it was not working: nothing was saved, and the command says so. */
export class SwarmNotSaved extends Error {
  constructor() {
    super("swarms: the credential check is not working, so nothing was saved");
    this.name = "SwarmNotSaved";
  }
}

/** Runs while a member started and `swarm end` has not been run. Pure. */
export const swarmRuns = (s: Swarm): boolean => !s.endedAt && s.members.some((m) => m.state === "started");

/**
 * What retention keeps (1.3), newest first: every running swarm, and the
 * newest finished ones up to {@link SWARMS_KEPT} in all; never more than
 * {@link SWARMS_CEILING}. Pure.
 */
export function kept(swarms: readonly Swarm[]): Swarm[] {
  let finishedRoom = Math.max(0, SWARMS_KEPT - swarms.filter(swarmRuns).length);
  return swarms.filter((s) => swarmRuns(s) || finishedRoom-- > 0).slice(0, SWARMS_CEILING);
}

/** Every write passes the store guard (privacy 2.2); while it does not work, nothing is written and {@link SwarmNotSaved} is thrown. */
function write(swarms: Swarm[], file: string): void {
  const doc = cleanJson("swarms", { schema: SWARMS_SCHEMA, swarms: kept(swarms) });
  if (doc === null) throw new SwarmNotSaved();
  if (file === SWARMS_FILE) ensureRoot();
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(doc, null, 2) + "\n", { mode: 0o600 });
  fs.renameSync(tmp, file);
}

/**
 * Rewrites a schema-1 file without its text (1.1): every `prompt` becomes its
 * `taskSha`, every comparison `note` is dropped. Returns whether it rewrote.
 * A file already on schema 2, missing, or unreadable is left as it is.
 */
export function migrateSwarms(file: string = SWARMS_FILE): boolean {
  let raw: any;
  try {
    raw = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return false;
  }
  if (!Array.isArray(raw?.swarms)) return false;
  const text = raw.schema !== SWARMS_SCHEMA || raw.swarms.some((s: any) => s && (typeof s.prompt === "string" || (Array.isArray(s.evaluations) && s.evaluations.some((e: any) => e && "note" in e))));
  if (!text) return false;
  return withFileLockSync(file, () => {
    write(readForWrite(file), file);
    return true;
  });
}

export function findSwarm(id: string, file: string = SWARMS_FILE): Swarm | null {
  return readSwarms(file).find((s) => s.id === id) ?? null;
}

/** A new swarm at the top, its members still planned. `task` is hashed; only the sha is kept. */
export function addSwarm(s: Omit<Swarm, "id" | "createdAt" | "evaluations" | "taskSha"> & { task: string }, file: string = SWARMS_FILE, now: Date = new Date()): Swarm {
  return withFileLockSync(file, () => {
    const { task, ...rest } = s;
    const swarm: Swarm = { id: `sw-${now.toISOString().slice(0, 10).replace(/-/g, "")}-${crypto.randomBytes(3).toString("hex")}`, createdAt: now.toISOString(), evaluations: [], taskSha: taskSha(task), ...rest };
    write([swarm, ...readForWrite(file).filter((x) => x.id !== swarm.id)], file);
    return swarm;
  });
}

/** Changes one stored swarm under the lock; a swarm that is gone stays gone. */
export function updateSwarm(id: string, change: (s: Swarm) => Swarm, file: string = SWARMS_FILE): Swarm | null {
  return withFileLockSync(file, () => {
    const all = readForWrite(file);
    const i = all.findIndex((s) => s.id === id);
    if (i < 0) return null;
    all[i] = change(all[i]!);
    write(all, file);
    return all[i]!;
  });
}

/**
 * Claims a swarm for `swarm end --yes` under the store's lock (swarm review 2.1):
 * `check` sees the record as it is now and throws to refuse; otherwise the swarm
 * is marked ended before anything is ended, so a `take` that comes later sees it
 * ended and is refused. Null when the swarm is gone.
 */
export function claimEnd(id: string, check: (s: Swarm) => void, file: string = SWARMS_FILE, now: Date = new Date()): Swarm | null {
  return updateSwarm(id, (x) => (check(x), { ...x, endedAt: now.toISOString() }), file);
}

export function removeSwarm(id: string, file: string = SWARMS_FILE): boolean {
  return withFileLockSync(file, () => {
    const all = readForWrite(file);
    const next = all.filter((s) => s.id !== id);
    if (next.length === all.length) return false;
    write(next, file);
    return true;
  });
}
