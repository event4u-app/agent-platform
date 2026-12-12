// Capacity roadmap 4.1 (road-to-a-capacity-measured-from-another-machine, CA5, CA7, CA8):
// the CapacityStatement builder reads a ramp record and its child run records and
// nothing else. No number beyond the largest measured step; a void, unsettled or
// generator-held step ends the claim below it; same-machine or unproven separation
// gives no statement of either form; a different ramp hash refuses a comparison.
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  DEFAULT_HARNESS_SETTINGS,
  buildCapacityStatement,
  capacityStatementText,
  compareCapacity,
  resolveHarnessSettings,
} from "../src/index.ts";

const HOST = "staging.example.test";
const RAMP_HASH = "a".repeat(64);
const stepHash = (step) => step.toString(16).padStart(64, "0");

const sample = (sampledAt, over = {}) => ({ sampledAt, verdict: "go", reason: "room", source: "live", cpu: "known", ...over });

const gen = (over = {}) => ({
  os: "linux",
  cores: 8,
  memoryMiB: 16384,
  addresses: ["127.0.0.1", "::1", "10.0.0.2"],
  target: ["10.0.0.9"],
  samples: [sample(1), sample(2), sample(3)],
  ...over,
});

const target = () => ({ samples: [{ sampledAt: 5, readAt: 6, verdict: "go", reason: "room", cpu: "known", source: "file" }] });

/** One ended child run of `step`, rep `rep`; `over` replaces fields. */
const run = (step, rep, over = {}) => ({
  id: `cr-20261212-${String(step).padStart(3, "0")}${rep}00`,
  host: HOST,
  origin: `https://${HOST}`,
  path: "/shop",
  targetClass: "staging",
  entry: "staging",
  commit: "abc1234",
  state: "ended",
  stopReason: "planned-end",
  load: { planned: { visitors: step, model: "closed", seconds: 60, estimatedRequests: step * 60, writes: false } },
  routesHit: { "/shop": step * 10, "/cart": step },
  generator: gen(),
  targetMachine: target(),
  timings: { visits: step * 10, p50Ms: 100 + step, p95Ms: 200 + step * 2 },
  ...over,
});

/** A ramp over `steps` with the given child runs (records); children follow the runs. */
function rampOf(steps, runs, over = {}) {
  const children = runs.map((r) => ({ step: r.load.planned.visitors, rep: Number(r.id.slice(-3, -2)), run: r.id, hash: stepHash(r.load.planned.visitors) }));
  return {
    id: "rp-20261212-abcdef",
    host: HOST,
    origin: `https://${HOST}`,
    path: "/shop",
    targetClass: "staging",
    entry: "staging",
    seconds: 60,
    steps,
    hash: RAMP_HASH,
    state: "ended",
    children,
    ...over,
  };
}

/** Both repetitions of each step, all held. */
const heldRuns = (steps, over = () => ({})) => steps.flatMap((s) => [run(s, 1, over(s, 1)), run(s, 2, over(s, 2))]);

const STEPS = [1, 5, 10, 15, 20];

// ---- the claim -----------------------------------------------------------------

test("every step held on separate machines: held up to the largest step, with class, host, commit, hash, model, generator", () => {
  const runs = heldRuns(STEPS);
  const s = buildCapacityStatement(rampOf(STEPS, runs), runs);
  assert.equal(s.kind, "held-up-to");
  assert.equal(s.heldUpTo, 20);
  assert.equal(s.failedAt, undefined);
  assert.deepEqual(s.measured, STEPS);
  assert.equal(s.separation, "apart");
  assert.deepEqual(s.target, { host: HOST, class: "staging", entry: "staging", route: "/shop" });
  assert.equal(s.commit, "abc1234");
  assert.equal(s.hash, RAMP_HASH);
  assert.equal(s.model, "closed");
  assert.deepEqual(s.generator, { os: "linux", cores: 8, memoryMiB: 16384 });
  const text = capacityStatementText(s).join("\n");
  assert.match(text, /held up to 20 visitors/);
  assert.match(text, /staging/);
  assert.match(text, new RegExp(HOST.replace(/\./g, "\\.")));
  assert.match(text, /abc1234/);
  assert.match(text, /aaaaaaaaaaaaaaaa/);
  assert.match(text, /closed/);
  assert.match(text, /linux, 8 cores/);
});

