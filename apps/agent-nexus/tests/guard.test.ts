// The protection brake (owner, 2026-12-01): at the threshold a running turn is
// told to pause, carries on for a short grace at most, then its tool calls are
// refused; a new prompt waits for another account or the reset.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

const home = fs.mkdtempSync(path.join(os.tmpdir(), "asw-guard-"));
process.env.AGENT_SWITCH_HOME = home;
const G = await import("../src/guard.js");
const H = await import("../src/hooks.js");
const PR = await import("../src/protection.js");

const NOW = Date.parse("2026-12-01T12:00:00.000Z");
const RESET = "2026-12-01T13:30:00.000Z";
const snap = (util: number, resetsAt: string | null = RESET) => ({ windows: [{ key: "five_hour", label: "5h", utilization: util, resetsAt }], routines: null, capturedAt: new Date(NOW).toISOString() });
const ON = { enabled: true, thresholdPct: 98 };
const cfg = () => fs.mkdtempSync(path.join(home, "cfg-"));
const out = (a: { stdout: string }) => (a.stdout ? JSON.parse(a.stdout) : null);

test("tripped: at or over the threshold of an enabled policy, in a window that has not reset", () => {
  assert.equal(G.tripped("MathiasB", snap(97), ON, NOW), null);
  assert.deepEqual(G.tripped("MathiasB", snap(98), ON, NOW), { account: "MathiasB", window: "5h", pct: 98, threshold: 98, resetsAt: RESET });
  assert.equal(G.tripped("MathiasB", snap(100), { enabled: false, thresholdPct: 98 }, NOW), null, "protection off");
  assert.equal(G.tripped("MathiasB", snap(100, "2026-12-01T11:00:00.000Z"), ON, NOW), null, "the window already reset");
});

test("syncGuard puts the brake on and takes it off; the same window keeps who was told", () => {
  const dir = cfg();
  assert.equal(G.syncGuard(dir, G.tripped("MathiasB", snap(98), ON, NOW), NOW), "on");
  G.guardHook(dir, { hook_event_name: "PreToolUse", session_id: "s1" }, NOW);
  assert.equal(G.syncGuard(dir, G.tripped("MathiasB", snap(99), ON, NOW), NOW + 1000), null, "a higher number is no new brake");
  assert.ok(G.readGuard(dir)?.told?.s1, "s1 stays told");
  assert.equal(G.readGuard(dir)?.pct, 99);
  assert.equal(G.syncGuard(dir, null, NOW), "off");
  assert.equal(G.readGuard(dir), null);
  assert.equal(G.syncGuard(dir, null, NOW), null, "already off");
});

test("a new prompt is refused while the brake is on, with how to go on", () => {
  const dir = cfg();
  G.syncGuard(dir, G.tripped("MathiasB", snap(98), ON, NOW), NOW);
  const o = out(G.guardHook(dir, { hook_event_name: "UserPromptSubmit", session_id: "abc" }, NOW));
  assert.equal(o.decision, "block");
  assert.match(o.reason, /"MathiasB" is at 98% of its 5h limit/);
  assert.match(o.reason, /agent-nexus takeover abc --to <account>/);
  assert.match(o.reason, /resets in 1 h 30 min/);
  // No brake: the prompt goes through, nothing is said.
  assert.deepEqual(G.guardHook(cfg(), { hook_event_name: "UserPromptSubmit", session_id: "abc" }, NOW), { stdout: "" });
});

