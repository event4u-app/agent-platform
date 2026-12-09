/**
 * What a door does beyond answering (voice roadmap Phase 6, owner answer OQ-V1
 * of 2026-12-09): `session.start`, `send`, and the notes of what was refused.
 *
 * A start resolves the said project against the known projects only, then
 * checks the start settings in remote.json, then resolves agent and account and
 * starts through `run -p` exactly as `voice start --confirm` does
 * (voice/start.ts `resolveStart`, `runResolvedStart`), with the door and the
 * request id as its idempotency key and its first prompt a `remote` turn that
 * nobody saw. Production (marked as such, or a production marker in the
 * project's name or in any folder of its start path, the path as stored and its
 * real path), unregistered projects and any mode above the tool's default each
 * need their own switch, all default off. `run -p` carries no permission mode,
 * so even with `elevated` on a mode wish other than the default is refused
 * rather than dropped. A `send` is delivered once per door and request id too
 * (<root>/remote-sends.json: hashes, outcomes and times, a day at most).
 *
 * A refusal is noted where the owner sees it: a code, the door, the project id
 * and the time in <root>/remote-notes.json, read into Needs you and Settings ›
 * Remote. No prompt, no spoken name and no reason text is kept.
 */

import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";

import type { Candidate } from "./attention.js";
import { deliver } from "./commands/send.js";
import type { TmuxHost } from "./host/tmux-host.js";
import { withFileLockSync } from "./locks.js";
import { ROOT } from "./profiles.js";
import { projectStart } from "./project-resolve.js";
import { loadProjects, type Project } from "./projects.js";
import { DOOR_NAME, NOTE_CODES, type DoorCtx, type DoorStartRequest, type DoorStartResult, type RemoteNoteCode, type RemoteStartSettings } from "./remote.js";
import { modeRank, normalMode } from "./start-mode.js";
import { isMarker } from "./vendor/harness/index.js";
import { replayOf, resolveStart, runResolvedStart, type VoiceStartDeps, type VoiceStartResult } from "./voice/start.js";
import { pickTarget } from "./voice/target.js";

export type RemoteStartDeps = Pick<VoiceStartDeps, "projects" | "agents" | "account" | "runner" | "startsFile" | "now">;

/**
 * The idempotency key of a door's start: the door (`<name>.<id>`) and the request
 * id, so another door's id, or the same name's door added again, never answers this one.
 */
export function startKey(ref: string, id: string | number): string {
  return `rd1.${crypto.createHash("sha256").update(`agent-nexus door start\u0000${ref}\u0000${typeof id}:${id}`).digest("hex").slice(0, 40)}`;
}

const refused = (code: RemoteNoteCode, reason: string, project?: string): DoorStartResult => ({ status: "refused", code, reason, ...(project ? { project } : {}) });

function fromVoice(r: VoiceStartResult): DoorStartResult {
  switch (r.status) {
    case "started":
      return { status: "started", key: r.key, replay: r.replay, ...(r.project ? { project: r.project } : {}), ...(r.agent ? { agent: r.agent } : {}), ...(r.account ? { account: r.account } : {}) };
    case "pending":
    case "failed":
      return { status: r.status, key: r.key, reason: r.reason };
    case "question":
      return refused("ambiguous", r.reason);
    default:
      return refused("not-startable", "reason" in r ? r.reason : "not startable");
  }
}

const segments = (p: string) => p.split(/[\\/]+/).filter(Boolean);

/**
 * Whether a project counts as production: marked as such, or a marker (prod,
 * production, prd, live) in its name or in any folder of its start path, as
 * stored and as its real path (a link to a production folder is production).
 * `unresolved` when the start folder cannot be resolved: then it never starts.
 */
export function productionCheck(p: Project, s: RemoteStartSettings): "production" | "unresolved" | null {
  if (s.productionProjects.includes(p.id) || isMarker(p.name)) return "production";
  let cwd: string;
  let real: string;
  try {
    cwd = projectStart(p).cwd;
    real = fs.realpathSync.native(cwd);
  } catch {
    return "unresolved";
  }
  return [...segments(path.resolve(cwd)), ...segments(real)].some((x) => isMarker(x)) ? "production" : null;
}

