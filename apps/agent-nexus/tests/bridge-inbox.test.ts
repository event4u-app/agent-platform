import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { bridgeApplier, drainInbox, INBOX_MAX_AGE_MS, inboxDir, readAck, submitAnswer, submitMessage, takeBack, waitAck, withdrawRequest, type BridgeSend } from "../src/bridge/inbox.js";

const root = () => fs.mkdtempSync(path.join(os.tmpdir(), "as-inbox-"));
const KEY = "claude/work/s1";

test("one decision: the first answer applies, a second for the same approval is rejected", () => {
  const r = root();
  let open = ["a1"];
  const sent: string[] = [];
  const apply = bridgeApplier(() => open, (c) => c.cmd !== "send" && (sent.push(`${c.cmd}:${c.id}`), (open = open.filter((x) => x !== c.id))));
  const n1 = submitAnswer(r, KEY, { approvalId: "a1", decision: "allow", source: "ssh" });
  const n2 = submitAnswer(r, KEY, { approvalId: "a1", decision: "deny", source: "cli" });
  assert.equal(drainInbox(r, KEY, apply), 2);
  assert.deepEqual(sent, ["approve:a1"]);
  assert.deepEqual(readAck(r, KEY, n1), { status: "applied", reason: "allowed once" });
  assert.equal(readAck(r, KEY, n2)?.status, "rejected");
  assert.equal(drainInbox(r, KEY, apply), 0, "each request is taken once");
});

test("a stale answer is reported expired, never applied late", () => {
  const r = root();
  const sent: string[] = [];
  const n = submitAnswer(r, KEY, { approvalId: "a1", decision: "allow", source: "ssh" }, new Date(Date.now() - 10 * 60_000));
  drainInbox(r, KEY, bridgeApplier(() => ["a1"], (c) => sent.push(c.cmd)));
  assert.deepEqual(sent, []);
  assert.deepEqual(readAck(r, KEY, n), { status: "expired", reason: "older than 120 s; not delivered" });
});

test("a planted or malformed request is acknowledged as invalid and not applied", () => {
  const r = root();
  const dir = inboxDir(r, KEY);
  fs.mkdirSync(dir, { recursive: true });
  const nonce = "ab".repeat(16);
  fs.writeFileSync(path.join(dir, `${nonce}.json`), JSON.stringify({ approvalId: "../x", decision: "allow", at: new Date().toISOString() }));
  const target = path.join(r, "secret.json");
  fs.writeFileSync(target, JSON.stringify({ approvalId: "a1", decision: "allow", at: new Date().toISOString() }));
  const link = "cd".repeat(16);
  fs.symlinkSync(target, path.join(dir, `${link}.json`));
  const sent: string[] = [];
  drainInbox(r, KEY, bridgeApplier(() => ["a1"], (c) => sent.push(c.cmd)));
  assert.deepEqual(sent, [], "neither a bad id nor a symlinked request is applied");
  assert.equal(readAck(r, KEY, nonce)?.reason, "not a valid request");
  assert.equal(readAck(r, KEY, link)?.reason, "not a valid request");
  assert.ok(fs.existsSync(target), "the link target is untouched");
});

test("submitAnswer refuses bad ids and decisions; inboxes are per session", () => {
  const r = root();
  assert.throws(() => submitAnswer(r, KEY, { approvalId: "a b", decision: "allow", source: "cli" }), /approval id/);
  assert.throws(() => submitAnswer(r, KEY, { approvalId: "a1", decision: "always" as never, source: "cli" }), /allow or deny/);
  assert.notEqual(inboxDir(r, KEY), inboxDir(r, "claude/work/s2"));
  submitAnswer(r, KEY, { approvalId: "a1", decision: "deny", source: "cli" });
  if (process.platform !== "win32") assert.equal(fs.statSync(inboxDir(r, KEY)).mode & 0o777, 0o700);
});

test("waitAck returns null when no bridge answers in time", async () => {
  const r = root();
  const n = submitAnswer(r, KEY, { approvalId: "a1", decision: "deny", source: "cli" });
  assert.equal(await waitAck(r, KEY, n, 50, 10), null);
});

// ---- 3.2: messages and answers from outside the window ----

const OUTSIDE = { mode: "remote", seen: false } as const;

test("a message is delivered between turns, labelled as outside input, never as typed in the window", () => {
  const r = root();
  const sent: BridgeSend[] = [];
  const n = submitMessage(r, KEY, { text: "run the tests again", source: "cli" });
  assert.equal(drainInbox(r, KEY, bridgeApplier(() => [], (c) => sent.push(c), () => false)), 1);
  assert.deepEqual(sent, [{ cmd: "send", text: "run the tests again", input: OUTSIDE }]);
  assert.deepEqual(readAck(r, KEY, n), { status: "applied", reason: "delivered" });
});

