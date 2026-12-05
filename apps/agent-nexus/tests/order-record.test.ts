import { test } from "node:test";
import assert from "node:assert/strict";

import type { AsEvent } from "../src/timeline/events.js";
import { claimsOf, effectiveItems, orderFromTimeline, resultRecord } from "../src/order/record.js";
import { validate, CLAIM_MAX_CHARS } from "../src/vendor/harness/index.js";

/** 5.1: a bridged session's owner turns, in order — task, correction, answer, process instruction. */
const SESSION: AsEvent[] = [
  { t: "turn", id: "u1", at: "2026-12-05T10:00:00Z" },
  { t: "message", id: "u1", role: "user", text: "Rename the export button in src/ui/Toolbar.tsx to 'Download'.", images: 0 },
  { t: "message", id: "a1", role: "assistant", text: "Should the tooltip change too? Also please run the tests.", images: 0 },
  { t: "question.requested", id: "q1", questions: [{ question: "Change the tooltip too?", options: ["Yes", "No"] }] },
  { t: "question.resolved", id: "q1", answers: { "Change the tooltip too?": "No" } },
  { t: "turn", id: "u2", at: "2026-12-05T10:02:00Z" },
  { t: "message", id: "u2", role: "user", text: "No, call it 'Export file' instead.", images: 0 },
  { t: "notice", id: "n1", kind: "task", text: "Background task finished: run the tests" },
  { t: "turn", id: "u3", at: "2026-12-05T10:03:00Z" },
  { t: "message", id: "u3", role: "user", text: "Run the tests before you finish.", images: 0 },
  { t: "message", id: "a2", role: "assistant", text: "Done. I renamed the button. All tests pass.", images: 0 },
];

test("5.1 verify: a fixture session yields items in order with the correction winning", () => {
  const order = orderFromTimeline(SESSION);
  assert.deepEqual(
    order.items.map((i) => [i.kind, i.id]),
    [
      ["task", "u1"],
      ["answer", "q1"],
      ["correction", "u2"],
      ["process", "u3"],
    ],
  );
  assert.equal(order.items[2]!.replaces, "u1", "the correction replaces the task it corrects");
  assert.equal(order.items[1]!.text, "Change the tooltip too? → No");
  assert.equal(order.items[0]!.at, "2026-12-05T10:00:00Z");
  // The correction wins: the replaced task is no longer an effective item.
  assert.deepEqual(effectiveItems(order).map((i) => i.id), ["q1", "u2", "u3"]);
  assert.deepEqual(validate("OrderRecord", order), []);
});

test("5.1: only owner turns enter — not the agent's text, not a notice, not a turn the host marks as not the owner's", () => {
  const order = orderFromTimeline(SESSION, { ownerTurn: (id) => id !== "u3" });
  assert.ok(!order.items.some((i) => i.text.includes("Should the tooltip")), "an assistant message is never an order item");
  assert.ok(!order.items.some((i) => i.text.startsWith("Background task")), "a notice is never an order item");
  assert.ok(!order.items.some((i) => i.id === "u3"), "a turn the host says is not the owner's is left out (8.4)");
});

test("5.1: a skipped question is no answer; German correction markers are corrections", () => {
  const order = orderFromTimeline([
    { t: "turn", id: "u1", at: null },
    { t: "message", id: "u1", role: "user", text: "Mach den Knopf blau.", images: 0 },
    { t: "question.resolved", id: "q1", answers: null },
    { t: "turn", id: "u2", at: null },
    { t: "message", id: "u2", role: "user", text: "Nein, lieber grün.", images: 0 },
  ]);
  assert.deepEqual(order.items.map((i) => i.kind), ["task", "correction"]);
  assert.equal(order.items[1]!.replaces, "u1");
  assert.equal(order.items[0]!.at, "unknown");
});

test("5.1: a second correction replaces the first one, which replaced the task", () => {
  const order = orderFromTimeline([
    { t: "message", id: "u1", role: "user", text: "Use red.", images: 0 },
    { t: "message", id: "u2", role: "user", text: "Actually, use blue.", images: 0 },
    { t: "message", id: "u3", role: "user", text: "No wait, green.", images: 0 },
  ]);
  assert.deepEqual(order.items.map((i) => i.replaces ?? null), [null, "u1", "u2"]);
  assert.deepEqual(effectiveItems(order).map((i) => i.text), ["No wait, green."]);
});

test("5.1: the worker's closing message enters only as claims, each under the brief's limit", () => {
  const long = "x".repeat(CLAIM_MAX_CHARS + 50);
  const claims = claimsOf(`Done. I renamed the button.\n- All tests pass\n- ${long}\n\n`);
  assert.deepEqual(claims.slice(0, 3), ["Done.", "I renamed the button.", "All tests pass"]);
  assert.equal(claims[3]!.length, CLAIM_MAX_CHARS);
  assert.deepEqual(claimsOf(""), []);
});

test("5.1: the result record carries diff, ledger and the test files the run changed, and validates", () => {
  const r = resultRecord({
    start: "tree:abc",
    diff: [
      { path: "src/ui/Toolbar.tsx", status: "modified", added: ["label='Export file'"], removed: ["label='Export'"] },
      { path: "src/ui/Toolbar.test.tsx", status: "modified", added: ["expect('Export file')"], removed: ["expect('Export')"] },
    ],
    closing: "Done. I renamed the button.",
  });
  assert.deepEqual(r.testsChanged, ["src/ui/Toolbar.test.tsx"]);
  assert.deepEqual(r.ledger, [], "no ledger recorded: empty, never invented");
  assert.deepEqual(r.claims, ["Done.", "I renamed the button."]);
  assert.deepEqual(validate("ResultRecord", r), []);
});