test("no number beyond the largest measured step: the ramp's own result is not read, only the children's records", () => {
  const runs = heldRuns([1, 5, 10]);
  // The ramp says it held at 20; the records only reach 10.
  const s = buildCapacityStatement(rampOf(STEPS, runs, { result: { kind: "held", step: 20 } }), runs);
  assert.equal(s.kind, "held-up-to");
  assert.equal(s.heldUpTo, 10);
  assert.deepEqual(s.measured, [1, 5, 10]);
  assert.equal(s.endedBy?.step, 15);
  assert.equal(s.endedBy?.kind, "not-run");
  const text = capacityStatementText(s).join("\n");
  assert.doesNotMatch(text, /\b(15|20) visitors/);
});

test("a step with only one repetition recorded is not measured and ends the claim below it", () => {
  const runs = [...heldRuns([1, 5]), run(10, 1)];
  const s = buildCapacityStatement(rampOf(STEPS, runs), runs);
  assert.equal(s.heldUpTo, 5);
  assert.deepEqual(s.endedBy, { step: 10, kind: "not-run" });
});

test("a void step (stop button) ends the claim below it; every step above never counts", () => {
  const runs = [...heldRuns([1, 5]), run(10, 1), run(10, 2, { stopReason: "stopped" }), ...heldRuns([15, 20])];
  const s = buildCapacityStatement(rampOf(STEPS, runs), runs);
  assert.equal(s.kind, "held-up-to");
  assert.equal(s.heldUpTo, 5);
  assert.deepEqual(s.endedBy, { step: 10, kind: "void", reason: "stopped" });
  assert.deepEqual(s.measured, [1, 5, 10]);
  assert.ok(s.steps.filter((x) => x.step > 10).every((x) => x.result === "not-counted"));
});

test("a missing child record is void, not held", () => {
  const runs = [...heldRuns([1, 5]), run(10, 1)];
  const ramp = rampOf(STEPS, [...runs, run(10, 2)]);
  // Recorded as never run, so the gap does not touch separation (review 2 covers the other case).
  ramp.children[5].outcome = "void";
  ramp.children[5].reason = "declined";
  const s = buildCapacityStatement(ramp, runs);
  assert.equal(s.heldUpTo, 5);
  assert.deepEqual(s.endedBy, { step: 10, kind: "void", reason: "missing" });
});

test("the ramp's recorded outcome can only make a step stricter, never better", () => {
  const runs = heldRuns([1, 5, 10]);
  const ramp = rampOf([1, 5, 10], runs);
  ramp.children[4].outcome = "void";
  ramp.children[4].reason = "ramps-off";
  const s = buildCapacityStatement(ramp, runs);
  assert.equal(s.heldUpTo, 5);
  assert.deepEqual(s.endedBy, { step: 10, kind: "void", reason: "ramps-off" });
});

test("unsettled (a stop condition in one of two repetitions): held up to the step before, the unsettled step named", () => {
  const runs = [...heldRuns([1, 5]), run(10, 1, { stopReason: "slow" }), run(10, 2)];
  const s = buildCapacityStatement(rampOf(STEPS, runs), runs);
  assert.equal(s.kind, "held-up-to");
  assert.equal(s.heldUpTo, 5);
  assert.deepEqual(s.endedBy, { step: 10, kind: "unsettled", reason: "slow" });
  assert.match(capacityStatementText(s).join("\n"), /unsettled at 10 visitors/);
});