/** `session.start` through a door. The caller (rpc) has checked the door's scope and that no agent calls. */
export async function remoteStart(req: DoorStartRequest, ctx: DoorCtx, s: RemoteStartSettings, d: RemoteStartDeps = {}): Promise<DoorStartResult> {
  const key = startKey(ctx.ref, ctx.id);
  const file = d.startsFile ?? (await import("./commands/headless.js")).startsFile();
  const now = (d.now ?? Date.now)();
  const first = replayOf(file, key, now);
  if (first) return fromVoice(first);

  if (req.mode !== undefined && normalMode(req.mode) !== "default") {
    if (modeRank(req.mode) > modeRank("default") && !s.elevated) return refused("elevated", "elevated modes are off for remote starts (agent-nexus remote start elevated on)");
    return refused("mode", "a remote start runs in the tool's default mode: run -p carries no permission mode, so a mode wish is refused rather than dropped");
  }

  const active = (d.projects ?? loadProjects)().filter((p) => !p.archived);
  const pick = pickTarget(req.project, { sessions: active.map((p) => ({ key: p.id, name: p.name, project: p.name, waiting: false })) });
  if ("ask" in pick) return refused("ambiguous", `that fits ${pick.ask.length} projects; say the whole name`);
  if ("none" in pick) return refused("no-project", "no known project has that name; a remote start goes only into a project Agent Nexus knows");
  const project = active.find((p) => p.id === pick.target)!;
  if (!s.projects.includes(project.id) && !s.unknown) return refused("not-registered", `${project.name} is not registered for remote start (agent-nexus remote start allow ${project.id})`, project.id);
  const prod = productionCheck(project, s);
  if (prod === "unresolved") return refused("not-startable", `the start folder of ${project.name} cannot be resolved, so whether it is production cannot be told; nothing starts there`, project.id);
  if (prod === "production" && !s.production) return refused("production", `${project.name} is a production target, and production starts are off (agent-nexus remote start production on)`, project.id);

  const r = await resolveStart({ project: req.project, ...(req.agent !== undefined ? { agent: req.agent } : {}) }, { ...d, projects: () => [project] });
  if ("op" in r) return fromVoice(r);
  return fromVoice(await runResolvedStart(r, req.prompt, key, "remote", d, file));
}

/**
 * `send` through a door: the send path with the `remote` label and never seen; a
 * hosted session gets the text into its input line without Enter, so only the
 * owner's own Enter submits it.
 */
export async function doorSend(key: string, text: string, door: string, o: { facts?: { chat: boolean; hosted: boolean }; host?: TmuxHost; waitMs?: number } = {}): Promise<{ status: "applied" | "queued" | "refused" | "expired"; reason: string }> {
  const r = await deliver(key, text, { source: `door:${door}`, mode: "remote", wait: true, noEnter: true, ...(o.waitMs !== undefined ? { waitMs: o.waitMs } : {}), ...(o.facts ? { facts: o.facts } : {}), ...(o.host ? { host: o.host } : {}) });
  return { status: r.status === "delivered" || r.status === "applied" ? "applied" : r.status, reason: r.reason };
}

// ---------- a send, once per door and request id ----------

type SendOutcome = { status: "applied" | "queued" | "refused" | "expired" | "rejected" | "no-bridge"; reason: string; replay?: boolean };

/** A receipt is kept this long; a replay after it is a new request. */
export const SEND_RECEIPT_MS = 24 * 3600_000;
/** At most this many receipts, newest kept. */
export const SENDS_MAX = 200;
/** A reservation whose send never finished (the process died) is taken as gone after this. */
const SEND_PENDING_MS = 5 * 60_000;

/** The send path's reason sentences can name the session, so only the status is kept. */
interface SendReceipt {
  hash: string;
  at: number;
  status: SendOutcome["status"] | null;
}

const SEND_STATUSES: readonly string[] = ["applied", "queued", "refused", "expired", "rejected", "no-bridge"];

export function sendsFile(root: string = ROOT): string {
  return path.join(root, "remote-sends.json");
}

function readSends(file: string, now: number): SendReceipt[] {
  try {
    const o = JSON.parse(fs.readFileSync(file, "utf8")) as { v?: unknown; sends?: unknown };
    if (o?.v !== 1 || !Array.isArray(o.sends)) return [];
    return (o.sends as SendReceipt[]).filter(
      (r) => r && typeof r.hash === "string" && /^[0-9a-f]{40}$/.test(r.hash) && Number.isFinite(r.at) && (r.status === null || SEND_STATUSES.includes(r.status as string)) && now - r.at < (r.status === null ? SEND_PENDING_MS : SEND_RECEIPT_MS),
    );
  } catch {
    return [];
  }
}

