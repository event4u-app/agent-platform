// The owner card and the quote check over owner turns (harness roadmap 4.6,
// 8.4): what the card says per class, the reach of "always", and the turns the
// owner did not type, which never satisfy the quote check for class C.
import { test } from "node:test";
import assert from "node:assert/strict";

import { checkOwnerQuote, claudeReach, countsAsOwner, intendQuote, lossFromStatus, ownerCard, parseStatusZ, type OwnerTurn } from "../src/approvals.js";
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
  const loss = lossFromStatus(["build"], "?? build/a.txt\0?? build/b.txt\0 M src/x.ts\0");
  const after = card("Bash", { command: "rm -rf build" }, { loss });
  assert.equal(after.lossState, "computed");
  assert.deepEqual(after.loss, { untracked: 2, modified: 0, orphanedCommits: 0, stashEntries: 0, planDestroy: 0, statement: null, outward: false });
  assert.equal(after.undoable, "no");
  // Status showing nothing under build: no loss, a change git or the build brings back.
  const none = card("Bash", { command: "rm -rf build" }, { loss: lossFromStatus(["build"], " M src/x.ts\0") });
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
  assert.equal(claudeReach([{ type: "setMode", mode: "plan", destination: "session" }, { type: "addRules", destination: "userSettings" }]), "user", "the widest one");
  assert.equal(claudeReach([{ destination: "session" }]), null, "no type: a shape this does not know (3.2)");
  assert.equal(claudeReach([{ destination: "somewhereNew" }]), null);
  assert.equal(claudeReach(undefined), null);
  assert.equal(claudeReach([]), null);
  assert.equal(claudeReach([{ type: "brandNewShape", destination: "session" }]), null, "an unknown shape: its reach cannot be said (3.2)");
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

// ---- the status probe: NUL-separated, ignored files included ----

test("git status -z: names with spaces, quotes or non-ASCII come unquoted; a rename's origin is skipped; anything else does not parse", () => {
  assert.deepEqual(parseStatusZ('?? build/caf\u00e9 "x".txt\0R  new.ts\0old.ts\0!! build/.env\0'), [
    { code: "??", path: 'build/caf\u00e9 "x".txt' },
    { code: "R ", path: "new.ts" },
    { code: "!!", path: "build/.env" },
  ]);
  assert.deepEqual(parseStatusZ(""), []);
  assert.throws(() => parseStatusZ("garbage"));
  assert.throws(() => parseStatusZ("R  new.ts\0"), "a rename without its origin");
});

test("an ignored file under the target is a loss, never no loss (git cannot bring it back)", () => {
  const loss = lossFromStatus(["build"], "!! build/.env\0!! node_modules/x.js\0");
  assert.equal(loss.untracked.length, 1);
  const c = card("Bash", { command: "rm -rf build" }, { loss });
  assert.equal(c.lossState, "computed");
  assert.equal(c.undoable, "no");
  // An ignored folder holding the target: the target's files are ignored too.
  assert.equal(lossFromStatus(["build/out"], "!! build/\0").untracked.length, 1);
});

// ---- 8.4: text the agent echoed or replayed, not sent from Nexus ----

test("8.4 an echoed or replayed user turn never satisfies the quote check for class C", () => {
  const echoed: OwnerTurn = { text: `please ${SENTENCE}`, echoed: true };
  const r = checkOwnerQuote(SENTENCE, [echoed], "C");
  assert.equal(r.found, false);
  assert.equal(r.echoed, true);
  assert.match(r.reason ?? "", /not sent from Agent Nexus/);
  const c = card("Bash", { command: "rm -rf build" }, { quote: SENTENCE, turns: [echoed] });
  assert.equal(c.quote?.found, false);
  assert.ok(c.doubt.includes("quote-not-typed"));
  assert.notEqual(c.shadow, "run");
  // Below class C the quote check does not decide.
  assert.equal(checkOwnerQuote(SENTENCE, [echoed], "B").found, true);
  // The same sentence also typed and sent from Nexus counts.
  assert.equal(checkOwnerQuote(SENTENCE, [echoed, { text: SENTENCE }], "C").found, true);
});

test("8.4 an interposer for an echoing bridge counts only turns Nexus recorded as sent", () => {
  const ix = new ApprovalInterposer({ agent: "acp", key: () => "k", cwd: "/w", write: () => {}, status: (_c, done) => done(null), echoes: true });
  ix.sent("local-1");
  ix.observe({ t: "turn", id: "local-1", at: "2026-12-01T00:00:00Z" });
  ix.observe({ t: "message", id: "local-1", role: "user", text: "hello", images: 0 });
  // The provider echoes a prompt Nexus never sent (a remote or MCP prompt, a replay).
  ix.observe({ t: "turn", id: "acp-user-1", at: null });
  ix.observe({ t: "message", id: "acp-user-1", role: "user", text: `please ${SENTENCE}`, images: 0 });
  ix.observe({ t: "message", id: "acp-user-2", role: "user", text: "no turn event before me", images: 0 });
  assert.deepEqual(ix.ownerTurns.map((t) => [t.text, t.echoed === true]), [["hello", false], [`please ${SENTENCE}`, true], ["no turn event before me", true]]);
  ix.observe({ t: "tool.started", id: "t1", name: "Bash", summary: "", input: { command: `agent-config intend --quote "${SENTENCE}"` }, parentToolId: null });
  assert.equal(ix.request("r1", "Bash", "rm -rf build", { command: "rm -rf build" }, null)!.quote?.found, false);
  // A sent turn keeps the input mode recorded at send time.
  ix.sent("local-2", { mode: "remote", seen: true });
  ix.observe({ t: "turn", id: "local-2", at: "2026-12-01T00:00:01Z", input: { mode: "remote", seen: true } });
  ix.observe({ t: "message", id: "local-2", role: "user", text: "x", images: 0 });
  assert.deepEqual(ix.ownerTurns.at(-1), { text: "x", input: { mode: "remote", seen: true } });
});

test("statusPaths compares a Windows drive path and a short-name or symlinked folder by one spelling", async () => {
  const { canonicalPath, realFolder } = await import("../src/approvals.js");
  assert.equal(canonicalPath("c:\\Users\\me\\repo\\"), "C:/Users/me/repo");
  assert.equal(canonicalPath("/var/x/"), "/var/x");
  assert.equal(realFolder("C:\\Users\\RUNNER~1\\repo", () => "C:\\Users\\runneradmin\\repo"), "C:/Users/runneradmin/repo");
  assert.equal(realFolder("/nope", () => { throw new Error("ENOENT"); }), "/nope");
});
