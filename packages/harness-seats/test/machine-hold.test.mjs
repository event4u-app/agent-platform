// A seat is a `verify` start (spawn roadmap 3.7, D18). With the harness setting
// seats.machineHold on, a seat the machine holds is not called and reads `held`:
// never run, never passed, never waived, never a seat failure. The gate stays
// shut while it is held and the same review runs once the machine has room.
// Off (the default), the machine is never consulted and nothing changes.
import assert from "node:assert/strict";
import { test } from "node:test";

import { DEFAULT_HARNESS_SETTINGS } from "../../harness/src/settings.ts";
import { MACHINE_HOLD, SEAT_TIER, SeatBreaker, buildPacket, convene, createRecorder, validateRecord } from "../src/index.ts";
import { AT, SESSION, ACTION, stagingClassification } from "./helpers.mjs";

const packet = () => {
  const r = buildPacket({ session: SESSION, action: ACTION, classification: stagingClassification() });
  assert.ok(r.ok, JSON.stringify(r.errors));
  return r.packet;
};

function seat(id, vendor) {
  const s = { id, vendor, calls: 0, run: async () => (s.calls++, { kind: "output", stdout: JSON.stringify({ verdict: "run", reason: `${id} runs` }) }) };
  return s;
}

const HOLD = { verdict: "hold", reason: "memory-low", held: true, wouldHold: true };
const GO = { verdict: "go", reason: "ok", held: false, wouldHold: false };
const UNKNOWN = { verdict: "unknown", reason: "stale", held: false, wouldHold: false };

let n = 0;
function run(over) {
  const lines = [];
  const input = {
    sessionId: "session-1",
    session: SESSION,
    packet: packet(),
    risk: "normal",
    authorization: "strong",
    breaker: new SeatBreaker(),
    recorder: createRecorder((l) => lines.push(l)),
    newInstance: () => `inst-${++n}`,
    now: () => AT,
    ...over,
  };
  return convene(input).then((r) => ({ r, recs: lines.map((l) => JSON.parse(l)) }));
}

test("a seat is a verify start, and the machine hold ships off", () => {
  assert.equal(SEAT_TIER, "verify");
  assert.equal(MACHINE_HOLD, false);
  assert.equal(DEFAULT_HARNESS_SETTINGS.seats.machineHold, false);
});

test("off (default): a holding machine is never asked and the seat runs", async () => {
  let asked = 0;
  const a = seat("a", "anthropic");
  const { r } = await run({ seats: [a], machine: () => (asked++, HOLD) });
  assert.deepEqual([r.decision, r.status, a.calls, asked], ["run", "enforced", 1, 0]);
});

test("on: a held seat is not called and reads held, never run", async () => {
  const a = seat("a", "anthropic");
  const asked = [];
  const { r, recs } = await run({ seats: [a], machineHold: true, machine: (tier) => (asked.push(tier), HOLD) });
  assert.deepEqual([r.decision, r.status, r.calls, a.calls], ["held", "held", 0, 0]);
  assert.match(r.reason, /memory-low/);
  assert.deepEqual(asked, ["verify"]);
  assert.deepEqual(recs.map((x) => [x.kind, x.decision, x.status]), [["convergence", "held", "held"]]);
  for (const x of recs) assert.deepEqual(validateRecord(x), []);
});

test("the gate stays shut on every try while held, and the same review runs once the machine has room", async () => {
  const a = seat("a", "anthropic");
  const breaker = new SeatBreaker(1);
  let state = HOLD;
  for (let i = 0; i < 3; i++) {
    const { r } = await run({ seats: [a], machineHold: true, machine: () => state, breaker });
    assert.notEqual(r.decision, "run");
    assert.equal(r.status, "held");
  }
  assert.equal(breaker.tripped, false, "a hold is not a seat failure");
  state = GO;
  const { r } = await run({ seats: [a], machineHold: true, machine: () => state, breaker });
  assert.deepEqual([r.decision, r.status, a.calls], ["run", "enforced", 1]);
});

test("on: an unknown reading never holds", async () => {
  const a = seat("a", "anthropic");
  const { r } = await run({ seats: [a], machineHold: true, machine: () => UNKNOWN });
  assert.deepEqual([r.decision, a.calls], ["run", 1]);
});

test("on: a machine check that throws is unknown and never holds", async () => {
  const a = seat("a", "anthropic");
  const { r } = await run({ seats: [a], machineHold: true, machine: () => { throw new Error("unreadable"); } });
  assert.deepEqual([r.decision, a.calls], ["run", 1]);
});

test("on: the machine is read once, before the first seat: an admitted review runs to its end", async () => {
  const a = seat("a", "anthropic");
  const b = seat("b", "openai");
  let asked = 0;
  const { r } = await run({ seats: [a, b], risk: "high", machineHold: true, machine: () => (asked++ === 0 ? GO : HOLD) });
  assert.deepEqual([r.decision, r.status, a.calls, b.calls, asked], ["run", "enforced", 1, 1, 1]);
});

test("on: a hold with an empty reason still holds", async () => {
  const a = seat("a", "anthropic");
  const { r } = await run({ seats: [a], machineHold: true, machine: () => ({ ...HOLD, reason: "" }) });
  assert.deepEqual([r.decision, r.status, a.calls], ["held", "held", 0]);
});

test("off: the first seat is called before convene returns, as before the machine hold existed", () => {
  const a = seat("a", "anthropic");
  const lines = [];
  const p = convene({ sessionId: "s", session: SESSION, packet: packet(), seats: [a], risk: "normal", authorization: "strong", breaker: new SeatBreaker(), recorder: createRecorder((l) => lines.push(l)), newInstance: () => "i", now: () => AT });
  assert.equal(a.calls, 1);
  return p;
});

test("a record that says held and ran at once is refused", () => {
  const base = { at: AT, session: "s", packetHash: "0".repeat(64), textVersion: "seat-v2", reason: "r", net: "seats" };
  assert.notDeepEqual(validateRecord({ kind: "convergence", ...base, decision: "run", instances: [], status: "held" }), []);
  assert.notDeepEqual(validateRecord({ kind: "convergence", ...base, decision: "held", instances: [], status: "enforced" }), []);
  assert.notDeepEqual(validateRecord({ kind: "seat-call", ...base, seat: { id: "a", vendor: "v", instance: "i" }, outcome: "run", status: "held" }), []);
  assert.deepEqual(validateRecord({ kind: "convergence", ...base, decision: "held", instances: [], status: "held" }), []);
});

test("code-decided cases still decide before the machine is asked", async () => {
  let asked = 0;
  const a = seat("a", "anthropic");
  const p = buildPacket({ session: SESSION, action: ACTION, classification: stagingClassification({ target: { class: "production", source: "flag", value: "production" } }) });
  assert.ok(p.ok);
  const { r } = await run({ seats: [a], packet: p.packet, machineHold: true, machine: () => (asked++, HOLD) });
  assert.deepEqual([r.decision, r.status, asked, a.calls], ["ask-owner", "enforced", 0, 0]);
});
