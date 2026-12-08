/**
 * `agent-nexus clip devices …`, `clip remote-list` and `clip sync` (docs/contracts/clips.md § "Devices and
 * collection merge (C9)"). A paired device is a host in a local list; pairing grants nothing, the other side
 * still needs `remote clips on`. `show` asks the host live over the owner's `ssh` and keeps nothing; `sync`
 * exchanges the collection op log and only the clips the merged collections name. Nothing listens.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import type { Readable } from "node:stream";

import { ClipsError } from "../clips/errors.js";
import { checkTexts } from "../clips/guard.js";
import { CLIP_KEY, opDigest, parseOp, SYNC_SOURCE_APP, type Op } from "../clips/oplog.js";
import { RecognitionBudget, type ClipKind, type ClipStore } from "../clips/store.js";
import { OCR_TIMEOUT_MS } from "../clips-ocr.js";
import { ROOT } from "../profiles.js";
import { liveRemote, replaceRetrying, withRemoteLock, type RemoteSettings } from "../remote.js";
import { guardWrite, requireGuard } from "../vendor/secret-guard/index.js";
import { decodeFrame, encodeFrame, exitFailure, farRefusal, outgoing, readFrame, refusal, replyOf, safeName, sshCall, sshFailure, validHost, type Outcome, type Refusal, type SshRun } from "./clip-remote.js";

// ---- the paired list: <root>/clip-devices.json, 0600 ----

export const DEVICES_FILE = path.join(ROOT, "clip-devices.json");
export const MAX_DEVICES = 32;

export function readDevices(file: string = DEVICES_FILE): string[] {
  let raw: unknown;
  try {
    raw = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return [];
  }
  const hosts = raw && typeof raw === "object" && Array.isArray((raw as { hosts?: unknown }).hosts) ? (raw as { hosts: unknown[] }).hosts : [];
  return [...new Set(hosts.filter((h): h is string => typeof h === "string" && validHost(h)))].slice(0, MAX_DEVICES);
}

function writeDevices(hosts: string[], file: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ v: 1, hosts }, null, 2) + "\n", { mode: 0o600, flag: "wx" });
  replaceRetrying(tmp, file);
}

const BAD_HOST: Refusal = { ok: false, reason: "bad-host", message: "a host is a name from your ssh config or user@host: letters, digits, '.', '_', '@', ':' or '-', not starting with '-'" };

/** Read, change and write under `<file>.lock` (the same lock as remote.json's writers), so two adds keep both. */
export function addDevice(host: string, file: string = DEVICES_FILE): { ok: true; devices: string[] } | Refusal {
  if (!validHost(host)) return BAD_HOST;
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  return withRemoteLock(file, () => {
    const had = readDevices(file);
    if (had.includes(host)) return { ok: true as const, devices: had };
    if (had.length >= MAX_DEVICES) return { ok: false as const, reason: "too-many", message: `at most ${MAX_DEVICES} devices; remove one first` };
    const devices = [...had, host];
    writeDevices(devices, file);
    return { ok: true as const, devices };
  });
}

/** The way out: also for a host that is not on the list (removed: false). */
export function removeDevice(host: string, file: string = DEVICES_FILE): { ok: true; devices: string[]; removed: boolean } {
  if (!fs.existsSync(path.dirname(file))) return { ok: true, devices: [], removed: false };
  return withRemoteLock(file, () => {
    const had = readDevices(file);
    if (!had.includes(host)) return { ok: true as const, devices: had, removed: false };
    const devices = had.filter((h) => h !== host);
    writeDevices(devices, file);
    return { ok: true as const, devices, removed: true };
  });
}

// ---- the ssh call ----

export const SYNC_COMMAND: readonly string[] = Object.freeze(["agent-nexus", "clip", "sync", "--json"]);
export const REMOTE_LIST_COMMAND = (limit: number): string[] => ["agent-nexus", "clip", "remote-list", "--json", "--limit", String(limit)];
export const DEFAULT_LIMIT = 20;
export const MAX_LIMIT = 200;
const TIMEOUT_MS = 120_000;

