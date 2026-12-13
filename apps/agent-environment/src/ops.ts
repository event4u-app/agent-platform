// Operations: `up` and its kin get an id at once, write their progress as
// event lines beside a record, and a second caller for the same environment
// follows those lines instead of starting a second run.
import { randomBytes } from "node:crypto";
import * as fs from "node:fs";

import { EnvError } from "./errors.js";
import { guardCheck, type GuardInput } from "./guard.js";
import { alive, ensureDir, FILE_MODE, layout, openHome, POSIX, readJson, writeGuarded, type Env } from "./home.js";

export type OpKind = "up" | "start" | "stop" | "remove";
export type OpState = "running" | "done" | "failed";

export interface OpRecord {
  schema: 1;
  id: string;
  kind: OpKind;
  env: string;
  state: OpState;
  pid: number;
  started: string;
  ended: string | null;
  error: string | null;
}

export interface OpEvent {
  op: string;
  at: string;
  step: string;
  status: "start" | "done" | "failed" | "info";
  detail: string;
}

export const OP_ID = /^op-\d{14}-[0-9a-f]{6}$/;

export function newOpId(now: Date): string {
  const stamp = now.toISOString().replace(/\D/g, "").slice(0, 14);
  return `op-${stamp}-${randomBytes(3).toString("hex")}`;
}

/** Text a store may hold: the guard's verdict, else a notice that the text was withheld. */
function storable(store: string, text: string, guard?: GuardInput): string {
  try {
    guardCheck(store, text, guard);
    return text;
  } catch (e) {
    if (e instanceof EnvError) return "(withheld: the text looked like it holds a secret)";
    throw e;
  }
}

export function createOp(env: Env, kind: OpKind, envId: string, now: Date, guard?: GuardInput, pid = process.pid): OpRecord {
  const home = openHome(env) as string;
  const rec: OpRecord = { schema: 1, id: newOpId(now), kind, env: envId, state: "running", pid, started: now.toISOString(), ended: null, error: null };
  writeGuarded("environment.ops", layout(home).op(rec.id), `${JSON.stringify(rec, null, 2)}\n`, guard);
  return rec;
}

export function readOp(env: Env, id: string): OpRecord | null {
  const home = openHome(env, false);
  if (!home || !OP_ID.test(id)) return null;
  return readJson<OpRecord>(layout(home).op(id));
}

export function writeOp(env: Env, rec: OpRecord, guard?: GuardInput): void {
  const home = openHome(env) as string;
  const safe = { ...rec, error: rec.error === null ? null : storable("environment.ops", rec.error, guard) };
  writeGuarded("environment.ops", layout(home).op(rec.id), `${JSON.stringify(safe, null, 2)}\n`, guard);
}

export function appendEvent(env: Env, e: OpEvent, guard?: GuardInput): OpEvent {
  const home = openHome(env) as string;
  const safe = { ...e, detail: storable("environment.ops", e.detail, guard) };
  const line = `${JSON.stringify(safe)}\n`;
  const file = layout(home).opEvents(e.op);
  ensureDir(layout(home).ops);
  fs.appendFileSync(file, line, { mode: FILE_MODE });
  if (POSIX) fs.chmodSync(file, FILE_MODE);
  return safe;
}

export function readEvents(env: Env, id: string, from = 0): { events: OpEvent[]; next: number } {
  const home = openHome(env, false);
  if (!home) return { events: [], next: from };
  let buf: Buffer;
  try {
    buf = fs.readFileSync(layout(home).opEvents(id));
  } catch {
    return { events: [], next: from };
  }
  const text = buf.subarray(from).toString("utf8");
  const end = text.lastIndexOf("\n") + 1;
  const events = text
    .slice(0, end)
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l) as OpEvent);
  return { events, next: from + Buffer.byteLength(text.slice(0, end)) };
}

/**
 * Who runs an operation besides the process its record names (tree 4.8 (3)): `ops/<op>.worker`, created once with
 * O_EXCL. A detached worker creates it with its own pid before it takes the operation up (`claimWorker`); a reader that
 * finds the recorded process gone creates it with `settled` before it ends the operation failed. Whoever creates it
 * first decides, so a worker never runs an operation a reader already ended, and an operation whose `--detach` parent
 * was cut off before it recorded the worker's pid is not ended while that worker lives.
 */
