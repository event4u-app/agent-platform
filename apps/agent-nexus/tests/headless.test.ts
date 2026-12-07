import { test } from "node:test";
import assert from "node:assert/strict";

import { parseRun } from "../src/args.js";
import { claudeTurn, codexTurn, findStart, keyHash, PRINT_EXIT, printExit, type StartRecord } from "../src/headless.js";
import { checkValue } from "../src/contract/session-line.js";

// road-to-one-session-behind-every-door Phase 4: `run -p` read only in front of
// an account name, so `run work -p …` keeps handing `-p` to Claude.

test("run -p: the prompt, the account and the output format", () => {
  const r = parseRun(["-p", "fix the test", "work", "--output-format", "json"]);
  assert.deepEqual(r.print, { prompt: "fix the test", format: "json" });
  assert.equal(r.name, "work");
  assert.equal(r.providerId, "claude");
});

test("run -p: stdin as `-`, the provider and the default format", () => {
  const r = parseRun(["-p", "-", "--provider", "codex"]);
  assert.deepEqual(r.print, { prompt: "-", format: "text" });
  assert.equal(r.name, undefined);
  assert.equal(r.providerId, "codex");
});

test("run -p: `run work -p …` stays the tool's own -p, passed through unchanged", () => {
  const r = parseRun(["work", "-p", "hi", "--output-format", "json"]);
  assert.equal(r.print, undefined);
  assert.equal(r.name, "work");
  assert.deepEqual(r.args, ["-p", "hi", "--output-format", "json"]);
});

test("run -p -c and -p -r <ref>: resume headless; -p as a switch takes the prompt after it", () => {
  assert.deepEqual(parseRun(["-p", "-c", "go on"]).print, { prompt: "go on", format: "text", pick: { mode: "continue" } });
  assert.deepEqual(parseRun(["-p", "go on", "-r", "aaaa1111"]).print, { prompt: "go on", format: "text", pick: { mode: "resume", ref: "aaaa1111" } });
  assert.deepEqual(parseRun(["-c", "-p", "go on"]).print, { prompt: "go on", format: "text", pick: { mode: "continue" } });
  // An account with -r scopes the lookup to that account (never another profile is opened).
  assert.deepEqual(parseRun(["-p", "x", "-r", "aaaa", "work"]).name, "work");
});

test("run -p: refusals that keep a headless run inside the bridge's rules", () => {
  assert.throws(() => parseRun(["-p", "x", "-r"]), /-r needs a session/);
  assert.throws(() => parseRun(["-p", "x", "-r", "--output-format", "json"]), /-r needs a session/);
  assert.throws(() => parseRun(["-p"]), /needs a prompt/);
  assert.throws(() => parseRun(["-p", "x", "--output-format", "yaml"]), /text, json or stream-json/);
  assert.throws(() => parseRun(["-p", "x", "--", "--dangerously-skip-permissions"]), /no tool flags/);
  assert.throws(() => parseRun(["-p", "x", "--tmux"]), /do not apply/);
  assert.throws(() => parseRun(["-p", "x", "-c", "work"]), /session decides/);
  assert.throws(() => parseRun(["-p", "x", "-c", "--idempotency-key", "k"]), /for a start/);
  assert.throws(() => parseRun(["-p", "x", "a", "b"]), /one account/);
  assert.deepEqual(parseRun(["-p", "x", "--idempotency-key", "job-7"]).print, { prompt: "x", format: "text", idempotencyKey: "job-7" });
});

test("exit codes: 0 done, 1 failed, 4 approval denied, 86 refused", () => {
  assert.deepEqual([printExit("done"), printExit("failed"), printExit("denied"), printExit("refused")], [0, 1, 4, 86]);
  assert.deepEqual(PRINT_EXIT, { done: 0, failed: 1, denied: 4, refused: 86 });
});

