import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import * as fs from "node:fs";
import * as path from "node:path";
import { PassThrough } from "node:stream";
import { fileURLToPath } from "node:url";
import type { ChildProcess } from "node:child_process";

import { ClaudeBridge, claudeArgs, type BridgeOutput } from "../src/bridge/claude-bridge.js";
import { AppServer, CodexBridge } from "../src/bridge/codex-bridge.js";
import { drawsRow, hostedTarget, page } from "../src/commands/bridge.js";
import { fromClaudeText } from "../src/timeline/claude.js";
import type { AsEvent } from "../src/timeline/events.js";

const FIX = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../tests/fixtures/timeline");
const STREAM = fs.readFileSync(path.join(FIX, "claude-stream-2.1.316.jsonl"), "utf8").split("\n").filter(Boolean);

/** A child process whose stdin the test reads and whose stdout the test writes. */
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

const tick = () => new Promise((r) => setTimeout(r, 10));

function claude() {
  const f = fakeChild();
  const out: BridgeOutput[] = [];
  let spawned: { cmd: string; args: string[]; env: Record<string, string> } | null = null;
  const b = new ClaudeBridge({
    key: "claude/work/s1",
    bin: "/bin/claude",
    configDir: "/cfg/work",
    cwd: "/work",
    sessionId: "s1",
    mode: "default",
    out: (o) => out.push(o),
    spawn: (cmd, args, opts) => ((spawned = { cmd, args, env: opts.env as Record<string, string> }), f.child),
  });
  b.start();
  return { b, f, out, spawned: () => spawned! };
}
const events = (out: BridgeOutput[]) => out.flatMap((o) => ("event" in o ? [o.event] : []));

test("claude args: the session's mode every time, resume, never a bypass", () => {
  assert.deepEqual(claudeArgs({ sessionId: "s1", mode: "acceptEdits", model: "opus" }).slice(-6), ["--permission-mode", "acceptEdits", "--resume", "s1", "--model", "opus"]);
  assert.ok(claudeArgs({ sessionId: null, mode: "default" }).includes("--permission-prompt-tool"));
  assert.ok(!claudeArgs({ sessionId: null, mode: "plan" }).includes("--resume"));
  assert.throws(() => claudeArgs({ sessionId: null, mode: "bypassPermissions" as never }), /not offered/);
  const fresh = claudeArgs({ sessionId: "s1", fresh: true, mode: "default" });
  assert.deepEqual(fresh.slice(-2), ["--session-id", "s1"], "a reserved id without a conversation starts under that id");
  assert.ok(!fresh.includes("--resume"));
});

test("claude bridge: the account's config dir, a turn with an approval answered as always-allow, events out", async () => {
  const { b, f, out, spawned } = claude();
  assert.equal(spawned().env.CLAUDE_CONFIG_DIR, "/cfg/work");
  assert.deepEqual(out[0], { bridge: "ready", key: "claude/work/s1", mode: "default" });
  b.command({ cmd: "send", text: "write hello.txt" });
  assert.deepEqual(f.written[0], { type: "user", message: { role: "user", content: "write hello.txt" } });
  assert.deepEqual(events(out).map((e) => e.t), ["turn", "message"], "the sent message shows at once");
  assert.equal((events(out)[1] as { text: string }).text, "write hello.txt");
  // The agent asks; nothing is answered until the user does.
  const upTo = STREAM.findIndex((l) => l.includes('"control_request"'));
  for (const l of STREAM.slice(0, upTo + 1)) f.stdout.write(l + "\n");
  await tick();
  const req = events(out).find((e) => e.t === "approval.requested") as { id: string };
  assert.ok(req);
  assert.deepEqual(b.openApprovals, [req.id]);
  assert.equal(f.written.length, 1, "no answer written by itself");
  b.command({ cmd: "approve", id: req.id, always: true });
  const resp = f.written[1] as { response: { request_id: string; response: { behavior: string; updatedPermissions?: unknown } } };
  assert.equal(resp.response.request_id, req.id);
  assert.equal(resp.response.response.behavior, "allow");
  const raw = JSON.parse(STREAM[upTo]);
  assert.deepEqual(resp.response.response.updatedPermissions, raw.request.permission_suggestions, "the rule the terminal would have offered");
  assert.equal((req as { reach?: string }).reach, "session", "setMode for this session: reach session (3.1)");
  for (const l of STREAM.slice(upTo + 1)) f.stdout.write(l + "\n");
  await tick();
  assert.equal(events(out).at(-1)?.t, "turn.end");
  assert.ok(events(out).some((e) => e.t === "approval.resolved"));
});