/** One call to the paired host; tests swap in the far side's code. */
export type Call = (command: readonly string[], stdin: string) => Promise<SshRun>;

const viaSsh =
  (host: string, cap: number, ssh?: { command: string; args: string[] }): Call =>
  (command, stdin) =>
    sshCall({ host, command, stdin, timeoutMs: TIMEOUT_MS, stdoutCap: cap, ...(ssh ? { ssh } : {}) });

const OFF_HERE: Refusal = { ok: false, reason: "off", message: "clips over SSH are off on this machine; turn them on with `agent-nexus remote clips on` (the other machine needs it on too)" };
const OFF_THERE: Refusal = { ok: false, reason: "off", message: "clips over SSH are off on this machine; turn them on there with `agent-nexus remote clips on`" };
const CLIPS_OFF: Refusal = { ok: false, reason: "off", message: "clips are off on this machine; turn them on with `agent-nexus clip on`" };
const notPaired = (host: string): Refusal => ({ ok: false, reason: "not-paired", message: `${host} is not a paired device; add it with \`agent-nexus clip devices add ${host}\`` });

function precheck(host: string, remote: RemoteSettings, devices: readonly string[]): Refusal | undefined {
  if (!remote.clips) return OFF_HERE;
  if (!validHost(host)) return BAD_HOST;
  if (!devices.includes(host)) return notPaired(host);
  return undefined;
}

/** The far side's answer, or the refusal for a call that has none. */
async function ask(call: Call, host: string, command: readonly string[], stdin: string): Promise<Record<string, unknown> | Refusal> {
  const r = await call(command, stdin);
  const failed = sshFailure(r, host);
  if (failed) return failed;
  const reply = replyOf(r.stdout);
  const refused = farRefusal(reply, host);
  if (refused) return refused;
  if (reply && reply.ok === true && r.code === 0) return reply;
  return exitFailure(r, host);
}

const isRefusal = (x: unknown): x is Refusal => !!x && typeof x === "object" && (x as { ok?: unknown }).ok === false;
const badReply = (host: string, what: string): Refusal => ({ ok: false, reason: "bad-reply", message: `${host} answered with ${what}; nothing of it was kept` });

// ---- the live query: `clip devices show HOST` asks `clip remote-list` there ----

export interface RemoteRow {
  id: number;
  kind: ClipKind;
  name: string | null;
  bytes: number;
  createdAt: number;
  starred: boolean;
  collections: string[];
  preview?: string;
}

const KINDS: readonly ClipKind[] = ["text", "file", "image"];
const PREVIEW = 80;
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/g;
const ROW_FIELDS = new Set(["id", "kind", "name", "bytes", "createdAt", "starred", "collections", "preview"]);
/** The collections one row carries at most: the far side cuts there, the asking side refuses more. */
export const MAX_ROW_COLLECTIONS = 50;
const uint = (x: unknown): x is number => Number.isSafeInteger(x) && (x as number) >= 0;

/** The far side's newest clips as metadata: never bytes; a text clip's first 80 characters on one line, guarded again. */
export function remoteRows(store: ClipStore, limit: number): RemoteRow[] {
  const guard = requireGuard(guardWrite);
  const names = new Map<number, string[]>();
  for (const c of store.listCollections()) for (const x of store.list({ limit: 10_000, collection: c.id })) names.set(x.id, [...(names.get(x.id) ?? []), c.name]);
  return store.list({ limit }).map((c) => {
    const row: RemoteRow = { id: c.id, kind: c.kind, name: c.name, bytes: c.bytes, createdAt: c.createdAt, starred: c.starred, collections: (names.get(c.id) ?? []).slice(0, MAX_ROW_COLLECTIONS) };
    if (c.kind === "text" && c.text) {
      const p = c.text.slice(0, 4 * PREVIEW).replace(CONTROL, " ").replace(/\s+/g, " ").trim().slice(0, PREVIEW);
      if (p && checkTexts(guard, [p]).ok) row.preview = p;
    }
    return row;
  });
}