const CLAUDE_LINES = [
  { type: "system", subtype: "init", session_id: "s1", model: "claude-test", permissionMode: "default" },
  { type: "assistant", message: { id: "m1", role: "assistant", content: [{ type: "tool_use", id: "t1", name: "Bash", input: { command: "rm -rf build" } }] }, session_id: "s1" },
  { type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "t1", is_error: true, content: "Claude requested permissions to use Bash, but you haven't granted it yet." }] }, session_id: "s1" },
  { type: "assistant", message: { id: "m2", role: "assistant", content: [{ type: "text", text: "I could not run it." }] }, session_id: "s1" },
  { type: "result", subtype: "success", is_error: false, result: "I could not run it.", session_id: "s1", duration_ms: 9, total_cost_usd: 0.02, permission_denials: [{ tool_name: "Bash", tool_use_id: "t1", tool_input: { command: "rm -rf build" } }] },
];

test("claude turn: contract lines, the answer and the denied approvals", () => {
  const t = claudeTurn({ account: "work", sessionId: "s1" });
  const lines = [...t.start(), ...CLAUDE_LINES.flatMap((l) => t.line(l)), ...t.end(0)];
  for (const l of lines) assert.deepEqual(checkValue(l), [], JSON.stringify(l));
  assert.deepEqual(lines[0], { v: 1, bridge: "ready", key: "claude/work/s1", mode: "default" });
  assert.ok(lines.some((l) => "event" in l && l.event.t === "approval.resolved" && l.event.decision === "deny"));
  const r = t.result(0);
  assert.equal(r.status, "denied");
  assert.equal(r.answer, "I could not run it.");
  assert.deepEqual(r.denied, [{ tool: "Bash", summary: "rm -rf build" }]);
  assert.equal(r.key, "claude/work/s1");
});

test("codex turn: the same result shape, the thread naming the key", () => {
  const t = codexTurn({ account: "work" });
  const lines = [
    ...t.start(),
    ...[
      { type: "thread.started", thread_id: "th-1" },
      { type: "turn.started" },
      { type: "item.completed", item: { id: "i0", type: "reasoning", text: "thinking" } },
      { type: "item.completed", item: { id: "i1", type: "command_execution", command: "ls", aggregated_output: "a\n", exit_code: 0, status: "completed" } },
      { type: "item.completed", item: { id: "i2", type: "agent_message", text: "Done." } },
      { type: "turn.completed", usage: { input_tokens: 10, cached_input_tokens: 2, output_tokens: 3 } },
    ].flatMap((l) => t.line(l)),
    ...t.end(0),
  ];
  for (const l of lines) assert.deepEqual(checkValue(l), [], JSON.stringify(l));
  const r = t.result(0);
  assert.deepEqual(Object.keys(r).sort(), Object.keys(claudeTurn({ account: "work", sessionId: "s" }).result(0)).sort());
  assert.deepEqual([r.provider, r.key, r.status, r.answer], ["codex", "codex/work/th-1", "done", "Done."]);
  const failed = codexTurn({ account: "work" });
  failed.line({ type: "turn.failed", error: { message: "boom" } });
  assert.deepEqual([failed.result(1).status, failed.result(1).reason], ["failed", "boom"]);
});

test("idempotency: a key inside the window answers with its first start; the record holds no key text", () => {
  const now = Date.parse("2026-12-06T12:00:00Z");
  const rec: StartRecord = { v: 1, starts: [{ hash: keyHash("job-7"), key: "claude/work/s1", status: "started", at: new Date(now - 60_000).toISOString() }] };
  assert.equal(findStart(rec, keyHash("job-7"), now)?.key, "claude/work/s1");
  assert.equal(findStart(rec, keyHash("job-8"), now), null);
  assert.equal(findStart(rec, keyHash("job-7"), now + 25 * 3600_000), null, "outside the 24 h window");
  assert.doesNotMatch(JSON.stringify(rec), /job-7/);
  assert.match(keyHash("job-7"), /^[0-9a-f]{64}$/);
});