test("claude bridge: an 'always' on a suggestion whose reach cannot be read is answered once, never with the suggestion (3.2)", async () => {
  const { b, f, out } = claude();
  const ask = (id: string, permission_suggestions: unknown) =>
    f.stdout.write(JSON.stringify({ type: "control_request", request_id: id, request: { subtype: "can_use_tool", tool_name: "Bash", input: { command: "rm -rf build" }, permission_suggestions } }) + "\n");
  ask("u1", [{ type: "brandNewShape", destination: "userSettings", everything: true }]);
  ask("u2", [{ type: "addRules", rules: [{ toolName: "Bash" }], behavior: "allow", destination: "somewhereNew" }]);
  await tick();
  for (const id of ["u1", "u2"]) {
    const req = events(out).find((e): e is Extract<AsEvent, { t: "approval.requested" }> => e.t === "approval.requested" && e.id === id)!;
    assert.equal(req.reach, undefined);
    b.command({ cmd: "approve", id, always: true });
  }
  const answers = f.written.slice(-2) as { response: { response: { behavior: string; updatedPermissions?: unknown } } }[];
  for (const a of answers) {
    assert.equal(a.response.response.behavior, "allow", "allowed once");
    assert.ok(!("updatedPermissions" in a.response.response), "no rule of unknown reach is added");
  }
});

test("a write to an agent that already ended does not take a bridge down", async () => {
  const gone = () => Object.assign(new Error("write EPIPE"), { code: "EPIPE" });
  const { f, out } = claude();
  assert.doesNotThrow(() => f.child.stdin!.emit("error", gone()), "claude");
  const codex = fakeChild();
  new AppServer(codex.child);
  assert.doesNotThrow(() => codex.child.stdin!.emit("error", gone()), "codex");
  f.child.emit("exit", 1);
  assert.deepEqual(out.at(-1), { bridge: "exit", code: 1 }, "the end is still reported");
});

test("claude bridge: names the session once, reports open approvals as they change", async () => {
  const f = fakeChild();
  const out: BridgeOutput[] = [];
  const sessions: string[] = [];
  const reported: string[][] = [];
  const b = new ClaudeBridge({ key: "claude/work/new", bin: "x", configDir: "/c", cwd: "/w", sessionId: null, mode: "default", out: (o) => out.push(o), spawn: () => f.child, onSession: (id) => sessions.push(id), onApprovals: (a) => reported.push(a.map((x) => `${x.id}:${x.tool}:${x.summary}`)) });
  b.start();
  const init = { type: "system", subtype: "init", session_id: "abc-123", model: "claude-haiku-5-5", permissionMode: "default", slash_commands: ["compact", 7, "review"] };
  f.stdout.write(JSON.stringify(init) + "\n" + JSON.stringify(init) + "\n");
  await tick();
  assert.deepEqual(out.filter((o) => "bridge" in o && o.bridge === "session"), [{ bridge: "session", key: "claude/work/abc-123", model: "claude-haiku-5-5", mode: "default", commands: ["compact", "review"] }], "once, with the real id");
  assert.deepEqual(sessions, ["abc-123"]);
  f.stdout.write(JSON.stringify({ type: "control_request", request_id: "r1", request: { subtype: "can_use_tool", tool_name: "Bash", input: { command: "ls" } } }) + "\n");
  await tick();
  b.command({ cmd: "deny", id: "r1" });
  f.stdout.write(JSON.stringify({ type: "control_request", request_id: "r2", request: { subtype: "can_use_tool", tool_name: "Bash", input: { command: "pwd" } } }) + "\n");
  await tick();
  b.command({ cmd: "interrupt" });
  assert.deepEqual(reported, [["r1:Bash:ls"], [], ["r2:Bash:pwd"], []], "an interrupt drops the open request too");
});

