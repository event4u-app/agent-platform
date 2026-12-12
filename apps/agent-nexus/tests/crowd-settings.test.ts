// road-to-a-capacity-measured-from-another-machine 1.2: `crowd settings` and its first
// key `heldTimings` (default off), and the visit timings it decides about.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { CROWD_SETTINGS_DEFAULTS, readCrowdSettings, resetCrowdSettings, setCrowdSetting } from "../src/crowd-settings.js";
import { cardOf, cardText } from "../src/crowd-card.js";
import { timingsOf, type CrowdRecord } from "../src/crowd-stops.js";
import { readCrowd, type CrowdRun } from "../src/crowd-runs.js";

const tmp = () => fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "crowd-set-")));

test("settings: absent or damaged reads as the defaults; heldTimings ships off", () => {
  const d = tmp();
  const file = path.join(d, "crowd-settings.json");
  assert.deepEqual(CROWD_SETTINGS_DEFAULTS, { heldTimings: false, targetRoom: false, rampSteps: [1, 5, 10, 15, 20] });
  assert.deepEqual(readCrowdSettings(file), { heldTimings: false, targetRoom: false, rampSteps: [1, 5, 10, 15, 20] });
  fs.writeFileSync(file, "{not json");
  assert.deepEqual(readCrowdSettings(file), { heldTimings: false, targetRoom: false, rampSteps: [1, 5, 10, 15, 20] });
  fs.writeFileSync(file, JSON.stringify({ heldTimings: "yes" }));
  assert.deepEqual(readCrowdSettings(file), { heldTimings: false, targetRoom: false, rampSteps: [1, 5, 10, 15, 20] }, "only a real true switches it on");
});

test("settings: set on and off, unknown keys kept, a bad key or value refused; reset returns the default", () => {
  const d = tmp();
  const file = path.join(d, "crowd-settings.json");
  fs.writeFileSync(file, JSON.stringify({ later: 1 }));
  assert.deepEqual(setCrowdSetting("heldTimings", "on", file), { heldTimings: true, targetRoom: false, rampSteps: [1, 5, 10, 15, 20] });
  assert.deepEqual(readCrowdSettings(file), { heldTimings: true, targetRoom: false, rampSteps: [1, 5, 10, 15, 20] });
  assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).later, 1);
  if (process.platform !== "win32") assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.deepEqual(setCrowdSetting("heldTimings", "off", file), { heldTimings: false, targetRoom: false, rampSteps: [1, 5, 10, 15, 20] });
  assert.throws(() => setCrowdSetting("heldTimings", "maybe", file), /on or off/);
  assert.throws(() => setCrowdSetting("ceiling", "50", file), /no crowd setting ceiling/);
  setCrowdSetting("heldTimings", "on", file);
  assert.deepEqual(resetCrowdSettings(file), { heldTimings: false, targetRoom: false, rampSteps: [1, 5, 10, 15, 20] });
  assert.deepEqual(readCrowdSettings(file), { heldTimings: false, targetRoom: false, rampSteps: [1, 5, 10, 15, 20] });
  assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).later, 1, "reset drops only the keys it knows");
});

test("settings: rampSteps (CA6) is a rising list within the crowd ceiling; reset returns 1,5,10,15,20", () => {
  const d = tmp();
  const file = path.join(d, "crowd-settings.json");
  assert.deepEqual(setCrowdSetting("rampSteps", "2, 4,8", file).rampSteps, [2, 4, 8]);
  assert.deepEqual(readCrowdSettings(file).rampSteps, [2, 4, 8]);
  assert.throws(() => setCrowdSetting("rampSteps", "5,30", file), /30.*ceiling of 20/);
  assert.throws(() => setCrowdSetting("rampSteps", "on", file), /whole numbers/);
  assert.deepEqual(readCrowdSettings(file).rampSteps, [2, 4, 8], "a refused value changes nothing");
  fs.writeFileSync(file, JSON.stringify({ rampSteps: [1, 50] }));
  assert.deepEqual(readCrowdSettings(file).rampSteps, [1, 5, 10, 15, 20], "a stored list above the ceiling reads as the default");
  assert.deepEqual(resetCrowdSettings(file).rampSteps, [1, 5, 10, 15, 20]);
  assert.throws(() => setCrowdSetting("ramps", "on", file), /crowd ramp on/);
  fs.writeFileSync(file, JSON.stringify({ rampSteps: [{ toString: null }] }));
  assert.deepEqual(readCrowdSettings(file).rampSteps, [1, 5, 10, 15, 20], "review 8: a malformed list reads as the default");
});

test("timings: p50 and p95 of the visits the runner recorded; none without a visit", () => {
  const rec = (ms: number): CrowdRecord => ({ t: "test", ms, status: "passed", at: 0 });
  assert.equal(timingsOf([]), undefined);
  assert.equal(timingsOf([{ t: "end", at: 0 } as any]), undefined);
  const t = timingsOf([...Array.from({ length: 19 }, (_, i) => rec((i + 1) * 10)), rec(1000)]);
  assert.deepEqual(t, { visits: 20, p50Ms: 100, p95Ms: 190 });
  assert.deepEqual(timingsOf([rec(42)]), { visits: 1, p50Ms: 42, p95Ms: 42 });
});

