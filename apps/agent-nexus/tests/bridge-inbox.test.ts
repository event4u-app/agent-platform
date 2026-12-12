import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { bridgeApplier, clipBlobPath, drainInbox, dropAck, INBOX_MAX_AGE_MS, inboxDir, readAck, REQUEST_MAX_BYTES, submitAnswer, submitDraft, submitMessage, takeBack, waitAck, withdrawRequest, type BridgeSend, type DraftOut } from "../src/bridge/inbox.js";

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

// ---- a draft for the composer (clips C7, step 4.1) ----

const SHA = "a".repeat(64);
const blobOf = (r: string, c = "a") => path.join(r, "clips", "blobs", c.repeat(64));
/** A stored clip blob of `r` (the bridge only takes one that is really there); its real path. */
const storeBlob = (r: string, c = "a"): string => {
  fs.mkdirSync(path.dirname(blobOf(r, c)), { recursive: true });
  fs.writeFileSync(blobOf(r, c), "png");
  return fs.realpathSync.native(blobOf(r, c));
};
/** The bridge's applier for drafts, with its own blob lookup, as `agent-nexus bridge` builds it. */
const draftApplier = (r: string, drafts: DraftOut[], sent: BridgeSend[] = [], busy = false) => bridgeApplier(() => [], (c) => sent.push(c), () => busy, (d) => drafts.push(d), (sha) => clipBlobPath(r, sha));

test("a draft goes to the composer only: never sent, not held back by a running turn; the request file is gone after the ack", () => {
  const r = root();
  const blob = storeBlob(r);
  const sent: BridgeSend[] = [];
  const drafts: DraftOut[] = [];
  const n = submitDraft(r, KEY, { text: "line one\nline two", attachments: [{ sha256: SHA, name: "shot.png" }], source: "cli" });
  const dir = inboxDir(r, KEY);
  if (process.platform !== "win32") {
    assert.equal(fs.statSync(dir).mode & 0o777, 0o700, "the inbox folder is the user's only");
    assert.equal(fs.statSync(path.join(dir, `${n}.json`)).mode & 0o777, 0o600, "the request file is the user's only");
  }
  assert.doesNotMatch(fs.readFileSync(path.join(dir, `${n}.json`), "utf8"), /blobs/, "the request carries the digest, never a path");
  assert.equal(drainInbox(r, KEY, draftApplier(r, drafts, sent, true)), 1);
  assert.deepEqual(sent, [], "no turn, no approval");
  assert.deepEqual(drafts, [{ text: "line one\nline two", attachments: [{ path: blob, name: "shot.png" }] }]);
  assert.deepEqual(readAck(r, KEY, n), { status: "applied", reason: "handed to the chat window, not sent" });
  assert.deepEqual(fs.readdirSync(dir).filter((f) => !f.endsWith(".ack")), [], "the request (and its claim) are removed");
  dropAck(r, KEY, n);
  assert.deepEqual(fs.readdirSync(dir), [], "the acknowledgement goes once read");
});

test("a draft still waiting after 120 s is reported expired and never put in", () => {
  const r = root();
  const drafts: DraftOut[] = [];
  const n = submitDraft(r, KEY, { text: "late", source: "cli" }, new Date(Date.now() - INBOX_MAX_AGE_MS - 1_000));
  drainInbox(r, KEY, draftApplier(r, drafts));
  assert.deepEqual(drafts, []);
  assert.equal(readAck(r, KEY, n)?.status, "expired");
});

