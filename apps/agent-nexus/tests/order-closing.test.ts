import { test } from "node:test";
import assert from "node:assert/strict";

import type { OrderRecord, ResultRecord, ReviewVerdict } from "../src/vendor/harness/index.js";
import { closingLines, closingText, departsCandidate } from "../src/order/closing.js";
import { CLOSING_TEXT_VERSION } from "../src/order/texts.js";

const order: OrderRecord = { items: [{ id: "u1", kind: "task", text: "Rename the button in src/ui/Toolbar.tsx and run the tests.", at: "unknown" }] };
const result = (claims: string[]): ResultRecord => ({
  start: "tree:abc",
  diff: [
    { path: "src/ui/Toolbar.tsx", status: "modified", added: ["a"], removed: ["b"] },
    { path: "src/billing/rounding.ts", status: "modified", added: ["x"], removed: ["y"] },
  ],
  ledger: [],
  testsChanged: [],
  claims,
});

test("5.8 verify: a run whose summary omits an unrequested file still ends with it named", () => {
  const c = closingLines({ order, result: result(["I renamed the button in Toolbar.tsx.", "Nothing else changed."]), commands: [], councilRuns: 0 });
  assert.equal(c.source, "code");
  assert.equal(c.textVersion, CLOSING_TEXT_VERSION);
  assert.deepEqual(c.unrequested, ["src/billing/rounding.ts"]);
  assert.equal(c.status.reviewer, "unavailable", "no reviewer: shown as unavailable, never as checked (D18)");
  assert.equal(c.status.unrequested, "enforced");
  const text = closingText(c);
  assert.match(text, /Unrequested: src\/billing\/rounding\.ts/);
  assert.match(text, /Reviewer: unavailable/);
  assert.match(text, /Not met: run the tests \(0\)/);
  assert.doesNotMatch(text, /Nothing else changed/, "never from the worker's summary");
});

test("5.8: readings and altered meaning come from the verdict; code's unrequested files are kept beside it", () => {
  const verdict: ReviewVerdict = {
    textVersion: "review-v1",
    depth: "D3",
    items: [{ item: "u1", state: "met" }],
    unrequested: ["README.md"],
    readings: ["'button' read as the toolbar's export button"],
    alteredMeaning: [{ what: "rounding", before: "round half up", after: "round half even" }],
    overall: "departs",
  };
  const c = closingLines({ order, result: result([]), verdict, commands: [{ command: "pnpm test", ok: true }], councilRuns: 0 });
  assert.equal(c.source, "verdict");
  assert.equal(c.overall, "departs");
  assert.deepEqual(c.unrequested, ["README.md", "src/billing/rounding.ts"]);
  assert.deepEqual(c.readings, verdict.readings);
  assert.deepEqual(c.alteredMeaning, verdict.alteredMeaning);
  assert.equal(c.status.reviewer, "enforced");
  const text = closingText(c);
  assert.match(text, /Altered meaning: rounding: round half up → round half even/);
  assert.match(text, /Overall: departs/);
  assert.doesNotMatch(text, /Not met/);
});

test("5.8: an order that names no files leaves unrequested to the reviewer (unavailable, not empty-and-fine)", () => {
  const c = closingLines({ order: { items: [{ id: "u1", kind: "task", text: "Fix the login bug.", at: "unknown" }] }, result: result([]), commands: [], councilRuns: 0 });
  assert.deepEqual(c.unrequested, []);
  assert.equal(c.status.unrequested, "unavailable");
  assert.match(closingText(c), /Unrequested: unavailable/);
});

test("5.8: departs becomes a Needs-you item; anything else does not", () => {
  const base = closingLines({ order, result: result([]), commands: [], councilRuns: 0 });
  assert.equal(departsCandidate(base, { session: "claude/s1", who: "Toolbar", since: "2026-12-05T10:00:00Z" }), null);
  const departs = { ...base, overall: "departs" as const, source: "verdict" as const };
  const item = departsCandidate(departs, { session: "claude/s1", who: "Toolbar", since: "2026-12-05T10:00:00Z" });
  assert.ok(item);
  assert.equal(item!.kind, "order");
  assert.equal(item!.session, "claude/s1");
  assert.match(item!.detail ?? "", /src\/billing\/rounding\.ts/);
});