test("a generator hold sample voids the step even when the run held; its timings only with heldTimings on, marked", () => {
  const holdGen = gen({ samples: [sample(1), sample(2, { verdict: "hold", reason: "memory-low" }), sample(3)] });
  const runs = [...heldRuns([1, 5]), run(10, 1, { generator: holdGen }), run(10, 2)];
  const off = buildCapacityStatement(rampOf(STEPS, runs), runs);
  assert.equal(off.heldUpTo, 5);
  assert.deepEqual(off.endedBy, { step: 10, kind: "void", reason: "generator-hold" });
  const ten = off.steps.find((x) => x.step === 10);
  assert.equal(ten.generatorHold, true);
  assert.ok(ten.runs.every((r) => r.timings === undefined));
  const on = buildCapacityStatement(rampOf(STEPS, runs), runs, { heldTimings: true });
  const tenOn = on.steps.find((x) => x.step === 10);
  assert.ok(tenOn.runs.every((r) => r.timings !== undefined && r.timingsHeld === true));
  assert.equal(on.heldUpTo, 5);
  assert.match(capacityStatementText(off).join("\n"), /generator.*hold/i);
});

test("failed in both repetitions: first failed at N with the stop condition, step and route", () => {
  const runs = [...heldRuns([1, 5]), run(10, 1, { stopReason: "error-share" }), run(10, 2, { stopReason: "error-share" })];
  const s = buildCapacityStatement(rampOf(STEPS, runs), runs);
  assert.equal(s.kind, "first-failed-at");
  assert.deepEqual(s.failedAt, { step: 10, stop: "error-share", route: "/shop" });
  assert.equal(s.heldUpTo, 5);
  assert.match(capacityStatementText(s).join("\n"), /first failed at 10 visitors .*error-share.*\/shop/);
});

test("failed at the first step: first failed at 1, no held number", () => {
  const runs = [run(1, 1, { stopReason: "too-many" }), run(1, 2, { stopReason: "too-many" })];
  const s = buildCapacityStatement(rampOf(STEPS, runs), runs);
  assert.equal(s.kind, "first-failed-at");
  assert.equal(s.failedAt.step, 1);
  assert.equal(s.heldUpTo, undefined);
});

test("nothing held before the claim ended: no statement, no number", () => {
  const runs = [run(1, 1, { stopReason: "slow" }), run(1, 2)];
  const s = buildCapacityStatement(rampOf(STEPS, runs), runs);
  assert.equal(s.kind, "none");
  assert.deepEqual(s.none, ["no-step-held"]);
  assert.equal(s.heldUpTo, undefined);
  assert.doesNotMatch(capacityStatementText(s).join("\n"), /held up to|first failed at/);
});

test("a step whose commit differs from the first step's ends the claim below it", () => {
  const runs = heldRuns([1, 5, 10], (s) => (s === 10 ? { commit: "def5678" } : {}));
  const s = buildCapacityStatement(rampOf([1, 5, 10], runs), runs);
  assert.equal(s.heldUpTo, 5);
  assert.deepEqual(s.endedBy, { step: 10, kind: "void", reason: "commit-changed" });
});

// ---- CA8: separation ---------------------------------------------------------------

const noForm = (s) => {
  assert.equal(s.kind, "none");
  assert.equal(s.heldUpTo, undefined);
  assert.equal(s.failedAt, undefined);
  assert.equal(s.endedBy, undefined);
  const text = capacityStatementText(s).join("\n");
  assert.doesNotMatch(text, /held up to|first failed at/);
  // No size at all: not a step, not a measured list.
  assert.doesNotMatch(text, /\bvisitors\b/);
  assert.match(text, /no capacity statement/);
};

test("the target resolved to one of the generator's own addresses: same machine, no statement of either form", () => {
  const runs = heldRuns(STEPS, (s) => (s === 15 ? { generator: gen({ target: ["10.0.0.2"] }) } : {}));
  const s = buildCapacityStatement(rampOf(STEPS, runs), runs);
  noForm(s);
  assert.equal(s.separation, "same-machine");
  assert.deepEqual(s.none, ["same-machine"]);
  assert.match(capacityStatementText(s).join("\n"), /no capacity statement: the records show the generator and the target on the same machine/);
});

