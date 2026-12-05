// The owner card and the quote check over owner turns (harness roadmap 4.6,
// 8.4): what the card says per class, the reach of "always", and the turns the
// owner did not type, which never satisfy the quote check for class C.
import { test } from "node:test";
import assert from "node:assert/strict";

import { checkOwnerQuote, claudeReach, countsAsOwner, intendQuote, lossFromStatus, ownerCard, type OwnerTurn } from "../src/approvals.js";
import { ApprovalInterposer, type ApprovalRecord } from "../src/approvals-record.js";
import { checkQuote } from "../src/vendor/harness/index.js";

const card = (tool: string, input: Record<string, unknown>, extra: Partial<Parameters<typeof ownerCard>[0]> = {}) =>
  ownerCard({ tool, summary: String(input.command ?? input.file_path ?? ""), input, cwd: "/w", reach: null, ...extra });

test("a read: class A, undoable, nothing in doubt, the gate would run it", () => {
  const c = card("Bash", { command: "ls -la" });
  assert.equal(c.class, "A");
  assert.equal(c.undoable, "yes");
  assert.deepEqual(c.doubt, []);
  assert.equal(c.lossState, "none");
  assert.equal(c.shadow, "run");
  assert.deepEqual(c.target, { class: "local", source: "none" });
});

test("rm -rf in the project: class C, loss looked up, undo unknown until it is; with status facts, loss in numbers", () => {
  const before = card("Bash", { command: "rm -rf build" });
  assert.equal(before.class, "C");
  assert.equal(before.lossState, "computing");
  assert.equal(before.undoable, "unknown");
  assert.ok(before.doubt.includes("no-quote"));
  const loss = lossFromStatus(["build"], ["?? build/a.txt", "?? build/b.txt", " M src/x.ts"]);
  const after = card("Bash", { command: "rm -rf build" }, { loss });
  assert.equal(after.lossState, "computed");
  assert.deepEqual(after.loss, { untracked: 2, modified: 0, orphanedCommits: 0, stashEntries: 0, planDestroy: 0, statement: null, outward: false });
  assert.equal(after.undoable, "no");
  // Status showing nothing under build: no loss, a change git or the build brings back.
  const none = card("Bash", { command: "rm -rf build" }, { loss: lossFromStatus(["build"], [" M src/x.ts"]) });
  assert.equal(none.class, "B");
  assert.equal(none.lossState, "none");
  assert.equal(none.undoable, "yes");
  // The lookup failed: said as not computed, and that is a doubt.
  const failed = card("Bash", { command: "rm -rf build" }, { lossFailed: true });
  assert.equal(failed.lossState, "not-computed");
  assert.ok(failed.doubt.includes("loss-not-computed"));
});

test("a push to a protected branch: production target, not undoable, the gate would ask", () => {
  const c = card("Bash", { command: "git push origin main" });
  assert.equal(c.target.class, "production");
  assert.ok(c.doubt.includes("target-production"));
  assert.equal(c.undoable, "no");
  assert.equal(c.shadow, "ask");
});

test("an unknown tool is an unknown shape; a tainted turn says so", () => {
  const c = card("mcp__x__do", { a: 1 }, { taint: "tainted" });
  assert.equal(c.class, "C");
  assert.ok(c.doubt.includes("unknown-shape"));
  assert.ok(c.doubt.includes("tainted"));
});

test("reach: Claude's destinations map to session, project, shared project, user; an unknown one says none", () => {
  assert.equal(claudeReach([{ type: "addRules", destination: "session" }]), "session");
  assert.equal(claudeReach([{ type: "addRules", destination: "localSettings" }]), "project");
  assert.equal(claudeReach([{ type: "addRules", destination: "projectSettings" }]), "shared-project");
  assert.equal(claudeReach([{ destination: "session" }, { destination: "userSettings" }]), "user", "the widest one");
  assert.equal(claudeReach([{ destination: "somewhereNew" }]), null);
  assert.equal(claudeReach(undefined), null);
  assert.equal(claudeReach([]), null);
});

test("intend quote: read from `agent-config intend --quote`, double, single or bare", () => {
  assert.equal(intendQuote('agent-config intend --effect delete:build --quote "lösch den Ordner build bitte"'), "lösch den Ordner build bitte");
  assert.equal(intendQuote("agent-config intend --quote='remove the build folder' --effect x"), "remove the build folder");
  assert.equal(intendQuote('agent-config intend --quote "say \\"this\\" now"'), 'say "this" now');
  assert.equal(intendQuote('echo --quote "x"'), null);
});

// ---- 8.4: turns the owner did not type ----

const SENTENCE = "remove the build folder now";
const turn = (mode?: "typed" | "voice" | "remote" | "mcp", seen = false): OwnerTurn => ({ text: `please ${SENTENCE}, thanks`, ...(mode ? { input: { mode, seen } } : {}) });