test("claude bridge: a message typed during a turn waits for the turn to end; interrupt clears the queue", async () => {
  const { b, f, out } = claude();
  b.command({ cmd: "send", text: "first" });
  b.command({ cmd: "send", text: "second" });
  assert.equal(f.written.length, 1, "the second waits");
  assert.deepEqual(out.at(-1), { bridge: "queued", count: 1 });
  f.stdout.write(JSON.stringify({ type: "result", subtype: "success", is_error: false }) + "\n");
  await tick();
  assert.equal((f.written[1] as { message: { content: string } }).message.content, "second");
  b.command({ cmd: "send", text: "third" });
  assert.equal(b.queued, 1);
  b.command({ cmd: "interrupt" });
  assert.equal(b.queued, 0);
  assert.deepEqual((f.written.at(-1) as { request: unknown }).request, { subtype: "interrupt" });
});

test("claude bridge: a question arrives as a form and is answered with the chosen options", async () => {
  const { b, f, out } = claude();
  f.stdout.write(JSON.stringify({ type: "control_request", request_id: "q1", request: { subtype: "can_use_tool", tool_name: "AskUserQuestion", input: { questions: [{ question: "Colour?", options: [{ label: "Red" }, { label: "Blue" }] }] } } }) + "\n");
  await tick();
  assert.deepEqual(events(out).at(-1), { t: "question.requested", id: "q1", questions: [{ question: "Colour?", options: ["Red", "Blue"] }] });
  b.command({ cmd: "answer", id: "q1", answers: { "Colour?": "Blue" } });
  const resp = f.written.at(-1) as { response: { response: { behavior: string; updatedInput: { answers: unknown } } } };
  assert.equal(resp.response.response.behavior, "allow");
  assert.deepEqual(resp.response.response.updatedInput.answers, { "Colour?": "Blue" });
  b.command({ cmd: "answer", id: "q1", answers: {} });
  assert.deepEqual(out.at(-1), { bridge: "error", message: "no open question q1" });
});

test("claude bridge: deny, unknown approvals, modes and images", async () => {
  const { b, f, out } = claude();
  f.stdout.write(JSON.stringify({ type: "control_request", request_id: "r1", request: { subtype: "can_use_tool", tool_name: "Bash", input: { command: "rm -rf x" } } }) + "\n");
  await tick();
  b.command({ cmd: "deny", id: "r1" });
  assert.deepEqual((f.written.at(-1) as { response: { response: unknown } }).response.response, { behavior: "deny", message: "Denied in Agent Nexus" });
  b.command({ cmd: "approve", id: "r1" });
  assert.deepEqual(out.at(-1), { bridge: "error", message: "no open approval r1" });
  b.command({ cmd: "set-mode", mode: "bypassPermissions" as never });
  assert.match((out.at(-1) as { message: string }).message, /not offered/);
  b.command({ cmd: "set-mode", mode: "plan" });
  assert.deepEqual((f.written.at(-1) as { request: unknown }).request, { subtype: "set_permission_mode", mode: "plan" });
  b.command({ cmd: "review", target: "uncommitted" });
  assert.match((out.at(-1) as { message: string }).message, /no review command/);
  b.command({ cmd: "set-model", model: "sonnet" });
  assert.deepEqual((f.written.at(-1) as { request: unknown }).request, { subtype: "set_model", model: "sonnet" });
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).toString("base64");
  assert.deepEqual(ClaudeBridge.content("look", [{ image: { mediaType: "image/png", data: png } }]), [
    { type: "text", text: "look" },
    { type: "image", source: { type: "base64", media_type: "image/png", data: png } },
  ]);
  b.command({ cmd: "send", text: "x", attachments: [{ image: { mediaType: "image/png", data: Buffer.from("nope").toString("base64") } }] });
  assert.match((out.at(-1) as { message: string }).message, /not an image/, "a refused attachment is an error, not a crash");
  f.stdout.write("{broken\n");
  await tick();
  assert.deepEqual(events(out).at(-1), { t: "unknown", kind: "unparsable" });
  b.command({ cmd: "close" });
  await tick();
  assert.deepEqual(out.at(-1), { bridge: "exit", code: 0 });
});

