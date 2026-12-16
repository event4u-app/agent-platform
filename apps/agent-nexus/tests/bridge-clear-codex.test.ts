// A window that keeps its conversation, Codex half (roadmap road-to-a-window-that-keeps-its-conversation
// 3.1): `compact` is the app-server's own `thread/compact/start`, `clear` is a `thread/start` beside the
// old thread on the same app-server. A fake app-server over a fake child replays the probe fixture
// (codex-cli 0.172.0); no test here starts a real agent.
import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { PassThrough } from "node:stream";
import { fileURLToPath } from "node:url";
import type { ChildProcess } from "node:child_process";

import type { BridgeOutput, Successor } from "../src/bridge/claude-bridge.js";
import { AppServer, CodexBridge, type CodexBridgeOptions } from "../src/bridge/codex-bridge.js";
import { eventFile, readEvents } from "../src/hooks.js";
import { InputLeases } from "../src/host/lease.js";
import { findLaunch, LaunchWriter } from "../src/launches.js";
import { SessionPlace } from "../src/commands/bridge.js";

type Json = Record<string, unknown>;
const FIX = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../tests/fixtures/timeline/codex-thread-start-compact-0.172.0.jsonl");
// CRLF-safe: a checkout on Windows may carry \r\n.
const PROBE = fs.readFileSync(FIX, "utf8").split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l) as { dir: "in" | "out"; m: Json });

const A = "00000000-0000-7000-8000-00000000000a";
const B = "00000000-0000-7000-8000-00000000000b";

/** The probe's answer to the client call with this id. */
const probeResult = (id: number): Json => PROBE.find((p) => p.dir === "in" && p.m.id === id && p.m.method === undefined)!.m.result as Json;

type Handler = (params: Json) => Json | Error | "hold";

/** A codex app-server: every client request is recorded and answered by its method's handler. */
function rig(handlers: Record<string, Handler> = {}, extra: Partial<CodexBridgeOptions> = {}) {
  const child = new EventEmitter() as ChildProcess & EventEmitter;
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  Object.assign(child, { stdin, stdout, stderr: new PassThrough(), pid: 4243 });
  stdin.on("finish", () => child.emit("exit", 0));
  const sent: Json[] = [];
  const held = new Map<string, Json>();
  const write = (m: Json) => stdout.write(JSON.stringify({ jsonrpc: "2.0", ...m }) + "\n");
  const all: Record<string, Handler> = {
    initialize: () => ({}),
    "thread/start": () => probeResult(2),
    "turn/start": () => ({ turn: { id: "turn-x" } }),
    "turn/interrupt": () => ({}),
    "thread/compact/start": () => ({}),
    ...handlers,
  };
  let buf = "";
  stdin.on("data", (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf("\n")) >= 0) {
      const m = JSON.parse(buf.slice(0, i)) as Json;
      buf = buf.slice(i + 1);
      sent.push(m);
      if (m.id === undefined || m.method === undefined) continue;
      const h = all[String(m.method)];
      const r = h ? h(m.params as Json) : {};
      if (r === "hold") held.set(String(m.method), m);
      else if (r instanceof Error) write({ id: m.id, error: { code: -32600, message: r.message } });
      else write({ id: m.id, result: r });
    }
  });
  const server = new AppServer(child);
  const out: BridgeOutput[] = [];
  const successors: Successor[] = [];
  const order: string[] = [];
  const b = new CodexBridge({
    key: "codex/work/new",
    threadId: null,
    cwd: "/work/probe02",
    server,
    approvals: null,
    out: (o) => (out.push(o), "bridge" in o && order.push(o.bridge)),
    onSuccessor: (s) => (successors.push(s), order.push("onSuccessor")),
    ...extra,
  });
  const note = (method: string, params: Json) => write({ method, params });
  const answer = (method: string, result: Json) => {
    const m = held.get(method)!;
    held.delete(method);
    write({ id: m.id, result });
  };
  const calls = (method: string) => sent.filter((m) => m.method === method);
  return { b, out, successors, order, sent, calls, note, answer, write, held };
}