test("a loopback, unspecified or v4-mapped own target address is the same machine", () => {
  for (const t of [["127.0.0.1"], ["::1"], ["0.0.0.0"], ["::ffff:10.0.0.2"], ["127.8.0.1"]]) {
    const runs = heldRuns([1, 5], () => ({ generator: gen({ target: t }) }));
    const s = buildCapacityStatement(rampOf([1, 5], runs), runs);
    noForm(s);
    assert.equal(s.separation, "same-machine", t.join());
  }
});

test("same machine even on a failed ramp: a failure measured from the target's own machine is no statement either", () => {
  const runs = [run(1, 1, { stopReason: "slow", generator: gen({ target: ["127.0.0.1"] }) }), run(1, 2, { stopReason: "slow", generator: gen({ target: ["127.0.0.1"] }) })];
  noForm(buildCapacityStatement(rampOf(STEPS, runs), runs));
});

test("unproven separation gives no statement: no resolution, cut or empty address list, a child with no generator, a target that moved", () => {
  const cases = {
    "no resolution": (s) => (s === 5 ? { generator: gen({ target: [] }) } : {}),
    "no resolution in any run": () => ({ generator: gen({ target: [] }) }),
    "addresses cut": (s) => (s === 5 ? { generator: gen({ addressesCut: true }) } : {}),
    "no own addresses": (s) => (s === 5 ? { generator: gen({ addresses: [] }) } : {}),
    "no generator": (s) => (s === 5 ? { generator: undefined } : {}),
    "target moved": (s) => (s === 5 ? { generator: gen({ target: ["10.0.0.10"] }) } : {}),
  };
  for (const [name, over] of Object.entries(cases)) {
    const runs = heldRuns([1, 5, 10], over);
    const s = buildCapacityStatement(rampOf([1, 5, 10], runs), runs);
    noForm(s);
    assert.equal(s.separation, "not-proven", name);
    assert.deepEqual(s.none, ["not-proven"], name);
  }
});

test("the separation limit is said on every statement: addresses as resolved when each run started", () => {
  const runs = heldRuns([1, 5]);
  const text = capacityStatementText(buildCapacityStatement(rampOf([1, 5], runs), runs)).join("\n");
  assert.match(text, /resolved .*start/i);
});

// ---- what a statement is never built from ---------------------------------------------

test("an open ramp, a production or unknown target, or inconsistent records give no statement", () => {
  const runs = heldRuns([1, 5]);
  noForm(buildCapacityStatement(rampOf([1, 5], runs, { state: "open" }), runs));
  assert.deepEqual(buildCapacityStatement(rampOf([1, 5], runs, { state: "open" }), runs).none, ["ramp-open"]);
  for (const cls of ["production", "unknown"]) {
    const s = buildCapacityStatement(rampOf([1, 5], runs, { targetClass: cls }), runs);
    noForm(s);
    assert.deepEqual(s.none, ["target-class"]);
  }
  // A child run on another host than the ramp's.
  const other = heldRuns([1, 5], (s) => (s === 5 ? { host: "other.example.test" } : {}));
  assert.deepEqual(buildCapacityStatement(rampOf([1, 5], other), other).none, ["records-inconsistent"]);
  // Two repetitions of one step under different hashes.
  const ramp = rampOf([1, 5], runs);
  ramp.children[3].hash = stepHash(99);
  assert.deepEqual(buildCapacityStatement(ramp, runs).none, ["records-inconsistent"]);
  // A child whose run was sized differently from its step.
  const sized = heldRuns([1, 5]);
  const r2 = rampOf([1, 5], sized);
  sized[3].load.planned.visitors = 6;
  assert.deepEqual(buildCapacityStatement(r2, sized).none, ["records-inconsistent"]);
  // A child for a step the ramp does not have, or twice the same repetition.
  const r3 = rampOf([1, 5], runs);
  r3.children.push({ ...r3.children[0] });
  assert.deepEqual(buildCapacityStatement(r3, runs).none, ["records-inconsistent"]);
});

