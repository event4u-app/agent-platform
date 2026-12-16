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
import { roleOf, targetOf, type SwarmTarget } from "./swarm-target.js";

export const SWARMS_FILE = path.join(ROOT, "swarms.json");
export const SWARMS_SCHEMA = 2;
/** Finished swarms beyond this are trimmed, oldest first. */
export const SWARMS_KEPT = 50;
/** Running swarms are kept past {@link SWARMS_KEPT}; beyond this many the oldest go anyway, so the file stays bounded. */
export const SWARMS_CEILING = 200;

/** `waiting`: held by the machine verdict (road-to-a-spawn-the-machine-can-carry 3.2); it starts later, once. */
export type MemberState = "planned" | "started" | "failed" | "waiting";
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
  /** How `thread` was found: `hook` is the host's own SessionStart record. A thread without it is an older guess and is read again. */
  threadBy?: "hook";
  /** The commit its folder was on when it started (3.1): its change is the patch against this. */
  startSha?: string;
  error?: string;
  /** `waiting` only: the verdict's reason code (memory-low, load-high, …), never text. */
  waitReason?: string;
  /** `waiting` only: since when (ISO). */
  waitingSince?: string;
  /** An explorer's role (crowd roadmap 4.4): a short label, named in its first message. */
  role?: string;
  /** The process starting it now (3.5): set under the store's lock before its start, so no second process starts it. */
  claim?: { pid: number; at: string };
}

export interface SwarmEvaluation {
  mode: EvaluationMode;
  at: string;
  key?: string;
  /** Started with `--partial`: the members (1-based) that were not done or gone. */
  missing?: number[];
  /** The start failed. Only this fixed word is stored, never the child's text (it may carry the prompt or a path). */
  error?: "start-failed";
  /** Swarm 4.5: whether a started member ran on the judge's tool (`competed`) or none did (`outside`). Absent before 4.5. */
  judgeFamily?: "outside" | "competed";
}

/** Where a swarm's bundle is and how its labels map to members (3.2): `order[k]` is the member index behind label k. */
export interface SwarmBundleKey {
  dir: string;
  seed: string;
  order: number[];
  at: string;
}

/** The start choices a held member needs to start the way the others did. */
export interface SwarmStartChoices {
  mode?: string;
  base?: "fresh" | "here";
  name?: string;
  /**
   * The permission limit the swarm's own start was under (src/start-mode.ts), as
   * one mode name; `none` when the person started it. A member started later is
   * pinned at or below it. Absent (an older record): read as `plan`, never none.
   */
  ceiling?: string;
}

/** The process that runs a swarm's start now (`swarm start`), by pid and its start time, so a reused pid is not taken for it. */
export interface SwarmStarter {
  pid: number;
  startedAt: string;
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
  /** How the members were started, for a member that starts later (3.5): one word each, never text. */
  start?: SwarmStartChoices;
  /** Set by `swarm end --yes`: the swarm no longer runs, so retention may trim it. */
  endedAt?: string;
  /** Explorers (crowd roadmap 4.2): the site area the members look at and its class, resolved before the first member. */
  target?: SwarmTarget;
  /** While `swarm start` ticks (3.5): that process owns the swarm's starts; the service and `swarm status` leave it alone. */
  starter?: SwarmStarter;
}

/** The sha-256 of a task, as stored. Pure. */
export const taskSha = (task: string): string => crypto.createHash("sha256").update(task, "utf8").digest("hex");

const str = (v: unknown, d = ""): string => (typeof v === "string" ? v : d);
const MODES: readonly EvaluationMode[] = ["council", "arena", "panel"];
const STATES: readonly MemberState[] = ["planned", "started", "failed", "waiting"];
/** A verdict reason code: one lower-case word with dashes. */
const REASON = /^[a-z][a-z0-9-]{0,39}$/;
const SHA = /^[0-9a-f]{7,64}$/;

/** A stored permission limit: a mode name (src/start-mode.ts `MODE_ORDER`), or `none`. */
const CEILINGS: readonly string[] = ["none", "plan", "default", "acceptEdits", "auto", "dontAsk", "bypassPermissions"];

