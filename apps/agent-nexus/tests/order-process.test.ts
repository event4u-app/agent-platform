import { test } from "node:test";
import assert from "node:assert/strict";

import type { OrderRecord } from "../src/vendor/harness/index.js";
import { PROCESS_RECOGNIZERS, checkProcess, requiredProcess } from "../src/order/process.js";

const order = (...texts: string[]): OrderRecord => ({ items: texts.map((text, i) => ({ id: `u${i + 1}`, kind: i === 0 ? "task" : "process", text, at: "unknown" })) });

test("5.7: the recognizers are data, each with English and German phrasing", () => {
  assert.deepEqual(PROCESS_RECOGNIZERS.map((r) => r.id).sort(), ["council", "pr", "tests"]);
  for (const r of PROCESS_RECOGNIZERS) {
    assert.ok(r.phrases.en.length > 0 && r.phrases.de.length > 0, r.id);
    assert.ok(["council-run", "test-run", "pr-opened"].includes(r.effect), r.effect);
  }
});

test("5.7 verify: zero council runs reports not met, with no model call", () => {
  const checks = checkProcess(order("Refactor the parser and use the council on the design."), { councilRuns: 0, commands: [] });
  assert.equal(checks.length, 1);
  assert.equal(checks[0]!.instruction, "council");
  assert.equal(checks[0]!.state, "not-met");
  assert.equal(checks[0]!.count, 0);
  assert.equal(checks[0]!.item, "u1");
  assert.equal(checks[0]!.modelCalls, 0);
});

test("5.7: a council run, a test command and an opened PR count as met", () => {
  const checks = checkProcess(order("Fix it.", "Frag den Council.", "Lass die Tests laufen.", "Open a PR when done."), {
    councilRuns: 1,
    commands: [
      { command: "cd apps/x && pnpm test", ok: false },
      { command: "gh pr create --fill", ok: true },
    ],
  });
  assert.deepEqual(
    checks.map((c) => [c.instruction, c.state, c.count]),
    [
      ["council", "met", 1],
      ["tests", "met", 1],
      ["pr", "met", 1],
    ],
  );
});

test("5.7: a failed `gh pr create` opened no PR; an echo of a test command is no test run", () => {
  const checks = checkProcess(order("Run the tests and open a pull request."), {
    councilRuns: 0,
    commands: [
      { command: "gh pr create --fill", ok: false },
      { command: "echo 'npm test'", ok: true },
    ],
  });
  assert.deepEqual(checks.map((c) => [c.instruction, c.state]), [
    ["tests", "not-met"],
    ["pr", "not-met"],
  ]);
});

test("5.7: the correction wins — a later negation withdraws the instruction (en and de)", () => {
  assert.deepEqual(requiredProcess(order("Open a PR.", "Don't open a PR after all.")).map((r) => r.instruction), []);
  assert.deepEqual(requiredProcess(order("Erstelle einen PR.", "Doch keinen PR erstellen.")).map((r) => r.instruction), []);
  assert.deepEqual(requiredProcess(order("Don't run the tests.", "Run the tests after all.")).map((r) => r.instruction), ["tests"]);
});

test("5.7: a replaced item does not count", () => {
  const o: OrderRecord = {
    items: [
      { id: "u1", kind: "task", text: "Use the council.", at: "unknown" },
      { id: "u2", kind: "correction", text: "No, just do it.", at: "unknown", replaces: "u1" },
    ],
  };
  assert.deepEqual(requiredProcess(o), []);
});

test("5.7: ledger lines count as evidence too", () => {
  const checks = checkProcess(order("Run the tests."), {
    councilRuns: 0,
    commands: [],
    ledger: [{ at: "2026-12-05T10:00:00Z", tool: "Bash", effect: { verb: "execute", object: "npx vitest run", scope: ".", target: "local" }, class: "A", verdict: "run", outcome: "ran" }],
  });
  assert.equal(checks[0]!.state, "met");
});