function writeSends(file: string, sends: SendReceipt[]): void {
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify({ v: 1, sends: sends.slice(-SENDS_MAX) })}\n`, { mode: 0o600, flag: "wx" });
  try {
    fs.renameSync(tmp, file);
  } catch (e) {
    fs.rmSync(tmp, { force: true });
    throw e;
  }
}

/**
 * `send` through a door, once per door (`<name>.<id>`) and request id: a retry
 * with the same id answers the first result (`replay: true`) and delivers
 * nothing; one while the first is still being delivered is refused. Kept: a
 * hash of door and id, the status and the time, never the text, the session or a reason.
 */
export async function doorSendOnce(key: string, text: string, ctx: DoorCtx, o: { file?: string; now?: () => number | Date; send?: (key: string, text: string, door: string) => Promise<SendOutcome> } = {}): Promise<SendOutcome> {
  const file = o.file ?? sendsFile();
  const now = () => {
    const t = (o.now ?? Date.now)();
    return typeof t === "number" ? t : t.getTime();
  };
  const hash = crypto.createHash("sha256").update(`agent-nexus door send\u0000${ctx.ref}\u0000${typeof ctx.id}:${ctx.id}`).digest("hex").slice(0, 40);
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const first = withFileLockSync(file, () => {
    const t = now();
    const sends = readSends(file, t);
    const had = sends.find((r) => r.hash === hash);
    if (had) return had;
    writeSends(file, [...sends, { hash, at: t, status: null }]);
    return null;
  });
  if (first)
    return first.status
      ? { status: first.status, reason: `this request id was answered before (${first.status}); nothing was sent again`, replay: true }
      : { status: "refused", reason: "the same request is still being delivered; nothing was sent twice" };
  let out: SendOutcome;
  try {
    out = await (o.send ?? ((k, t, door) => doorSend(k, t, door)))(key, text, ctx.door);
  } catch (e) {
    out = { status: "refused", reason: (e as Error).message };
  }
  withFileLockSync(file, () => {
    const sends = readSends(file, now()).filter((r) => r.hash !== hash);
    writeSends(file, [...sends, { hash, at: now(), status: out.status }]);
  });
  return out;
}

/** The way out of the receipts: the file goes (a replay after that is a new request). */
export function clearSends(file: string = sendsFile()): void {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  withFileLockSync(file, () => fs.rmSync(file, { force: true }));
}

// ---------- notes ----------

export interface RemoteNote {
  at: string;
  door: string;
  code: RemoteNoteCode;
  project?: string;
}

/** Kept newest last, at most this many. */
export const NOTES_MAX = 50;
const PROJECT_ID = /^p-[0-9a-f]{8}$/;

export function notesFile(root: string = ROOT): string {
  return path.join(root, "remote-notes.json");
}

function validNote(n: unknown): RemoteNote | null {
  const o = n as Partial<RemoteNote> | null;
  if (!o || typeof o.at !== "string" || Number.isNaN(Date.parse(o.at)) || typeof o.door !== "string" || !DOOR_NAME.test(o.door) || !(NOTE_CODES as readonly unknown[]).includes(o.code)) return null;
  return { at: new Date(o.at).toISOString(), door: o.door, code: o.code!, ...(typeof o.project === "string" && PROJECT_ID.test(o.project) ? { project: o.project } : {}) };
}

export function readNotes(file: string = notesFile()): RemoteNote[] {
  try {
    const o = JSON.parse(fs.readFileSync(file, "utf8")) as { v?: unknown; notes?: unknown };
    if (o?.v !== 1 || !Array.isArray(o.notes)) return [];
    return o.notes.map(validNote).filter((n): n is RemoteNote => n !== null);
  } catch {
    return [];
  }
}

/** One refusal, by code and ids only; a door or project that breaks its grammar is not written as such. */
export function addNote(n: { door: string; code: RemoteNoteCode; project?: string }, file: string = notesFile(), now: Date = new Date()): void {
  const note = validNote({ ...n, at: now.toISOString() });
  if (!note) return;
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  withFileLockSync(file, () => {
    const notes = [...readNotes(file), note].slice(-NOTES_MAX);
    const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`;
    fs.writeFileSync(tmp, `${JSON.stringify({ v: 1, notes })}\n`, { mode: 0o600, flag: "wx" });
    try {
      fs.renameSync(tmp, file);
    } catch (e) {
      fs.rmSync(tmp, { force: true });
      throw e;
    }
  });
}

/** The way out of the notes: the file goes. */
export function clearNotes(file: string = notesFile()): void {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  withFileLockSync(file, () => fs.rmSync(file, { force: true }));
}

const SENTENCE: Record<RemoteNoteCode, string> = {
  "no-scope": "the door has no start scope",
  "agent-caller": "the call came from inside an agent session",
  "no-project": "no known project had that name",
  "not-registered": "the project is not registered for remote start",
  production: "the project is a production target and production starts are off",
  elevated: "an elevated mode was asked for and elevated modes are off",
  mode: "a mode was asked for, which a remote start cannot carry",
  ambiguous: "the name fit more than one project or agent",
  "not-startable": "the project could not be started (agent or account)",
};

export function noteSentence(n: RemoteNote): string {
  return `${n.at} door ${n.door}${n.project ? ` ${n.project}` : ""}: ${SENTENCE[n.code]}`;
}

/**
 * One Needs-you item for every refusal since the notes were cleared; "Show" opens
 * Settings › Remote. `refused` carries the count, the last code and door, so the
 * window says it in its own language; `who`, `what` and `detail` are the CLI's English.
 */
export function remoteNotesCandidate(notes: readonly RemoteNote[]): Candidate | null {
  if (!notes.length) return null;
  const last = notes[notes.length - 1]!;
  return {
    kind: "update",
    subject: "remote-refused",
    who: "Remote",
    what: `${notes.length} remote request${notes.length === 1 ? "" : "s"} refused`,
    detail: `${SENTENCE[last.code]} (door ${last.door}) · agent-nexus remote notes clear`,
    since: notes[0]!.at,
    version: last.at,
    verb: "Show",
    refused: { count: notes.length, code: last.code, door: last.door },
  };
}