test("submitDraft refuses before writing: empty, too long, a credential, an attachment that is not a clip blob", () => {
  const r = root();
  const dir = inboxDir(r, KEY);
  assert.throws(() => submitDraft(r, KEY, { text: "  ", source: "cli" }), /nothing to put/);
  assert.throws(() => submitDraft(r, KEY, { text: "x".repeat(64 * 1024 + 1), source: "cli" }), /too long/);
  assert.throws(() => submitDraft(r, KEY, { text: "-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEA\n-----END RSA PRIVATE KEY-----", source: "cli" }), (e: Error) => !e.message.includes("MIIEow"));
  assert.throws(() => submitDraft(r, KEY, { text: "", attachments: [{ sha256: "A".repeat(64), name: "x.png" }], source: "cli" }), /not a clip/);
  assert.throws(() => submitDraft(r, KEY, { text: "", attachments: [{ sha256: "../" + "a".repeat(61), name: "x.png" }], source: "cli" }), /not a clip/);
  assert.throws(() => submitDraft(r, KEY, { text: "", attachments: [{ sha256: SHA, name: "x.png" }], source: "cli" }), /not a clip/, "no such blob in the store");
  assert.equal(fs.existsSync(dir), false, "nothing was written");
});

test("a planted draft pointing outside the clip blobs, or with a non-string text, is invalid and never reaches the composer", () => {
  const r = root();
  const dir = inboxDir(r, KEY);
  fs.mkdirSync(dir, { recursive: true });
  const at = new Date().toISOString();
  const outside = "56".repeat(16);
  fs.writeFileSync(path.join(dir, `${outside}.json`), JSON.stringify({ kind: "draft", text: "", attachments: [{ path: "/etc/passwd", name: "p" }], source: "cli", at }));
  const noText = "78".repeat(16);
  fs.writeFileSync(path.join(dir, `${noText}.json`), JSON.stringify({ kind: "draft", text: 5, source: "cli", at }));
  const drafts: DraftOut[] = [];
  drainInbox(r, KEY, draftApplier(r, drafts));
  assert.deepEqual(drafts, []);
  assert.equal(readAck(r, KEY, outside)?.reason, "not a valid request");
  assert.equal(readAck(r, KEY, noText)?.reason, "not a valid request");
});

test("a draft names its image by digest only: a planted path, even one that resolves into the blobs folder, is invalid", () => {
  const r = root();
  storeBlob(r);
  fs.mkdirSync(path.join(r, "alias"));
  const dir = inboxDir(r, KEY);
  fs.mkdirSync(dir, { recursive: true });
  const at = new Date().toISOString();
  const lexical = "9a".repeat(16);
  fs.writeFileSync(path.join(dir, `${lexical}.json`), JSON.stringify({ kind: "draft", text: "", attachments: [{ path: path.join(r, "alias", "..", "clips", "blobs", SHA), name: "p" }], source: "cli", at }));
  const both = "9b".repeat(16);
  fs.writeFileSync(path.join(dir, `${both}.json`), JSON.stringify({ kind: "draft", text: "", attachments: [{ sha256: SHA, path: "/etc/passwd", name: "p" }], source: "cli", at }));
  const drafts: DraftOut[] = [];
  drainInbox(r, KEY, draftApplier(r, drafts));
  assert.equal(readAck(r, KEY, lexical)?.reason, "not a valid request");
  assert.equal(drafts.length, 1, "the digest is used, the planted path ignored");
  assert.deepEqual(drafts[0]!.attachments, [{ path: fs.realpathSync.native(blobOf(r)), name: "p" }]);
});

test("clipBlobPath: only a regular file reached without a link; a linked blob, a linked blobs folder or a folder is refused", (t) => {
  const r = root();
  const blob = storeBlob(r);
  assert.equal(clipBlobPath(r, SHA), blob);
  assert.equal(clipBlobPath(r, "A".repeat(64)), null);
  assert.equal(clipBlobPath(r, "b".repeat(64)), null, "not in the store");
  fs.mkdirSync(blobOf(r, "c"));
  assert.equal(clipBlobPath(r, "c".repeat(64)), null, "a folder is not a blob");
  const secret = path.join(r, "secret.png");
  fs.writeFileSync(secret, "nope");
  try {
    fs.symlinkSync(secret, blobOf(r, "d"));
  } catch {
    return t.skip("no symlinks here");
  }
  assert.equal(clipBlobPath(r, "d".repeat(64)), null, "a link in the blobs folder is not a blob");
  // The whole blobs folder swapped for a link (a junction on Windows) to somewhere else.
  const r2 = root();
  const elsewhere = path.join(r2, "elsewhere");
  fs.mkdirSync(elsewhere);
  fs.writeFileSync(path.join(elsewhere, SHA), "png");
  fs.mkdirSync(path.join(r2, "clips"));
  fs.symlinkSync(elsewhere, path.join(r2, "clips", "blobs"), "junction");
  assert.equal(clipBlobPath(r2, SHA), null, "a linked blobs folder is not the store");
});