const RUN: CrowdRun = {
  id: "cr-20261212-abcdef",
  host: "127.0.0.1:4000",
  origin: "http://127.0.0.1:4000",
  path: "/",
  targetClass: "local",
  shares: [],
  hosts: ["127.0.0.1:4000"],
  visit: { file: "v.spec.ts", sha: "c".repeat(64) },
  project: "/tmp/p",
  commit: null,
  runner: { name: "playwright", version: null },
  load: { planned: { visitors: 5, model: "closed", seconds: 10, estimatedRequests: 50, writes: false } },
  state: "ended",
  verdict: { verdict: "run", reason: "local" },
  askedAt: "2026-12-12T10:00:00.000Z",
  timings: { visits: 40, p50Ms: 120, p95Ms: 480 },
};
const sample = (verdict: "go" | "hold", at: number) => ({ sampledAt: at, verdict, reason: verdict === "hold" ? "memory-low" : "ok", source: "live" as const, cpu: "known" as const });
const gen = (verdicts: Array<"go" | "hold">) => ({ os: "linux", cores: 4, memoryMiB: 4096, addresses: ["10.0.0.2"], target: ["127.0.0.1"], samples: verdicts.map((v, i) => sample(v, i + 1)) });

test("heldTimings: a run whose generator never held shows its timings either way", () => {
  for (const heldTimings of [false, true]) {
    const c = cardOf({ ...RUN, generator: gen(["go", "go"]) }, false, "linux", { heldTimings });
    assert.deepEqual(c.timings, { visits: 40, p50Ms: 120, p95Ms: 480, held: false, shown: true });
    assert.match(cardText(c).join("\n"), /Timings: {3}40 visits; p50 120 ms, p95 480 ms$/m);
  }
});

test("heldTimings off: a run with a hold sample shows only the hold, no number", () => {
  const c = cardOf({ ...RUN, generator: gen(["go", "hold", "go"]) }, false, "linux", { heldTimings: false });
  assert.deepEqual(c.timings, { visits: 40, held: true, shown: false });
  const text = cardText(c).join("\n");
  assert.match(text, /Timings: {3}not shown: the generator was short of room \(hold\) during this run \(crowd settings set heldTimings on shows them, marked\)/);
  assert.doesNotMatch(text, /120 ms|480 ms/);
  // The default (no settings passed) is off.
  assert.equal(cardOf({ ...RUN, generator: gen(["hold", "go"]) }, false).timings?.shown, false);
});

test("heldTimings on: a run with a hold sample shows its timings, marked", () => {
  const c = cardOf({ ...RUN, generator: gen(["go", "hold"]) }, false, "linux", { heldTimings: true });
  assert.deepEqual(c.timings, { visits: 40, p50Ms: 120, p95Ms: 480, held: true, shown: true });
  assert.match(cardText(c).join("\n"), /Timings: {3}40 visits; p50 120 ms, p95 480 ms — measured while the generator was short of room \(hold\); not a capacity/);
});

test("timings on the record: read back whole, absent on older records, bad values dropped", () => {
  const d = tmp();
  const file = path.join(d, "crowd-runs.json");
  fs.writeFileSync(file, JSON.stringify({ schema: 1, runs: [RUN, { ...RUN, id: "cr-20261212-abcde0", timings: undefined }, { ...RUN, id: "cr-20261212-abcde1", timings: { visits: -1, p50Ms: "x" } }] }));
  const runs = readCrowd(file).runs;
  assert.equal(readCrowd(file).off, undefined);
  assert.deepEqual(runs[0]!.timings, { visits: 40, p50Ms: 120, p95Ms: 480 });
  assert.equal(runs[1]!.timings, undefined);
  assert.equal(runs[2]!.timings, undefined);
  assert.equal(cardOf(runs[1]!, false).timings, undefined);
});

test("capacity 2.1: targetRoom ships off, switches on and off, and reset turns it off again", () => {
  const d = tmp();
  const file = path.join(d, "crowd-settings.json");
  assert.equal(readCrowdSettings(file).targetRoom, false);
  fs.writeFileSync(file, JSON.stringify({ targetRoom: "on" }));
  assert.equal(readCrowdSettings(file).targetRoom, false, "only a real true switches it on");
  assert.deepEqual(setCrowdSetting("targetRoom", "on", file), { heldTimings: false, targetRoom: true, rampSteps: [1, 5, 10, 15, 20] });
  assert.deepEqual(setCrowdSetting("heldTimings", "on", file), { heldTimings: true, targetRoom: true, rampSteps: [1, 5, 10, 15, 20] }, "one key does not touch the other");
  assert.deepEqual(resetCrowdSettings(file), { heldTimings: false, targetRoom: false, rampSteps: [1, 5, 10, 15, 20] });
  assert.equal(fs.existsSync(file), false, "reset with nothing else in the file removes it");
});