const workerFile = (home: string, id: string): string => layout(home).op(id).replace(/\.json$/, ".worker");
const SETTLED = "settled";

/** A file's text read without following a link or waiting on a pipe; null when it is not a plain file. Throws as open does (ENOENT, ELOOP). */
function readPlain(file: string): string | null {
  const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0));
  try {
    return fs.fstatSync(fd).isFile() ? fs.readFileSync(fd, "utf8") : null;
  } finally {
    fs.closeSync(fd);
  }
}

/** How long an empty marker counts as being written (the fallback without hard links writes it after creating it). */
const WRITING_MS = 5_000;

/**
 * A worker marker's text: a pid or `settled`; `""` while an empty one is younger than WRITING_MS (being written);
 * anything else (no plain file, an older empty one, junk) reads as `settled`.
 */
function readMarker(file: string): string {
  const got = readPlain(file);
  if (got === "") {
    try {
      if (Date.now() - fs.lstatSync(file).mtimeMs < WRITING_MS) return "";
    } catch {
      // gone meanwhile: settled below, and the caller tries again
    }
  }
  return got !== null && (got === SETTLED || /^[1-9][0-9]{0,9}$/.test(got)) ? got : SETTLED;
}

/**
 * The marker's text, created as `text` when there is none yet; null when it cannot be read or made. Put in place whole:
 * written to a file of its own first, then hard-linked to the marker's name (which fails when it exists), so no reader
 * ever sees it created but not yet written.
 */
function markWorker(home: string, id: string, text: string): string | null {
  const file = workerFile(home, id);
  const exists = (e: unknown) => (e as NodeJS.ErrnoException).code === "EEXIST";
  for (let i = 0; i < 3; i++) {
    const tmp = `${file}.${process.pid}.${randomBytes(4).toString("hex")}`;
    let made: boolean;
    try {
      fs.writeFileSync(tmp, text, { flag: "wx", mode: FILE_MODE });
      try {
        fs.linkSync(tmp, file);
        made = true;
      } catch (e) {
        if (exists(e)) made = false;
        else {
          // A file system without hard links: created exclusively and written at once (a reader in between sees it
          // empty, which reads as settled; only the creator's own call returns its text).
          try {
            fs.writeFileSync(file, text, { flag: "wx", mode: FILE_MODE });
            made = true;
          } catch (e2) {
            if (!exists(e2)) return null;
            made = false;
          }
        }
      }
    } catch {
      return null;
    } finally {
      fs.rmSync(tmp, { force: true });
    }
    if (made) return text;
    try {
      const got = readMarker(file);
      // Being written: neither a worker nor settled yet, so nothing is decided on it.
      return got === "" ? null : got;
    } catch (e) {
      // A link at its place (ELOOP, or EMLINK on some systems) is no worker; removed meanwhile: try to create it again.
      const code = (e as NodeJS.ErrnoException).code;
      if (code === "ELOOP" || code === "EMLINK") return SETTLED;
    }
  }
  return null;
}

/**
 * How long after `up --detach` marked a launch its worker may take to name itself (tree 4.8 (3), Codex review): the
 * parent may be cut off between starting the worker and recording its pid, and a reader in that moment would otherwise
 * end an operation whose worker is still starting. Past it, a worker that has not named itself is gone.
 */
export const LAUNCH_GRACE_MS = 30_000;
const launchFile = (home: string, id: string): string => layout(home).op(id).replace(/\.json$/, ".launch");

/** `up --detach` marks the launch before it starts the worker; the time read by `settle` is the one written here. */
export function markLaunch(env: Env, id: string, now: Date): void {
  const home = openHome(env) as string;
  if (!OP_ID.test(id)) return;
  ensureDir(layout(home).ops);
  fs.writeFileSync(launchFile(home, id), now.toISOString(), { flag: "wx", mode: FILE_MODE });
}

/** The parent recorded the worker's pid: the record names it now, so the grace is over. */
export function endLaunch(env: Env, id: string): void {
  const home = openHome(env, false);
  if (home && OP_ID.test(id)) fs.rmSync(launchFile(home, id), { force: true });
}

