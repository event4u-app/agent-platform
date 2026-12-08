// road-to-a-crowd-that-asks-before-it-arrives, CD7: the stop conditions, on synthetic JSONL.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import {
  asRunOf,
  CROWD_ERROR_MIN_RESULTS,
  CROWD_ERROR_SHARE,
  CROWD_ERROR_WINDOW_MS,
  CROWD_SLOW_FOR_MS,
  CROWD_SLOW_STEP_MS,
  CROWD_TOO_MANY_STATUSES,
  evaluateStops,
  parseRecord,
  RecordTail,
  tally,
  type CrowdRecord,
} from "../src/crowd-stops.js";

const NOW = 1_000_000;
const result = (at: number, status: string, http?: number[]): CrowdRecord => ({ t: "test", ms: 500, status, at, ...(http ? { http } : {}) });
const step = (at: number, ms: number): CrowdRecord => ({ t: "step", i: 0, ms, status: "passed", at });

test("stops: the constants are the ones the card promises", () => {
  assert.equal(CROWD_ERROR_SHARE, 0.2);
  assert.equal(CROWD_ERROR_WINDOW_MS, 30_000);
  assert.equal(CROWD_ERROR_MIN_RESULTS, 10);
  assert.equal(CROWD_SLOW_STEP_MS, 10_000);
  assert.equal(CROWD_SLOW_FOR_MS, 15_000);
  assert.deepEqual([...CROWD_TOO_MANY_STATUSES], [429, 503]);
  assert.ok(Object.isFrozen(CROWD_TOO_MANY_STATUSES));
});

test("stops: error share over 20 % of the last 30 s trips, with at least 10 results", () => {
  // 10 results, 3 failed: 30 % > 20 %.
  const rs = [...Array.from({ length: 7 }, (_, i) => result(NOW - 1000 * i, "passed")), ...Array.from({ length: 3 }, (_, i) => result(NOW - 500 - i, "failed"))];
  assert.equal(evaluateStops(rs, NOW)?.reason, "error-share");
  // 9 results only: too few to judge.
  assert.equal(evaluateStops(rs.slice(1), NOW), null);
  // 2 of 10 failed: exactly 20 % is not over.
  const twenty = [...Array.from({ length: 8 }, () => result(NOW - 10, "passed")), result(NOW - 10, "failed"), result(NOW - 10, "timedOut")];
  assert.equal(evaluateStops(twenty, NOW), null);
  // Failures older than the window do not count.
  const old = [...Array.from({ length: 8 }, () => result(NOW - 10, "passed")), ...Array.from({ length: 5 }, () => result(NOW - CROWD_ERROR_WINDOW_MS - 1, "failed"))];
  assert.equal(evaluateStops(old, NOW), null);
});

test("stops: interrupted and skipped visits are neither pass nor fail", () => {
  const rs = [...Array.from({ length: 10 }, () => result(NOW - 10, "passed")), ...Array.from({ length: 20 }, () => result(NOW - 10, "interrupted")), result(NOW - 10, "skipped")];
  assert.equal(evaluateStops(rs, NOW), null);
  const t = tally(rs, NOW + 1);
  assert.deepEqual(t, { visits: 10, passed: 10, failed: 0, steps: 0 });
});

test("stops: any HTTP 429 or 503 trips too-many at once", () => {
  assert.equal(evaluateStops([result(NOW - 5, "failed", [429])], NOW)?.reason, "too-many");
  assert.equal(evaluateStops([result(NOW - 5, "failed", [503])], NOW)?.reason, "too-many");
  assert.equal(evaluateStops([result(NOW - 5, "failed", [500])], NOW), null);
});

test("stops: a step over the limit for 15 s trips slow; a fast step in between resets it", () => {
  const limit = CROWD_SLOW_STEP_MS;
  // A step that took 11 s ended 5 s ago: it crossed the limit 6 s ago. Not yet.
  assert.equal(evaluateStops([step(NOW - 5000, limit + 1000)], NOW), null);
  // Over the limit since 16 s, nothing fast since.
  const slow = [step(NOW - 7000, limit + 2000), step(NOW - 1000, limit + 500)];
  // first crossed at (NOW-7000) - (limit+2000) + limit = NOW - 9000: 9 s. Not yet.
  assert.equal(evaluateStops(slow, NOW), null);
  assert.equal(evaluateStops(slow, NOW + CROWD_SLOW_FOR_MS - 9000 + 1)?.reason, "slow");
  // A fast step after the slow ones resets the streak.
  assert.equal(evaluateStops([...slow, step(NOW, 200)], NOW + CROWD_SLOW_FOR_MS), null);
});