function starterOf(v: any): SwarmStarter | undefined {
  if (!v || typeof v !== "object" || !Number.isInteger(v.pid) || v.pid <= 0 || typeof v.startedAt !== "string" || v.startedAt.length > 80) return undefined;
  return { pid: v.pid, startedAt: v.startedAt };
}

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
    ...(v.threadBy === "hook" ? { threadBy: "hook" as const } : {}),
    ...(typeof v.startSha === "string" && SHA.test(v.startSha) ? { startSha: v.startSha } : {}),
    ...(typeof v.error === "string" ? { error: v.error } : {}),
    ...(typeof v.waitReason === "string" && REASON.test(v.waitReason) ? { waitReason: v.waitReason } : {}),
    ...(typeof v.waitingSince === "string" && !Number.isNaN(Date.parse(v.waitingSince)) ? { waitingSince: v.waitingSince } : {}),
    ...(roleOf(v.role) ? { role: v.role } : {}),
    ...(v.claim && Number.isInteger(v.claim.pid) && v.claim.pid > 0 && typeof v.claim.at === "string" ? { claim: { pid: v.claim.pid, at: v.claim.at } } : {}),
  };
}

function startOf(v: any): SwarmStartChoices | undefined {
  if (!v || typeof v !== "object") return undefined;
  const out: SwarmStartChoices = {
    ...(choice(v.mode) ? { mode: v.mode } : {}),
    ...(v.base === "fresh" || v.base === "here" ? { base: v.base } : {}),
    ...(typeof v.name === "string" && v.name.length <= 100 ? { name: v.name } : {}),
    ...(typeof v.ceiling === "string" && CEILINGS.includes(v.ceiling) ? { ceiling: v.ceiling } : {}),
  };
  return Object.keys(out).length ? out : undefined;
}

