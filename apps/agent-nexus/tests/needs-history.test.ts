import { test } from "node:test";
import assert from "node:assert/strict";

import { historyForJson } from "../src/commands/needs.js";

test("needs --json returns everything resolved since midnight, and at least the last 20 (audit 78)", () => {
  const now = new Date(2026, 10, 26, 18, 0).getTime();
  const at = (ms: number) => new Date(ms).toISOString();
  // 30 resolved today, oldest first, after 5 from yesterday.
  const yesterday = Array.from({ length: 5 }, (_, i) => ({ id: `y${i}`, kind: "question" as const, who: "w", what: "x", doneAt: at(now - 30 * 3600_000 + i * 60_000) }));
  const today = Array.from({ length: 30 }, (_, i) => ({ id: `t${i}`, kind: "question" as const, who: "w", what: "x", doneAt: at(now - 10 * 3600_000 + i * 60_000) }));
  const out = historyForJson([...yesterday, ...today], now);
  assert.equal(out.length, 30, "all of today's, not only the last 20");
  assert.equal(out[0].id, "t29", "newest first");
  // A quiet day: the last 20 still come back, as before.
  assert.deepEqual(historyForJson(yesterday, now).map((h) => h.id), ["y4", "y3", "y2", "y1", "y0"]);
});
