// Crowd CQ4 (council 2026-12-15): a crowd is sized as a fixed number of
// visitors at once (closed model). An arrival-rate (open) load counts as within
// a ceiling only when something caps the visits in flight at its visitor
// count; without that cap the ceiling says nothing about the load.
import assert from "node:assert/strict";
import { test } from "node:test";

import { classify, decideLoad, LOCAL_LOAD_CEILING } from "../src/index.ts";
import { DEFAULT_CONTEXT } from "./fixtures/corpus.mjs";

const loadOf = (command) => classify({ tool: "Bash", input: { command } }, DEFAULT_CONTEXT).effects.find((e) => e.verb === "load");

test("CQ4: an open load without a positive rate is never within a ceiling", () => {
  for (const ratePerSecond of [undefined, 0, -5, Number.NaN]) {
    const load = { visitors: 5, model: "open", seconds: 30, estimatedRequests: 150, writes: false, ...(ratePerSecond === undefined ? {} : { ratePerSecond }) };
    const v = decideLoad({ load, target: "local" });
    assert.equal(v.verdict, "ask", String(ratePerSecond));
    assert.match(v.reason, /rate/);
  }
});

test("CQ4: an open load with a rate and capped visits in flight is judged like a closed one", () => {
  const open = { visitors: 10, model: "open", ratePerSecond: 50, seconds: 30, estimatedRequests: 1500, writes: false };
  assert.equal(decideLoad({ load: open, target: "local" }).verdict, "run");
  assert.equal(decideLoad({ load: { ...open, visitors: LOCAL_LOAD_CEILING.maxVisitors + 1 }, target: "local" }).verdict, "ask");
});

test("CQ4: vegeta without -max-workers has no cap on visits in flight and is asked, not sized by its initial workers", () => {
  const e = loadOf("echo 'GET http://localhost:3000/' | vegeta attack -rate 1000/1s -duration 60s -workers 5");
  assert.ok(e, "recognised as a load");
  assert.equal(e.load, undefined, "unsized: -workers is vegeta's starting count, not a cap");
  const capped = loadOf("echo 'GET http://localhost:3000/' | vegeta attack -rate 1000/1s -duration 60s -max-workers 5");
  assert.equal(capped.load.visitors, 5);
  assert.equal(capped.load.model, "open");
});
