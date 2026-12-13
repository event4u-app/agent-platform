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

/** A running operation whose process is gone is failed; returns the record as it now stands. */
export function settle(env: Env, rec: OpRecord, now: Date, guard?: GuardInput): OpRecord {
  if (rec.state !== "running" || alive(rec.pid)) return rec;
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
}