const tick = (ms = 10) => new Promise((r) => setTimeout(r, ms));
const events = (out: BridgeOutput[]) => out.flatMap((o) => ("event" in o ? [o.event] : []));
const lines = (out: BridgeOutput[], kind: string) => out.filter((o) => "bridge" in o && o.bridge === kind);
const turnStartTexts = (r: ReturnType<typeof rig>) => r.calls("turn/start").map((m) => ((m.params as Json).input as { text: string }[])[0].text);
const userTexts = (out: BridgeOutput[]) => events(out).flatMap((e) => (e.t === "message" && e.role === "user" ? [e.text] : []));

/** A running thread A, started by the bridge (the probe's thread/start). */
async function started(handlers: Record<string, Handler> = {}, extra: Partial<CodexBridgeOptions> = {}) {
  const r = rig(handlers, extra);
  await r.b.start();
  return r;
}

/** Ends the running turn as the server would. */
function complete(r: ReturnType<typeof rig>, status = "completed", id = "turn-x") {
  r.note("turn/completed", { threadId: A, turn: { id, status, items: [] } });
}

// ---------- compact ----------

test("3.1 codex compact: thread/compact/start on the thread, one compacted notice, no user message, one turn.end (probe 0.172.0)", async () => {
  // The fixture's second thread, B, is the one it compacted: the bridge starts on it.
  const r = await started({ "thread/start": () => probeResult(4) });
  r.b.command({ cmd: "compact" });
  assert.equal(r.b.isRunning, true, "running from the command on");
  await tick();
  assert.deepEqual(r.calls("thread/compact/start").map((m) => m.params), [{ threadId: B }]);
  const from = PROBE.findIndex((p) => p.dir === "out" && p.m.method === "thread/compact/start");
  const to = PROBE.findIndex((p, i) => i > from && p.dir === "out");
  const before = events(r.out).length;
  for (const p of PROBE.slice(from + 1, to)) if (p.m.method !== undefined) r.write(p.m);
  await tick();
  const ev = events(r.out).slice(before);
  assert.deepEqual(ev.filter((e) => e.t === "notice"), [{ t: "notice", id: "id-0009", kind: "compacted", text: "Conversation compacted here" }], "exactly one compacted notice");
  assert.equal(ev.filter((e) => e.t === "message" || e.t === "turn").length, 0, "no user message, no turn row");
  assert.equal(ev.filter((e) => e.t === "turn.end").length, 1);
  assert.equal(r.b.isRunning, false, "not running afterwards");
});

test("3.1 codex compact: a rejected call is an error and the bridge is not running", async () => {
  const r = await started({ "thread/compact/start": () => new Error("thread not found") });
  r.b.command({ cmd: "compact" });
  await tick();
  assert.deepEqual(r.out.at(-1), { bridge: "error", message: "thread not found" });
  assert.equal(r.b.isRunning, false);
});

test("3.1 codex compact: an accepted call whose turn never starts frees the chat after a grace (review)", async () => {
  const r = await started({}, { compactStartMs: 20 });
  r.b.command({ cmd: "compact" });
  await tick(60);
  assert.equal(r.b.isRunning, false, "not busy for good");
  assert.deepEqual(r.out.at(-1), { bridge: "error", message: "the compaction did not start" });
  // A compaction whose turn started in time is not cut short.
  const s = await started({}, { compactStartMs: 20 });
  s.b.command({ cmd: "compact" });
  await tick();
  s.note("turn/started", { threadId: A, turn: { id: "turn-c" } });
  await tick(60);
  assert.equal(s.b.isRunning, true, "the compaction turn runs on");
  complete(s, "completed", "turn-c");
  await tick();
  assert.equal(s.b.isRunning, false);
  assert.equal(lines(s.out, "error").length, 0);
});