test("typed text stays byte-identical: line breaks, spaces and non-ASCII arrive as written", () => {
  const r = root();
  const sent: BridgeSend[] = [];
  const text = "  zwei Zeilen\n\tmit Tab · and “quotes” 🙂  ";
  submitMessage(r, KEY, { text, source: "cli" });
  drainInbox(r, KEY, bridgeApplier(() => [], (c) => sent.push(c), () => false));
  assert.equal(sent[0]?.cmd === "send" && sent[0].text, text);
});

test("while a turn runs the message waits in the inbox; it is delivered once the turn ended", () => {
  const r = root();
  const sent: BridgeSend[] = [];
  let busy = true;
  const apply = bridgeApplier(() => [], (c) => sent.push(c), () => busy);
  const n = submitMessage(r, KEY, { text: "next", source: "cli" });
  assert.equal(drainInbox(r, KEY, apply), 0, "nothing taken while the chat is mid-turn");
  assert.equal(readAck(r, KEY, n), null);
  assert.deepEqual(sent, []);
  busy = false;
  assert.equal(drainInbox(r, KEY, apply), 1);
  assert.equal(sent.length, 1);
  assert.equal(readAck(r, KEY, n)?.status, "applied");
});

test("a message still waiting after 120 s is reported expired and never delivered late", () => {
  const r = root();
  const sent: BridgeSend[] = [];
  const n = submitMessage(r, KEY, { text: "too late", source: "cli" });
  const apply = bridgeApplier(() => [], (c) => sent.push(c), () => true);
  drainInbox(r, KEY, apply, Date.now() + 60_000);
  assert.equal(readAck(r, KEY, n), null, "still waiting at 60 s");
  drainInbox(r, KEY, bridgeApplier(() => [], (c) => sent.push(c), () => false), Date.now() + INBOX_MAX_AGE_MS + 1_000);
  assert.deepEqual(sent, []);
  assert.deepEqual(readAck(r, KEY, n), { status: "expired", reason: "older than 120 s; not delivered" });
});

test("an outside answer allows once or denies with its reason; it never sets always-allow", () => {
  const r = root();
  const sent: BridgeSend[] = [];
  let open = ["a1", "a2"];
  const apply = bridgeApplier(() => open, (c) => (sent.push(c), c.cmd !== "send" && (open = open.filter((x) => x !== c.id))));
  submitAnswer(r, KEY, { approvalId: "a1", decision: "allow", source: "cli" });
  const dir = inboxDir(r, KEY);
  // A planted request asking for "always" gets allow-once at most.
  fs.writeFileSync(path.join(dir, `${"ef".repeat(16)}.json`), JSON.stringify({ kind: "answer", approvalId: "a2", decision: "allow", always: true, source: "cli", at: new Date().toISOString() }));
  drainInbox(r, KEY, apply);
  // Both files can carry the same mtime, and two answers to different approvals
  // have no order between them: compare the set.
  const byId = (a: BridgeSend, b: BridgeSend) => String("id" in a ? a.id : "").localeCompare(String("id" in b ? b.id : ""));
  assert.deepEqual([...sent].sort(byId), [{ cmd: "approve", id: "a1" }, { cmd: "approve", id: "a2" }]);
  open = ["a3"];
  sent.length = 0;
  const n = submitAnswer(r, KEY, { approvalId: "a3", decision: "deny", source: "cli", reason: "use the staging database" });
  drainInbox(r, KEY, apply);
  assert.deepEqual(sent, [{ cmd: "deny", id: "a3", message: "use the staging database" }]);
  assert.deepEqual(readAck(r, KEY, n), { status: "applied", reason: "denied" });
});

test("an answer is never held back by a running turn: approvals open only while one runs", () => {
  const r = root();
  const sent: BridgeSend[] = [];
  submitAnswer(r, KEY, { approvalId: "a1", decision: "deny", source: "cli" });
  drainInbox(r, KEY, bridgeApplier(() => ["a1"], (c) => sent.push(c), () => true));
  assert.deepEqual(sent, [{ cmd: "deny", id: "a1" }]);
});

test("a request written before kinds existed still reads as an answer", () => {
  const r = root();
  const sent: BridgeSend[] = [];
  const dir = inboxDir(r, KEY);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `${"12".repeat(16)}.json`), JSON.stringify({ approvalId: "a1", decision: "deny", source: "ssh", at: new Date().toISOString() }));
  drainInbox(r, KEY, bridgeApplier(() => ["a1"], (c) => sent.push(c)));
  assert.deepEqual(sent, [{ cmd: "deny", id: "a1" }]);
});