// ---- what was not seen ------------------------------------------------------------------

test("every not-seen line: generator room not fully seen (Windows CPU, only unknown, missed readings), target machine not seen", () => {
  // One generator machine per ramp (CA2): a Windows generator throughout, its CPU unknown from step 5 on.
  const win = (cpu) => gen({ os: "win32", samples: [sample(1, { cpu }), sample(2, { cpu })] });
  const runs = heldRuns([1, 5], (s) => (s === 5 ? { generator: win("unknown"), targetMachine: undefined } : { generator: win("known"), targetMachine: { samples: [], notSeen: "timeout", missed: 2 } }));
  const s = buildCapacityStatement(rampOf([1, 5], runs), runs);
  assert.equal(s.heldUpTo, 5);
  assert.ok(s.notSeen.some((n) => n.what === "generator-room" && n.step === 5 && n.reason === "cpu-unknown"));
  assert.ok(!s.notSeen.some((n) => n.what === "generator-room" && n.step === 1));
  // A generator machine that changes within a ramp: the records do not agree.
  const mixed = heldRuns([1, 5], (s) => (s === 5 ? { generator: win("known") } : {}));
  assert.deepEqual(buildCapacityStatement(rampOf([1, 5], mixed), mixed).none, ["records-inconsistent"]);
  assert.ok(s.notSeen.some((n) => n.what === "target-machine" && n.step === 1 && n.reason === "timeout"));
  assert.ok(s.notSeen.some((n) => n.what === "target-machine" && n.step === 5 && n.reason === "not-recorded"));
  const text = capacityStatementText(s).join("\n");
  assert.match(text, /generator room not fully seen/);
  assert.match(text, /target machine not seen/);

  const unknownOnly = heldRuns([1], () => ({ generator: gen({ samples: [sample(1, { verdict: "unknown", reason: "no-reading" })] }) }));
  assert.ok(buildCapacityStatement(rampOf([1], unknownOnly), unknownOnly).notSeen.some((n) => n.what === "generator-room"));
  const missed = heldRuns([1], () => ({ generator: gen({ missed: 1 }) }));
  assert.ok(buildCapacityStatement(rampOf([1], missed), missed).notSeen.some((n) => n.what === "generator-room"));
  const none = heldRuns([1], () => ({ generator: gen({ samples: [] }) }));
  assert.ok(buildCapacityStatement(rampOf([1], none), none).notSeen.some((n) => n.what === "generator-room"));
  const full = heldRuns([1]);
  assert.deepEqual(buildCapacityStatement(rampOf([1], full), full).notSeen, []);
});

test("spread per counted step: (max - min) / mean of the two repetitions; null when a repetition has no timings", () => {
  const runs = [run(1, 1, { timings: { visits: 10, p50Ms: 100, p95Ms: 200 } }), run(1, 2, { timings: { visits: 10, p50Ms: 300, p95Ms: 200 } }), run(5, 1, { timings: undefined }), run(5, 2)];
  const s = buildCapacityStatement(rampOf([1, 5], runs), runs);
  assert.deepEqual(s.steps[0].spread, { p50: 1, p95: 0 });
  assert.equal(s.steps[1].spread, null);
});

test("the same records give the same statement and text, whatever their order or container", () => {
  const runs = heldRuns(STEPS);
  const ramp = rampOf(STEPS, runs);
  const a = buildCapacityStatement(ramp, runs);
  const b = buildCapacityStatement({ ...ramp, children: [...ramp.children].reverse() }, new Map([...runs].reverse().map((r) => [r.id, r])));
  assert.deepEqual(a, b);
  assert.deepEqual(capacityStatementText(a), capacityStatementText(b));
});

// ---- comparison (CA1, CD10) -----------------------------------------------------------