/** Strict: a row that is not exactly one, or more rows than asked for (`max`), refuses the whole reply. */
export function parseRows(reply: Record<string, unknown>, max: number = MAX_LIMIT): RemoteRow[] | undefined {
  if (!Array.isArray(reply.clips) || reply.clips.length > Math.min(max, MAX_LIMIT)) return undefined;
  const out: RemoteRow[] = [];
  for (const x of reply.clips as unknown[]) {
    if (!x || typeof x !== "object" || Array.isArray(x)) return undefined;
    const r = x as Record<string, unknown>;
    if (Object.keys(r).some((k) => !ROW_FIELDS.has(k))) return undefined;
    if (!uint(r.id) || !KINDS.includes(r.kind as ClipKind) || !uint(r.bytes) || !uint(r.createdAt) || typeof r.starred !== "boolean") return undefined;
    if (r.name !== null && (typeof r.name !== "string" || r.name.length > 255)) return undefined;
    if (!Array.isArray(r.collections) || r.collections.length > MAX_ROW_COLLECTIONS || r.collections.some((c) => typeof c !== "string" || c.length > 100)) return undefined;
    if (r.preview !== undefined && (typeof r.preview !== "string" || r.preview.length > PREVIEW)) return undefined;
    out.push({
      id: r.id,
      kind: r.kind as ClipKind,
      name: r.name === null ? null : (r.name as string).replace(CONTROL, " "),
      bytes: r.bytes,
      createdAt: r.createdAt,
      starred: r.starred,
      collections: (r.collections as string[]).map((c) => c.replace(CONTROL, " ")),
      ...(r.preview !== undefined ? { preview: (r.preview as string).replace(CONTROL, " ") } : {}),
    });
  }
  return out;
}

export interface ShowOptions {
  host: string;
  remote: RemoteSettings;
  devices: readonly string[];
  limit: number;
  call?: Call;
  ssh?: { command: string; args: string[] };
}

/** Asks the paired host for its newest clips; what comes back is shown, never written. */
export async function showDevice(o: ShowOptions): Promise<{ ok: true; host: string; clips: RemoteRow[] } | Refusal> {
  const pre = precheck(o.host, o.remote, o.devices);
  if (pre) return pre;
  const limit = Math.min(Math.max(1, Math.trunc(o.limit) || DEFAULT_LIMIT), MAX_LIMIT);
  if (!o.remote.clips) return OFF_HERE;
  const reply = await ask(o.call ?? viaSsh(o.host, 1024 * 1024, o.ssh), o.host, REMOTE_LIST_COMMAND(limit), "");
  if (isRefusal(reply)) return reply;
  const clips = parseRows(reply, limit);
  if (!clips) return badReply(o.host, "rows agent-nexus does not read");
  return { ok: true, host: o.host, clips };
}

/** `clip remote-list` on the far side. */
export function serveRemoteList(o: { remote: RemoteSettings; open: () => ClipStore | null; limit: number }): { ok: true; clips: RemoteRow[] } | Refusal {
  if (!o.remote.clips) return OFF_THERE;
  const store = o.open();
  if (!store || !store.settings.get().on) return CLIPS_OFF;
  return { ok: true, clips: remoteRows(store, Math.min(Math.max(1, Math.trunc(o.limit) || DEFAULT_LIMIT), MAX_LIMIT)) };
}

// ---- sync: the op log both ways, then only the member clips one side lacks ----

/**
 * Text recognition per sync message and side: a picture is read only while the time spent plus one read's worst
 * case (the host's timeout) stays within this, so a side answers well inside the 120 s ssh call even when every
 * read hits the timeout. A picture past it is kept or sent as not checked (`unchecked-image` without `--yes`).
 */
export const SYNC_OCR_BUDGET_MS = 60_000;
const syncBudget = () => new RecognitionBudget(SYNC_OCR_BUDGET_MS, OCR_TIMEOUT_MS);

export const MAX_SYNC_OPS = 20_000;
export const MAX_SYNC_CLIPS = 64;
/** The clip bytes one message carries; members past it wait for the next sync. */
export const MAX_SYNC_BYTES = 32 * 1024 * 1024;
const b64len = (n: number) => Math.ceil(n / 3) * 4;
/** The longest message line either side reads. */
export const SYNC_LINE_CAP = b64len(MAX_SYNC_BYTES) + MAX_SYNC_CLIPS * 2048 + MAX_SYNC_OPS * 1024 + 4 * MAX_SYNC_OPS * 80;
export { SYNC_SOURCE_APP };
/** The keys one clips message may ask for: the giving side sends the first 64 of them it does not refuse. */
export const MAX_SYNC_FETCH = MAX_SYNC_CLIPS * 64;