function evaluationOf(v: any): SwarmEvaluation | null {
  if (!v || typeof v !== "object" || !MODES.includes(v.mode)) return null;
  const missing = Array.isArray(v.missing) ? v.missing.filter((n: unknown) => Number.isInteger(n) && (n as number) > 0) : [];
  return { mode: v.mode, at: str(v.at), ...(typeof v.key === "string" ? { key: v.key } : {}), ...(missing.length ? { missing } : {}), ...(typeof v.error === "string" ? { error: "start-failed" as const } : {}), ...(v.judgeFamily === "outside" || v.judgeFamily === "competed" ? { judgeFamily: v.judgeFamily } : {}) };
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
  const start = startOf(v.start);
  const starter = starterOf(v.starter);
  const target = targetOf(v.target);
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
    ...(start ? { start } : {}),
    ...(typeof v.endedAt === "string" ? { endedAt: v.endedAt } : {}),
    ...(starter ? { starter } : {}),
    ...(target ? { target } : {}),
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
export const swarmRuns = (s: Swarm): boolean => !s.endedAt && s.members.some((m) => m.state === "started" || m.state === "waiting");

/** Members the machine holds, across every swarm that has not ended (capacity status `waiting`). */
export function countWaitingMembers(file: string = SWARMS_FILE): number {
  return readSwarms(file).reduce((n, s) => n + (s.endedAt ? 0 : s.members.filter((m) => m.state === "waiting").length), 0);
}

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

/**
 * A new swarm at the top, its members still planned. `task` is hashed; only the sha is kept.
 * `check` sees the stored swarms under the store's lock and throws to refuse (the explorer ceiling, crowd roadmap 4.1).
 */
export function addSwarm(s: Omit<Swarm, "id" | "createdAt" | "evaluations" | "taskSha"> & { task: string }, file: string = SWARMS_FILE, now: Date = new Date(), check?: (stored: readonly Swarm[]) => void): Swarm {
  return withFileLockSync(file, () => {
    const { task, ...rest } = s;
    if (check) check(readForWrite(file));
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
  // A held or not-yet-started member never starts after its swarm ended (3.5); a claimed one is its starter's to land.
  const ended = (m: SwarmMemberRecord): SwarmMemberRecord => {
    if ((m.state !== "waiting" && m.state !== "planned") || m.claim) return m;
    const { waitReason: _r, waitingSince: _w, ...rest } = m;
    return { ...rest, state: "failed", error: "the swarm ended before it started" };
  };
  return updateSwarm(id, (x) => (check(x), { ...x, endedAt: now.toISOString(), members: x.members.map(ended) }), file);
}

/**
 * Claims a held or planned member for one start (3.5), under the store's lock:
 * null when the swarm is gone or ended, or the member is not `waiting`/`planned`
 * or already claimed. Whoever gets the claim starts it; nobody else does.
 */
export function claimMember(id: string, index: number, pid: number, file: string = SWARMS_FILE, now: Date = new Date()): Swarm | null {
  let got = false;
  const s = updateSwarm(id, (x) => {
    const m = x.members[index];
    if (x.endedAt || !m || m.claim || (m.state !== "waiting" && m.state !== "planned")) return x;
    got = true;
    return { ...x, members: x.members.map((y, j) => (j === index ? { ...y, claim: { pid, at: now.toISOString() } } : y)) };
  }, file);
  return got ? s : null;
}

/** Why a member that started after its swarm ended is failed; the caller ends its session (review of 3.5). */
export const ENDED_WHILE_STARTING = "the swarm ended while it was starting, so its session was ended";

/**
 * Records how a claimed member's start landed; its claim and wait are cleared.
 * A start that lands in a swarm `swarm end --yes` marked ended meanwhile is
 * recorded failed ({@link ENDED_WHILE_STARTING}), keeping its key: `swarm end`
 * did not see it, so the caller ends that session at once.
 */
export function landMember(id: string, index: number, landed: Partial<SwarmMemberRecord>, file: string = SWARMS_FILE): Swarm | null {
  return updateSwarm(id, (x) => ({
    ...x,
    members: x.members.map((m, j) => {
      if (j !== index) return m;
      const { claim: _c, waitReason: _r, waitingSince: _w, ...rest } = { ...m, ...landed };
      if (x.endedAt && rest.state === "started") return { ...rest, state: "failed" as const, error: ENDED_WHILE_STARTING };
      if (rest.error === undefined) delete rest.error;
      return rest;
    }),
  }), file);
}

/**
 * Gives a claimed member back unstarted (3.5): its claim is cleared and it waits
 * again on `reason`, keeping since when it waits (set now when it had none).
 */
export function releaseMember(id: string, index: number, reason: string, file: string = SWARMS_FILE, now: Date = new Date()): Swarm | null {
  const code = REASON.test(reason) ? reason : "hold";
  return updateSwarm(id, (x) => ({
    ...x,
    members: x.members.map((m, j) => {
      if (j !== index || !m.claim) return m;
      const { claim: _c, ...rest } = m;
      return { ...rest, state: "waiting", waitReason: code, waitingSince: m.waitingSince ?? now.toISOString() };
    }),
  }), file);
}

/**
 * A `swarm start` that stopped before its last member (3.5): in a swarm that
 * has not ended and whose starter is gone (`owned` false), every planned,
 * unclaimed member with an account waits (`interrupted`), so it is started
 * like any held member. A swarm whose starter still runs keeps its own.
 */
export function adoptInterrupted(owned: (s: Swarm) => boolean, file: string = SWARMS_FILE, now: Date = new Date()): void {
  const planned = (s: Swarm) => s.members.flatMap((m, i) => (m.state === "planned" && !m.claim && m.account ? [i] : []));
  for (const s of readSwarms(file)) {
    if (s.endedAt || !planned(s).length || owned(s)) continue;
    updateSwarm(s.id, (x) => {
      if (x.endedAt || owned(x)) return x;
      const idx = planned(x);
      return { ...x, members: x.members.map((m, j) => (idx.includes(j) ? { ...m, state: "waiting", waitReason: "interrupted", waitingSince: m.waitingSince ?? now.toISOString() } : m)) };
    }, file);
  }
}

/**
 * Marks the given members `waiting` on `reason` (3.2): a planned or waiting
 * member, unclaimed; `waitingSince` keeps the first time it was held.
 */
export function holdMembers(id: string, indices: readonly number[], reason: string, file: string = SWARMS_FILE, now: Date = new Date()): Swarm | null {
  const code = REASON.test(reason) ? reason : "hold";
  return updateSwarm(id, (x) => ({
    ...x,
    members: x.members.map((m, j) => (indices.includes(j) && !m.claim && (m.state === "planned" || m.state === "waiting") ? { ...m, state: "waiting", waitReason: code, waitingSince: m.waitingSince ?? now.toISOString() } : m)),
  }), file);
}

/**
 * A claim whose process is gone (3.5): that start may have run, so it is never
 * run again — the member is failed and says so.
 */
export function failDeadClaims(alive: (pid: number) => boolean, file: string = SWARMS_FILE): void {
  const dead = readSwarms(file).filter((s) => s.members.some((m) => m.claim && !alive(m.claim.pid)));
  for (const s of dead) {
    updateSwarm(s.id, (x) => ({
      ...x,
      members: x.members.map((m) => {
        if (!m.claim || alive(m.claim.pid)) return m;
        const { claim: _c, waitReason: _r, waitingSince: _w, ...rest } = m;
        return { ...rest, state: "failed", error: "its start was interrupted; it may have started — see host list" };
      }),
    }), file);
  }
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
