// 3.1: the pure decision halves of the acting operations, moved from Agent
// Nexus (src/commands/send.ts, src/bridge/inbox.ts, src/start-admission.ts,
// src/commands/host.ts); Nexus does the I/O and its tests keep testing the copy.
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  admissionRefusal,
  answerRefusal,
  bridgeApplier,
  doorExit,
  endRefusal,
  fromAck,
  holdsChat,
  INBOX_MAX_AGE_MS,
  messageInput,
  inboxVerdict,
  OUTSIDE_INPUT,
  routeOf,
  unreachable,
} from "../src/index.ts";

const KEY = "claude/work/abc";

test("send/answer route: a chat that holds the session wins; else the host; else refused", () => {
  assert.equal(routeOf({ chat: true, hosted: true }), "chat");
  assert.equal(routeOf({ chat: false, hosted: true }), "host");
  assert.equal(routeOf({ chat: false, hosted: false }), "refuse");
});

test("only a live bridge's lease is a chat holding the session", () => {
  const lease = (id, kind) => ({ holder: { id, kind }, acquiredAt: "" });
  assert.equal(holdsChat(lease("bridge:42", "app"), false), true);
  assert.equal(holdsChat(lease("bridge:42", "app"), true), false);
  assert.equal(holdsChat(lease("cli-42", "cli"), false), false);
  assert.equal(holdsChat(null, false), false);
});

test("acknowledgements map to statuses and exit codes; nobody holding it is refused with the hosting command", () => {
  const r = unreachable("send", KEY);
  assert.deepEqual([r.status, r.code, r.via, doorExit(r.status)], ["refused", "not_offered", null, 1]);
  assert.match(r.reason, /agent-nexus run -r claude\/work\/abc --tmux/);
  const rows = [fromAck("send", KEY, { status: "applied", reason: "delivered" }), fromAck("answer", KEY, { status: "applied", reason: "denied" }), fromAck("answer", KEY, { status: "rejected", reason: "not open" }), fromAck("send", KEY, { status: "expired", reason: "x" }), fromAck("send", KEY, null)];
  assert.deepEqual(rows.map((x) => [x.status, doorExit(x.status), x.code ?? null]), [["delivered", 0, null], ["applied", 0, null], ["refused", 1, "not_open"], ["expired", 2, null], ["expired", 2, null]]);
  assert.match(rows[4].reason, /within 120 s; withdrawn, not delivered/);
  assert.equal(doorExit("queued"), 0);
  assert.deepEqual(fromAck("answer", KEY, { status: "applied", reason: "denied" }, { id: "p1" }).id, "p1");
});

test("answer: refused unreachable, refused on a hosted session, a question only skipped from outside", () => {
  assert.deepEqual(answerRefusal({ route: "refuse", key: KEY, id: "p1", decision: "allow" }), { ...unreachable("answer", KEY), id: "p1" });
  const host = answerRefusal({ route: "host", key: KEY, id: "p1", decision: "deny" });
  assert.equal(host.reason, `a hosted session's approvals are answered in its terminal: agent-nexus host attach ${KEY}`);
  assert.deepEqual([host.via, host.code, host.status], ["host", "not_offered", "refused"]);
  const q = answerRefusal({ route: "chat", key: KEY, id: "p1", decision: "allow", tool: "AskUserQuestion" });
  assert.deepEqual([q.via, q.code], ["chat", "not_offered"]);
  assert.match(q.reason, /only be skipped \(deny\)/);
  assert.equal(answerRefusal({ route: "chat", key: KEY, id: "p1", decision: "deny", tool: "AskUserQuestion" }), null);
  assert.equal(answerRefusal({ route: "chat", key: KEY, id: "p1", decision: "allow", tool: "Bash" }), null);
});

test("the inbox's age rule: 120 s, never late; a request from the future or unreadable is invalid", () => {
  assert.equal(INBOX_MAX_AGE_MS, 120_000);
  assert.equal(inboxVerdict(true, 0), "take");
  assert.equal(inboxVerdict(true, 120_000), "take");
  assert.equal(inboxVerdict(true, 120_001), "expired");
  assert.equal(inboxVerdict(true, -5_000), "take", "a little clock skew is allowed");
  assert.equal(inboxVerdict(true, -5_001), "invalid");
  assert.equal(inboxVerdict(true, Number.NaN), "invalid");
  assert.equal(inboxVerdict(false, 0), "invalid");
});