export type Refused = { reason: string; categories?: string[] };

const keyList = (x: unknown, max: number): string[] | undefined => (Array.isArray(x) && x.length <= max && x.every((k) => typeof k === "string" && CLIP_KEY.test(k)) ? (x as string[]) : undefined);

/**
 * Frames for these member keys, each through `outgoing` (the guard again, the caps, text in pictures); a refusal
 * names its category only. `confirmUnchecked`: pictures text recognition did not check go too (only from the side the
 * person ran `devices sync --yes` on; the far side never has a confirm and keeps them).
 */
function framesFor(store: ClipStore, keys: readonly string[], confirmUnchecked: boolean, budget: RecognitionBudget): { frames: unknown[]; refused: Refused[]; more: number } {
  const frames: unknown[] = [];
  const refused: Refused[] = [];
  let bytes = 0;
  let more = 0;
  for (const k of keys) {
    const clip = store.clipByKey(k);
    if (!clip) continue;
    if (frames.length >= MAX_SYNC_CLIPS || bytes + clip.bytes > MAX_SYNC_BYTES) {
      more++;
      continue;
    }
    let out: ReturnType<typeof outgoing>;
    try {
      out = outgoing(store, clip, { confirmUnchecked, budget });
    } catch {
      refused.push({ reason: "bad-blob" });
      continue;
    }
    if ("ok" in out) {
      refused.push({ reason: out.reason, ...(out.categories ? { categories: out.categories } : {}) });
      continue;
    }
    if (bytes + out.bytes.length > MAX_SYNC_BYTES) {
      more++;
      continue;
    }
    bytes += out.bytes.length;
    frames.push(JSON.parse(encodeFrame(out)));
  }
  return { frames, refused, more };
}

const TOO_MANY_BYTES: Refusal = { ok: false, reason: "too-large", message: `the clips in one sync are over ${MAX_SYNC_BYTES} bytes; nothing of them was saved` };

/**
 * Keeps the frames whose key is in `wanted` through the store's own `add` (every guard layer); then the
 * collections again. Every frame is decoded first and the decoded bytes counted: a batch over the per-message
 * cap is refused whole before the first write. Then each frame is added on its own: a frame whose add fails
 * (also by throwing) is reported by reason and the others are kept.
 */
function keepFrames(store: ClipStore, frames: readonly unknown[], wanted: ReadonlySet<string>, budget: RecognitionBudget): { kept: number; refused: Refused[] } | Refusal {
  const refused: Refused[] = [];
  const take: { kind: ClipKind; bytes: Uint8Array; name?: string; mime?: string }[] = [];
  let total = 0;
  for (const f of frames) {
    let d: ReturnType<typeof decodeFrame>;
    try {
      d = decodeFrame(JSON.stringify(f));
    } catch {
      d = { ok: false, reason: "bad-input", message: "" };
    }
    if (!d.ok) {
      refused.push({ reason: d.reason });
      continue;
    }
    const digest = (f as { sha256: string }).sha256;
    if (!wanted.has(`${d.kind}:${digest}`)) {
      refused.push({ reason: "not-wanted" });
      continue;
    }
    total += d.bytes.length;
    if (total > MAX_SYNC_BYTES) return TOO_MANY_BYTES;
    take.push(d);
  }
  let kept = 0;
  for (const d of take) {
    const name = safeName(d.name);
    const meta = { ...(name ? { name } : {}), ...(d.mime ? { mime: d.mime } : {}), sourceApp: SYNC_SOURCE_APP, budget };
    try {
      const r = d.kind === "text" ? store.add({ kind: "text", text: Buffer.from(d.bytes).toString("utf8"), ...meta }) : store.add({ kind: d.kind, file: d.bytes, ...meta });
      if (r.ok) kept++;
      else refused.push({ reason: r.reason, ...(r.categories ? { categories: r.categories } : {}) });
    } catch (e) {
      refused.push({ reason: e instanceof ClipsError ? e.reason : "failed" });
    }
  }
  if (kept) store.reconcileCollections();
  return { kept, refused };
}

