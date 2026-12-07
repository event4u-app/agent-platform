// `agent-nexus chat` (road-to-one-session-behind-every-door 5.3, 5.4): the line
// view reads a session only through the contract, on the SDK copy. Its
// rendering and answer rules are pure and run here on the SDK's recorded Claude
// chat; the loop runs on the SDK's replay runner. No agent starts.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

import { answerAsk, askText, parseChatArgs, planRef, renderLine, type Ask } from "../src/chat-view.js";
import { readLine, type ReadResult } from "../src/vendor/agent-sdk/index.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
// Compiled to dist-test/apps/agent-nexus/tests (or dist-test/tests): find the repo's SDK fixture by walking up.
function fixture(): string[] {
  let dir = HERE;
  for (let i = 0; i < 8; i++) {
    const f = path.join(dir, "packages", "agent-sdk", "test", "fixtures", "claude-chat.jsonl");
    if (fs.existsSync(f)) return fs.readFileSync(f, "utf8").split(/\r?\n/).filter(Boolean);
    dir = path.dirname(dir);
  }
  throw new Error("packages/agent-sdk/test/fixtures/claude-chat.jsonl not found");
}
const CHAT = fixture();
const read = (l: string): ReadResult => readLine(l);

test("the recorded Claude chat reads as plain lines: assistant text, one line per tool, the approval as a prompt, the turn end", () => {
  const shown: string[] = [];
  const asks: Ask[] = [];
  let ends = 0;
  for (const l of CHAT) {
    const v = renderLine(read(l));
    for (const s of v.show) shown.push(`${s.stream}:${s.text}`);
    if (v.ask) asks.push(v.ask);
    if (v.turnEnd) ends++;
  }
  assert.ok(shown.includes("out:I'll create hello.txt."));
  assert.ok(shown.includes("out:> Write hello.txt"));
  assert.ok(shown.includes("out:  done: wrote hello.txt"));
  assert.equal(ends, 2);
  assert.deepEqual(asks.map((a) => a.kind), ["approval", "question"]);
  // Deltas, thinking, usage and the owner's own message are not repeated.
  assert.ok(!shown.some((s) => s.includes("I'll create ") && !s.includes("hello.txt")));
  assert.ok(!shown.some((s) => s.includes("write hello.txt") && !s.includes("Write")));
});

test("an approval asks allow-once or deny and says always-allow stays in the app", () => {
  const v = renderLine(read(CHAT.find((l) => l.includes("approval.requested"))!));
  assert.deepEqual(v.show, []);
  const text = askText(v.ask!).join("\n");
  assert.match(text, /Write hello\.txt/);
  assert.match(text, /\[y\]/);
  assert.match(text, /\[n\]/);
  assert.doesNotMatch(text, /always allow\?|\[a\]/i);
});

test("the answer to an approval is allow once, deny, or asked again; always is refused and asked again", () => {
  const ask: Ask = { kind: "approval", id: "req_1", tool: "Write", summary: "hello.txt" };
  assert.deepEqual(answerAsk(ask, "y"), { kind: "approve", id: "req_1" });
  assert.deepEqual(answerAsk(ask, " Yes "), { kind: "approve", id: "req_1" });
  assert.deepEqual(answerAsk(ask, "n"), { kind: "deny", id: "req_1" });
  assert.deepEqual(answerAsk(ask, "no"), { kind: "deny", id: "req_1" });
  for (const bad of ["", "always", "a", "maybe"]) {
    const r = answerAsk(ask, bad);
    assert.equal(r.kind, "again", bad);
  }
  assert.match((answerAsk(ask, "always") as { hint: string }).hint, /app/);
});

test("a question is answered by option number or free text, one question at a time", () => {
  const first = renderLine(read(CHAT.find((l) => l.includes("question.requested"))!)).ask!;
  assert.equal(first.kind, "question");
  assert.match(askText(first).join("\n"), /Commit it\?[\s\S]*1\. yes[\s\S]*2\. no/);
  assert.deepEqual(answerAsk(first, "2"), { kind: "answer", id: "q1", answers: { "Commit it?": "no" } });
  assert.deepEqual(answerAsk(first, "maybe later"), { kind: "answer", id: "q1", answers: { "Commit it?": "maybe later" } });
  assert.equal(answerAsk(first, "").kind, "again");
  const two: Ask = { kind: "question", id: "q2", questions: [{ question: "A?", options: ["x", "y"] }, { question: "B?", options: [] }], got: {} };
  const step = answerAsk(two, "1");
  assert.equal(step.kind, "next");
  const done = answerAsk((step as { ask: Ask }).ask, "free");
  assert.deepEqual(done, { kind: "answer", id: "q2", answers: { "A?": "x", "B?": "free" } });
  const multi: Ask = { kind: "question", id: "q3", questions: [{ question: "Pick", options: ["a", "b", "c"], multiSelect: true }], got: {} };
  assert.deepEqual(answerAsk(multi, "1, 3"), { kind: "answer", id: "q3", answers: { Pick: "a, c" } });
});