test("3.1 codex compact and clear: refused with one reason while a turn runs, an approval is open, or the guard says so; never queued", async () => {
  let guard: "subagents" | "lease" | null = null;
  const r = await started({}, { clearGuard: () => guard });
  r.b.command({ cmd: "send", text: "go" });
  await tick();
  r.b.command({ cmd: "compact" });
  r.b.command({ cmd: "clear" });
  assert.deepEqual(r.out.slice(-2), [{ bridge: "compact-refused", reason: "turn" }, { bridge: "clear-refused", reason: "turn" }]);
  r.write({ id: 77, method: "item/commandExecution/requestApproval", params: { itemId: "it1", command: "npm test" } });
  await tick();
  complete(r);
  await tick();
  r.b.command({ cmd: "compact" });
  r.b.command({ cmd: "clear" });
  assert.deepEqual(r.out.slice(-2), [{ bridge: "compact-refused", reason: "approval" }, { bridge: "clear-refused", reason: "approval" }]);
  r.b.command({ cmd: "deny", id: "it1" });
  for (const g of ["subagents", "lease"] as const) {
    guard = g;
    r.b.command({ cmd: "compact" });
    r.b.command({ cmd: "clear" });
    assert.deepEqual(r.out.slice(-2), [{ bridge: "compact-refused", reason: g }, { bridge: "clear-refused", reason: g }]);
  }
  guard = null;
  assert.equal(r.calls("thread/compact/start").length + r.calls("thread/start").length, 1, "nothing was sent but the first thread/start");
  r.b.command({ cmd: "clear" });
  r.b.command({ cmd: "clear" });
  r.b.command({ cmd: "compact" });
  assert.deepEqual(r.out.slice(-2), [{ bridge: "clear-refused", reason: "turn" }, { bridge: "compact-refused", reason: "turn" }], "a second clear while one runs is refused");
});

// ---------- clear ----------

test("3.1/D3 codex clear: thread/start on the same app-server; onSuccessor before the session line with clearedFrom and carry", async () => {
  let n = 0;
  const r = await started({ "thread/start": () => probeResult(++n === 1 ? 2 : 4) });
  r.b.command({ cmd: "clear", carry: { kind: "handoff", pins: 2, firstPromptPrefix: "Read the handoff first." } });
  await tick();
  assert.deepEqual(r.calls("thread/start").map((m) => m.params), [{ cwd: "/work/probe02" }, { cwd: "/work/probe02" }]);
  assert.deepEqual(r.successors, [{ sessionId: B, key: `codex/work/${B}`, previousKey: `codex/work/${A}`, carry: { kind: "handoff", pins: 2 }, started: true, cwd: "/work/probe02" }]);
  const session = lines(r.out, "session").at(-1);
  assert.deepEqual(session, { bridge: "session", key: `codex/work/${B}`, model: "gpt-6-luna", mode: null, commands: [], clearedFrom: `codex/work/${A}`, carry: { kind: "handoff", pins: 2 } });
  assert.deepEqual(r.order.slice(-2), ["onSuccessor", "session"], "write before repoint");
  // The first message afterwards goes to the successor, with the carry's pointer in front, once.
  r.b.command({ cmd: "send", text: "next" });
  await tick();
  complete(r);
  await tick();
  r.b.command({ cmd: "send", text: "then" });
  await tick();
  assert.deepEqual(r.calls("turn/start").map((m) => (m.params as Json).threadId), [B, B]);
  assert.deepEqual(turnStartTexts(r), ["Read the handoff first.\n\nnext", "then"]);
});

test("3.1 codex clear: a rejected thread/start fails the clear; the chat and what was typed stay on the old thread", async () => {
  let n = 0;
  const r = await started({ "thread/start": () => (++n === 1 ? probeResult(2) : "hold") });
  r.b.command({ cmd: "clear", carry: { kind: "none" } });
  await tick();
  r.b.command({ cmd: "send", text: "typed meanwhile" });
  assert.deepEqual(r.out.at(-1), { bridge: "queued", count: 1 }, "held in memory while the clear runs");
  assert.equal(r.calls("turn/start").length, 0, "never sent to the old thread while the clear runs");
  const m = r.held.get("thread/start")!;
  r.held.delete("thread/start");
  r.write({ id: m.id, error: { code: -32600, message: "no capacity" } });
  await tick();
  assert.deepEqual(lines(r.out, "clear-failed"), [{ bridge: "clear-failed", message: "the new thread did not start: no capacity" }]);
  assert.equal(r.successors.length, 0);
  assert.equal(lines(r.out, "session").length, 1, "only the first thread's");
  assert.deepEqual(r.calls("turn/start").map((x) => (x.params as Json).threadId), [A]);
  assert.deepEqual(turnStartTexts(r), ["typed meanwhile"]);
});