/** A scripted codex app-server: answers requests, sends notifications. */
function codex(thread: unknown) {
  const f = fakeChild();
  const server = new AppServer(f.child);
  const reply = (id: unknown, result: unknown) => f.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, result }) + "\n");
  const note = (method: string, params: unknown) => f.stdout.write(JSON.stringify({ jsonrpc: "2.0", method, params }) + "\n");
  const ask = (id: number, method: string, params: unknown) => f.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
  const answered = () => f.written.filter((w) => w.result !== undefined);
  // Kept referenced (not unref'd): on Node ≤ 22 an unref'd poll lets the event loop
  // drain while a test still awaits the server's reply. `stop()` ends it.
  const poll = setInterval(() => {
    for (const w of f.written.splice(0)) {
      if (w.result !== undefined) (f as unknown as { answers: unknown[] }).answers.push(w);
      else if (w.method === "initialize") reply(w.id, {});
      else if (w.method === "thread/read") reply(w.id, thread);
      else if (w.method === "thread/resume") reply(w.id, { thread: { id: "thr_1" } });
      else if (w.method === "turn/start") reply(w.id, { turn: { id: "turn_9" } });
      else if (w.method === "turn/interrupt") reply(w.id, {});
      else if (w.method && w.id !== undefined) (f as unknown as { calls: unknown[] }).calls.push(w);
    }
  }, 2);
  Object.assign(f, { answers: [], calls: [] });
  return { f, server, note, ask, answered, stop: () => clearInterval(poll), answers: () => (f as unknown as { answers: { id: unknown; result: unknown }[] }).answers, calls: () => (f as unknown as { calls: { method: string }[] }).calls };
}

test("codex bridge: history from thread/read, a turn with an approval, the queue", async (t) => {
  const thread = JSON.parse(fs.readFileSync(path.join(FIX, "codex-thread-0.166.0.json"), "utf8"));
  const c = codex(thread);
  t.after(c.stop);
  const out: BridgeOutput[] = [];
  const b = new CodexBridge({ key: "codex/w/thr_1", threadId: "thr_1", cwd: "/work", server: c.server, out: (o) => out.push(o) });
  await b.start();
  assert.deepEqual(out.at(-1), { bridge: "ready", key: "codex/w/thr_1", mode: "default" });
  assert.equal(events(out).filter((e) => e.t === "turn").length, 2, "history first");
  b.command({ cmd: "send", text: "go" });
  await tick();
  b.command({ cmd: "send", text: "later" });
  assert.deepEqual(out.at(-1), { bridge: "queued", count: 1 });
  c.ask(77, "item/commandExecution/requestApproval", { itemId: "it1", command: "npm test", threadId: "thr_1", turnId: "turn_9" });
  await tick();
  assert.deepEqual(b.openApprovals, ["it1"]);
  assert.equal((events(out).at(-1) as { rule?: string }).rule, "allow “npm test” for this session", "Always allow names what acceptForSession covers");
  assert.equal((events(out).at(-1) as { reach?: string }).reach, "session", "acceptForSession reaches the session (3.1)");
  b.command({ cmd: "approve", id: "it1", always: true });
  await tick();
  assert.deepEqual(c.answers()[0], { jsonrpc: "2.0", id: 77, result: { decision: "acceptForSession" } });
  c.note("item/agentMessage/delta", { itemId: "m1", delta: "Ru" });
  c.note("item/completed", { item: { type: "agentMessage", id: "m1", text: "Ran." } });
  c.note("turn/completed", { turn: { id: "turn_9", status: "completed" } });
  await tick();
  const tail = events(out).slice(-6).map((e) => e.t);
  assert.deepEqual(tail, ["approval.resolved", "message.delta", "message", "turn.end", "turn", "message"], "then the queued message goes out");
  assert.equal((events(out).at(-1) as { text: string }).text, "later");
  await tick();
  assert.ok(c.calls().length === 0, "no unexpected calls");
  assert.deepEqual(out.at(-1), { bridge: "queued", count: 0 }, "the queued message went out after the turn");
  b.command({ cmd: "review", target: "uncommitted" });
  b.command({ cmd: "review", target: { baseBranch: "main" } });
  await tick();
  assert.deepEqual(c.calls().map((x) => [x.method, (x as unknown as { params: { target: unknown } }).params.target]), [["review/start", { type: "uncommittedChanges" }], ["review/start", { type: "baseBranch", branch: "main" }]]);
  c.calls().length = 0;
  c.ask(78, "item/tool/requestUserInput", {});
  await tick();
  assert.deepEqual(events(out).at(-1), { t: "unknown", kind: "codex-request:item/tool/requestUserInput" });
  b.command({ cmd: "deny", id: "nope" });
  assert.deepEqual(out.at(-1), { bridge: "error", message: "no open approval nope" });
});

