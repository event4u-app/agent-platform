import { test } from "node:test";
import assert from "node:assert/strict";

import { ambiguousText, continueAction, continueArgs, folderSessions, parseContinueFlags, pickFrom, resolveRef, type RefCandidate } from "../src/session-ref.js";
import type { Lease } from "../src/host/lease.js";

// road-to-one-session-behind-every-door Phase 2 (S-D5): a session is named by
// `last`, a unique id prefix or its title; more than one match is a numbered
// list, never a guess; `last` is taken only at the keyboard.

const HERE = "/code/app";
const c = (key: string, over: Partial<RefCandidate> = {}): RefCandidate => {
  const [provider, account, sessionId] = key.split("/");
  return { key, provider: provider!, account: account!, sessionId: sessionId!, cwd: HERE, title: null, activeMs: 1_000, ...over };
};
const cands: RefCandidate[] = [
  c("claude/work/7f3c2a91-0001", { title: "Fix the login page", activeMs: 5_000 }),
  c("codex/home/7f3c2a91-0002", { title: null, activeMs: 9_000 }),
  c("claude/home/abcd0000-0003", { title: "Login rewrite", activeMs: 3_000, cwd: "/elsewhere" }),
  c("claude/work/beef0000-0004", { title: "Release notes", activeMs: 7_000 }),
];
const keys = (r: ReturnType<typeof resolveRef>) => ("matches" in r ? r.matches.map((m) => m.key) : []);
const at = { folder: HERE, interactive: true };

test("`last` is the newest session of this folder, across accounts and providers", () => {
  const r = resolveRef("last", cands, at);
  assert.equal(r.kind, "match");
  assert.deepEqual(keys(r), ["codex/home/7f3c2a91-0002"]);
  assert.deepEqual(keys(resolveRef("last", cands, { ...at, folder: "/elsewhere" })), ["claude/home/abcd0000-0003"]);
});

test("`last` without a keyboard is refused with the reason, never guessed", () => {
  const r = resolveRef("last", cands, { ...at, interactive: false });
  assert.equal(r.kind, "refused");
  assert.match((r as { reason: string }).reason, /only at the keyboard/);
  assert.match((r as { reason: string }).reason, /id/);
});

test("`last` in a folder no session ran in names the folder", () => {
  const r = resolveRef("last", cands, { ...at, folder: "/nowhere" });
  assert.equal(r.kind, "none");
  assert.match((r as { reason: string }).reason, /\/nowhere/);
});

test("a unique id prefix names one session", () => {
  assert.deepEqual(keys(resolveRef("beef", cands, at)), ["claude/work/beef0000-0004"]);
  assert.deepEqual(keys(resolveRef("7f3c2a91-0001", cands, at)), ["claude/work/7f3c2a91-0001"], "an exact id is a match too");
});

test("a prefix two sessions share is a numbered list", () => {
  const r = resolveRef("7f3c", cands, at);
  assert.equal(r.kind, "ambiguous");
  assert.deepEqual(keys(r).sort(), ["claude/work/7f3c2a91-0001", "codex/home/7f3c2a91-0002"]);
  const text = ambiguousText("7f3c", (r as { matches: RefCandidate[] }).matches);
  assert.match(text, /"7f3c" matches 2 sessions/);
  assert.match(text, /^ {2}1\. codex\/home\/7f3c2a91-0002/m, "newest first, numbered");
  assert.match(text, /^ {2}2\. claude\/work\/7f3c2a91-0001 {2}Fix the login page/m);
});

test("one id in several accounts (shared history) is one session, not an ambiguity", () => {
  const shared = [c("claude/work/aaaa1111"), c("claude/home/aaaa1111", { activeMs: 2_000 })];
  const r = resolveRef("aaaa", shared, at);
  assert.equal(r.kind, "match");
  assert.deepEqual(keys(r), ["claude/home/aaaa1111", "claude/work/aaaa1111"]);
});

test("a title names a session: exact first, then a unique part, case does not matter", () => {
  assert.deepEqual(keys(resolveRef("release notes", cands, at)), ["claude/work/beef0000-0004"]);
  assert.deepEqual(keys(resolveRef("rewrite", cands, at)), ["claude/home/abcd0000-0003"]);
  const r = resolveRef("login", cands, at);
  assert.equal(r.kind, "ambiguous", "two titles hold the word");
  assert.deepEqual(keys(r).sort(), ["claude/home/abcd0000-0003", "claude/work/7f3c2a91-0001"]);
  assert.deepEqual(keys(resolveRef("Fix the login page", cands, at)), ["claude/work/7f3c2a91-0001"], "an exact title wins over a part of another");
});

