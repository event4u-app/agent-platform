// CI replay of the session contract (road-to-one-session-behind-every-door 5.2):
// recorded agent streams run through the bridges' own mapping, in process, and
// every line the bridge would write is checked against docs/contracts/session.md.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import * as fs from "node:fs";
import * as path from "node:path";
import { PassThrough } from "node:stream";
import { fileURLToPath } from "node:url";

import { AcpBridge } from "../src/bridge/acp-bridge.js";
import { ClaudeBridge, type BridgeOutput } from "../src/bridge/claude-bridge.js";
import { AppServer, CodexBridge } from "../src/bridge/codex-bridge.js";
import { checkEvent, checkLine, SESSION_CONTRACT_VERSION, type SessionEvent, type SessionLine } from "../src/contract/session-line.js";
import type { AsEvent } from "../src/timeline/events.js";
import { fromClaudeText } from "../src/timeline/claude.js";
import { fromCodexThread } from "../src/timeline/codex.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FIX = path.resolve(HERE, "../../tests/fixtures");
const STREAM = fs.readFileSync(path.join(FIX, "timeline/claude-stream-2.1.316.jsonl"), "utf8").split("\n").filter(Boolean);

// Compile-time half: every line the bridge can write is a contract line, and every
// event kind is a contract event. A new kind or a changed field fails `tsc` here.
const lineOf = (o: BridgeOutput): SessionLine => o;
const eventOf = (e: AsEvent): SessionEvent => e;
void lineOf;
void eventOf;

/** What the bridge command writes for one output: one JSON line (cmdBridge's `out`). */
const wire = (o: BridgeOutput) => JSON.stringify(o);

/** Every line that breaks the contract, by its index. */
function replay(lines: readonly string[]): { line: number; text: string; errors: string[] }[] {
  return lines.flatMap((text, line) => {
    const errors = checkLine(text);
    return errors.length ? [{ line, text, errors }] : [];
  });
}

const kinds = (lines: readonly string[]) =>
  new Set(
    lines.map((l) => {
      const o = JSON.parse(l) as { bridge?: string; event?: { t: string } };
      return o.bridge ? `bridge:${o.bridge}` : `event:${o.event!.t}`;
    }),
  );

const tick = (ms = 15) => new Promise((r) => setTimeout(r, ms));

function fakeChild() {
  const child = new EventEmitter() as ChildProcess & EventEmitter;
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  Object.assign(child, { stdin, stdout, stderr: new PassThrough() });
  const written: Record<string, unknown>[] = [];
  let buf = "";
  stdin.on("data", (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf("\n")) >= 0) {
      written.push(JSON.parse(buf.slice(0, i)));
      buf = buf.slice(i + 1);
    }
  });
  stdin.on("finish", () => child.emit("exit", 0));
  return { child, stdout, written };
}

/** The Claude stream of 2.1.316 (a turn with an approval), a question, a suggestion, a broken line, the end. */
async function claudeLines(): Promise<string[]> {
  const f = fakeChild();
  const out: string[] = [];
  const b = new ClaudeBridge({ key: "claude/work/s1", bin: "/bin/claude", configDir: "/cfg", cwd: "/work", sessionId: "s1", mode: "default", out: (o) => out.push(wire(o)), spawn: () => f.child });
  b.start();
  b.command({ cmd: "send", text: "write hello.txt", input: { mode: "voice", seen: true } });
  b.command({ cmd: "send", text: "and then this" });
  const upTo = STREAM.findIndex((l) => l.includes('"control_request"'));
  for (const l of STREAM.slice(0, upTo + 1)) f.stdout.write(l + "\n");
  await tick();
  const req = out.map((l) => JSON.parse(l) as { event?: { t: string; id: string } }).find((o) => o.event?.t === "approval.requested")!.event!;
  b.command({ cmd: "approve", id: req.id, always: true });
  for (const l of STREAM.slice(upTo + 1)) f.stdout.write(l + "\n");
  f.stdout.write(JSON.stringify({ type: "prompt_suggestion", suggestion: "run the tests" }) + "\n");
  f.stdout.write(JSON.stringify({ type: "control_request", request_id: "q1", request: { subtype: "can_use_tool", tool_name: "AskUserQuestion", input: { questions: [{ question: "Colour?", options: [{ label: "Red" }, { label: "Blue" }], multiSelect: false }] } } }) + "\n");
  await tick();
  b.command({ cmd: "answer", id: "q1", answers: { "Colour?": "Blue" } });
  b.command({ cmd: "answer", id: "q1", answers: {} });
  f.stdout.write(JSON.stringify({ type: "control_request", request_id: "r9", request: { subtype: "can_use_tool", tool_name: "Bash", input: { command: "rm -rf build" } } }) + "\n");
  await tick();
  b.command({ cmd: "deny", id: "r9" });
  f.stdout.write("{broken\n");
  await tick();
  b.command({ cmd: "close" });
  await tick();
  return out;
}