/** The ops of a message, each parsed strictly before anything is applied; the rest count as `bad-input`. */
function parsedOps(raw: readonly unknown[]): { ops: Op[]; bad: number } {
  const ops: Op[] = [];
  let bad = 0;
  for (const x of raw) {
    let op: Op | undefined;
    try {
      op = parseOp(x);
    } catch {
      op = undefined;
    }
    if (op) ops.push(op);
    else bad++;
  }
  return { ops, bad };
}

const tooManyOps = (): Refusal => ({ ok: false, reason: "too-large", message: `the collection log would hold more than ${MAX_SYNC_OPS} ops after this sync; nothing was saved` });

/** `applyOps` with the log cap; its `too-large` as a refusal. */
function applyCapped(store: ClipStore, ops: readonly Op[]): ReturnType<ClipStore["applyOps"]> | Refusal {
  try {
    return store.applyOps(ops, { maxOps: MAX_SYNC_OPS });
  } catch (e) {
    if (e instanceof ClipsError && e.reason === "too-large") return tooManyOps();
    throw e;
  }
}

const MSG_FIELDS = { ops: new Set(["v", "step", "ops"]), clips: new Set(["v", "step", "clips", "fetch"]) };

export type OpsReply = { v: 1; ok: true; ops: Op[]; want: string[]; offer: string[]; refused: Refused[] };
export type ClipsReply = { v: 1; ok: true; kept: number; refused: Refused[]; clips: unknown[]; more: number };

/** `clip sync` on the far side: refuses `off` before reading stdin; one message per call. */
export async function serveSync(input: Readable, o: { remote: RemoteSettings; open: () => ClipStore | null; budget?: RecognitionBudget }): Promise<OpsReply | ClipsReply | Refusal> {
  if (!o.remote.clips) return OFF_THERE;
  const store = o.open();
  if (!store || !store.settings.get().on) return CLIPS_OFF;
  const line = await readFrame(input, SYNC_LINE_CAP);
  if (typeof line !== "string") return line.reason === "too-large" ? { ok: false, reason: "too-large", message: `the sync message is over the ${SYNC_LINE_CAP}-byte limit; nothing was saved` } : line;
  // Read again once the message is in: `remote clips off` or `clip off` meanwhile applies nothing.
  if (!o.remote.clips) return OFF_THERE;
  if (!store.settings.get().on) return CLIPS_OFF;
  let m: Record<string, unknown>;
  try {
    m = JSON.parse(line);
  } catch {
    return { ok: false, reason: "bad-input", message: "the sync message is not one JSON line; nothing was saved" };
  }
  const bad = (message: string): Refusal => ({ ok: false, reason: "bad-input", message: `${message}; nothing was saved` });
  if (!m || typeof m !== "object" || Array.isArray(m) || m.v !== 1) return bad("the sync message is not a version this side reads");
  const step = m.step as keyof typeof MSG_FIELDS;
  if (step !== "ops" && step !== "clips") return bad("the sync message has a step this side does not know");
  if (Object.keys(m).some((k) => !MSG_FIELDS[step].has(k))) return bad("the sync message has a field this side does not know");
  if (step === "ops") {
    if (!Array.isArray(m.ops)) return bad("the sync message carries no ops");
    if (m.ops.length > MAX_SYNC_OPS) return { ok: false, reason: "too-large", message: `more than ${MAX_SYNC_OPS} ops in one sync; nothing was saved` };
    // Every op is parsed before anything is applied; nothing below touches the raw values again.
    const parsed = parsedOps(m.ops);
    // What this side may send is fixed before the peer's ops are applied: their ops never make a clip here sendable.
    const sendable = new Set(store.sendableKeys());
    const applied = applyCapped(store, parsed.ops);
    if (isRefusal(applied)) return applied;
    // An op is "theirs" by its whole content, so one id with two contents is sent back and both sides keep the winner.
    const theirs = new Set(parsed.ops.map(opDigest));
    const out = store.exportOpsChecked();
    const mine = out.ops.filter((x) => !theirs.has(opDigest(x)));
    const keys = store.memberKeys();
    const now = new Set(store.sendableKeys());
    return {
      v: 1,
      ok: true,
      ops: mine,
      want: keys.missing,
      offer: [...sendable].filter((k) => now.has(k)).sort(),
      refused: [...Array.from({ length: parsed.bad }, (): Refused => ({ reason: "bad-input" })), ...applied.refused, ...out.withheld],
    };
  }
  if (!Array.isArray(m.clips) || m.clips.length > MAX_SYNC_CLIPS) return { ok: false, reason: "too-large", message: `more than ${MAX_SYNC_CLIPS} clips in one sync; nothing was saved` };
  const fetch = keyList(m.fetch, MAX_SYNC_FETCH);
  if (!fetch) return bad("the sync message asks for clips by something other than their key");
  // Fixed before the frames are kept; a clip the peer just sent is the peer's own anyway.
  const sendable = new Set(store.sendableKeys());
  // One budget for every picture this message reads, kept and given, so the answer comes within the caller's ssh timeout.
  const budget = o.budget ?? syncBudget();
  const kept = keepFrames(store, m.clips, new Set(store.memberKeys().missing), budget);
  if (isRefusal(kept)) return kept;
  const give = framesFor(store, fetch.filter((k) => sendable.has(k)), false, budget);
  return { v: 1, ok: true, kept: kept.kept, refused: [...kept.refused, ...give.refused], clips: give.frames, more: give.more };
}