test("3.1/D3 codex clear: an onSuccessor that throws fails the clear; no session line, the chat stays on the old thread", async () => {
  let n = 0;
  const r = await started({ "thread/start": () => probeResult(++n === 1 ? 2 : 4) }, { onSuccessor: () => {
    throw new Error("the launch record could not move");
  } });
  r.b.command({ cmd: "clear", carry: { kind: "handoff", firstPromptPrefix: "P" } });
  r.b.command({ cmd: "send", text: "typed meanwhile" });
  await tick();
  assert.deepEqual(lines(r.out, "clear-failed"), [{ bridge: "clear-failed", message: "the context was not cleared: the launch record could not move" }]);
  assert.equal(lines(r.out, "session").length, 1);
  assert.deepEqual(r.calls("turn/start").map((x) => (x.params as Json).threadId), [A]);
  assert.deepEqual(turnStartTexts(r), ["typed meanwhile"], "no prefix: nothing was carried");
});

test("3.1 codex clear: held messages go to the successor in order; the first gets the prefix", async () => {
  let n = 0;
  const r = await started({ "thread/start": () => (++n === 1 ? probeResult(2) : "hold") });
  r.b.command({ cmd: "clear", carry: { kind: "handoff", firstPromptPrefix: "P" } });
  r.b.command({ cmd: "send", text: "one" });
  r.b.command({ cmd: "steer", text: "two" });
  await tick();
  r.answer("thread/start", probeResult(4));
  await tick();
  assert.deepEqual(r.calls("turn/start").map((x) => (x.params as Json).threadId), [B]);
  complete(r);
  await tick();
  assert.deepEqual(r.calls("turn/start").map((x) => (x.params as Json).threadId), [B, B]);
  assert.deepEqual(turnStartTexts(r), ["P\n\none", "two"]);
  assert.deepEqual(userTexts(r.out), ["P\n\none", "two"], "the window shows what was sent");
});