test("a line the client could not read is shown on stderr with why, never dropped; an unknown event kind is skipped", () => {
  const bad = renderLine(read("not json at all"));
  assert.equal(bad.show[0]!.stream, "err");
  assert.match(bad.show[0]!.text, /unreadable/);
  assert.deepEqual(renderLine(read('{"event":{"t":"future.kind","x":1}}')).show, []);
});

test("a bridge error is a ! line on stderr, and the exit line ends the view", () => {
  const e = renderLine(read('{"bridge":"error","message":"the session is held by a terminal"}'));
  assert.deepEqual(e.show, [{ stream: "err", text: "! the session is held by a terminal" }]);
  assert.deepEqual(renderLine(read('{"bridge":"exit","code":3}')).exit, { code: 3 });
});

test("an approval or question resolved elsewhere names its id, so the pending prompt can go", () => {
  assert.equal(renderLine(read('{"event":{"t":"approval.resolved","id":"req_9","decision":"allow"}}')).resolved, "req_9");
  assert.equal(renderLine(read('{"event":{"t":"question.resolved","id":"q9","answers":null}}')).resolved, "q9");
});

test("chat args: a ref or --new [account], --cwd, and only the four modes", () => {
  assert.deepEqual(parseChatArgs(["last"], {}), { ref: "last" });
  assert.deepEqual(parseChatArgs([], { new: true }), { new: true });
  assert.deepEqual(parseChatArgs(["work"], { new: true, cwd: "/w", mode: "plan", model: "m", provider: "codex" }), { new: true, account: "work", cwd: "/w", mode: "plan", model: "m", provider: "codex" });
  for (const mode of ["default", "acceptEdits", "plan", "auto"]) assert.equal("error" in parseChatArgs(["x"], { mode }), false, mode);
  for (const mode of ["bypassPermissions", "dontAsk", "inherit", "yolo"]) assert.match((parseChatArgs(["x"], { mode }) as { error: string }).error, /mode/, mode);
  assert.match((parseChatArgs([], {}) as { error: string }).error, /usage/);
  assert.match((parseChatArgs(["a", "b"], {}) as { error: string }).error, /usage/);
  assert.match((parseChatArgs(["x"], { new: true, provider: "gemini" }) as { error: string }).error, /provider/);
  assert.match((parseChatArgs(["x"], { cwd: true }) as { error: string }).error, /--cwd/);
});

test("a ref resolves through the shared resolver over the SDK's list: id prefix, title, last at a keyboard only", () => {
  const rows = [
    { provider: "claude", profile: "work", sessionId: "aaaa1111-0000-4000-8000-000000000001", key: "claude/work/aaaa1111-0000-4000-8000-000000000001", cwd: "/p", summary: "Fix the login", mtimeMs: 10 },
    { provider: "claude", profile: "work", sessionId: "bbbb2222-0000-4000-8000-000000000002", key: "claude/work/bbbb2222-0000-4000-8000-000000000002", cwd: "/p", summary: "Other", mtimeMs: 20 },
  ];
  const kb = { folder: "/p", interactive: true };
  assert.deepEqual(planRef("aaaa", rows, kb), { key: "claude/work/aaaa1111-0000-4000-8000-000000000001" });
  assert.deepEqual(planRef("login", rows, kb), { key: "claude/work/aaaa1111-0000-4000-8000-000000000001" });
  assert.deepEqual(planRef("last", rows, kb), { key: "claude/work/bbbb2222-0000-4000-8000-000000000002" });
  assert.match((planRef("last", rows, { folder: "/p", interactive: false }) as { error: string }).error, /keyboard/);
  assert.match((planRef("last", rows, { folder: "/q", interactive: true }) as { error: string }).error, /no session/);
  assert.match((planRef("nothing-like-it", rows, kb) as { error: string }).error, /no session matches/);
  assert.deepEqual(planRef("claude/work/zzzz", rows, kb), { key: "claude/work/zzzz" });
  const twin = [...rows, { ...rows[0]!, profile: "home", key: "claude/home/aaaa1111-0000-4000-8000-000000000001", mtimeMs: 5 }];
  assert.match((planRef("aaaa", twin, kb) as { error: string }).error, /claude\/home\//);
});
