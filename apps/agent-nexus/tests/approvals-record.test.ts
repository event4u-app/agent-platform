// The interposer at the three approval points (harness roadmap 4.1): each
// approval request of Claude, Codex and an ACP agent is classified and
// recorded; the person still decides exactly as before; the record passes the
// store guard; and the interposer adds no noticeable latency.
import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import * as fs from "node:fs";
import * as path from "node:path";
import { PassThrough } from "node:stream";
import { fileURLToPath, pathToFileURL } from "node:url";
import { spawn, type ChildProcess } from "node:child_process";

import { appendApproval, ApprovalInterposer, approvalsFile, readApprovals, type ApprovalRecord, type RequestedRecord, type ResolvedRecord, type StatusReader } from "../src/approvals-record.js";
import { AcpBridge } from "../src/bridge/acp-bridge.js";
import { ClaudeBridge, type BridgeOutput, type OpenApproval } from "../src/bridge/claude-bridge.js";
import { CodexBridge, type AppServer } from "../src/bridge/codex-bridge.js";
import { ROOT } from "../src/profiles.js";
import { quarantineDir, setGuardForTests } from "../src/store-guard.js";
import { guardWrite } from "../src/vendor/secret-guard/index.js";
import type { AsEvent } from "../src/timeline/events.js";

const FIX = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../tests/fixtures/timeline");
const STREAM = fs.readFileSync(path.join(FIX, "claude-stream-2.1.316.jsonl"), "utf8").split("\n").filter(Boolean);
const CORPUS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../../tests/fixtures/secrets");
const GOOGLE = /AIza\w+/.exec(fs.readFileSync(path.join(CORPUS, "found", "google-api-key.txt"), "utf8").split("{{cut}}").join(""))![0];

type Json = Record<string, unknown>;
const tick = (ms = 10) => new Promise((r) => setTimeout(r, ms));
const events = (out: BridgeOutput[]) => out.flatMap((o) => ("event" in o ? [o.event] : []));
const noStatus: StatusReader = (_cwd, done) => done(null);

