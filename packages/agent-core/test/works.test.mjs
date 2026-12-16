// 3.1: "what works now" — one answer per session saying which operations its
// kind, state and provider offer (session.md § What works now). Pure.
import assert from "node:assert/strict";
import { test } from "node:test";

import { WORK_OPS, whatWorks } from "../src/index.ts";

const offered = (w) => Object.entries(w.ops).filter(([, v]) => v === true).map(([k]) => k).sort();

test("the answer has the contract's shape and names every operation, true or a reason", () => {
  const w = whatWorks({ key: "claude/work/a", kind: "chat", state: "idle", provider: "claude" });
  assert.deepEqual(Object.keys(w), ["v", "key", "kind", "state", "ops"]);
  assert.equal(w.v, 1);
  assert.deepEqual(Object.keys(w.ops).sort(), [...WORK_OPS].sort());
  for (const v of Object.values(w.ops)) assert.ok(v === true || (typeof v === "string" && v.length > 0));
});

test("a chat in its window: steer for all three; review only on Codex; model and mode on Claude and Codex, not ACP", () => {
  const at = (provider, state = "running") => whatWorks({ key: `${provider}/x/1`, kind: "chat", state, provider });
  assert.deepEqual(offered(at("claude")), ["end", "interrupt", "send", "set-mode", "set-model", "steer"]);
  assert.deepEqual(offered(at("codex")), ["end", "interrupt", "review", "send", "set-mode", "set-model", "steer"]);
  assert.deepEqual(offered(at("acp")), ["end", "interrupt", "send", "steer"]);
  assert.match(at("claude").ops.review, /Claude has no review command here/);
  assert.match(at("acp").ops.review, /not offered for ACP agents/);
  assert.match(at("acp").ops["set-model"], /not offered for ACP agents/);
  assert.match(at("acp").ops["set-mode"], /not offered for ACP agents/);
  assert.equal(at("gemini").ops.review, at("acp").ops.review, "an agent other than Claude and Codex speaks ACP");
});

test("a chat's state decides answer and interrupt", () => {
  const at = (state) => whatWorks({ key: "codex/x/1", kind: "chat", state, provider: "codex" }).ops;
  assert.equal(at("waiting").answer, true);
  assert.equal(at("waiting").interrupt, true);
  for (const s of ["starting", "idle", "running"]) assert.match(at(s).answer, /nothing is waiting for an answer/);
  for (const s of ["starting", "idle"]) assert.match(at(s).interrupt, /no turn is running/);
  assert.equal(at("running").interrupt, true);
  for (const v of Object.values(at("ended"))) assert.match(v, /has ended/);
});

test("a chat from outside its window: send and a waiting answer go through the inbox; the rest is held by the chat", () => {
  const w = whatWorks({ key: "claude/x/1", kind: "chat", state: "waiting", provider: "claude", from: "outside" });
  assert.deepEqual(offered(w), ["answer", "send"]);
  for (const op of ["steer", "interrupt", "end", "review", "set-model", "set-mode"]) assert.match(w.ops[op], /held by the chat in Agent Nexus/);
  assert.match(whatWorks({ key: "claude/x/1", kind: "chat", state: "idle", provider: "claude", from: "outside" }).ops.answer, /nothing is waiting/);
});

test("from outside, a chat waiting on a question offers no answer (only a skip); an approval still does", () => {
  const at = (waitingOn) => whatWorks({ key: "claude/x/1", kind: "chat", state: "waiting", provider: "claude", from: "outside", waitingOn });
  assert.equal(at("approval").ops.answer, true);
  assert.equal(at(undefined).ops.answer, true);
  assert.equal(at("question").ops.answer, "a question can only be skipped from outside");
  assert.deepEqual(offered(at("question")), ["send"]);
  const inWindow = whatWorks({ key: "claude/x/1", kind: "chat", state: "waiting", provider: "claude", waitingOn: "question" });
  assert.equal(inWindow.ops.answer, true, "in its own window a question is answered");
});

test("a hosted session: typed send, interrupt and end; its approvals and commands stay in its terminal; a held lease refuses send and interrupt", () => {
  const key = "claude/work/h";
  const w = whatWorks({ key, kind: "hosted", state: "live", provider: "claude" });
  assert.deepEqual(offered(w), ["end", "interrupt", "send"]);
  assert.equal(w.ops.answer, `a hosted session's approvals are answered in its terminal: agent-nexus host attach ${key}`);
  assert.match(w.ops.review, /agent-nexus host attach claude\/work\/h/);
  assert.deepEqual(offered(whatWorks({ key, kind: "hosted", state: "unknown", provider: "codex" })), ["end", "interrupt", "send"]);
  const held = whatWorks({ key, kind: "hosted", state: "live", provider: "claude", leaseHeldBy: "the app" });
  assert.match(held.ops.send, /input lease is held by the app/);
  assert.match(held.ops.interrupt, /input lease is held by the app/);
  // Antigravity names no interrupt key on its screen.
  const agy = whatWorks({ key: "antigravity/work/h", kind: "hosted", state: "live", provider: "antigravity" });
  assert.match(agy.ops.interrupt, /no known interrupt key/);
});

test("a session that is not running offers nothing and says how to go on", () => {
  for (const kind of ["hosted", "terminal", "headless"]) {
    for (const state of ["paused", "interrupted"]) {
      const w = whatWorks({ key: "claude/w/1", kind, state, provider: "claude" });
      assert.deepEqual(offered(w), [], `${kind} ${state}`);
      assert.match(w.ops.send, /not running/);
    }
    assert.match(whatWorks({ key: "claude/w/1", kind, state: "failed", provider: "claude" }).ops.end, /did not start/);
    assert.match(whatWorks({ key: "claude/w/1", kind, state: "ended", provider: "claude" }).ops.end, /has ended/);
  }
});

test("a running session in its own terminal or a headless turn takes nothing from a door", () => {
  const t = whatWorks({ key: "codex/w/1", kind: "terminal", state: "live", provider: "codex" });
  assert.deepEqual(offered(t), []);
  assert.match(t.ops.send, /agent-nexus host adopt codex\/w\/1/);
  const h = whatWorks({ key: "codex/w/1", kind: "headless", state: "live", provider: "codex" });
  assert.deepEqual(offered(h), []);
  assert.match(h.ops.send, /agent-nexus run -p <prompt> -r codex\/w\/1/);
});