test("stops: a refusal from the reporter (more than one test, retries, a load error) ends the run runner-failed", () => {
  assert.equal(evaluateStops([{ t: "refused", why: "tests", at: NOW }], NOW)?.reason, "runner-failed");
  assert.equal(evaluateStops([{ ...result(NOW, "failed"), runner: true } as CrowdRecord], NOW)?.reason, "runner-failed");
});

test("stops: records after the stop moment are not counted", () => {
  const rs = [result(NOW - 10, "passed"), result(NOW - 5, "failed"), result(NOW + 10, "failed"), step(NOW - 3, 100), step(NOW + 3, 100)];
  assert.deepEqual(tally(rs, NOW), { visits: 2, passed: 1, failed: 1, steps: 1 });
});

test("stops: parseRecord reads only known shapes and drops anything else", () => {
  assert.deepEqual(parseRecord('{"t":"test","test":"v","ms":12,"status":"passed","at":5}'), { t: "test", ms: 12, status: "passed", at: 5 });
  assert.deepEqual(parseRecord('{"t":"test","test":"v","ms":12,"status":"failed","http":[429,"x",99],"at":5,"body":"secret"}'), { t: "test", ms: 12, status: "failed", http: [429], at: 5 });
  assert.equal(parseRecord("not json"), null);
  assert.equal(parseRecord('{"t":"other","at":1}'), null);
  assert.equal(parseRecord('{"t":"step","test":"v","step":"s","ms":"x","status":"passed","at":1}'), null);
  assert.equal(parseRecord("x".repeat(10_000)), null);
});

test("stops: asRun keeps the plan's visitors, the seconds actually run and the requests the proxy forwarded (finding 12)", () => {
  const planned = { visitors: 2, model: "closed" as const, seconds: 10, estimatedRequests: 20, writes: false };
  assert.deepEqual(asRunOf(planned, 6.04, { requests: 140 }), { visitors: 2, model: "closed", seconds: 6, estimatedRequests: 140, writes: false });
  assert.equal(asRunOf(planned, 0.01, { requests: 0 }).seconds, 0.1);
});

// Review round 2, finding 11: a 429 on a sub-request of a passing visit is seen by the proxy, not the reporter.
test("stops: the proxy's count of 429/503 answers stops the run too-many, even when every visit passed", () => {
  const passing = Array.from({ length: 12 }, (_, i) => result(NOW - 100 * i, "passed"));
  assert.equal(evaluateStops(passing, NOW), null);
  assert.equal(evaluateStops(passing, NOW, { requests: 50, tooMany: 0 }), null);
  const hit = evaluateStops(passing, NOW, { requests: 50, tooMany: 1, statuses: { "200": 49, "429": 1 } });
  assert.equal(hit?.reason, "too-many");
  assert.match(hit!.detail, /429/);
  // A runner refusal still comes first.
  assert.equal(evaluateStops([{ t: "refused", why: "x", at: NOW }], NOW, { requests: 1, tooMany: 1 })?.reason, "runner-failed");
});

// Review round 3, finding 12 (was round 2): titles come from the visit (code) and can carry tokens, so no
// title is kept at all — a step is its index, duration and status; a visit is its duration and status.
test("stops: no step or test title survives parsing; a step keeps its index, duration and status", () => {
  const r = parseRecord(JSON.stringify({ t: "step", i: 2, test: "visit sk_live_abc", step: "open token=abc123 now", ms: 7, status: "passed", at: 1 }));
  assert.deepEqual(r, { t: "step", i: 2, ms: 7, status: "passed", at: 1 });
  const t = parseRecord(JSON.stringify({ t: "test", test: "visit sk_live_abc", ms: 9, status: "passed", at: 1 }));
  assert.deepEqual(t, { t: "test", ms: 9, status: "passed", at: 1 });
  // A missing or bad index is 0, never a title.
  assert.deepEqual(parseRecord(JSON.stringify({ t: "step", i: "x", ms: 1, status: "failed", at: 1 })), { t: "step", i: 0, ms: 1, status: "failed", at: 1 });
});

test("RecordTail: a FIFO swapped in for the record file does not block, and is reported", { skip: process.platform === "win32" ? "no FIFOs on Windows" : false }, () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "crowd-tail-"));
  try {
    const fifo = path.join(d, "visits.jsonl");
    execFileSync("mkfifo", [fifo]);
    const tail = new RecordTail(fifo);
    const t0 = Date.now();
    assert.deepEqual(tail.read(), []);
    assert.ok(Date.now() - t0 < 2000, "read returned without a writer");
    assert.equal(tail.trouble, "not a regular file");
  } finally {
    fs.rmSync(d, { recursive: true, force: true });
  }
});