export interface SyncOptions {
  store: ClipStore;
  host: string;
  remote: RemoteSettings;
  devices: readonly string[];
  /** `--yes`: this side's pictures text recognition did not check go too. */
  confirmUnchecked?: boolean;
  /** Tests only: the text-recognition budget of this side (default `syncBudget()`). */
  budget?: RecognitionBudget;
  call?: Call;
  ssh?: { command: string; args: string[] };
}

export interface Synced {
  ok: true;
  host: string;
  sent: { ops: number; clips: number };
  received: { ops: number; clips: number };
  /** Refusals by category only: `here` on this side, `there` on the paired host. */
  refused: { here: Refused[]; there: Refused[] };
  /** Member clips neither side could provide this time (refused, or over the per-sync caps). */
  missing: number;
  collections: number;
}

/** Exchanges the op log with the paired host, then the member clips one side lacks (two calls at most). */
export async function syncDevice(o: SyncOptions): Promise<Synced | Refusal> {
  const pre = precheck(o.host, o.remote, o.devices);
  if (pre) return pre;
  if (!o.store.settings.get().on) return CLIPS_OFF;
  const call = o.call ?? viaSsh(o.host, SYNC_LINE_CAP + 64 * 1024, o.ssh);
  const exported = o.store.exportOpsChecked();
  const ops = exported.ops;
  if (ops.length > MAX_SYNC_OPS) return { ok: false, reason: "too-large", message: `the collection log holds more than ${MAX_SYNC_OPS} ops; nothing was sent` };
  // `remote` is read again before each call and before each write: pass `liveRemote()` so a switch turned off meanwhile stops it.
  if (!o.remote.clips) return OFF_HERE;
  const r1 = await ask(call, o.host, SYNC_COMMAND, JSON.stringify({ v: 1, step: "ops", ops }) + "\n");
  if (isRefusal(r1)) return r1;
  const theirOps = Array.isArray(r1.ops) && r1.ops.length <= MAX_SYNC_OPS ? (r1.ops as unknown[]) : undefined;
  const want = keyList(r1.want, 1_000_000);
  const offer = keyList(r1.offer, 1_000_000);
  if (!theirOps || !want || !offer) return badReply(o.host, "a sync answer agent-nexus does not read");
  const thereRefused = refusedList(r1.refused);
  if (!o.remote.clips) return OFF_HERE;
  const parsed = parsedOps(theirOps);
  // What this side may send is fixed before the far side's ops are applied: their ops never make a clip here sendable.
  const sendable = new Set(o.store.sendableKeys());
  const applied = applyCapped(o.store, parsed.ops);
  if (isRefusal(applied)) return applied;
  const here: Refused[] = [...exported.withheld, ...Array.from({ length: parsed.bad }, (): Refused => ({ reason: "bad-input" })), ...applied.refused];
  const offered = new Set(offer);
  // Every missing key it offers (up to the cap the far side reads): it sends the first 64 it does not refuse, so a
  // member it refuses every time never keeps the ones after it from arriving.
  const fetch = applied.missing.filter((k) => offered.has(k)).slice(0, MAX_SYNC_FETCH);
  const now = new Set(o.store.sendableKeys());
  const budget = o.budget ?? syncBudget();
  const give = framesFor(o.store, want.filter((k) => sendable.has(k) && now.has(k)), o.confirmUnchecked === true, budget);
  here.push(...give.refused);
  let received = 0;
  let missing = applied.missing.length;
  if (fetch.length || give.frames.length) {
    if (!o.remote.clips) return OFF_HERE;
    const r2 = await ask(call, o.host, SYNC_COMMAND, JSON.stringify({ v: 1, step: "clips", clips: give.frames, fetch }) + "\n");
    if (isRefusal(r2)) return r2;
    if (!Array.isArray(r2.clips) || r2.clips.length > MAX_SYNC_CLIPS) return badReply(o.host, "more clips than one sync carries");
    thereRefused.push(...refusedList(r2.refused));
    if (!o.remote.clips) return OFF_HERE;
    const kept = keepFrames(o.store, r2.clips, new Set(fetch), budget);
    if (isRefusal(kept)) here.push({ reason: kept.reason });
    else {
      received = kept.kept;
      here.push(...kept.refused);
    }
    missing = o.store.memberKeys().missing.length;
  }
  return {
    ok: true,
    host: o.host,
    sent: { ops: ops.length, clips: give.frames.length },
    received: { ops: applied.applied, clips: received },
    refused: { here, there: thereRefused },
    missing,
    collections: o.store.listCollections().length,
  };
}