test("a different ramp hash refuses a comparison", () => {
  const runs = heldRuns([1, 5]);
  const a = buildCapacityStatement(rampOf([1, 5], runs), runs);
  const b = buildCapacityStatement(rampOf([1, 5], runs, { hash: "b".repeat(64) }), runs);
  assert.deepEqual(compareCapacity(a, b), { comparable: false, reason: "different-ramp-hash" });
});

test("the same ramp hash on another host or route refuses a comparison (CD14's hash does not carry the host)", () => {
  const runs = heldRuns([1, 5]);
  const a = buildCapacityStatement(rampOf([1, 5], runs), runs);
  const moved = heldRuns([1, 5], () => ({ host: "other.example.test" }));
  const b = buildCapacityStatement(rampOf([1, 5], moved, { host: "other.example.test" }), moved);
  assert.equal(b.kind, "held-up-to");
  assert.deepEqual(compareCapacity(a, b), { comparable: false, reason: "different-target" });
});

test("no statement on either side refuses a comparison", () => {
  const runs = heldRuns([1, 5]);
  const a = buildCapacityStatement(rampOf([1, 5], runs), runs);
  const same = heldRuns([1, 5], () => ({ generator: gen({ target: ["127.0.0.1"] }) }));
  const b = buildCapacityStatement(rampOf([1, 5], same), same);
  assert.deepEqual(compareCapacity(a, b), { comparable: false, reason: "no-statement" });
  assert.deepEqual(compareCapacity(b, a), { comparable: false, reason: "no-statement" });
});

test("same hash: a timing difference counts only above the spread floor and both runs' spread", () => {
  const at = (p95) => heldRuns([1, 5], () => ({ timings: { visits: 10, p50Ms: 100, p95Ms: p95 } }));
  const base = at(200);
  const a = buildCapacityStatement(rampOf([1, 5], base), base);
  const near = at(380); // |380-200| / 290 = 0.62: below the default floor of 1.0
  const far = at(900); // 700 / 550 = 1.27: above it
  const c1 = compareCapacity(a, buildCapacityStatement(rampOf([1, 5], near), near));
  assert.equal(c1.comparable, true);
  assert.equal(c1.capacity, "same");
  assert.deepEqual(c1.steps.map((x) => x.p95), ["within-spread", "within-spread"]);
  const c2 = compareCapacity(a, buildCapacityStatement(rampOf([1, 5], far), far));
  assert.deepEqual(c2.steps.map((x) => x.p95), ["slower", "slower"]);
  const c3 = compareCapacity(a, buildCapacityStatement(rampOf([1, 5], near), near), { ...DEFAULT_HARNESS_SETTINGS, capacity: { spreadFloor: 0.5 } });
  assert.deepEqual(c3.steps.map((x) => x.p95), ["slower", "slower"]);
  // A wide spread within one statement raises the bar above the floor.
  const wide = heldRuns([1, 5], (_s, rep) => ({ timings: { visits: 10, p50Ms: 100, p95Ms: rep === 1 ? 50 : 350 } })); // mean 200, spread 1.5 > 1.27
  const w = buildCapacityStatement(rampOf([1, 5], wide), wide);
  const c4 = compareCapacity(w, buildCapacityStatement(rampOf([1, 5], far), far));
  assert.deepEqual(c4.steps.map((x) => x.p95), ["within-spread", "within-spread"]);
});

test("same hash: the held number compared, only steps both statements counted compared", () => {
  const all = heldRuns([1, 5, 10]);
  const part = [...heldRuns([1, 5]), run(10, 1, { stopReason: "slow" }), run(10, 2, { stopReason: "slow" })];
  const a = buildCapacityStatement(rampOf([1, 5, 10], all), all);
  const b = buildCapacityStatement(rampOf([1, 5, 10], part), part);
  const c = compareCapacity(a, b);
  assert.equal(c.comparable, true);
  assert.equal(c.capacity, "lower");
  assert.deepEqual(c.steps.map((x) => x.step), [1, 5]);
  assert.equal(compareCapacity(b, a).capacity, "higher");
});