test("the bridge's half: an answer only while open, allow always once; a message only between turns, labelled outside", () => {
  const sent = [];
  let busy = true;
  const apply = bridgeApplier(() => ["p1"], (c) => sent.push(c), () => busy);
  assert.equal(apply({ kind: "message", text: "hi", source: "cli", at: "" }), null, "not now: a turn runs");
  busy = false;
  assert.deepEqual(apply({ kind: "message", text: "hi", source: "cli", at: "" }), { status: "applied", reason: "delivered" });
  assert.deepEqual(apply({ kind: "message", text: "m", source: "mcp", at: "", mode: "mcp" }), { status: "applied", reason: "delivered" });
  assert.deepEqual(apply({ kind: "answer", approvalId: "p2", decision: "allow", source: "cli", at: "" }).status, "rejected");
  assert.deepEqual(apply({ kind: "answer", approvalId: "p1", decision: "allow", source: "cli", at: "", always: true }), { status: "applied", reason: "allowed once" });
  assert.deepEqual(apply({ kind: "answer", approvalId: "p1", decision: "deny", reason: "no", source: "cli", at: "" }), { status: "applied", reason: "denied" });
  assert.deepEqual(sent, [
    { cmd: "send", text: "hi", input: OUTSIDE_INPUT },
    { cmd: "send", text: "m", input: { mode: "mcp", seen: false } },
    { cmd: "approve", id: "p1" },
    { cmd: "deny", id: "p1", message: "no" },
  ]);
  assert.deepEqual(OUTSIDE_INPUT, { mode: "remote", seen: false });
});

test("a draft goes into the composer, never as a turn: not held back by a running turn, refused without a taker or with nothing in it", () => {
  const sent = [];
  const drafts = [];
  const sha = "a".repeat(64);
  const blobs = { [sha]: "/real/clips/blobs/" + sha };
  const apply = bridgeApplier(() => ["p1"], (c) => sent.push(c), () => true, (d) => drafts.push(d), (s) => blobs[s] ?? null);
  assert.deepEqual(apply({ kind: "draft", text: "look at this", source: "cli", at: "" }), { status: "applied", reason: "handed to the chat window, not sent" });
  assert.deepEqual(apply({ kind: "draft", text: "", attachments: [{ sha256: sha, name: "shot.png" }], source: "cli", at: "" }).status, "applied");
  assert.deepEqual(apply({ kind: "draft", text: "  ", source: "cli", at: "" }).status, "rejected", "nothing to put in");
  assert.deepEqual(drafts, [
    { text: "look at this", attachments: [] },
    { text: "", attachments: [{ path: blobs[sha], name: "shot.png" }] },
  ]);
  assert.deepEqual(sent, [], "a draft never reaches the agent: no send, no approve");
  const none = bridgeApplier(() => [], (c) => sent.push(c));
  assert.deepEqual(none({ kind: "draft", text: "x", source: "cli", at: "" }), { status: "rejected", reason: "this chat does not take a draft" });
  assert.deepEqual(sent, []);
});

test("a draft's image is looked up by its digest when the bridge decides: one the store does not hold rejects the whole draft", () => {
  const drafts = [];
  const apply = bridgeApplier(() => [], () => {}, () => false, (d) => drafts.push(d), () => null);
  assert.deepEqual(apply({ kind: "draft", text: "with a picture", attachments: [{ sha256: "b".repeat(64), name: "gone.png" }], source: "cli", at: "" }), { status: "rejected", reason: "a clip image is not in the store" });
  const noLookup = bridgeApplier(() => [], () => {}, () => false, (d) => drafts.push(d));
  assert.equal(noLookup({ kind: "draft", text: "", attachments: [{ sha256: "b".repeat(64), name: "x.png" }], source: "cli", at: "" }).status, "rejected", "no lookup: no image");
  assert.deepEqual(drafts, []);
});

test("a spoken message from the inbox keeps its voice label and is never seen, whatever its seen field says", () => {
  const sent = [];
  const apply = bridgeApplier(() => ["p1"], (c) => sent.push(c));
  apply({ kind: "message", text: "allow", source: "cli", at: "", mode: "voice", seen: false });
  apply({ kind: "message", text: "erlauben", source: "cli", at: "", mode: "voice", seen: true });
  apply({ kind: "message", text: "x", source: "cli", at: "", mode: "voice", seen: "yes" });
  apply({ kind: "message", text: "y", source: "cli", at: "", mode: "typed" });
  assert.deepEqual(sent, [
    { cmd: "send", text: "allow", input: { mode: "voice", seen: false } },
    { cmd: "send", text: "erlauben", input: { mode: "voice", seen: false } },
    { cmd: "send", text: "x", input: { mode: "voice", seen: false } },
    { cmd: "send", text: "y", input: OUTSIDE_INPUT },
  ], "a voice message never answers the open approval p1, and nothing reads as typed");
});

test("messageInput ignores a seen field for every mode", () => {
  for (const mode of [undefined, "remote", "mcp", "voice", "typed"]) {
    assert.equal(messageInput({ mode, seen: true }).seen, false, String(mode));
  }
});

test("start admission refuses a sign-in that changed between pick and start; end refuses a session nobody hosts", () => {
  assert.equal(admissionRefusal("codex/work", "acct-1", "acct-1"), null);
  assert.match(admissionRefusal("codex/work", "acct-1", null), /codex\/work changed its sign-in between the pick and the start \(acct-1 → signed out\)/);
  assert.equal(endRefusal("claude/w/1", ["claude/w/1"]), null);
  assert.equal(endRefusal("claude/w/2", ["claude/w/1"]), "no hosted session claude/w/2");
});
