import { test } from "node:test";
import assert from "node:assert/strict";

import { WORKER_FINDING_FIELDS, discloseToWorker } from "../src/order/disclose.js";

test("6.3: the fields a worker may receive are a closed list", () => {
  assert.deepEqual([...WORKER_FINDING_FIELDS], ["item", "state", "what"]);
  const ok = discloseToWorker({ item: "u1", state: "not-met", what: "The tooltip still says 'Export'." });
  assert.deepEqual(ok, { ok: true, finding: { item: "u1", state: "not-met", what: "The tooltip still says 'Export'." } });
});

test("6.3 verify: a finding carrying the reviewer's method or a limit is refused", () => {
  const refused = [
    { item: "u1", state: "not-met", what: "x", method: "compared the meaning hunks" },
    { item: "u1", state: "not-met", what: "x", depth: "D2" },
    { item: "u1", state: "partly", what: "Checked at D3 because the meaning list names this file." },
    { item: "u1", state: "partly", what: "Over the limit of 10 lines in 2 files." },
    { item: "u1", state: "partly", what: "Your change crossed the dial threshold." },
    { item: "u1", state: "partly", what: "Die Grenze liegt bei 10 Zeilen." },
    { item: "u1", state: "partly", what: "Steht im Korpus als Fall." },
    { item: "u1", state: "met", what: "fine" },
    "not an object",
    { item: "", state: "not-met", what: "x" },
  ];
  for (const f of refused) {
    const r = discloseToWorker(f);
    assert.equal(r.ok, false, JSON.stringify(f));
    if (!r.ok) assert.ok(r.reason.length > 0);
  }
});
