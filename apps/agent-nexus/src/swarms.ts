/**
 * Swarms the person started: one prompt handed to several agents at once, and
 * the comparisons run over what they produced. `swarms.json` under the state
 * folder, newest first, the last 50 kept. A swarm is written before its first
 * member starts and again as each member lands, so a start that stops half-way
 * still shows which sessions exist.
 */

import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";

import { withFileLockSync } from "./locks.js";
import { ROOT, ensureRoot } from "./profiles.js";
import { isProviderId, type ProviderId } from "./providers.js";
import { cleanJson } from "./store-guard.js";

export const SWARMS_FILE = path.join(ROOT, "swarms.json");
export const SWARMS_KEPT = 50;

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
  error?: string;
}

export interface SwarmEvaluation {
  mode: EvaluationMode;
  note: string;
  at: string;
  key?: string;
  error?: string;
}

export interface Swarm {
  id: string;
  createdAt: string;
  folder: string;
  prompt: string;
  worktree: boolean;
  members: SwarmMemberRecord[];
  evaluations: SwarmEvaluation[];
}

const str = (v: unknown, d = ""): string => (typeof v === "string" ? v : d);
const MODES: readonly EvaluationMode[] = ["council", "arena", "panel"];
const STATES: readonly MemberState[] = ["planned", "started", "failed"];

function memberOf(v: any): SwarmMemberRecord | null {
  if (!v || typeof v !== "object" || !isProviderId(v.tool)) return null;
  return {
    tool: v.tool,
    model: str(v.model),
    effort: str(v.effort),
    account: typeof v.account === "string" ? v.account : null,
    state: STATES.includes(v.state) ? v.state : "failed",
    ...(typeof v.key === "string" ? { key: v.key } : {}),
    ...(typeof v.cwd === "string" ? { cwd: v.cwd } : {}),
    ...(typeof v.startedAt === "string" ? { startedAt: v.startedAt } : {}),
    ...(typeof v.thread === "string" ? { thread: v.thread } : {}),
    ...(typeof v.error === "string" ? { error: v.error } : {}),
  };
}

function evaluationOf(v: any): SwarmEvaluation | null {
  if (!v || typeof v !== "object" || !MODES.includes(v.mode)) return null;
  return { mode: v.mode, note: str(v.note), at: str(v.at), ...(typeof v.key === "string" ? { key: v.key } : {}), ...(typeof v.error === "string" ? { error: v.error } : {}) };
}

function swarmOf(v: any): Swarm | null {
  if (!v || typeof v !== "object" || typeof v.id !== "string" || !v.id) return null;
  return {
    id: v.id,
    createdAt: str(v.createdAt),
    folder: str(v.folder),
    prompt: str(v.prompt),
    worktree: v.worktree === true,
    members: (Array.isArray(v.members) ? v.members : []).map(memberOf).filter((m: SwarmMemberRecord | null): m is SwarmMemberRecord => m !== null),
    evaluations: (Array.isArray(v.evaluations) ? v.evaluations : []).map(evaluationOf).filter((e: SwarmEvaluation | null): e is SwarmEvaluation => e !== null),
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

/**
 * The swarms a write builds on. A file that exists but cannot be read is moved
 * aside (`swarms.json.broken-<time>`) rather than overwritten, so a damaged or
 * half-restored file loses nothing.
 */
function readForWrite(file: string): Swarm[] {
  let text: string;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch {
    return [];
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

/**
 * The prompt and the notes pass the store guard (privacy 2.2) until the swarm
 * roadmap's 1.1 stops storing them; while it does not work, nothing is written
 * (held) and {@link SwarmNotSaved} is thrown, so no caller goes on as if it were.
 */
function write(swarms: Swarm[], file: string): void {
  const doc = cleanJson("swarms", { schema: 1, swarms: swarms.slice(0, SWARMS_KEPT) });
  if (doc === null) throw new SwarmNotSaved();
  if (file === SWARMS_FILE) ensureRoot();
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(doc, null, 2) + "\n", { mode: 0o600 });
  fs.renameSync(tmp, file);
}

export function findSwarm(id: string, file: string = SWARMS_FILE): Swarm | null {
  return readSwarms(file).find((s) => s.id === id) ?? null;
}

/** A new swarm at the top, its members still planned. */
export function addSwarm(s: Omit<Swarm, "id" | "createdAt" | "evaluations">, file: string = SWARMS_FILE, now: Date = new Date()): Swarm {
  return withFileLockSync(file, () => {
    const swarm: Swarm = { id: `sw-${now.toISOString().slice(0, 10).replace(/-/g, "")}-${crypto.randomBytes(3).toString("hex")}`, createdAt: now.toISOString(), evaluations: [], ...s };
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

export function removeSwarm(id: string, file: string = SWARMS_FILE): boolean {
  return withFileLockSync(file, () => {
    const all = readForWrite(file);
    const next = all.filter((s) => s.id !== id);
    if (next.length === all.length) return false;
    write(next, file);
    return true;
  });
}
