import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import type { ChildProcess } from "node:child_process";

import { AcpBridge } from "../src/bridge/acp-bridge.js";
import type { BridgeCarry, BridgeOutput, Successor } from "../src/bridge/claude-bridge.js";
import { AppServer } from "../src/bridge/codex-bridge.js";
import { acpHandOver } from "../src/commands/bridge.js";
import { clearedEdges } from "../src/conversation-edges.js";
import { readAcpSessions } from "../src/acp-sessions.js";
import { eventFile, readEvents } from "../src/hooks.js";
import { InputLeases } from "../src/host/lease.js";

type Json = Record<string, any>;

const here = path.dirname(fileURLToPath(import.meta.url));
const tick = (ms = 15) => new Promise((r) => setTimeout(r, ms));
const INIT = { protocolVersion: 1, agentCapabilities: { loadSession: true } };

interface Prompt {
  sessionId: string;
  text: string;
}

/**
 * A scripted ACP agent over a fake child: `session/new` hands out s-1, s-2, …; a prompt is answered at once,
 * or held until `release()`; what each prompt said is kept in `prompts`.
 */
function agent(o: { newError?: (n: number) => string | null; onPrompt?: (p: Prompt) => string | void; hold?: boolean; gateNew?: boolean } = {}) {
  const child = new EventEmitter() as ChildProcess & EventEmitter;
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  Object.assign(child, { stdin, stdout, stderr: new PassThrough() });
  const write = (m: Json) => stdout.write(JSON.stringify({ jsonrpc: "2.0", ...m }) + "\n");
  const seen: Json[] = [];
  const prompts: Prompt[] = [];
  const newParams: Json[] = [];
  const held: Array<() => void> = [];
  const gated: Array<() => void> = [];
  const asked = new Map<number, (r: Json) => void>();
  let sessions = 0;
  let nextAsk = 1000;
  let buf = "";
  const holding = { on: o.hold ?? false };
  const gate = { on: o.gateNew ?? false };
  const answerNew = (m: Json) => {
    const n = ++sessions;
    const err = o.newError?.(n) ?? null;
    if (err) write({ id: m.id, error: { code: -32000, message: err } });
    else write({ id: m.id, result: { sessionId: `s-${n}`, modes: { currentModeId: "default" } } });
  };
  stdin.on("data", (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf("\n")) >= 0) {
      const m = JSON.parse(buf.slice(0, i)) as Json;
      buf = buf.slice(i + 1);
      seen.push(m);
      if (m.method === undefined && asked.has(m.id)) {
        asked.get(m.id)!(m);
        continue;
      }
      if (m.method === "initialize") write({ id: m.id, result: INIT });
      else if (m.method === "session/new") {
        newParams.push(m.params);
        // The first one is the chat's own start; only a clear's is gated.
        if (gate.on && sessions >= 1) gated.push(() => answerNew(m));
        else answerNew(m);
      } else if (m.method === "session/prompt") {
        const p = { sessionId: m.params.sessionId as string, text: m.params.prompt[0].text as string };
        prompts.push(p);
        const said = o.onPrompt?.(p);
        const done = () => {
          if (said === "fail") write({ id: m.id, error: { code: -32000, message: "the agent broke" } });
          else write({ id: m.id, result: { stopReason: said === "cancelled" ? "cancelled" : "end_turn" } });
        };
        if (holding.on) held.push(done);
        else setTimeout(done, 3);
      }
    }
  });
  stdin.on("finish", () => child.emit("exit", 0));
  return {
    server: new AppServer(child),
    seen,
    prompts,
    newParams,
    holding,
    gate,
    release: () => held.splice(0).forEach((f) => f()),
    releaseNew: () => gated.splice(0).forEach((f) => f()),
    ask: (sessionId: string, toolCallId: string) =>
      new Promise<Json>((r) => {
        const id = ++nextAsk;
        asked.set(id, r);
        write({ id, method: "session/request_permission", params: { sessionId, toolCall: { toolCallId, title: "rm x", kind: "execute" }, options: [{ optionId: "yes", kind: "allow_once" }, { optionId: "no", kind: "reject_once" }] } });
      }),
  };
}