test("a draft whose blob is no longer a plain blob when the bridge decides is rejected, nothing put in", (t) => {
  const r = root();
  storeBlob(r);
  const n = submitDraft(r, KEY, { text: "", attachments: [{ sha256: SHA, name: "shot.png" }], source: "cli" });
  fs.rmSync(blobOf(r));
  const secret = path.join(r, "secret.png");
  fs.writeFileSync(secret, "nope");
  try {
    fs.symlinkSync(secret, blobOf(r));
  } catch {
    return t.skip("no symlinks here");
  }
  const drafts: DraftOut[] = [];
  drainInbox(r, KEY, draftApplier(r, drafts));
  assert.deepEqual(drafts, []);
  assert.equal(readAck(r, KEY, n)?.status, "rejected");
});

test("a request file over the size cap is refused unread and removed, for every kind", () => {
  const r = root();
  const dir = inboxDir(r, KEY);
  fs.mkdirSync(dir, { recursive: true });
  const at = new Date().toISOString();
  const big = "ab".repeat(16);
  // An answer that would apply (its reason is cut to REASON_MAX) but whose file is over the cap.
  fs.writeFileSync(path.join(dir, `${big}.json`), JSON.stringify({ kind: "answer", approvalId: "a1", decision: "deny", reason: "x".repeat(REQUEST_MAX_BYTES), source: "cli", at }));
  const sent: BridgeSend[] = [];
  drainInbox(r, KEY, bridgeApplier(() => ["a1"], (c) => sent.push(c)));
  assert.deepEqual(sent, [], "never applied");
  assert.equal(readAck(r, KEY, big)?.reason, "not a valid request");
  assert.deepEqual(fs.readdirSync(dir).filter((f) => !f.endsWith(".ack")), [], "the oversized file is gone");
  // The cap leaves room for the largest real request: a message of MESSAGE_MAX characters that all need escaping.
  const n = submitMessage(r, KEY, { text: "a" + "\x01".repeat(64 * 1024 - 1), source: "cli" });
  const delivered: BridgeSend[] = [];
  drainInbox(r, KEY, bridgeApplier(() => [], (c) => delivered.push(c), () => false));
  assert.equal(readAck(r, KEY, n)?.status, "applied");
  assert.equal(delivered.length, 1);
});

// Store-root 3.1: the poller lists, claims, acks and removes only inside the root.
const realRoot = () => fs.realpathSync.native(root());
const requestBody = (text: string) => JSON.stringify({ kind: "message", text, source: "planted", at: new Date().toISOString() });
const filesUnder = (d: string): string[] =>
  fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? filesUnder(path.join(d, e.name)) : [path.join(d, e.name)]));