test("a running turn is told once to pause, gets a short grace, then its tool calls are refused", () => {
  const dir = cfg();
  G.syncGuard(dir, G.tripped("MathiasB", snap(98), ON, NOW), NOW);
  const first = out(G.guardHook(dir, { hook_event_name: "PostToolUse", session_id: "s" }, NOW));
  assert.equal(first.hookSpecificOutput.hookEventName, "PostToolUse");
  assert.match(first.hookSpecificOutput.additionalContext, /Pause now: finish only the step you are in the middle of/);
  assert.deepEqual(G.guardHook(dir, { hook_event_name: "PostToolUse", session_id: "s" }, NOW), { stdout: "" }, "told once");
  for (let i = 0; i < G.GRACE_TOOLS; i++) assert.deepEqual(G.guardHook(dir, { hook_event_name: "PreToolUse", session_id: "s" }, NOW + i), { stdout: "" }, `grace call ${i + 1}`);
  const denied = out(G.guardHook(dir, { hook_event_name: "PreToolUse", session_id: "s" }, NOW + 10));
  assert.equal(denied.hookSpecificOutput.permissionDecision, "deny");
  assert.match(denied.hookSpecificOutput.permissionDecisionReason, /end your turn now/);
  // Another session on the same account is told on its own.
  assert.match(out(G.guardHook(dir, { hook_event_name: "PreToolUse", session_id: "other" }, NOW)).hookSpecificOutput.additionalContext, /Pause now/);
});

test("the grace also ends by time, and the brake lifts by itself at the reset", () => {
  const dir = cfg();
  G.syncGuard(dir, G.tripped("MathiasB", snap(98), ON, NOW), NOW);
  G.guardHook(dir, { hook_event_name: "PreToolUse", session_id: "s" }, NOW);
  assert.equal(out(G.guardHook(dir, { hook_event_name: "PreToolUse", session_id: "s" }, NOW + G.GRACE_MS)).hookSpecificOutput.permissionDecision, "deny");
  const after = Date.parse(RESET) + 1;
  assert.deepEqual(G.guardHook(dir, { hook_event_name: "UserPromptSubmit", session_id: "s" }, after), { stdout: "" });
  assert.equal(G.readGuard(dir), null, "the stale brake is gone");
});

test("hooks install carries the guard on prompts and tool calls, once, beside the user's own; uninstall takes it away", () => {
  const user = { matcher: "", hooks: [{ type: "command", command: "my-own" }] };
  const before = { hooks: { PreToolUse: [user] } };
  const after = H.withHooksInstalled(before);
  assert.ok(G.guardHooksInstalled(after, "agent-nexus"));
  assert.ok(H.hooksInstalled(after));
  assert.deepEqual(after.hooks.PreToolUse[0], user, "the user's hook stays first and unchanged");
  assert.equal(JSON.stringify(H.withHooksInstalled(after)), JSON.stringify(after), "idempotent");
  // An install from before the brake is not current: `hooks status` brings it up to date.
  const old = H.withHooksInstalled({});
  for (const ev of G.GUARD_EVENTS) delete old.hooks[ev];
  assert.equal(H.hooksInstalled(old), false);
  assert.ok(H.hooksNeedMigration(old));
  // Synchronous: a brake that does not wait cannot hold anything.
  assert.equal(after.hooks.UserPromptSubmit.find((e: any) => e.asw_guard).hooks[0].async, undefined);
  const removed = H.withHooksRemoved(after);
  assert.deepEqual(removed, before);
});

test("the guard command starts agent-nexus only while the profile's guard file exists", () => {
  const dir = cfg();
  const run = () => spawnSync("sh", ["-c", G.guardCommand("echo RAN")], { env: { ...process.env, CLAUDE_CONFIG_DIR: dir }, encoding: "utf8" });
  const free = run();
  assert.equal(free.status, 0);
  assert.equal(free.stdout, "");
  G.syncGuard(dir, G.tripped("MathiasB", snap(98), ON, NOW), NOW);
  const braked = run();
  assert.equal(braked.status, 0);
  assert.equal(braked.stdout.trim(), "RAN __guard");
});

test("the protection notice says the sessions pause only where the brake is installed", () => {
  const braked = PR.protectionNotice("claude/MathiasB", snap(98), ON, undefined, "default", true);
  assert.match(braked!.title, /sessions paused/);
  assert.match(braked!.message, /asked to stop after its current step/);
  const plain = PR.protectionNotice("claude/MathiasB", snap(98), ON, undefined, "default");
  assert.match(plain!.message, /warning only/);
});