async function mk(o: Parameters<typeof agent>[0] = {}, extra: Partial<ConstructorParameters<typeof AcpBridge>[0]> = {}) {
  const a = agent(o);
  const out: BridgeOutput[] = [];
  const succ: Successor[] = [];
  const order: string[] = [];
  const b = new AcpBridge({
    key: "acp/gemini/",
    sessionId: null,
    cwd: "/w",
    server: a.server,
    approvals: null,
    out: (x) => {
      out.push(x);
      if ("bridge" in x && x.bridge === "session") order.push("session-line");
    },
    onSuccessor: (s) => (succ.push(s), order.push("onSuccessor")),
    ...extra,
  });
  await b.start();
  out.length = 0;
  order.length = 0;
  return { a, b, out, succ, order };
}

const bridgeLines = (out: BridgeOutput[], name: string) => out.filter((x) => "bridge" in x && x.bridge === name);
const userTexts = (out: BridgeOutput[]) => out.flatMap((x) => ("event" in x && x.event.t === "message" && x.event.role === "user" ? [x.event.text] : []));

test("a clear starts a session on the same connection: the successor line, onSuccessor first, the next message goes there", async () => {
  const { a, b, out, succ, order } = await mk();
  const carry: BridgeCarry = { kind: "handoff", pins: 2, firstPromptPrefix: "PTR" };
  b.command({ cmd: "clear", carry });
  await tick();
  assert.deepEqual(a.newParams.at(-1), { cwd: "/w", mcpServers: [] });
  assert.equal(a.newParams.length, 2, "one session/new for the chat, one for the clear");
  assert.equal(succ.length, 1);
  assert.deepEqual(succ[0], { sessionId: "s-2", key: "acp/gemini/s-2", previousKey: "acp/gemini/s-1", carry: { kind: "handoff", pins: 2 }, started: true, cwd: "/w" });
  assert.deepEqual(order, ["onSuccessor", "session-line"], "write before repoint (D3)");
  assert.deepEqual(bridgeLines(out, "session"), [{ bridge: "session", key: "acp/gemini/s-2", model: null, mode: "default", commands: [], clearedFrom: "acp/gemini/s-1", carry: { kind: "handoff", pins: 2 } }]);
  b.command({ cmd: "send", text: "hello again" });
  await tick(30);
  assert.deepEqual(a.prompts, [{ sessionId: "s-2", text: "PTR\n\nhello again" }]);
  b.command({ cmd: "send", text: "and more" });
  await tick(30);
  assert.deepEqual(a.prompts.at(-1), { sessionId: "s-2", text: "and more" }, "the prefix goes in front of the first message only");
});

test("a clear with no carry says none, and sends no prefix", async () => {
  const { a, b, out } = await mk();
  b.command({ cmd: "clear" });
  await tick();
  assert.deepEqual((bridgeLines(out, "session")[0] as Json).carry, { kind: "none" });
  b.command({ cmd: "send", text: "plain" });
  await tick(30);
  assert.deepEqual(a.prompts, [{ sessionId: "s-2", text: "plain" }]);
});

test("a clear is refused while a turn runs, and never queued", async () => {
  const { a, b, out, succ } = await mk({ hold: true });
  b.command({ cmd: "send", text: "busy" });
  await tick();
  b.command({ cmd: "clear" });
  assert.deepEqual(bridgeLines(out, "clear-refused"), [{ bridge: "clear-refused", reason: "turn" }]);
  a.holding.on = false;
  a.release();
  await tick(30);
  assert.equal(a.newParams.length, 1, "no session/new was made for the refused clear");
  assert.equal(succ.length, 0);
  b.command({ cmd: "clear" });
  await tick();
  assert.equal(succ.length, 1, "refused once, not remembered: it runs when asked again at rest");
});

test("a clear is refused while an approval is open", async () => {
  const { a, b, out } = await mk({ hold: true });
  b.command({ cmd: "send", text: "do it" });
  await tick();
  void a.ask("s-1", "t1");
  await tick();
  assert.deepEqual(b.openApprovals, ["t1"]);
  b.command({ cmd: "clear" });
  assert.deepEqual(bridgeLines(out, "clear-refused"), [{ bridge: "clear-refused", reason: "approval" }]);
  assert.equal(a.newParams.length, 1);
});

test("a clear is refused while messages wait in the queue", async () => {
  const { b, out, a } = await mk();
  // A queue without a running turn does not arise on its own; the guard still answers for it.
  (b as unknown as { queue: unknown[] }).queue.push({ text: "x" });
  b.command({ cmd: "clear" });
  assert.deepEqual(bridgeLines(out, "clear-refused"), [{ bridge: "clear-refused", reason: "queued" }]);
  assert.equal(a.newParams.length, 1);
});