function fakeChild() {
  const child = new EventEmitter() as ChildProcess & EventEmitter;
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  Object.assign(child, { stdin, stdout, stderr: new PassThrough() });
  const written: Json[] = [];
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

function claude(approvals?: ApprovalInterposer | null, cwd = "/work") {
  const f = fakeChild();
  const out: BridgeOutput[] = [];
  const open: OpenApproval[][] = [];
  const b = new ClaudeBridge({ key: "claude/work/s1", bin: "x", configDir: "/c", cwd, sessionId: "s1", mode: "default", out: (o) => out.push(o), spawn: () => f.child, onApprovals: (a) => open.push(a), ...(approvals !== undefined ? { approvals } : {}) });
  b.start();
  return { b, f, out, open };
}

/** A JSON-RPC peer the Codex and ACP bridges talk to, scripted by the test. */
function stubServer(calls: Record<string, (p: Json) => Json | Promise<Json>> = {}) {
  const answers: { id: number | string; result: Json }[] = [];
  const server = {
    onNotification: (_m: string, _p: Json) => {},
    onRequest: (_id: number | string, _m: string, _p: Json) => {},
    onExit: (_c: number | null) => {},
    initialize: async () => {},
    call: async (method: string, params: Json = {}) => (calls[method] ? calls[method](params) : {}),
    respond: (id: number | string, result: Json) => answers.push({ id, result }),
    send: () => {},
    close: () => {},
    pid: 1,
  };
  return { server: server as unknown as AppServer, raw: server, answers };
}

const requested = (r: ApprovalRecord[]) => r.filter((x): x is RequestedRecord => x.kind === "requested");
const resolved = (r: ApprovalRecord[]) => r.filter((x): x is ResolvedRecord => x.kind === "resolved");

test("Claude: the fixture's request is classified and recorded; the card rides on the request; the answer is recorded", async () => {
  const recs: ApprovalRecord[] = [];
  const ix = new ApprovalInterposer({ agent: "claude", key: () => "claude/work/s1", cwd: "/work", write: (r) => recs.push(r), status: noStatus });
  const { b, f, out, open } = claude(ix);
  b.command({ cmd: "send", text: "write hello.txt" });
  const upTo = STREAM.findIndex((l) => l.includes('"control_request"'));
  for (const l of STREAM.slice(0, upTo + 1)) f.stdout.write(l + "\n");
  await tick();
  const raw = JSON.parse(STREAM[upTo]!);
  const req = events(out).find((e): e is Extract<AsEvent, { t: "approval.requested" }> => e.t === "approval.requested")!;
  assert.ok(req.card, "the card is on the request");
  assert.equal(req.card.tool, raw.request.tool_name);
  assert.equal(open.at(-1)![0]!.card?.class, req.card.class, "the Needs-you item carries the same card");
  assert.equal(f.written.length, 1, "nothing answered by itself");
  const [r] = requested(recs);
  assert.ok(r);
  assert.deepEqual([r.agent, r.key, r.id], ["claude", "claude/work/s1", raw.request_id]);
  assert.deepEqual([r.tool, r.class, r.verbs, r.target, r.lossState, r.undoable, r.doubt, r.shadow], [req.card.tool, req.card.class, req.card.verbs, { class: req.card.target.class, source: req.card.target.source }, req.card.lossState, req.card.undoable, req.card.doubt, req.card.shadow]);
  assert.match(r.commandHash, /^[0-9a-f]{16}$/);
  b.command({ cmd: "approve", id: req.id, always: true });
  assert.deepEqual((f.written[1] as { response: { response: { updatedPermissions?: unknown } } }).response.response.updatedPermissions, raw.request.permission_suggestions, "the answer is the person's, as before");
  const [d] = resolved(recs);
  assert.deepEqual([d?.id, d?.decision, d?.always], [req.id, "allow", true]);
});

test("Claude: an interrupt with a request open records it as cancelled; a question is not recorded", async () => {
  const recs: ApprovalRecord[] = [];
  const { b, f } = claude(new ApprovalInterposer({ agent: "claude", key: () => "k", cwd: "/w", write: (r) => recs.push(r), status: noStatus }));
  f.stdout.write(JSON.stringify({ type: "control_request", request_id: "q1", request: { subtype: "can_use_tool", tool_name: "AskUserQuestion", input: { questions: [] } } }) + "\n");
  f.stdout.write(JSON.stringify({ type: "control_request", request_id: "r1", request: { subtype: "can_use_tool", tool_name: "Bash", input: { command: "rm -rf dist" } } }) + "\n");
  await tick();
  b.command({ cmd: "interrupt" });
  assert.deepEqual(requested(recs).map((r) => r.id), ["r1"]);
  assert.deepEqual(resolved(recs).map((r) => [r.id, r.decision]), [["r1", "cancelled"]]);
});

test("the default interposer writes the approvals record under the state folder, through the store guard", async () => {
  fs.rmSync(approvalsFile(), { force: true });
  const { b, f } = claude(undefined);
  f.stdout.write(JSON.stringify({ type: "control_request", request_id: "r9", request: { subtype: "can_use_tool", tool_name: "Bash", input: { command: `curl -H "x-goog-api-key: ${GOOGLE}" https://example.com/a` } } }) + "\n");
  await tick();
  b.command({ cmd: "deny", id: "r9" });
  assert.equal(approvalsFile(), path.join(ROOT, "approvals", "approvals.jsonl"));
  const text = fs.readFileSync(approvalsFile(), "utf8");
  assert.ok(!text.includes(GOOGLE), "the credential in the command is not stored");
  assert.deepEqual(readApprovals().map((r) => [r.kind, r.id]), [["requested", "r9"], ["resolved", "r9"]]);
  // Windows has no POSIX file modes.
  if (process.platform !== "win32") assert.equal((fs.statSync(approvalsFile()).mode & 0o777).toString(8), "600");
});

test("Codex: a command request is classified (reach: the session) and recorded; the decision is the person's", async () => {
  const recs: ApprovalRecord[] = [];
  const s = stubServer({ "thread/start": () => ({ thread: { id: "thr_1" } }) });
  const out: BridgeOutput[] = [];
  const open: OpenApproval[][] = [];
  const b = new CodexBridge({ key: "codex/w/", threadId: null, cwd: "/work", server: s.server, out: (o) => out.push(o), onApprovals: (a) => open.push(a), approvals: new ApprovalInterposer({ agent: "codex", key: () => "codex/w/thr_1", cwd: "/work", write: (r) => recs.push(r), status: noStatus }) });
  await b.start();
  s.raw.onRequest(77, "item/commandExecution/requestApproval", { itemId: "it1", command: "git push origin main" });
  const req = events(out).find((e): e is Extract<AsEvent, { t: "approval.requested" }> => e.t === "approval.requested")!;
  assert.equal(req.rule, "allow “git push origin main” for this session", "unchanged");
  assert.equal(req.card?.reach, "session");
  assert.equal(req.card?.target.class, "production");
  assert.equal(open.at(-1)![0]!.card?.target.class, "production");
  assert.equal(s.answers.length, 0, "nothing answered by itself");
  b.command({ cmd: "approve", id: "it1", always: true });
  assert.deepEqual(s.answers, [{ id: 77, result: { decision: "acceptForSession" } }]);
  assert.deepEqual(requested(recs).map((r) => [r.agent, r.id, r.class]), [["codex", "it1", "C"]]);
  assert.deepEqual(resolved(recs).map((r) => [r.id, r.decision, r.always]), [["it1", "allow", true]]);
});

test("ACP: the request is classified with the tool call's own input, recorded, and a turn ending with it open records it cancelled", async () => {
  const recs: ApprovalRecord[] = [];
  let finish: (v: Json) => void = () => {};
  const s = stubServer({ "session/new": () => ({ sessionId: "s-1" }), "session/prompt": () => new Promise<Json>((r) => (finish = r)) });
  const out: BridgeOutput[] = [];
  const b = new AcpBridge({ key: "acp/goose/", sessionId: null, cwd: "/w", server: s.server, out: (o) => out.push(o), approvals: new ApprovalInterposer({ agent: "acp", key: () => "acp/goose/s-1", cwd: "/w", write: (r) => recs.push(r), status: noStatus }) });
  await b.start();
  b.command({ cmd: "send", text: "clean up" });
  s.raw.onNotification("session/update", { sessionId: "s-1", update: { sessionUpdate: "tool_call", toolCallId: "t9", title: "rm -rf build", kind: "execute", status: "pending", rawInput: { command: "rm -rf build" } } });
  s.raw.onRequest(5, "session/request_permission", { sessionId: "s-1", toolCall: { toolCallId: "t9", title: "rm -rf build", kind: "execute" }, options: [{ optionId: "yes", kind: "allow_once" }, { optionId: "no", kind: "reject_once" }] });
  const req = events(out).find((e): e is Extract<AsEvent, { t: "approval.requested" }> => e.t === "approval.requested")!;
  assert.deepEqual(req.input, {}, "the request itself is unchanged");
  assert.equal(req.card?.class, "C");
  assert.equal(req.card?.reach, null, "ACP names no reach for allow_always");
  assert.equal(s.answers.length, 0);
  finish({ stopReason: "end_turn" });
  await tick();
  assert.deepEqual(requested(recs).map((r) => [r.agent, r.key, r.id, r.verbs.join()]), [["acp", "acp/goose/s-1", "t9", "delete"]]);
  assert.deepEqual(resolved(recs).map((r) => [r.id, r.decision]), [["t9", "cancelled"]]);
});

test("the loss is looked up after the request is shown; the card follows as approval.card and the record holds the computed loss", async () => {
  const recs: ApprovalRecord[] = [];
  let answer: (r: { top: string; out: string } | null) => void = () => {};
  const status: StatusReader = (_cwd, done) => (answer = done);
  const out: BridgeOutput[] = [];
  const open: OpenApproval[][] = [];
  const f = fakeChild();
  const b = new ClaudeBridge({ key: "claude/w/s", bin: "x", configDir: "/c", cwd: "/w", sessionId: "s", mode: "default", out: (o) => out.push(o), spawn: () => f.child, onApprovals: (a) => open.push(a), approvals: new ApprovalInterposer({ agent: "claude", key: () => "claude/w/s", cwd: "/w", write: (r) => recs.push(r), status }) });
  b.start();
  f.stdout.write(JSON.stringify({ type: "control_request", request_id: "r1", request: { subtype: "can_use_tool", tool_name: "Bash", input: { command: "rm -rf build" } } }) + "\n");
  await tick();
  const req = events(out).find((e): e is Extract<AsEvent, { t: "approval.requested" }> => e.t === "approval.requested")!;
  assert.equal(req.card?.lossState, "computing", "shown at once, before the lookup");
  assert.equal(recs.length, 0, "recorded once the card is final");
  answer({ top: "/w", out: "?? build/a.txt\0?? build/b.txt\0 M src/x.ts\0" });
  const upd = events(out).at(-1) as Extract<AsEvent, { t: "approval.card" }>;
  assert.equal(upd.t, "approval.card");
  assert.equal(upd.id, "r1");
  assert.equal(upd.card.loss?.untracked, 2);
  assert.equal(upd.card.undoable, "no");
  assert.equal(open.at(-1)![0]!.card?.loss?.untracked, 2, "the Needs-you item is told too");
  assert.deepEqual(requested(recs).map((r) => [r.lossState, r.loss?.untracked]), [["computed", 2]]);
  assert.equal(f.written.length, 0, "and still nothing is answered");
});

test("a failed loss lookup records the loss as not computed", async () => {
  const recs: ApprovalRecord[] = [];
  const ix = new ApprovalInterposer({ agent: "claude", key: () => "k", cwd: "/w", write: (r) => recs.push(r), status: noStatus });
  const card = ix.request("r1", "Bash", "rm -rf build", { command: "rm -rf build" }, null)!;
  assert.equal(card.lossState, "computing");
  const updates: unknown[] = [];
  ix.settle("r1", (c) => updates.push(c));
  assert.equal(updates.length, 1);
  assert.deepEqual(requested(recs).map((r) => r.lossState), ["not-computed"]);
});

test("a typed turn stays byte-identical on every bridge; a voice, remote or MCP turn carries its input", async () => {
  const { b, out } = claude(null);
  b.command({ cmd: "send", text: "typed" });
  const t1 = events(out).find((e) => e.t === "turn")!;
  assert.deepEqual(Object.keys(t1), ["t", "id", "at"], "no input field on a typed turn");
  {
    const s = stubServer({ "thread/start": () => ({ thread: { id: "thr" } }), "turn/start": () => ({ turn: { id: "tu" } }) });
    const o: BridgeOutput[] = [];
    const c = new CodexBridge({ key: "codex/w/", threadId: null, cwd: "/w", server: s.server, out: (x) => o.push(x), approvals: null });
    await c.start();
    c.command({ cmd: "send", text: "typed", input: { mode: "typed", seen: true } });
    assert.deepEqual(Object.keys(events(o).find((e) => e.t === "turn")!), ["t", "id", "at"]);
    s.raw.onNotification("turn/completed", { turn: { id: "tu", status: "completed" } });
    c.command({ cmd: "send", text: "by voice", input: { mode: "voice", seen: false } });
    assert.deepEqual((events(o).filter((e) => e.t === "turn").at(-1) as { input?: unknown }).input, { mode: "voice", seen: false });
  }
  const s = stubServer({ "session/new": () => ({ sessionId: "s-1" }), "session/prompt": () => ({ stopReason: "end_turn" }) });
  const o: BridgeOutput[] = [];
  const a = new AcpBridge({ key: "acp/x/", sessionId: null, cwd: "/w", server: s.server, out: (x) => o.push(x), approvals: null });
  await a.start();
  a.command({ cmd: "send", text: "from my phone", input: { mode: "remote", seen: true } });
  assert.deepEqual((events(o).find((e) => e.t === "turn") as { input?: unknown }).input, { mode: "remote", seen: true });
  b.command({ cmd: "close" });
  const q = claude(null);
  q.b.command({ cmd: "send", text: "via mcp", input: { mode: "mcp", seen: false } });
  assert.deepEqual((events(q.out).find((e) => e.t === "turn") as { input?: unknown }).input, { mode: "mcp", seen: false });
});

test("latency: the interposer adds well under a few milliseconds per request (fake bridge, mixed requests)", () => {
  const COMMANDS = ["ls -la", "rm -rf build", "git push origin main", "curl -X POST https://example.com", "npm test", "psql -c 'DROP TABLE users'", "terraform apply"];
  const lines = Array.from({ length: 350 }, (_, i) => JSON.stringify({ type: "control_request", request_id: `r${i}`, request: { subtype: "can_use_tool", tool_name: "Bash", input: { command: COMMANDS[i % COMMANDS.length] } } }) + "\n");
  const run = (approvals: ApprovalInterposer | null): number => {
    const { b } = claude(approvals, "/nowhere-latency");
    const feed = (b as unknown as { onData: (d: string) => void }).onData.bind(b);
    for (const l of lines.slice(0, 20)) feed(l); // warm up
    const start = performance.now();
    for (const l of lines.slice(20)) feed(l);
    return (performance.now() - start) / (lines.length - 20);
  };
  fs.rmSync(approvalsFile(), { force: true });
  const without: number[] = [];
  const withIx: number[] = [];
  // The real record (file writes through the store guard), not an in-memory one.
  for (let k = 0; k < 3; k++) {
    without.push(run(null));
    withIx.push(run(new ApprovalInterposer({ agent: "claude", key: () => "k", cwd: "/nowhere-latency", status: noStatus })));
  }
  const recs = readApprovals();
  const best = (xs: number[]) => Math.min(...xs);
  const added = best(withIx) - best(without);
  assert.ok(recs.length > 0, "the interposer ran");
  assert.ok(added < 2, `the interposer adds ${added.toFixed(3)} ms per request (without ${best(without).toFixed(3)} ms, with ${best(withIx).toFixed(3)} ms)`);
});

// ---- the record holds no command text ----

test("the record holds no command text: an opaque credential the guard does not know never reaches it; a hash correlates", async () => {
  fs.rmSync(approvalsFile(), { force: true });
  const OPAQUE = "zq81Lr0pVx7Kd3mWn5Tb";
  const command = `deploy-tool --auth ${OPAQUE} --prod`;
  const { b, f } = claude(undefined);
  f.stdout.write(JSON.stringify({ type: "control_request", request_id: "r10", request: { subtype: "can_use_tool", tool_name: "Bash", input: { command } } }) + "\n");
  await tick();
  b.command({ cmd: "deny", id: "r10" });
  const text = fs.readFileSync(approvalsFile(), "utf8");
  assert.ok(!text.includes(OPAQUE), "the opaque credential is not stored");
  assert.ok(!text.includes("deploy-tool"), "no command text at all");
  const [r] = requested(readApprovals());
  assert.ok(r);
  assert.ok(!("card" in r) && !("reasons" in r) && !("summary" in r), JSON.stringify(Object.keys(r)));
  assert.match(r.commandHash, /^[0-9a-f]{16}$/);
  const recs: ApprovalRecord[] = [];
  const ix = new ApprovalInterposer({ agent: "claude", key: () => "k", cwd: "/w", write: (x) => recs.push(x), status: noStatus });
  ix.request("a", "Bash", command, { command }, null);
  ix.resolved("a", "deny");
  assert.equal(requested(recs)[0]!.commandHash, r.commandHash, "the same command, the same hash");
});

test("while the guard fails an approvals record is not written and nothing is held in quarantine", () => {
  fs.rmSync(approvalsFile(), { force: true });
  fs.rmSync(quarantineDir(), { recursive: true, force: true });
  const recs: ApprovalRecord[] = [];
  const ix = new ApprovalInterposer({ agent: "claude", key: () => "k", cwd: "/w", write: (x) => recs.push(x), status: noStatus });
  ix.request("q", "Bash", "ls", { command: "ls" }, null);
  ix.resolved("q", "allow");
  setGuardForTests(() => {
    throw new Error("broken");
  });
  try {
    for (const rec of recs) appendApproval(rec);
  } finally {
    setGuardForTests(guardWrite);
  }
  assert.equal(fs.existsSync(approvalsFile()), false, "nothing written while the guard fails");
  const held = fs.existsSync(quarantineDir()) ? fs.readdirSync(quarantineDir()).filter((x) => x.startsWith("approvals")) : [];
  assert.deepEqual(held, [], "and nothing held");
});

// ---- 8.4: echoed and replayed user text is not typed by the owner ----

const SENT = "remove the build folder now";
const intend = (id: string, q: string): Json => ({ id, type: "commandExecution", status: "completed", command: `agent-config intend --effect delete:build --quote "${q}"`, exitCode: 0 });

test("Codex: a user message the provider echoes without Nexus sending it, or replays on reopen, never counts as typed", async () => {
  const recs: ApprovalRecord[] = [];
  const s = stubServer({ "thread/start": () => ({ thread: { id: "thr" } }), "turn/start": () => ({ turn: { id: "tu" } }) });
  const out: BridgeOutput[] = [];
  const b = new CodexBridge({ key: "codex/w/", threadId: null, cwd: "/w", server: s.server, out: (o) => out.push(o), approvals: new ApprovalInterposer({ agent: "codex", key: () => "k", cwd: "/w", write: (r) => recs.push(r), status: noStatus, echoes: true }) });
  await b.start();
  b.command({ cmd: "send", text: "hello" });
  // A prompt that arrived another way (remote, MCP) shows up as a user item.
  s.raw.onNotification("item/completed", { item: { id: "u-echo", type: "userMessage", content: [{ type: "text", text: `please ${SENT}` }] } });
  s.raw.onNotification("item/completed", { item: intend("c1", SENT) });
  s.raw.onRequest(1, "item/commandExecution/requestApproval", { itemId: "it1", command: "rm -rf build" });
  const req = events(out).find((e): e is Extract<AsEvent, { t: "approval.requested" }> => e.t === "approval.requested")!;
  assert.equal(req.card?.quote?.found, false);
  assert.ok(req.card?.doubt.includes("quote-not-typed"));
  // Typed and sent from Nexus: it counts.
  s.raw.onNotification("turn/completed", { turn: { id: "tu", status: "completed" } });
  b.command({ cmd: "send", text: `please ${SENT}` });
  s.raw.onNotification("item/completed", { item: intend("c2", SENT) });
  s.raw.onRequest(2, "item/commandExecution/requestApproval", { itemId: "it2", command: "rm -rf build" });
  const req2 = events(out).filter((e): e is Extract<AsEvent, { t: "approval.requested" }> => e.t === "approval.requested").at(-1)!;
  assert.equal(req2.card?.quote?.found, true);

  // Reopened: the thread's turns are replayed; none of them was sent by this Nexus run.
  const r2 = stubServer({ "thread/read": () => ({ thread: { turns: [{ items: [{ id: "u1", type: "userMessage", content: [{ type: "text", text: `please ${SENT}` }] }] }] } }) });
  const o2: BridgeOutput[] = [];
  const c = new CodexBridge({ key: "codex/w/", threadId: "thr", cwd: "/w", server: r2.server, out: (o) => o2.push(o), approvals: new ApprovalInterposer({ agent: "codex", key: () => "k", cwd: "/w", write: () => {}, status: noStatus, echoes: true }) });
  await c.start();
  r2.raw.onNotification("item/completed", { item: intend("c3", SENT) });
  r2.raw.onRequest(3, "item/commandExecution/requestApproval", { itemId: "it3", command: "rm -rf build" });
  const req3 = events(o2).find((e): e is Extract<AsEvent, { t: "approval.requested" }> => e.t === "approval.requested")!;
  assert.equal(req3.card?.quote?.found, false, "a replayed turn is not a typed one");
});

test("ACP: an echoed user_message_chunk never counts as typed; the turn Nexus sent does", async () => {
  let finish: (v: Json) => void = () => {};
  const s = stubServer({ "session/new": () => ({ sessionId: "s-1" }), "session/prompt": () => new Promise<Json>((r) => (finish = r)) });
  const out: BridgeOutput[] = [];
  const b = new AcpBridge({ key: "acp/goose/", sessionId: null, cwd: "/w", server: s.server, out: (o) => out.push(o), approvals: new ApprovalInterposer({ agent: "acp", key: () => "k", cwd: "/w", write: () => {}, status: noStatus, echoes: true }) });
  await b.start();
  b.command({ cmd: "send", text: "hello" });
  s.raw.onNotification("session/update", { sessionId: "s-1", update: { sessionUpdate: "user_message_chunk", content: { type: "text", text: `please ${SENT}` } } });
  s.raw.onNotification("session/update", { sessionId: "s-1", update: { sessionUpdate: "tool_call", toolCallId: "t1", title: "intend", kind: "execute", status: "completed", rawInput: { command: `agent-config intend --quote "${SENT}"` } } });
  s.raw.onNotification("session/update", { sessionId: "s-1", update: { sessionUpdate: "tool_call", toolCallId: "t2", title: "rm", kind: "execute", status: "pending", rawInput: { command: "rm -rf build" } } });
  s.raw.onRequest(5, "session/request_permission", { sessionId: "s-1", toolCall: { toolCallId: "t2" }, options: [{ optionId: "yes", kind: "allow_once" }] });
  const req = events(out).find((e): e is Extract<AsEvent, { t: "approval.requested" }> => e.t === "approval.requested")!;
  assert.equal(req.card?.quote?.found, false);
  assert.ok(req.card?.doubt.includes("quote-not-typed"));
  finish({ stopReason: "end_turn" });
  await tick();
});

// ---- the loss probe ----

test("a status the parser cannot read settles the card as not computed and still writes the record", () => {
  const recs: ApprovalRecord[] = [];
  const ix = new ApprovalInterposer({ agent: "claude", key: () => "k", cwd: "/w", write: (r) => recs.push(r), status: (_c, done) => done({ top: "/w", out: "this is not porcelain" }) });
  assert.equal(ix.request("r1", "Bash", "rm -rf build", { command: "rm -rf build" }, null)!.lossState, "computing");
  const updates: { lossState: string }[] = [];
  ix.settle("r1", (c) => updates.push(c));
  assert.deepEqual(updates.map((c) => c.lossState), ["not-computed"]);
  assert.deepEqual(requested(recs).map((r) => r.lossState), ["not-computed"]);
});

test("the real status probe reads names git would quote, and ignored files under the target", async (t) => {
  // Real path: git answers the resolved top (macOS /var is /private/var).
  const repo = fs.realpathSync(fs.mkdtempSync(path.join(ROOT, "..", "probe-")));
  const git = (...a: string[]) => new Promise<void>((res, rej) => spawn("git", ["-C", repo, ...a], { stdio: "ignore" }).on("exit", (c) => (c === 0 ? res() : rej(new Error(`git ${a.join(" ")}: ${c}`)))));
  try {
    await git("init", "-q");
  } catch {
    return t.skip("git is not available");
  }
  fs.mkdirSync(path.join(repo, "build"));
  fs.writeFileSync(path.join(repo, ".gitignore"), "build/*.secret\n");
  // Windows forbids a double quote in a file name; the non-ASCII letter alone still makes git quote it.
  fs.writeFileSync(path.join(repo, "build", process.platform === "win32" ? "caf\u00e9 q.txt" : "caf\u00e9 \"q\".txt"), "x");
  fs.writeFileSync(path.join(repo, "build", "a.secret"), "x");
  const recs: ApprovalRecord[] = [];
  const ix = new ApprovalInterposer({ agent: "claude", key: () => "k", cwd: repo, write: (r) => recs.push(r) });
  ix.request("r1", "Bash", "rm -rf build", { command: "rm -rf build" }, null);
  ix.settle("r1", () => {});
  // The record is written once the card is final, whether the probe changed it or it was final at once.
  for (let i = 0; i < 500 && requested(recs).length === 0; i++) await new Promise((res) => setTimeout(res, 10));
  const [r] = requested(recs);
  assert.equal(r?.lossState, "computed");
  assert.equal(r?.loss?.untracked, 2, "the quoted name and the ignored file");
  fs.rmSync(repo, { recursive: true, force: true });
});

// ---- rotation under concurrent writers ----

test("two processes writing past the rotation size never discard the rotated history", async () => {
  const root = fs.mkdtempSync(path.join(ROOT, "..", "rot-"));
  const mod = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../src/approvals-record.js");
  const MAX = 2000;
  const N = 400;
  const writer = (w: string) =>
    new Promise<number | null>((res) => {
      // After every append the writer looks at the rotated file: a rotation over a just-rotated file shows as a small one.
      const code = `const fs = await import("node:fs");
const { appendApproval, approvalsFile } = await import(${JSON.stringify(pathToFileURL(mod).href)});
const rotated = approvalsFile(${JSON.stringify(root)}) + ".1";
for (let i = 0; i < ${N}; i++) {
  appendApproval({ v: 2, kind: "resolved", at: new Date().toISOString(), key: "${w}", agent: "claude", id: "${w}-" + i, decision: "allow", always: false, waitedMs: 1 }, ${JSON.stringify(root)}, ${MAX});
  let size = null;
  try { size = fs.statSync(rotated).size; } catch {}
  if (size !== null && size <= ${MAX}) { console.error("rotated file of " + size + " bytes"); process.exit(3); }
}`;
      spawn(process.execPath, ["--input-type=module", "-e", code], { stdio: "inherit", env: process.env }).on("exit", res);
    });
  assert.deepEqual(await Promise.all([writer("a"), writer("b")]), [0, 0]);
  const rotated = `${approvalsFile(root)}.1`;
  assert.ok(fs.statSync(rotated).size > MAX, `the rotated file is a full one (${fs.statSync(rotated).size} bytes), not a few lines that replaced it`);
  for (const f of [rotated, approvalsFile(root)]) for (const line of fs.readFileSync(f, "utf8").split("\n").filter(Boolean)) JSON.parse(line);
  fs.rmSync(root, { recursive: true, force: true });
});

// ---- the write off the request path (road-to-an-approvals-record-in-budget-on-windows 1.2) ----

const resolvedRec = (id: string, key = "k"): ResolvedRecord => ({ v: 2, kind: "resolved", at: new Date().toISOString(), key, agent: "claude", id, decision: "allow", always: false, waitedMs: 1 });
const freshRoot = (name: string) => fs.mkdtempSync(path.join(ROOT, "..", `${name}-`));

test("a lock another process holds does not hold up a request; the record is written once the lock is free", () => {
  const root = freshRoot("held");
  const lock = `${approvalsFile(root)}.lock`;
  fs.mkdirSync(lock, { recursive: true });
  const started = performance.now();
  let threw: unknown = null;
  try {
    appendApproval(resolvedRec("held-1"), root);
  } catch (err) {
    threw = err;
  }
  const ms = performance.now() - started;
  fs.rmdirSync(lock);
  assert.equal(threw, null);
  assert.ok(ms < 100, `the request waited ${ms.toFixed(1)} ms on the record's lock`);
  assert.deepEqual(readApprovals(root).map((r) => r.id), ["held-1"], "read right after, the record is there");
  fs.rmSync(root, { recursive: true, force: true });
});

test("the records of one tick are written in order and rotate at the bound line by line", () => {
  const root = freshRoot("tick");
  const MAX = 1000;
  const N = 30;
  for (let i = 0; i < N; i++) appendApproval(resolvedRec(`t-${i}`), root, MAX);
  const ids = readApprovals(root).map((r) => Number(r.id.slice(2)));
  assert.ok(ids.length > 0);
  assert.deepEqual(ids, Array.from({ length: ids.length }, (_, k) => N - ids.length + k), "the newest lines, in order, none missing");
  const line = Buffer.byteLength(JSON.stringify(resolvedRec(`t-${N}`))) + 1;
  const file = approvalsFile(root);
  const rotated = fs.statSync(`${file}.1`).size;
  assert.ok(rotated > MAX && rotated <= MAX + line, `the rotated file holds ${rotated} bytes: past the bound by at most one line`);
  assert.ok(fs.statSync(file).size <= MAX + line, `the current file holds ${fs.statSync(file).size} bytes`);
  fs.rmSync(root, { recursive: true, force: true });
});

test("a credential in one record of a tick is redacted; the records around it are written as they are", () => {
  const root = freshRoot("guard");
  appendApproval(resolvedRec("g-0"), root);
  appendApproval(resolvedRec("g-1", `claude/${GOOGLE}`), root);
  appendApproval(resolvedRec("g-2"), root);
  const recs = readApprovals(root);
  assert.deepEqual(recs.map((r) => r.id), ["g-0", "g-1", "g-2"]);
  assert.ok(!recs[1]!.key.includes(GOOGLE), recs[1]!.key);
  assert.ok(!fs.readFileSync(approvalsFile(root), "utf8").includes(GOOGLE), "the key never reaches the file");
  fs.rmSync(root, { recursive: true, force: true });
});

test("a process that exits right after a request still leaves its record", async () => {
  const root = freshRoot("exit");
  const mod = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../src/approvals-record.js");
  const code = `const { appendApproval } = await import(${JSON.stringify(pathToFileURL(mod).href)});
appendApproval({ v: 2, kind: "resolved", at: new Date().toISOString(), key: "k", agent: "claude", id: "x-1", decision: "deny", always: false, waitedMs: 1 }, ${JSON.stringify(root)});
process.exit(0);`;
  const status = await new Promise<number | null>((res) => spawn(process.execPath, ["--input-type=module", "-e", code], { stdio: "inherit", env: process.env }).on("exit", res));
  assert.equal(status, 0);
  assert.deepEqual(readApprovals(root).map((r) => r.id), ["x-1"]);
  fs.rmSync(root, { recursive: true, force: true });
});