/** Whether a launch was marked less than LAUNCH_GRACE_MS before `now` (read without following a link). */
function launching(home: string, id: string, now: Date): boolean {
  try {
    const at = Date.parse(readPlain(launchFile(home, id)) ?? "");
    return !Number.isNaN(at) && now.getTime() - at < LAUNCH_GRACE_MS;
  } catch {
    return false;
  }
}

/** A detached worker names itself before it takes `id` up; false when a reader already ended it (or another worker has it). */
export function claimWorker(env: Env, id: string, pid: number): boolean {
  const home = openHome(env, false);
  if (!home || !OP_ID.test(id)) return false;
  ensureDir(layout(home).ops);
  return markWorker(home, id, String(pid)) === String(pid);
}

/** A running operation whose process is gone is failed, unless the worker it names lives; returns the record as it now stands. */
export function settle(env: Env, rec: OpRecord, now: Date, guard?: GuardInput): OpRecord {
  if (rec.state !== "running" || alive(rec.pid)) return rec;
  const home = openHome(env, false);
  if (home && OP_ID.test(rec.id)) {
    // A worker launched a moment ago may not have named itself yet: it is not ended while it may still be starting.
    if (!fs.existsSync(workerFile(home, rec.id)) && launching(home, rec.id, now)) return rec;
    const mark = markWorker(home, rec.id, SETTLED);
    // A worker that named itself and lives runs it; one that cannot be looked at is not ended on a guess.
    if (mark === null || (mark !== SETTLED && alive(Number(mark)))) return rec;
  }
  const next: OpRecord = { ...rec, state: "failed", ended: now.toISOString(), error: `the process running it (${rec.pid}) ended before it finished` };
  writeOp(env, next, guard);
  return next;
}

/** The running operation of an environment, if its process lives. */
export function activeOp(env: Env, opId: string | null, now: Date, guard?: GuardInput): OpRecord | null {
  if (!opId) return null;
  const rec = readOp(env, opId);
  if (!rec) return null;
  const s = settle(env, rec, now, guard);
  return s.state === "running" ? s : null;
}

/** Follows an operation's events until it ends; returns its final record. */
export async function follow(env: Env, opId: string, onEvent: (e: OpEvent) => void, clock: { now(): Date; sleep(ms: number): Promise<void> }, guard?: GuardInput): Promise<OpRecord> {
  let at = 0;
  for (;;) {
    const r = readEvents(env, opId, at);
    at = r.next;
    for (const e of r.events) onEvent(e);
    const rec = readOp(env, opId);
    if (!rec) throw new EnvError(1, `operation ${opId} has no record`);
    const s = settle(env, rec, clock.now(), guard);
    if (s.state !== "running") {
      const tail = readEvents(env, opId, at);
      for (const e of tail.events) onEvent(e);
      return s;
    }
    await clock.sleep(150);
  }
}

/** Operations whose record is older than `keepMs` and finished; removed by sweep. */
export function oldOps(env: Env, now: Date, keepMs: number): string[] {
  const home = openHome(env, false);
  if (!home || !fs.existsSync(layout(home).ops)) return [];
  return fs
    .readdirSync(layout(home).ops)
    .filter((f) => f.endsWith(".json"))
    .map((f) => f.slice(0, -5))
    .filter((id) => {
      const read = readOp(env, id);
      // A running operation whose process is gone ends failed here too, also one no record points at any more (a start
      // cut off before its record was written, or after a refused start took its record back: tree 4.7).
      const r = read && read.state === "running" ? settle(env, read, now) : read;
      return r !== null && r.state !== "running" && r.ended !== null && now.getTime() - new Date(r.ended).getTime() > keepMs;
    });
}

export function removeOp(env: Env, id: string): void {
  const home = openHome(env, false);
  if (!home || !OP_ID.test(id)) return;
  fs.rmSync(layout(home).op(id), { force: true });
  fs.rmSync(layout(home).opEvents(id), { force: true });
  fs.rmSync(workerFile(home, id), { force: true });
  fs.rmSync(launchFile(home, id), { force: true });
}