test("clearGuard decides subagents and lease refusals", async () => {
  for (const why of ["subagents", "lease"] as const) {
    const { b, out, a } = await mk({}, { clearGuard: () => why });
    b.command({ cmd: "clear" });
    assert.deepEqual(bridgeLines(out, "clear-refused"), [{ bridge: "clear-refused", reason: why }]);
    assert.equal(a.newParams.length, 1);
  }
});

test("a second clear while one runs is refused as a turn", async () => {
  const { a, b, out, succ } = await mk({ gateNew: true });
  b.command({ cmd: "clear" });
  await tick();
  b.command({ cmd: "clear" });
  assert.deepEqual(bridgeLines(out, "clear-refused"), [{ bridge: "clear-refused", reason: "turn" }]);
  a.releaseNew();
  await tick();
  assert.equal(succ.length, 1);
});

test("compact is unsupported, whatever the state", async () => {
  const { a, b, out } = await mk({ hold: true });
  b.command({ cmd: "compact" });
  b.command({ cmd: "send", text: "busy" });
  await tick();
  b.command({ cmd: "compact" });
  assert.deepEqual(bridgeLines(out, "compact-refused"), [
    { bridge: "compact-refused", reason: "unsupported" },
    { bridge: "compact-refused", reason: "unsupported" },
  ]);
  assert.equal(a.prompts.length, 1, "nothing was sent to the agent for a compaction");
});

test("a session/new error ends the clear: the chat stays, what was typed goes to the old session", async () => {
  const { a, b, out, succ } = await mk({ gateNew: true, newError: (n) => (n === 2 ? "no more sessions" : null) });
  b.command({ cmd: "clear" });
  await tick();
  b.command({ cmd: "send", text: "typed meanwhile" });
  assert.deepEqual(bridgeLines(out, "queued"), [{ bridge: "queued", count: 1 }]);
  assert.equal(a.prompts.length, 0, "held in memory while the clear runs");
  a.releaseNew();
  await tick(30);
  assert.deepEqual(bridgeLines(out, "clear-failed"), [{ bridge: "clear-failed", message: "no more sessions" }]);
  assert.equal(bridgeLines(out, "session").length, 0);
  assert.equal(succ.length, 0);
  assert.deepEqual(a.prompts, [{ sessionId: "s-1", text: "typed meanwhile" }]);
});

test("onSuccessor throwing fails the clear: the chat stays on the old session", async () => {
  const { a, b, out } = await mk({ gateNew: true }, { onSuccessor: () => { throw new Error("the input of acp/gemini/s-2 is held elsewhere"); } });
  b.command({ cmd: "clear", carry: { kind: "handoff", firstPromptPrefix: "PTR" } });
  await tick();
  b.command({ cmd: "send", text: "meanwhile" });
  a.releaseNew();
  await tick(30);
  assert.deepEqual(bridgeLines(out, "clear-failed"), [{ bridge: "clear-failed", message: "the context was not cleared: the input of acp/gemini/s-2 is held elsewhere" }]);
  assert.equal(bridgeLines(out, "session").length, 0, "the window is not told");
  assert.deepEqual(a.prompts, [{ sessionId: "s-1", text: "meanwhile" }], "old session, and no prefix");
  b.command({ cmd: "send", text: "next" });
  await tick(30);
  assert.equal(a.prompts.at(-1)!.sessionId, "s-1");
});

test("messages typed during a clear go to the successor, in order, the first one with the prefix", async () => {
  const { a, b, out } = await mk({ gateNew: true });
  b.command({ cmd: "clear", carry: { kind: "handoff", firstPromptPrefix: "PTR" } });
  await tick();
  b.command({ cmd: "send", text: "one" });
  b.command({ cmd: "send", text: "two" });
  a.releaseNew();
  await tick(40);
  assert.deepEqual(a.prompts, [{ sessionId: "s-2", text: "PTR\n\none" }, { sessionId: "s-2", text: "two" }]);
  assert.equal(bridgeLines(out, "session").length, 1);
});