test("store-root 3.1: a chat folder that is a link is not drained: nothing behind it is applied, acked or removed", () => {
  const r = realRoot();
  const elsewhere = realRoot();
  const nonce = "cd".repeat(16);
  fs.writeFileSync(path.join(elsewhere, `${nonce}.json`), requestBody("planted elsewhere"));
  const dir = inboxDir(r, KEY);
  fs.mkdirSync(path.dirname(dir), { recursive: true });
  fs.symlinkSync(elsewhere, dir, "junction");
  const applied: string[] = [];
  assert.equal(drainInbox(r, KEY, (x) => (applied.push(x.kind), { status: "applied", reason: "ok" })), 0);
  assert.deepEqual(applied, []);
  assert.deepEqual(fs.readdirSync(elsewhere), [`${nonce}.json`], "the planted request stays as it was, no ack beside it");
  assert.equal(readAck(r, KEY, nonce), null);
  dropAck(r, KEY, nonce);
  assert.equal(withdrawRequest(r, KEY, nonce), false, "a withdrawal deletes nothing behind the link");
  assert.deepEqual(fs.readdirSync(elsewhere), [`${nonce}.json`]);
});

test("store-root 3.1: a parent of the chat folder that is a link is not drained", () => {
  const r = realRoot();
  const elsewhere = realRoot();
  const nonce = "ce".repeat(16);
  const planted = path.join(elsewhere, "inbox", path.basename(inboxDir(r, KEY)));
  fs.mkdirSync(planted, { recursive: true });
  fs.writeFileSync(path.join(planted, `${nonce}.json`), requestBody("planted under a linked bridge/"));
  fs.symlinkSync(elsewhere, path.join(r, "bridge"), "junction");
  const applied: string[] = [];
  assert.equal(drainInbox(r, KEY, (x) => (applied.push(x.kind), { status: "applied", reason: "ok" })), 0);
  assert.deepEqual(applied, []);
  assert.deepEqual(fs.readdirSync(planted), [`${nonce}.json`]);
});

test("store-root 3.1: a chat folder swapped for a link during a drain: nothing more is claimed or applied there, no ack lands behind it", (t) => {
  if (process.platform === "win32") return t.skip("renaming a folder Windows holds open for the listing fails there; the swap cannot be staged");
  const r = realRoot();
  const elsewhere = realRoot();
  const first = submitMessage(r, KEY, { text: "first", source: "cli" });
  const dir = inboxDir(r, KEY);
  // The second request, oldest-first order: written later, given a later mtime.
  const second = submitMessage(r, KEY, { text: "second", source: "cli" });
  const later = new Date(Date.now() + 5_000);
  fs.utimesSync(path.join(dir, `${second}.json`), later, later);
  // What the swapped-in link offers under the second's name.
  fs.writeFileSync(path.join(elsewhere, `${second}.json`), requestBody("planted under the same name"));
  const applied: string[] = [];
  const n = drainInbox(r, KEY, (x) => {
    applied.push(x.kind === "message" ? x.text : x.kind);
    if (applied.length === 1) {
      fs.renameSync(dir, `${dir}.moved`);
      fs.symlinkSync(elsewhere, dir, "junction");
    }
    return { status: "applied", reason: "ok" };
  });
  assert.deepEqual(applied, ["first"], "only the request taken before the swap is applied");
  assert.equal(n, 0, "its ack could not be stored inside the root, so nothing counts as taken");
  assert.deepEqual(fs.readdirSync(elsewhere).sort(), [`${second}.json`], "behind the link: no claim, no ack, nothing removed");
  assert.ok(!filesUnder(elsewhere).some((f) => f.endsWith(".ack") || f.endsWith(".taken")));
  void first;
});

test("store-root 3.1: an acknowledgement behind a linked chat folder is neither read nor removed", () => {
  const r = realRoot();
  const elsewhere = realRoot();
  const nonce = "cf".repeat(16);
  fs.writeFileSync(path.join(elsewhere, `${nonce}.ack`), JSON.stringify({ status: "applied", reason: "planted" }));
  const dir = inboxDir(r, KEY);
  fs.mkdirSync(path.dirname(dir), { recursive: true });
  fs.symlinkSync(elsewhere, dir, "junction");
  assert.equal(readAck(r, KEY, nonce), null);
  dropAck(r, KEY, nonce);
  assert.deepEqual(fs.readdirSync(elsewhere), [`${nonce}.ack`]);
});