/** The Codex thread of 0.166.0 as history (or a new thread), then a live turn with an approval and a queued message. */
async function codexLines(threadId: string | null = "thr_1"): Promise<string[]> {
  const thread = JSON.parse(fs.readFileSync(path.join(FIX, "timeline/codex-thread-0.166.0.json"), "utf8"));
  const f = fakeChild();
  const server = new AppServer(f.child);
  const reply = (id: unknown, result: unknown) => f.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, result }) + "\n");
  const note = (method: string, params: unknown) => f.stdout.write(JSON.stringify({ jsonrpc: "2.0", method, params }) + "\n");
  const ask = (id: number, method: string, params: unknown) => f.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
  const poll = setInterval(() => {
    for (const w of f.written.splice(0)) {
      if (w.result !== undefined) continue;
      if (w.method === "initialize") reply(w.id, {});
      else if (w.method === "thread/read") reply(w.id, thread);
      else if (w.method === "thread/resume") reply(w.id, { thread: { id: "thr_1" }, model: "gpt-5.5" });
      else if (w.method === "thread/start") reply(w.id, { thread: { id: "thr_2" }, model: "gpt-5.5" });
      else if (w.method === "turn/start") reply(w.id, { turn: { id: "turn_9" } });
      else if (w.method === "turn/interrupt") reply(w.id, {});
    }
  }, 2);
  try {
    const out: string[] = [];
    const b = new CodexBridge({ key: threadId ? `codex/w/${threadId}` : "codex/w/new", threadId, cwd: "/work", server, out: (o) => out.push(wire(o)) });
    await b.start();
    b.command({ cmd: "send", text: "go", input: { mode: "remote", seen: false } });
    await tick();
    b.command({ cmd: "send", text: "later" });
    ask(77, "item/commandExecution/requestApproval", { itemId: "it1", command: "npm test", threadId: "thr_1", turnId: "turn_9" });
    await tick();
    b.command({ cmd: "approve", id: "it1" });
    await tick();
    note("item/agentMessage/delta", { itemId: "m1", delta: "Ru" });
    note("item/completed", { item: { type: "agentMessage", id: "m1", text: "Ran." } });
    note("turn/completed", { turn: { id: "turn_9", status: "completed" } });
    await tick();
    ask(78, "item/tool/requestUserInput", {});
    await tick();
    b.command({ cmd: "deny", id: "nope" });
    b.command({ cmd: "set-model", model: "gpt-5.5" });
    await tick();
    return out;
  } finally {
    clearInterval(poll);
  }
}

/** The scripted ACP agent of the e2e test, as a real process: a new session, one turn with one permission. */
async function acpLines(): Promise<string[]> {
  const agent = spawn(process.execPath, [path.join(FIX, "acp/fake-agent.mjs")], { stdio: ["pipe", "pipe", "pipe"] });
  const server = new AppServer(agent);
  const out: string[] = [];
  const exited = new Promise<void>((res) => agent.on("exit", () => res()));
  const b = new AcpBridge({ key: "acp/fake/", sessionId: null, cwd: HERE, server, out: (o) => out.push(wire(o)) });
  await b.start();
  b.command({ cmd: "send", text: "touch x" });
  for (let i = 0; i < 100 && !b.openApprovals.length; i++) await tick(10);
  b.command({ cmd: "approve", id: b.openApprovals[0]! });
  for (let i = 0; i < 100 && !out.some((l) => l.includes('"turn.end"')); i++) await tick(10);
  b.command({ cmd: "set-mode", mode: "plan" });
  agent.kill();
  await exited;
  return out;
}