test("submitMessage refuses an empty or oversized message; a planted message without text is invalid", () => {
  const r = root();
  assert.throws(() => submitMessage(r, KEY, { text: "  \n ", source: "cli" }), /nothing to send/);
  assert.throws(() => submitMessage(r, KEY, { text: "x".repeat(64 * 1024 + 1), source: "cli" }), /too long/);
  assert.throws(() => submitAnswer(r, KEY, { approvalId: "a1", decision: "deny", source: "cli", reason: "r".repeat(2_001) }), /too long/);
  const dir = inboxDir(r, KEY);
  fs.mkdirSync(dir, { recursive: true });
  const nonce = "34".repeat(16);
  fs.writeFileSync(path.join(dir, `${nonce}.json`), JSON.stringify({ kind: "message", source: "cli", at: new Date().toISOString() }));
  const sent: BridgeSend[] = [];
  drainInbox(r, KEY, bridgeApplier(() => [], (c) => sent.push(c), () => false));
  assert.deepEqual(sent, []);
  assert.equal(readAck(r, KEY, nonce)?.reason, "not a valid request");
});

// ---- take is atomic: a withdrawal never races an apply ----

test("a withdrawal during the bridge's apply fails: the sender learns the answer was applied (allow-once)", () => {
  const r = root();
  const sent: BridgeSend[] = [];
  const n = submitAnswer(r, KEY, { approvalId: "a1", decision: "allow", source: "cli" });
  let withdrawn: boolean | null = null;
  const inner = bridgeApplier(() => ["a1"], (c) => sent.push(c));
  drainInbox(r, KEY, (req) => {
    withdrawn = withdrawRequest(r, KEY, n);
    return inner(req);
  });
  assert.equal(withdrawn, false, "a claimed request cannot be withdrawn");
  assert.deepEqual(sent, [{ cmd: "approve", id: "a1" }]);
  assert.deepEqual(readAck(r, KEY, n), { status: "applied", reason: "allowed once" });
});

test("a withdrawal during the bridge's apply fails for a message too", () => {
  const r = root();
  const sent: BridgeSend[] = [];
  const n = submitMessage(r, KEY, { text: "hi", source: "cli" });
  let withdrawn: boolean | null = null;
  const inner = bridgeApplier(() => [], (c) => sent.push(c), () => false);
  drainInbox(r, KEY, (req) => {
    withdrawn = withdrawRequest(r, KEY, n);
    return inner(req);
  });
  assert.equal(withdrawn, false);
  assert.equal(sent.length, 1);
  assert.equal(readAck(r, KEY, n)?.status, "applied");
});

test("a withdrawn request is never applied, prompt or answer", () => {
  const r = root();
  const sent: BridgeSend[] = [];
  const a = submitAnswer(r, KEY, { approvalId: "a1", decision: "allow", source: "cli" });
  const m = submitMessage(r, KEY, { text: "hi", source: "cli" });
  assert.equal(withdrawRequest(r, KEY, a), true);
  assert.equal(withdrawRequest(r, KEY, m), true);
  assert.equal(drainInbox(r, KEY, bridgeApplier(() => ["a1"], (c) => sent.push(c), () => false)), 0);
  assert.deepEqual(sent, []);
});

test("a message held back by a running turn stays withdrawable", () => {
  const r = root();
  const sent: BridgeSend[] = [];
  const n = submitMessage(r, KEY, { text: "later", source: "cli" });
  drainInbox(r, KEY, bridgeApplier(() => [], (c) => sent.push(c), () => true));
  assert.equal(withdrawRequest(r, KEY, n), true, "put back unclaimed");
  drainInbox(r, KEY, bridgeApplier(() => [], (c) => sent.push(c), () => false));
  assert.deepEqual(sent, []);
});

test("takeBack: withdrawn when unclaimed, the bridge's ack when it raced the withdrawal", async () => {
  const r = root();
  const n1 = submitAnswer(r, KEY, { approvalId: "a1", decision: "deny", source: "cli" });
  assert.equal(await takeBack(r, KEY, n1, 200, 10), "withdrawn");
  const n2 = submitAnswer(r, KEY, { approvalId: "a1", decision: "deny", source: "cli" });
  const dir = inboxDir(r, KEY);
  // Claimed by a bridge that acknowledges shortly after.
  fs.renameSync(path.join(dir, `${n2}.json`), path.join(dir, `${n2}.taken`));
  setTimeout(() => fs.writeFileSync(path.join(dir, `${n2}.ack`), JSON.stringify({ status: "applied", reason: "denied" })), 30);
  assert.deepEqual(await takeBack(r, KEY, n2, 500, 10), { status: "applied", reason: "denied" });
});