// ---- the setting -------------------------------------------------------------------------

test("capacity.spreadFloor defaults to crowd 0.4's 1.0 and takes the owner's value", () => {
  assert.deepEqual(DEFAULT_HARNESS_SETTINGS.capacity, { spreadFloor: 1 });
  assert.equal(resolveHarnessSettings({ capacity: { spreadFloor: 1.5 } }).settings.capacity.spreadFloor, 1.5);
  const bad = resolveHarnessSettings({ capacity: { spreadFloor: -1 } });
  assert.equal(bad.settings.capacity.spreadFloor, 1);
  assert.equal(bad.errors.length, 1);
});

// ---- review findings (Codex, 2026-12-12) ----------------------------------------------

test("review 1: a ramp ended void at a step (ramps off) voids that step even when its runs then held", () => {
  const runs = heldRuns([1, 5]);
  const s = buildCapacityStatement(rampOf([1, 5, 10], runs, { result: { kind: "void", step: 5, reason: "ramps-off" } }), runs);
  assert.equal(s.heldUpTo, 1);
  assert.deepEqual(s.endedBy, { step: 5, kind: "void", reason: "ramps-off" });
  // A held result is still never read upward.
  const all = buildCapacityStatement(rampOf([1, 5, 10], runs, { result: { kind: "held", step: 10 } }), runs);
  assert.equal(all.heldUpTo, 5);
});

test("review 2: a child record that is gone but may have run leaves separation unproven", () => {
  const runs = heldRuns([1, 5]);
  const ramp = rampOf([1, 5], runs);
  const s = buildCapacityStatement(ramp, runs.slice(0, 3));
  assert.equal(s.kind, "none");
  assert.deepEqual(s.none, ["not-proven"]);
  // A child the ramp records as never run (declined) says nothing about separation.
  const r2 = rampOf([1, 5], runs);
  r2.children[3].outcome = "void";
  r2.children[3].reason = "declined";
  const t = buildCapacityStatement(r2, runs.slice(0, 3));
  assert.equal(t.separation, "apart");
  assert.equal(t.heldUpTo, 1);
});

test("review 3: every spelling of the generator's own address is the same machine", () => {
  for (const t of [["::ffff:a00:2"], ["0:0:0:0:0:ffff:a00:2"], ["::FFFF:10.0.0.2"], ["0:0:0:0:0:0:0:1"], ["::0:1"]]) {
    const runs = heldRuns([1], () => ({ generator: gen({ target: t }) }));
    assert.equal(buildCapacityStatement(rampOf([1], runs), runs).separation, "same-machine", t.join());
  }
  const v6 = heldRuns([1], () => ({ generator: gen({ addresses: ["fd00::2"], target: ["FD00:0:0:0:0:0:0:2"] }) }));
  assert.equal(buildCapacityStatement(rampOf([1], v6), v6).separation, "same-machine");
});

test("review 4: one run cannot stand for two repetitions; a run of another length or visit is not the ramp's", () => {
  const runs = heldRuns([1, 5]);
  const ramp = rampOf([1, 5], runs);
  ramp.children[3].run = ramp.children[2].run;
  assert.deepEqual(buildCapacityStatement(ramp, runs).none, ["records-inconsistent"]);
  const short = heldRuns([1, 5], (s) => (s === 5 ? { load: { planned: { visitors: 5, model: "closed", seconds: 10, estimatedRequests: 1, writes: false } } } : {}));
  assert.deepEqual(buildCapacityStatement(rampOf([1, 5], short), short).none, ["records-inconsistent"]);
  const visit = { file: "visit.spec.ts", sha: "c".repeat(64) };
  const other = heldRuns([1, 5], (s) => ({ visit: s === 5 ? { file: "visit.spec.ts", sha: "d".repeat(64) } : visit }));
  assert.deepEqual(buildCapacityStatement(rampOf([1, 5], other, { visit }), other).none, ["records-inconsistent"]);
  const same = heldRuns([1, 5], () => ({ visit }));
  assert.equal(buildCapacityStatement(rampOf([1, 5], same, { visit }), same).heldUpTo, 5);
});