test("the contract's version is 1", () => {
  assert.equal(SESSION_CONTRACT_VERSION, 1);
});

test("a well-formed line of every kind passes", () => {
  const good: unknown[] = [
    { bridge: "ready", key: "claude/work/s1", mode: "default" },
    { v: 1, bridge: "queued", count: 0 },
    { bridge: "session", key: "codex/w/thr_1", model: null, mode: null, commands: [] },
    { bridge: "exit", code: null },
    { bridge: "error", message: "no open approval r1" },
    { bridge: "suggestion", text: "run the tests" },
    { event: { t: "turn", id: "t1", at: null } },
    { event: { t: "turn", id: "t1", at: "2026-12-06T10:00:00.000Z", input: { mode: "mcp", seen: false } } },
    { event: { t: "message", id: "m", role: "assistant", text: "hi", images: 0 } },
    { event: { t: "message.delta", id: "m", text: "h" } },
    { event: { t: "thinking", id: "x" } },
    { event: { t: "tool.started", id: "u", name: "Bash", summary: "ls", input: { command: "ls" }, parentToolId: null } },
    { event: { t: "tool.finished", id: "u", ok: true, summary: "" } },
    { event: { t: "diff", toolId: "u", path: "/a", added: 1, removed: 1, hunks: [{ oldStart: 1, newStart: 1, lines: ["-a", "+b"] }] } },
    { event: { t: "plan", id: "p", text: "1. do" } },
    { event: { t: "approval.requested", id: "r", tool: "Bash", summary: "ls", input: {}, rule: "allow ls", card: { tool: "Bash" } } },
    { event: { t: "approval.requested", id: "r", tool: "Bash", summary: "ls", input: {}, rule: "allow ls in this project", reach: "project" } },
    { event: { t: "approval.card", id: "r", card: { tool: "Bash" } } },
    { event: { t: "approval.resolved", id: "r", decision: "deny" } },
    { event: { t: "question.requested", id: "q", toolId: "u", questions: [{ question: "?", options: ["a"], multiSelect: true }] } },
    { event: { t: "question.resolved", id: "q", answers: null } },
    { event: { t: "subagent.started", id: "s", type: "Explore", description: "look" } },
    { event: { t: "subagent.finished", id: "s", ok: true, agentId: "a1" } },
    { event: { t: "limits", status: "allowed", resetsAt: null } },
    { event: { t: "turn.end", ok: true, durationMs: 10, costUsd: null } },
    { event: { t: "usage", id: "m", input: 1, output: 2, cacheRead: 0, cacheWrite: 0 } },
    { event: { t: "error", message: "boom" } },
    { event: { t: "notice", id: "n", kind: "compacted", text: "compacted" } },
    { event: { t: "unknown", kind: "codex-item:x" } },
  ];
  for (const g of good) assert.deepEqual(checkLine(JSON.stringify(g)), [], JSON.stringify(g));
});

test("a planted malformed line is refused, with the reason", () => {
  const bad: [string, RegExp][] = [
    ["{broken", /not JSON/],
    ["[1,2]", /not an object/],
    [JSON.stringify({ bridge: "ready", key: "k" }), /mode/],
    [JSON.stringify({ bridge: "queued", count: -1 }), /count/],
    [JSON.stringify({ bridge: "queued", count: 1.5 }), /count/],
    [JSON.stringify({ bridge: "launched" }), /unknown bridge kind "launched"/],
    [JSON.stringify({ bridge: "exit", code: 0, extra: 1 }), /extra/],
    [JSON.stringify({ v: 2, bridge: "exit", code: 0 }), /version 2/],
    [JSON.stringify({ bridge: "exit", code: 0, event: { t: "thinking", id: "x" } }), /both/],
    [JSON.stringify({ event: { t: "teleport", id: "x" } }), /unknown event "teleport"/],
    [JSON.stringify({ event: { t: "message", id: "m", role: "system", text: "x", images: 0 } }), /role/],
    [JSON.stringify({ event: { t: "turn", id: "t", at: null, input: { mode: "telepathy", seen: true } } }), /input\.mode/],
    [JSON.stringify({ event: { t: "turn", id: "t", at: null, input: { mode: "typed", seen: true } } }), /typed/],
    [JSON.stringify({ event: { t: "turn.end", ok: "yes", durationMs: null, costUsd: null } }), /ok/],
    [JSON.stringify({ event: { t: "diff", toolId: "u", path: "/a", added: 0, removed: 0, hunks: [{ oldStart: 1, newStart: 1, lines: ["x"] }] } }), /hunks/],
    [JSON.stringify({ event: { t: "question.resolved", id: "q", answers: { a: 1 } } }), /answers/],
    [JSON.stringify({ event: { t: "approval.resolved", id: "r", decision: "always" } }), /decision/],
    [JSON.stringify({ event: { t: "approval.requested", id: "r", tool: "Bash", summary: "ls", input: {}, reach: "everywhere" } }), /reach/],
    [JSON.stringify({ event: { t: "tool.started", id: "u", name: "Bash", summary: "", input: {} } }), /parentToolId/],
  ];
  for (const [line, why] of bad) {
    const errors = checkLine(line);
    assert.ok(errors.length > 0, `accepted: ${line}`);
    assert.match(errors.join("; "), why, line);
  }
});

