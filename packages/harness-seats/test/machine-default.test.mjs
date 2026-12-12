// With seats.machineHold on and no machine check given, convene reads the one
// verdict file through packages/capacity. The state root points at a temp
// folder before the package loads, so the person's real ~/.agent-switch is
// never read.
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "harness-seats-machine-"));
process.env.AGENT_SWITCH_HOME = root;
const { SeatBreaker, buildPacket, convene, createRecorder } = await import("../src/index.ts");
const { writeVerdictFile, clearVerdictFile } = await import("../../capacity/src/verdict-file.ts");
const { record } = await import("../../capacity/test/helpers.mjs");
const { AT, SESSION, ACTION, stagingClassification } = await import("./helpers.mjs");

test.after(() => fs.rmSync(root, { recursive: true, force: true }));

function seat() {
  const s = { id: "a", vendor: "anthropic", calls: 0, run: async () => (s.calls++, { kind: "output", stdout: JSON.stringify({ verdict: "run", reason: "ok" }) }) };
  return s;
}

const go = (a) => {
  const p = buildPacket({ session: SESSION, action: ACTION, classification: stagingClassification() });
  return convene({ sessionId: "s", session: SESSION, packet: p.packet, seats: [a], risk: "normal", authorization: "strong", breaker: new SeatBreaker(), recorder: createRecorder(() => {}), newInstance: () => "i", now: () => AT, machineHold: true });
};

test("a fresh hold in the verdict file holds the seat", async () => {
  writeVerdictFile(record({ sampledAt: Date.now() }));
  const a = seat();
  const r = await go(a);
  assert.deepEqual([r.decision, r.status, a.calls], ["held", "held", 0]);
});

test("no verdict file is unknown: the seat runs", async () => {
  clearVerdictFile();
  const a = seat();
  const r = await go(a);
  assert.deepEqual([r.decision, a.calls], ["run", 1]);
});

test("a hold written by a writer in shadow lets the seat run", async () => {
  writeVerdictFile(record({ sampledAt: Date.now(), hold: false }));
  const a = seat();
  const r = await go(a);
  assert.deepEqual([r.decision, a.calls], ["run", 1]);
});