test("timeline paging: newest last, before an index, counted in drawn rows", () => {
  const ev = Array.from({ length: 450 }, (_, i) => ({ t: "message" as const, id: String(i), role: "assistant" as const, text: String(i), images: 0 }));
  const last = page(ev);
  assert.deepEqual([last.from, last.events.length, last.total, (last.events[0] as { id: string }).id], [250, 200, 450, "250"]);
  const prev = page(ev, 200, last.from);
  assert.deepEqual([prev.from, prev.events.length], [50, 200]);
  assert.deepEqual(page(ev, 200, 30).events.length, 30);
  assert.deepEqual(page([], 10).events, []);
  assert.deepEqual(page(ev, 10, undefined, 440).events.length, 10, "--from: everything from that index on");
});

test("timeline paging: bookkeeping never spends the budget, and the page says what came before", () => {
  const ev = [
    { t: "turn" as const, id: "u1", at: null },
    { t: "message" as const, id: "u1", role: "user" as const, text: "first", images: 0 },
    ...Array.from({ length: 300 }, () => ({ t: "unknown" as const, kind: "attachment" })),
    { t: "thinking" as const, id: "th" },
    { t: "tool.started" as const, id: "a1", name: "Agent", summary: "", input: {}, parentToolId: null },
    { t: "subagent.started" as const, id: "a1", type: "x", description: "d" },
    { t: "tool.finished" as const, id: "a1", ok: true, summary: "" },
    { t: "turn" as const, id: "u2", at: null },
    { t: "message" as const, id: "u2", role: "user" as const, text: "second", images: 0 },
    { t: "message" as const, id: "m2", role: "assistant" as const, text: "ok", images: 0 },
  ];
  const p = page(ev, 2);
  assert.deepEqual(p.events.map((e) => e.t), ["message", "message"], "two rows: the newest prompt and its answer");
  assert.equal(p.total, 8, "indices count only what the chat draws or folds");
  assert.equal(p.earlierPrompts, 1);
  assert.deepEqual(p.hidden, { attachment: 300, thinking: 1 });
  const before = page(ev, 2, p.from);
  assert.deepEqual(before.events.map((e) => e.t), ["message", "tool.started", "subagent.started", "tool.finished", "turn"], "the Agent tool is one row (its subagent), as the chat draws it");
  assert.equal(before.earlierPrompts, 0);
});