test("replay: every line the Claude bridge writes for the recorded 2.1.316 stream is a contract line", async () => {
  const lines = await claudeLines();
  assert.deepEqual(replay(lines), []);
  const seen = kinds(lines);
  for (const k of ["bridge:ready", "bridge:session", "bridge:queued", "bridge:suggestion", "bridge:error", "bridge:exit", "event:turn", "event:message", "event:tool.started", "event:approval.requested", "event:approval.resolved", "event:question.requested", "event:question.resolved", "event:turn.end", "event:unknown"]) {
    assert.ok(seen.has(k), `the replay reached ${k}`);
  }
});

test("replay: the Codex bridge over the recorded 0.166.0 thread and a live turn, and on a new thread", async () => {
  const lines = [...(await codexLines()), ...(await codexLines(null))];
  assert.deepEqual(replay(lines), []);
  const seen = kinds(lines);
  for (const k of ["bridge:ready", "bridge:session", "bridge:queued", "bridge:error", "event:turn", "event:message", "event:message.delta", "event:approval.requested", "event:approval.resolved", "event:turn.end", "event:unknown"]) {
    assert.ok(seen.has(k), `the replay reached ${k}`);
  }
});

test("replay: the ACP bridge against the scripted agent process", async () => {
  const lines = await acpLines();
  assert.deepEqual(replay(lines), []);
  const seen = kinds(lines);
  for (const k of ["bridge:ready", "bridge:session", "bridge:error", "bridge:exit", "event:turn", "event:tool.started", "event:approval.requested", "event:approval.resolved", "event:tool.finished", "event:turn.end"]) {
    assert.ok(seen.has(k), `the replay reached ${k}`);
  }
});

test("replay: history pages (`timeline --json`) carry contract events only", () => {
  for (const name of ["claude-2.1.316.jsonl", "claude-injected-2.1.316.jsonl", "claude-stream-2.1.316.jsonl"]) {
    const { events } = fromClaudeText(fs.readFileSync(path.join(FIX, "timeline", name), "utf8"));
    assert.ok(events.length > 0, name);
    for (const e of events) assert.deepEqual(checkEvent(JSON.parse(JSON.stringify(e))), [], `${name}: ${JSON.stringify(e).slice(0, 200)}`);
  }
  const thread = JSON.parse(fs.readFileSync(path.join(FIX, "timeline/codex-thread-0.166.0.json"), "utf8"));
  for (const e of fromCodexThread(thread)) assert.deepEqual(checkEvent(JSON.parse(JSON.stringify(e))), [], JSON.stringify(e).slice(0, 200));
});

test("replay turns red on one planted malformed line, and names it", async () => {
  const lines = await claudeLines();
  const at = Math.floor(lines.length / 2);
  const planted = [...lines.slice(0, at), JSON.stringify({ event: { t: "turn.end", ok: true, durationMs: "fast", costUsd: null } }), ...lines.slice(at)];
  const bad = replay(planted);
  assert.equal(bad.length, 1);
  assert.equal(bad[0]!.line, at);
  assert.match(bad[0]!.errors.join("; "), /durationMs/);
});