test("a full key and an unknown id pass through to the command as typed", () => {
  assert.equal(resolveRef("claude/work/zzzz9999", cands, at).kind, "pass");
  assert.equal(resolveRef("0123-unknown", cands, at).kind, "pass", "the vault may still know it");
});

test("a ref that matches nothing goes to the command as typed, whose own check speaks", () => {
  assert.equal(resolveRef("no such words", cands, at).kind, "pass");
  assert.equal(resolveRef("../../x", cands, at).kind, "pass", "a traversal id meets the command's validator");
});

test("the sessions of this folder, newest first", () => {
  assert.deepEqual(folderSessions(cands, HERE).map((x) => x.key), ["codex/home/7f3c2a91-0002", "claude/work/beef0000-0004", "claude/work/7f3c2a91-0001"]);
});

test("the picker takes a number in range, nothing else", () => {
  const list = folderSessions(cands, HERE);
  assert.equal(pickFrom(list, "2")?.key, "claude/work/beef0000-0004");
  for (const bad of ["0", "4", "", "x", "1.5"]) assert.equal(pickFrom(list, bad), null, bad);
});

const lease = (id: string, kind = "app"): Lease => ({ key: "claude/work/x", holder: { id, pid: 4242, kind }, acquiredAt: "2026-12-05T10:00:00.000Z", renewedAt: "2026-12-05T10:00:05.000Z" });

test("already running in Agent Nexus: attach, never a second start", () => {
  assert.deepEqual(continueAction("claude/work/x", { hostedAlive: true, lease: null, leaseStale: false, livePid: null }), { do: "attach" });
  assert.deepEqual(continueAction("claude/work/x", { hostedAlive: true, lease: lease("cli-9", "cli"), leaseStale: false, livePid: 77 }), { do: "attach" });
});

test("a session held by the app's chat window is refused with its holder named", () => {
  for (const hostedAlive of [true, false]) {
    const a = continueAction("claude/work/x", { hostedAlive, lease: lease("bridge:4242"), leaseStale: false, livePid: null });
    assert.equal(a.do, "refuse");
    assert.match((a as { reason: string }).reason, /chat window of Agent Nexus/);
    assert.match((a as { reason: string }).reason, /bridge:4242/);
    assert.match((a as { reason: string }).reason, /between turns/);
  }
});

test("a stale chat lease does not hold the session", () => {
  assert.deepEqual(continueAction("claude/work/x", { hostedAlive: false, lease: lease("bridge:4242"), leaseStale: true, livePid: null }), { do: "start" });
});

test("running in another terminal is refused, with the way to take it over", () => {
  const a = continueAction("claude/work/x", { hostedAlive: false, lease: null, leaseStale: false, livePid: 77 });
  assert.equal(a.do, "refuse");
  assert.match((a as { reason: string }).reason, /pid 77/);
  assert.match((a as { reason: string }).reason, /agent-nexus host adopt claude\/work\/x/);
});

test("nothing runs it: start", () => {
  assert.deepEqual(continueAction("claude/work/x", { hostedAlive: false, lease: null, leaseStale: false, livePid: null }), { do: "start" });
});

test("`run -c` and `run -r [ref]` are read only in front of an account name", () => {
  assert.deepEqual(parseContinueFlags(["-c"]), { mode: "continue" });
  assert.deepEqual(parseContinueFlags(["-r"]), { mode: "resume" });
  assert.deepEqual(parseContinueFlags(["-r", "beef"]), { mode: "resume", ref: "beef" });
  assert.deepEqual(parseContinueFlags(["-r", "--", "--verbose"]), { mode: "resume", passthrough: ["--verbose"] });
  assert.equal(parseContinueFlags(["work", "-c"]), null, "after a name, -c is the tool's own flag");
  assert.equal(parseContinueFlags([]), null);
  assert.throws(() => parseContinueFlags(["-c", "work"]), /-c takes the account of the session/);
  assert.throws(() => parseContinueFlags(["-r", "beef", "work"]), /-r takes the account of the session/);
});

test("a start continues the session on its own account, with the tool's own resume", () => {
  assert.deepEqual(continueArgs(c("claude/work/7f3c2a91-0001"), ["--verbose"]), ["--resume", "7f3c2a91-0001", "--verbose"]);
  assert.deepEqual(continueArgs(c("codex/home/7f3c2a91-0002"), []), ["resume", "7f3c2a91-0002"]);
  assert.throws(() => continueArgs(c("antigravity/x/y1234"), []), /claude and codex/);
});