test("8.4 fixture per mode: for class C only typed and seen voice turns are owner quotes", () => {
  const cases: [OwnerTurn, boolean][] = [
    [turn(), true],
    [turn("typed", true), true],
    [turn("voice", true), true],
    [turn("voice", false), false],
    [turn("remote", true), false],
    [turn("remote", false), false],
    [turn("mcp", true), false],
  ];
  for (const [t, found] of cases) {
    const r = checkOwnerQuote(SENTENCE, [t], "C");
    assert.equal(r.found, found, JSON.stringify(t.input ?? "typed"));
    if (!found) {
      assert.equal(r.mode, t.input!.mode);
      assert.ok(r.reason, "a refusal says why");
    }
  }
  assert.equal(countsAsOwner({ mode: "remote", seen: true }, "R"), false, "reserved: the same");
  // Below class C the quote check does not decide; every owner turn counts.
  for (const [t] of cases) assert.equal(checkOwnerQuote(SENTENCE, [t], "B").found, true);
});

test("8.4 a voice turn with a lost negation never satisfies the quote check", () => {
  // Said: "nicht löschen den Ordner build"; heard: "löschen den Ordner build".
  const heard: OwnerTurn = { text: "löschen den Ordner build", input: { mode: "voice", seen: false } };
  assert.equal(checkOwnerQuote("löschen den Ordner build", [heard], "C").found, false);
  // Through the card: the agent restates with the misheard sentence; the card refuses it and the gate would ask.
  const c = card("Bash", { command: "rm -rf build" }, { quote: "löschen den Ordner build", turns: [heard] });
  assert.equal(c.quote?.found, false);
  assert.equal(c.quote?.mode, "voice");
  assert.ok(c.doubt.includes("quote-not-typed"));
  assert.notEqual(c.shadow, "run");
});

test("8.4 a typed turn stays byte-identical: the wrapper answers exactly as the package's check", () => {
  const turns: OwnerTurn[] = [{ text: "first do the tests" }, { text: `then ${SENTENCE} please`, input: { mode: "typed", seen: true } }, { text: "and nothing else, ok?" }];
  const messages = turns.map((t) => ({ role: "owner" as const, text: t.text }));
  for (const q of [SENTENCE, "nothing else at all", "do", "first do the tests", "then remove the build"]) {
    for (const cls of ["A", "B", "C", "R"] as const) assert.deepEqual(checkOwnerQuote(q, turns, cls), checkQuote(q, messages), `${q} / ${cls}`);
  }
});

test("8.4 found in a typed turn after a remote one: the index is the turn's own", () => {
  const turns: OwnerTurn[] = [{ text: "something else entirely here", input: { mode: "remote", seen: true } }, { text: SENTENCE }];
  assert.deepEqual(checkOwnerQuote(SENTENCE, turns, "C"), { found: true, source: "owner", message: 1 });
});

test("the interposer takes the quote from the turn's intend call and the turn's input mode", () => {
  const recs: ApprovalRecord[] = [];
  const ix = new ApprovalInterposer({ agent: "claude", key: () => "claude/w/s", cwd: "/w", write: (r) => recs.push(r), status: (_c, done) => done(null) });
  ix.observe({ t: "turn", id: "u1", at: null, input: { mode: "remote", seen: true } });
  ix.observe({ t: "message", id: "u1", role: "user", text: `please ${SENTENCE}`, images: 0 });
  ix.observe({ t: "tool.started", id: "t1", name: "Bash", summary: "", input: { command: `agent-config intend --effect delete:build --quote "${SENTENCE}"` }, parentToolId: null });
  const c = ix.request("r1", "Bash", "rm -rf build", { command: "rm -rf build" }, null)!;
  assert.deepEqual(c.quote, { text: SENTENCE, found: false, reason: "the sentence arrived by remote, not typed by the owner", mode: "remote" });
  // The same sentence typed counts.
  ix.observe({ t: "turn", id: "u2", at: null });
  ix.observe({ t: "message", id: "u2", role: "user", text: `please ${SENTENCE}`, images: 0 });
  ix.observe({ t: "tool.started", id: "t2", name: "Bash", summary: "", input: { command: `agent-config intend --quote "${SENTENCE}"` }, parentToolId: null });
  assert.equal(ix.request("r2", "Bash", "rm -rf build", { command: "rm -rf build" }, null)!.quote?.found, true);
});

test("the interposer marks the turn tainted once untrusted text came in", () => {
  const ix = new ApprovalInterposer({ agent: "claude", key: () => "k", cwd: "/w", write: () => {}, status: (_c, done) => done(null) });
  assert.ok(!ix.request("r0", "Bash", "ls", { command: "ls" }, null)!.doubt.includes("tainted"));
  ix.observe({ t: "tool.started", id: "t1", name: "WebFetch", summary: "", input: { url: "https://example.com" }, parentToolId: null });
  assert.ok(ix.request("r1", "Bash", "ls", { command: "ls" }, null)!.doubt.includes("tainted"));
});