test("review 5: a ramp cut short by a void, unsettled or unrun step is no lower capacity, only inconclusive", () => {
  const all = heldRuns([1, 5, 10]);
  const a = buildCapacityStatement(rampOf([1, 5, 10], all), all);
  const holdGen = gen({ samples: [sample(1, { verdict: "hold", reason: "memory-low" })] });
  for (const tail of [
    [run(10, 1, { generator: holdGen }), run(10, 2)],
    [run(10, 1, { stopReason: "slow" }), run(10, 2)],
    [run(10, 1)],
  ]) {
    const part = [...heldRuns([1, 5]), ...tail];
    const b = buildCapacityStatement(rampOf([1, 5, 10], part), part);
    assert.equal(b.heldUpTo, 5);
    assert.equal(compareCapacity(a, b).capacity, "inconclusive");
    assert.equal(compareCapacity(b, a).capacity, "inconclusive");
  }
});

test("review 6: a step none of whose runs started is not measured and its size is not named", () => {
  const runs = [...heldRuns([1]), run(5, 1, { state: "declined", stopReason: undefined, generator: undefined, timings: undefined })];
  const s = buildCapacityStatement(rampOf([1, 5, 10], runs), runs);
  assert.equal(s.heldUpTo, 1);
  assert.deepEqual(s.measured, [1]);
  assert.equal(s.endedBy.kind, "void");
  assert.doesNotMatch(capacityStatementText(s).join("\n"), /\b5 visitors/);
});

test("review 7: every generator hold sample is on the statement; every distinct not-seen reason of a step is kept", () => {
  const two = gen({ samples: [sample(1), sample(2, { verdict: "hold", reason: "memory-low" }), sample(3, { verdict: "hold", reason: "load-high" })] });
  const runs = [...heldRuns([1]), run(5, 1, { generator: two }), run(5, 2, { generator: gen({ samples: [sample(9, { verdict: "hold", reason: "memory-low" })] }) })];
  const s = buildCapacityStatement(rampOf([1, 5], runs), runs);
  assert.deepEqual(
    s.generatorHolds.map((h) => [h.step, h.rep, h.sampledAt, h.reason]),
    [[5, 1, 2, "memory-low"], [5, 1, 3, "load-high"], [5, 2, 9, "memory-low"]],
  );
  assert.match(capacityStatementText(s).join("\n"), /3 generator hold samples/);
  // Holds stay visible on a statement with no number.
  const same = runs.map((r) => ({ ...r, generator: { ...r.generator, target: ["127.0.0.1"] } }));
  const n = buildCapacityStatement(rampOf([1, 5], same), same);
  assert.equal(n.kind, "none");
  assert.equal(n.generatorHolds.length, 3);
  assert.match(capacityStatementText(n).join("\n"), /3 generator hold samples/);
  // Two different gaps in one step: both reasons kept.
  const gaps = [run(1, 1, { generator: gen({ samples: [sample(1, { cpu: "unknown" })] }) }), run(1, 2, { generator: gen({ missed: 1 }) })];
  const g = buildCapacityStatement(rampOf([1], gaps), gaps);
  assert.deepEqual(g.notSeen.filter((x) => x.what === "generator-room").map((x) => x.reason).sort(), ["cpu-unknown", "missed"]);
});

test("review 8: the spread decision uses unrounded values", () => {
  const at = (p95) => heldRuns([1], () => ({ timings: { visits: 10, p50Ms: 100, p95Ms: p95 } }));
  const a = buildCapacityStatement(rampOf([1], at(100)), at(100));
  const b = buildCapacityStatement(rampOf([1], at(301)), at(301));
  assert.equal(compareCapacity(a, b).steps[0].p95, "slower");
});