/** A note turn: the old session writes the note file in the one turn the clear waits for. */
function noteFixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "asw-acp-note-"));
  const notePath = path.join(dir, "note.md");
  return { dir, notePath, done: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

test("a note carry: the note turn runs on the old session first, then the clear, then the prefix", async () => {
  const n = noteFixture();
  try {
    const { a, b, out, succ } = await mk({ onPrompt: (p) => { if (p.text === "WRITE NOTE") fs.writeFileSync(n.notePath, "# the note\n"); } });
    b.command({ cmd: "clear", carry: { kind: "note", notePrompt: "WRITE NOTE", notePath: n.notePath, firstPromptPrefix: "READ NOTE", pins: 1 } });
    await tick(40);
    assert.deepEqual(a.prompts, [{ sessionId: "s-1", text: "WRITE NOTE" }], "the note turn ran on the old session");
    assert.deepEqual(userTexts(out), ["WRITE NOTE"], "and the window shows it as a normal turn");
    assert.equal(succ.length, 1);
    assert.deepEqual(succ[0].carry, { kind: "note", pins: 1 });
    assert.deepEqual((bridgeLines(out, "session")[0] as Json).carry, { kind: "note", pins: 1 });
    b.command({ cmd: "send", text: "go on" });
    await tick(30);
    assert.deepEqual(a.prompts.at(-1), { sessionId: "s-2", text: "READ NOTE\n\ngo on" });
  } finally {
    n.done();
  }
});

test("a note that was not written in this turn ends the clear", async () => {
  const n = noteFixture();
  try {
    fs.writeFileSync(n.notePath, "# an old note\n");
    const { a, b, out, succ } = await mk();
    b.command({ cmd: "clear", carry: { kind: "note", notePrompt: "WRITE NOTE", notePath: n.notePath } });
    await tick(40);
    assert.deepEqual(bridgeLines(out, "clear-failed"), [{ bridge: "clear-failed", message: "the note was not written in this turn; the context was not cleared" }]);
    assert.equal(a.newParams.length, 1, "no successor was started");
    assert.equal(succ.length, 0);
    b.command({ cmd: "send", text: "still here" });
    await tick(30);
    assert.deepEqual(a.prompts.at(-1), { sessionId: "s-1", text: "still here" });
  } finally {
    n.done();
  }
});

test("a failed note turn ends the clear", async () => {
  const n = noteFixture();
  try {
    const { a, b, out } = await mk({ onPrompt: () => "fail" });
    b.command({ cmd: "clear", carry: { kind: "note", notePrompt: "WRITE NOTE", notePath: n.notePath } });
    await tick(40);
    assert.deepEqual(bridgeLines(out, "clear-failed"), [{ bridge: "clear-failed", message: "the note turn failed; the context was not cleared" }]);
    assert.equal(a.newParams.length, 1);
  } finally {
    n.done();
  }
});

test("an interrupted note turn ends the clear", async () => {
  const n = noteFixture();
  try {
    const { a, b, out } = await mk({ hold: true, onPrompt: () => "cancelled" });
    b.command({ cmd: "clear", carry: { kind: "note", notePrompt: "WRITE NOTE", notePath: n.notePath } });
    await tick();
    b.command({ cmd: "interrupt" });
    a.holding.on = false;
    a.release();
    await tick(40);
    assert.deepEqual(bridgeLines(out, "clear-failed"), [{ bridge: "clear-failed", message: "the note turn was interrupted; the context was not cleared" }]);
    assert.equal(a.newParams.length, 1);
    assert.ok(a.seen.some((m) => m.method === "session/cancel"));
  } finally {
    n.done();
  }
});

test("an empty note falls back to none, and the prefix is dropped with it", async () => {
  const n = noteFixture();
  try {
    const { a, b, out } = await mk({ onPrompt: (p) => { if (p.text === "WRITE NOTE") fs.writeFileSync(n.notePath, ""); } });
    b.command({ cmd: "clear", carry: { kind: "note", notePrompt: "WRITE NOTE", notePath: n.notePath, firstPromptPrefix: "READ NOTE" } });
    await tick(40);
    assert.deepEqual((bridgeLines(out, "session")[0] as Json).carry, { kind: "none" });
    b.command({ cmd: "send", text: "go" });
    await tick(30);
    assert.deepEqual(a.prompts.at(-1), { sessionId: "s-2", text: "go" });
  } finally {
    n.done();
  }
});

test("probe fixture: a second session on the same connection has its own id, and the first keeps answering", () => {
  const file = path.resolve(here, "../../tests/fixtures/acp","acp-session-new-agy-1.5.31.jsonl");
  const lines = fs
    .readFileSync(file, "utf8")
    .split(/\r?\n/)
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l) as { dir: string; m: Json });
  const newCalls = lines.flatMap((l, i) => (l.dir === "out" && l.m.method === "session/new" ? [{ i, id: l.m.id as number }] : []));
  assert.equal(newCalls.length, 2);
  const answer = (id: number) => lines.findIndex((l) => l.dir === "in" && l.m.id === id);
  const idA = lines[answer(newCalls[0].id)].m.result.sessionId as string;
  const idB = lines[answer(newCalls[1].id)].m.result.sessionId as string;
  assert.ok(idA && idB && idA !== idB, "the two sessions have distinct ids");
  const promptsA = lines.flatMap((l, i) => (l.dir === "out" && l.m.method === "session/prompt" && l.m.params.sessionId === idA ? [{ i, id: l.m.id as number }] : []));
  const laterA = promptsA.find((p) => p.i > answer(newCalls[1].id));
  assert.ok(laterA, "a prompt to the first session was sent after the second was created");
  const reply = lines[answer(laterA!.id)];
  assert.equal(reply.m.result.stopReason, "end_turn", "and the first session answered it");
  assert.ok(answer(laterA!.id) > answer(newCalls[1].id));
  assert.equal(lines.some((l) => l.dir === "out" && /compact/.test(String(l.m.method))), false, "ACP has no compaction method");
});

