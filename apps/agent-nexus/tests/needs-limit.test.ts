import { test } from "node:test";
import assert from "node:assert/strict";

import { accountLimitCandidate } from "../src/commands/needs.js";
import type { UsageSnapshot } from "../src/usage.js";

const snap = (utilization: number): UsageSnapshot => ({
  windows: [{ key: "five_hour", label: "5h", utilization, resetsAt: "2026-11-26T12:00:00Z" }],
  routines: null,
  capturedAt: "2026-11-26T10:00:00Z",
});

test("an account at its limit with a session running on it is a limit item", () => {
  const c = accountLimitCandidate("claude", "side", snap(94), 90, true);
  assert.equal(c?.kind, "limit");
  assert.equal(c?.subject, "claude/side");
  assert.equal(c?.what, "94% of 5h");
});

test("an account at its limit with no session running on it raises nothing: nothing there can run out", () => {
  assert.equal(accountLimitCandidate("claude", "side", snap(100), 90, false), null);
  assert.equal(accountLimitCandidate("codex", "side", snap(100), 90, false), null);
});

test("below the protection threshold nothing is raised, running or not", () => {
  assert.equal(accountLimitCandidate("claude", "side", snap(50), 90, true), null);
  assert.equal(accountLimitCandidate("claude", "side", null, 90, true), null);
});

test("protection off for the account raises no limit item, however full it is", () => {
  assert.equal(accountLimitCandidate("claude", "side", snap(100), 90, true, false), null);
  assert.equal(accountLimitCandidate("claude", "side", snap(94), 90, true, true)?.kind, "limit");
});