/** The far side's refusals, kept to a reason and categories that look like ones. */
function refusedList(x: unknown): Refused[] {
  if (!Array.isArray(x)) return [];
  return x.slice(0, 1000).flatMap((r): Refused[] => {
    if (!r || typeof r !== "object" || typeof (r as Refused).reason !== "string" || !/^[a-z-]{1,40}$/.test((r as Refused).reason)) return [];
    const cats = (r as Refused).categories;
    const categories = Array.isArray(cats) ? cats.filter((c): c is string => typeof c === "string" && /^[a-z0-9_-]{1,40}$/i.test(c)).slice(0, 10) : [];
    return [{ reason: (r as Refused).reason, ...(categories.length ? { categories } : {}) }];
  });
}

/** Rows as lines for a terminal: every C0/C1 control in a name, preview or collection as a space. */
export const humanRows = (rows: readonly RemoteRow[]): string =>
  rows
    .map((c) => `${c.id}${c.starred ? "*" : " "} ${c.kind.padEnd(5)} ${c.preview ?? c.name ?? ""}${c.collections.length ? `  [${c.collections.join(", ")}]` : ""}`.replace(CONTROL, " "))
    .join("\n");

// ---- the CLI ----

const usage = (text: string): Outcome => ({ body: { v: 1, ok: false, reason: "usage", message: `usage: ${text}` }, human: `usage: ${text}`, code: 2 });
const DEVICES_USAGE = "agent-nexus clip devices [list] | add <HOST> | rm <HOST> | show <HOST> [--limit N] | sync <HOST> [--yes] [--json]";

function describeRefused(r: readonly Refused[]): string {
  const counts = new Map<string, number>();
  for (const x of r) counts.set(x.reason, (counts.get(x.reason) ?? 0) + 1);
  return [...counts].map(([k, n]) => `${n} ${k}`).join(", ");
}