// ---------- the hand-over a clear's successor needs in `agent-nexus bridge`: lease → edge → session record, or nothing ----------

function placeRig() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "nx-acp-place-"));
  const leases = new InputLeases(root);
  const holder = { id: `bridge:${process.pid}`, pid: process.pid, kind: "app" as const };
  const sessionsFile = path.join(root, "acp-sessions.json");
  leases.acquire("acp/gemini/sess-1111", holder);
  const succ: Successor = { sessionId: "sess-2222", key: "acp/gemini/sess-2222", previousKey: "acp/gemini/sess-1111", carry: { kind: "handoff", pins: 1 }, started: true, cwd: "/w" };
  return { root, leases, holder, sessionsFile, succ, o: { root, leases, holder, agent: "gemini", sessionsFile } };
}

test("hand-over: the successor's lease, the edge in the agent's ring and the session record are written; the old input is let go", () => {
  const p = placeRig();
  try {
    acpHandOver(p.o, p.succ);
    assert.equal(p.leases.read("acp/gemini/sess-2222")?.holder.id, p.holder.id);
    assert.equal(p.leases.read("acp/gemini/sess-1111"), null, "the old input is let go");
    assert.deepEqual(readAcpSessions(p.sessionsFile).map((s) => [s.key, s.cwd]), [["acp/gemini/sess-2222", "/w"]]);
    const edges = clearedEdges("acp", new Map([["gemini", readEvents(eventFile(p.root, "acp", "gemini"))]]));
    assert.deepEqual(edges, [{ child: "acp/gemini/sess-2222", parent: "acp/gemini/sess-1111", carry: { kind: "handoff", pins: 1 } }]);
  } finally {
    fs.rmSync(p.root, { recursive: true, force: true });
  }
});

test("hand-over: the successor's input is held elsewhere — it throws before anything is written, the old lease stays", () => {
  const p = placeRig();
  try {
    p.leases.acquire("acp/gemini/sess-2222", { id: "bridge:other", pid: process.pid, kind: "app" });
    assert.throws(() => acpHandOver(p.o, p.succ), /acp\/gemini\/sess-2222/);
    assert.equal(readEvents(eventFile(p.root, "acp", "gemini")).length, 0, "no edge");
    assert.deepEqual(readAcpSessions(p.sessionsFile), [], "no session record");
    assert.equal(p.leases.read("acp/gemini/sess-1111")?.holder.id, p.holder.id);
  } finally {
    fs.rmSync(p.root, { recursive: true, force: true });
  }
});

test("hand-over: the edge cannot be written — the successor's lease is let go, no session record, the old input stays", () => {
  const p = placeRig();
  try {
    fs.writeFileSync(path.join(p.root, "events"), "a file where the ring folder should be");
    assert.throws(() => acpHandOver(p.o, p.succ), /edge/);
    assert.equal(p.leases.read("acp/gemini/sess-2222"), null);
    assert.deepEqual(readAcpSessions(p.sessionsFile), []);
    assert.equal(p.leases.read("acp/gemini/sess-1111")?.holder.id, p.holder.id);
  } finally {
    fs.rmSync(p.root, { recursive: true, force: true });
  }
});
