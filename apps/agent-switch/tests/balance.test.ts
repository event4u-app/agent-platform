import { test } from "node:test";
import assert from "node:assert/strict";

import { weigh } from "../src/balance.js";
import type { UsageSnapshot } from "../src/usage.js";

const NOW = Date.parse("2026-11-23T10:00:00Z");
const at = (h: number) => new Date(NOW + h * 3_600_000).toISOString();
const snap = (windows: [string, string, number, number][]): UsageSnapshot => ({
  capturedAt: at(0),
  routines: null,
  windows: windows.map(([key, label, utilization, resetH]) => ({ key, label, utilization, resetsAt: at(resetH) })),
});

test("the account's week is the all-models week, never a per-model window that resets later", () => {
  const w = weigh(snap([["seven_day", "All", 80, 10], ["weekly_fable", "Fable", 5, 160]]), NOW, 95);
  assert.equal(w.usable, true);
  if (!w.usable) return;
  assert.equal(w.key, "seven_day");
  assert.equal(w.resetH, 10);
  assert.equal(w.rest, 20);
});

test("without an all-models week the window that resets last still defines need", () => {
  const w = weigh(snap([["five_hour", "5h", 10, 2], ["weekly_fable", "Fable", 5, 160]]), NOW, 95);
  assert.ok(w.usable && w.key === "weekly_fable");
});

test("a window whose reset has passed is dropped and reported with how long ago", () => {
  const s = snap([["five_hour", "5h", 100, -2 / 60], ["seven_day", "All", 20, 100]]);
  const w = weigh(s, NOW, 95);
  assert.equal(w.usable, true);
  if (!w.usable) return;
  assert.equal(w.key, "seven_day");
  assert.deepEqual(w.passed.map((p) => p.window), ["5h"]);
  assert.equal(Math.round(w.passed[0].agoMs / 60_000), 2);
});

test("when every window has reset the account has full room", () => {
  const w = weigh(snap([["five_hour", "5h", 100, -1], ["seven_day", "All", 99, -3]]), NOW, 95);
  assert.equal(w.usable, true);
  if (!w.usable) return;
  assert.equal(w.rest, 100);
  assert.equal(w.passed.length, 2);
});

test("an all-models week that has reset gives the full week back; a per-model window still never defines need", () => {
  const w = weigh(snap([["seven_day", "All", 90, -1], ["weekly_fable", "Fable", 5, 160]]), NOW, 95);
  assert.equal(w.usable, true);
  if (!w.usable) return;
  assert.equal(w.key, "seven_day");
  assert.equal(w.rest, 100);
  assert.equal(w.resetH, null);
  assert.deepEqual(w.passed.map((p) => p.window), ["7d"]);
});
