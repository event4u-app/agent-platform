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
import { fileURLToPath } from "node:url";
import type { ChildProcess } from "node:child_process";

import { ApprovalInterposer, approvalsFile, readApprovals, type ApprovalRecord, type RequestedRecord, type ResolvedRecord, type StatusReader } from "../src/approvals-record.js";
import { AcpBridge } from "../src/bridge/acp-bridge.js";
import { ClaudeBridge, type BridgeOutput, type OpenApproval } from "../src/bridge/claude-bridge.js";
import { CodexBridge, type AppServer } from "../src/bridge/codex-bridge.js";
import { ROOT } from "../src/profiles.js";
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
  assert.deepEqual(r.card, req.card);
  assert.ok(r.reasons.length > 0);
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
  assert.equal((fs.statSync(approvalsFile()).mode & 0o777).toString(8), "600");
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
  assert.deepEqual(requested(recs).map((r) => [r.agent, r.id, r.card.class]), [["codex", "it1", "C"]]);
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
  assert.deepEqual(requested(recs).map((r) => [r.agent, r.key, r.id, r.card.verbs.join()]), [["acp", "acp/goose/s-1", "t9", "delete"]]);
  assert.deepEqual(resolved(recs).map((r) => [r.id, r.decision]), [["t9", "cancelled"]]);
});

test("the loss is looked up after the request is shown; the card follows as approval.card and the record holds the computed loss", async () => {
  const recs: ApprovalRecord[] = [];
  let answer: (r: { top: string; lines: string[] } | null) => void = () => {};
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
  answer({ top: "/w", lines: ["?? build/a.txt", "?? build/b.txt", " M src/x.ts"] });
  const upd = events(out).at(-1) as Extract<AsEvent, { t: "approval.card" }>;
  assert.equal(upd.t, "approval.card");
  assert.equal(upd.id, "r1");
  assert.equal(upd.card.loss?.untracked, 2);
  assert.equal(upd.card.undoable, "no");
  assert.equal(open.at(-1)![0]!.card?.loss?.untracked, 2, "the Needs-you item is told too");
  assert.deepEqual(requested(recs).map((r) => [r.card.lossState, r.card.loss?.untracked]), [["computed", 2]]);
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
  assert.deepEqual(requested(recs).map((r) => r.card.lossState), ["not-computed"]);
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