/** `clip devices …`; `open` opens the store without creating it (null while clips were never on). */
export async function clipDevices(pos: string[], limit: string | undefined, open: () => ClipStore | null, opts: { confirmUnchecked?: boolean } = {}): Promise<Outcome> {
  const [sub = "list", host, ...extra] = pos;
  if (extra.length) return usage(DEVICES_USAGE);
  if (sub === "list") {
    if (host) return usage(DEVICES_USAGE);
    const devices = readDevices();
    return { body: { v: 1, ok: true, devices }, human: devices.length ? devices.join("\n") : "No paired devices; add one with `agent-nexus clip devices add <HOST>`.", code: 0 };
  }
  if (!host) return usage(DEVICES_USAGE);
  if (sub === "add") {
    const r = addDevice(host);
    if (!r.ok) return refusal(r);
    return { body: { v: 1, ...r }, human: `Paired ${host}. It still needs \`agent-nexus remote clips on\` there.`, code: 0 };
  }
  if (sub === "rm") {
    const r = removeDevice(host);
    return { body: { v: 1, ...r }, human: r.removed ? `Removed ${host}.` : `${host} was not paired.`, code: 0 };
  }
  if (sub === "show") {
    const n = limit === undefined ? DEFAULT_LIMIT : /^\d{1,9}$/.test(limit) ? Number(limit) : NaN;
    if (!Number.isFinite(n)) return usage(DEVICES_USAGE);
    const r = await showDevice({ host, remote: liveRemote(), devices: readDevices(), limit: n });
    if (!r.ok) return refusal(r);
    return { body: { v: 1, ...r }, human: r.clips.length ? humanRows(r.clips) : `${host} has no clips.`, code: 0 };
  }
  if (sub === "sync") {
    const store = open();
    try {
      if (!store) return refusal(CLIPS_OFF);
      const r = await syncDevice({ store, host, remote: liveRemote(), devices: readDevices(), confirmUnchecked: opts.confirmUnchecked === true });
      if (!r.ok) return refusal(r);
      const refused = [...r.refused.here, ...r.refused.there];
      const unchecked = r.refused.here.filter((x) => x.reason === "unchecked-image").length;
      const ask = unchecked
        ? ` ${unchecked} picture${unchecked === 1 ? "" : "s"} here that text recognition did not check stayed here; look at ${unchecked === 1 ? "it" : "them"}, then run \`agent-nexus clip devices sync ${host} --yes\` to send ${unchecked === 1 ? "it" : "them"} anyway.`
        : "";
      const human = `Synced collections with ${host}: ${r.received.ops} ops and ${r.received.clips} clips in, ${r.sent.clips} clips out; ${r.collections} collections here.${refused.length ? ` Refused: ${describeRefused(refused)}.` : ""}${ask}${r.missing ? ` ${r.missing} member clips are on neither side yet.` : ""}`;
      return { body: { v: 1, ...r }, human, code: 0 };
    } finally {
      store?.close();
    }
  }
  return usage(DEVICES_USAGE);
}

/** `clip remote-list [--limit N]`: what `clip devices show` runs on the other side. */
export function clipRemoteList(limit: string | undefined, open: () => ClipStore | null): Outcome {
  const n = limit === undefined ? DEFAULT_LIMIT : /^\d{1,9}$/.test(limit) ? Number(limit) : NaN;
  if (!Number.isFinite(n)) return usage("agent-nexus clip remote-list [--limit N] [--json]");
  const remote = liveRemote();
  if (!remote.clips) return refusal(OFF_THERE);
  const store = open();
  try {
    const r = serveRemoteList({ remote, open: () => store, limit: n });
    if (!r.ok) return refusal(r);
    return { body: { v: 1, ...r }, human: humanRows(r.clips), code: 0 };
  } finally {
    store?.close();
  }
}

/** `clip sync`: what `clip devices sync` runs on the other side; one message on stdin. */
export async function clipSync(open: () => ClipStore | null): Promise<Outcome> {
  let store: ClipStore | null = null;
  try {
    const r = await serveSync(process.stdin, { remote: liveRemote(), open: () => (store = open()) });
    if (!r.ok) return refusal(r);
    return { body: r, human: "", code: 0 };
  } finally {
    (store as ClipStore | null)?.close();
  }
}