test("3.1 codex clear with a note: the note turn runs on the old thread first, then the successor carries the note", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nx-codex-note-"));
  try {
    const note = path.join(dir, "note.md");
    let n = 0;
    const r = await started({ "thread/start": () => probeResult(++n === 1 ? 2 : 4) });
    r.b.command({ cmd: "clear", carry: { kind: "note", notePrompt: "Write the note", notePath: note, maxNoteBytes: 1000, firstPromptPrefix: "Read the note." } });
    await tick();
    assert.deepEqual(r.calls("turn/start").map((x) => [(x.params as Json).threadId, ((x.params as Json).input as { text: string }[])[0].text]), [[A, "Write the note"]]);
    assert.deepEqual(userTexts(r.out), ["Write the note"], "shown as a normal turn");
    assert.equal(r.calls("thread/start").length, 1, "the successor waits for the note turn");
    r.b.command({ cmd: "clear" });
    assert.deepEqual(r.out.at(-1), { bridge: "clear-refused", reason: "turn" });
    fs.writeFileSync(note, "the note");
    complete(r);
    await tick();
    assert.equal(r.calls("thread/start").length, 2);
    assert.deepEqual(r.successors.map((s) => s.carry), [{ kind: "note" }]);
    assert.deepEqual(lines(r.out, "session").at(-1), { bridge: "session", key: `codex/work/${B}`, model: "gpt-6-luna", mode: null, commands: [], clearedFrom: `codex/work/${A}`, carry: { kind: "note" } });
    r.b.command({ cmd: "send", text: "go on" });
    await tick();
    assert.deepEqual(turnStartTexts(r).at(-1), "Read the note.\n\ngo on");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("3.1 codex clear with a note: not written in this turn, failed, or interrupted — the clear fails and the chat stays", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nx-codex-note-"));
  try {
    const note = path.join(dir, "note.md");
    fs.writeFileSync(note, "an old note");
    const carry = { kind: "note" as const, notePrompt: "Write the note", notePath: note, firstPromptPrefix: "Read the note." };
    const cases: [string, (r: ReturnType<typeof rig>) => void, string][] = [
      ["not written", (r) => complete(r), "the note was not written in this turn; the context was not cleared"],
      ["failed", (r) => complete(r, "failed"), "the note turn failed; the context was not cleared"],
      ["interrupted", (r) => (r.b.command({ cmd: "interrupt" }), complete(r, "interrupted")), "the note turn was interrupted; the context was not cleared"],
    ];
    for (const [name, end, message] of cases) {
      const r = await started();
      r.b.command({ cmd: "clear", carry });
      await tick();
      r.b.command({ cmd: "send", text: "typed meanwhile" });
      end(r);
      await tick();
      assert.deepEqual(lines(r.out, "clear-failed"), [{ bridge: "clear-failed", message }], name);
      assert.equal(r.calls("thread/start").length, 1, `${name}: no successor`);
      assert.equal(r.successors.length, 0, name);
      const held = name === "interrupted" ? [] : ["typed meanwhile"];
      assert.deepEqual(turnStartTexts(r), ["Write the note", ...held], `${name}: what was typed goes to the old thread (an interrupt drops it, as a queue would)`);
      assert.deepEqual(r.calls("turn/start").map((x) => (x.params as Json).threadId), [A, ...held.map(() => A)], name);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("3.1 codex clear: nothing to clear before the thread started", async () => {
  const r = rig();
  r.b.command({ cmd: "clear" });
  assert.deepEqual(r.out.at(-1), { bridge: "error", message: "nothing to clear yet: the thread has not started" });
});

test("codex bridge: a rejected turn/start leaves the bridge not running", async () => {
  const r = await started({ "turn/start": () => new Error("rate limited") });
  r.b.command({ cmd: "send", text: "go" });
  await tick();
  assert.deepEqual(r.out.at(-1), { bridge: "error", message: "rate limited" });
  assert.equal(r.b.isRunning, false);
});

// ---------- 1.5 (commands/bridge): the edge for a codex key ----------

test("1.5/D3 SessionPlace: a codex clear records the cleared edge and moves lease and launch", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "nx-place-codex-"));
  try {
    const file = path.join(root, "store.db");
    const leases = new InputLeases(root);
    const holder = { id: `bridge:${process.pid}`, pid: process.pid, kind: "app" as const };
    const launch = new LaunchWriter(file, { id: "l_c", provider: "codex", account: "work", sessionId: A, origin: "as-chat", cwd: "/w", mode: "default", model: null, startedAt: new Date().toISOString() });
    launch.write({});
    leases.acquire(`codex/work/${A}`, holder);
    const place = new SessionPlace({ root, file, leases, holder, target: { key: `codex/work/${A}`, provider: "codex", account: "work", sessionId: A }, launch });
    place.successor({ sessionId: B, key: `codex/work/${B}`, previousKey: `codex/work/${A}`, carry: { kind: "note" }, started: true, cwd: "/w" });
    assert.equal(place.key, `codex/work/${B}`);
    assert.equal(leases.read(`codex/work/${A}`), null);
    assert.equal(leases.read(`codex/work/${B}`)?.holder.id, holder.id);
    assert.equal(findLaunch(file, "codex", "work", B)?.id, "l_c");
    const ring = readEvents(eventFile(root, "codex", "work"));
    assert.equal(ring.length, 1);
    assert.equal(ring[0].sessionId, B);
    assert.deepEqual(ring[0].lineage, { parent: `codex/work/${A}`, kind: "cleared", source: "bridge", carry: { kind: "note" } });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