test("timeline paging: a long real-shaped conversation is reachable page by page", () => {
  // The fixture transcript 60 times over, ids made unique: 120 prompts, hundreds of tool calls, thousands of bookkeeping lines.
  const lines = fs.readFileSync(path.join(FIX, "claude-2.1.316.jsonl"), "utf8").split("\n").filter(Boolean);
  const text = Array.from({ length: 60 }, (_, n) => lines.map((l) => l.replace(/"(uuid|parentUuid|id|tool_use_id|promptId)": ?"([^"]+)"/g, `"$1": "$2-${n}"`)).join("\n")).join("\n");
  const all = fromClaudeText(text).events;
  const prompts = all.filter((e) => e.t === "message" && e.role === "user").length;
  assert.equal(prompts, 120);
  assert.ok(all.filter((e) => e.t === "tool.started").length >= 300 && all.filter((e) => e.t === "unknown").length > 2000);
  const newest = page(all);
  assert.equal(newest.events.filter(drawsRow).length, 200, "a full page is 200 drawn rows");
  assert.ok(!newest.events.some((e) => e.t === "unknown" || e.t === "thinking"));
  const seen: string[] = [];
  let p = newest;
  for (;;) {
    seen.unshift(...p.events.filter((e) => e.t === "message" && e.role === "user").map((e) => (e as { id: string }).id));
    if (p.from === 0) break;
    assert.equal(p.earlierPrompts, all.filter((e) => e.t === "message" && e.role === "user").length - seen.length);
    p = page(all, 200, p.from);
  }
  assert.equal(new Set(seen).size, 120, "every prompt is on some page, none twice");
  assert.deepEqual(page(all, 200, undefined, newest.from).events, newest.events);
});

test("hostedTarget: a hosted Claude session from the host registry, nothing else", () => {
  const hosted = [
    { key: "claude/work/s1", provider: "claude", account: "work", sessionId: "s1", cwd: "/w" },
    { key: "codex/me/t1", provider: "codex", account: "me", sessionId: "t1", cwd: "/c" },
  ];
  assert.deepEqual(hostedTarget("claude/work/s1", hosted), { key: "claude/work/s1", provider: "claude", account: "work", sessionId: "s1", cwd: "/w", transcript: null });
  assert.equal(hostedTarget("codex/me/t1", hosted), null);
  assert.equal(hostedTarget("claude/work/s2", hosted), null);
});

test("claude bridge: a live question is asked once, by the request the answer must name", async () => {
  const { f, out } = claude();
  const input = { questions: [{ question: "Colour?", options: [{ label: "Red" }] }] };
  f.stdout.write(JSON.stringify({ type: "assistant", message: { id: "m1", content: [{ type: "tool_use", id: "toolu_Q", name: "AskUserQuestion", input }] } }) + "\n");
  f.stdout.write(JSON.stringify({ type: "control_request", request_id: "req-1", request: { subtype: "can_use_tool", tool_name: "AskUserQuestion", input, tool_use_id: "toolu_Q" } }) + "\n");
  await tick();
  assert.deepEqual(events(out).filter((e) => e.t === "question.requested").map((e) => (e as { id: string }).id), ["req-1"]);
});

test("claude bridge: an answered or skipped question is resolved in the timeline", async () => {
  const { b, f, out } = claude();
  const ask = (id: string) => f.stdout.write(JSON.stringify({ type: "control_request", request_id: id, request: { subtype: "can_use_tool", tool_name: "AskUserQuestion", input: { questions: [{ question: "Colour?", options: [{ label: "Red" }] }] } } }) + "\n");
  ask("q1");
  ask("q2");
  await tick();
  b.command({ cmd: "answer", id: "q1", answers: { "Colour?": "Red" } });
  assert.deepEqual(events(out).at(-1), { t: "question.resolved", id: "q1", answers: { "Colour?": "Red" } });
  b.command({ cmd: "deny", id: "q2", message: "skipped" });
  assert.deepEqual((f.written.at(-1) as { response: { response: unknown } }).response.response, { behavior: "deny", message: "skipped" });
  assert.deepEqual(events(out).at(-1), { t: "question.resolved", id: "q2", answers: null }, "a skipped question is not an approval");
});

test("claude bridge: asks for prompt suggestions only when told, and passes each one on as a bridge signal", async () => {
  assert.ok(claudeArgs({ sessionId: null, mode: "default", suggestions: true }).includes("--prompt-suggestions"));
  assert.ok(!claudeArgs({ sessionId: null, mode: "default" }).includes("--prompt-suggestions"));
  const { f, out } = claude();
  f.stdout.write(JSON.stringify({ type: "prompt_suggestion", suggestion: "run the tests", uuid: "u1", session_id: "s1" }) + "\n");
  f.stdout.write(JSON.stringify({ type: "prompt_suggestion", suggestion: 7 }) + "\n");
  await tick();
  assert.deepEqual(out.filter((o) => "bridge" in o && o.bridge === "suggestion"), [{ bridge: "suggestion", text: "run the tests" }]);
  assert.ok(!events(out).some((e) => e.t === "unknown"), "a suggestion is no timeline event");
});

test("claude bridge: a hosted session's own browser tool file comes along to the chat; none without one", () => {
  assert.ok(claudeArgs({ sessionId: "s1", mode: "default", mcpConfig: "/root/host/browser/s1/mcp.json" }).includes("--mcp-config=/root/host/browser/s1/mcp.json"), "the `=` form, like the hosted start");
  assert.ok(!claudeArgs({ sessionId: "s1", mode: "default" }).some((a) => a.startsWith("--mcp-config")), "no file: no flag");
  const f = fakeChild();
  let args: string[] = [];
  const b = new ClaudeBridge({ key: "claude/work/s1", bin: "/bin/claude", configDir: "/cfg/work", cwd: "/work", sessionId: "s1", mode: "default", mcpConfig: "/root/host/browser/s1/mcp.json", out: () => {}, approvals: null, spawn: (_c, a) => ((args = a), f.child) });
  b.start();
  assert.ok(args.includes("--mcp-config=/root/host/browser/s1/mcp.json"), args.join(" "));
});
