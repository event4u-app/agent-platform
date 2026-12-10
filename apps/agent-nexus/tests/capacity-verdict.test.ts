import { test } from "node:test";
import assert from "node:assert/strict";

import type { Sample } from "../src/capacity/sample.js";
import { CAPACITY_DEFAULTS, type CapacitySettings } from "../src/capacity/settings.js";
import { FRESH_STATE, Reservations, STALE_MS, TIERS, verdict, type DebounceState, type Tier } from "../src/capacity/verdict.js";

const GiB = 2 ** 30;
const NOW = 5_000_000;

/** A Linux reading: `freePct` of 16 GiB available, PSI and load as given. */
function sample(freePct: number, o: Partial<Sample> = {}, at = NOW): Sample {
  return {
    sampledAt: at,
    host: "linux",
    memory: { availableBytes: (16 * GiB * freePct) / 100, totalBytes: 16 * GiB, source: "meminfo" },
    cgroup: null,
    psi: { memorySome10: 0, cpuSome10: 0, source: "host" },
    macPressure: null,
    load: { avg1: 1, cores: 8, perCore: 1 / 8 },
    cpu: "known",
    ...o,
  };
}

const S: CapacitySettings = { ...CAPACITY_DEFAULTS, hold: true };

/** Two consecutive samples, so a debounced hold has settled. */
function settled(s: Sample, tier: Tier, settings = S, reserved = 0) {
  const first = verdict({ ...s, sampledAt: s.sampledAt - 2000 }, reserved, tier, settings, { now: NOW });
  return verdict(s, reserved, tier, settings, { now: NOW, state: first.state });
}

test("defaults: the council's numbers, hold off", () => {
  assert.deepEqual(CAPACITY_DEFAULTS, {
    hold: false,
    reservePercent: 15,
    reservationMiB: 1024,
    reservationTtlSeconds: 90,
    psiMemoryHold: 10,
    psiCpuHold: null,
    macPressureHold: "warn",
    loadPerCoreHold: 2,
  });
});

test("every tier on a roomy machine: go, ok", () => {
  for (const tier of TIERS) {
    const r = settled(sample(50), tier);
    assert.equal(r.verdict, "go", tier);
    assert.equal(r.reason, "ok", tier);
    assert.equal(r.wouldHold, false);
  }
});

test("every tier × verdict: interactive is never hold, the others hold on a full machine", () => {
  const full = sample(5);
  for (const tier of TIERS) {
    const r = settled(full, tier);
    assert.equal(r.wouldHold, true, tier);
    assert.equal(r.reason, "memory-low", tier);
    assert.equal(r.verdict, tier === "interactive" ? "go" : "hold", tier);
  }
  for (const tier of TIERS) {
    assert.equal(verdict(null, 0, tier, S, { now: NOW }).verdict, "unknown", tier);
    assert.equal(verdict(sample(5, {}, NOW - STALE_MS - 1), 0, tier, S, { now: NOW }).verdict, "unknown", tier);
  }
});

test("unknown never holds: no sample, a stale one, or one with no usable signal", () => {
  assert.deepEqual(pick(verdict(null, 0, "batch", S, { now: NOW })), { verdict: "unknown", reason: "no-reading", wouldHold: false });
  assert.deepEqual(pick(verdict(sample(1, {}, NOW - STALE_MS - 1), 0, "batch", S, { now: NOW })), { verdict: "unknown", reason: "stale", wouldHold: false });
  // 10 s old is still fresh.
  assert.equal(settled(sample(50, {}, NOW - STALE_MS), "batch").verdict, "go");
  const blind = sample(50, { memory: null, psi: null, load: null, cpu: "unknown" });
  assert.deepEqual(pick(verdict(blind, 0, "batch", S, { now: NOW })), { verdict: "unknown", reason: "no-reading", wouldHold: false });
});

const pick = (r: { verdict: string; reason: string; wouldHold: boolean }) => ({ verdict: r.verdict, reason: r.reason, wouldHold: r.wouldHold });

test("candidates r10 / r15 / r20 side by side; the active one decides", () => {
  // 17 % free: r10 and r15 go, r20 holds.
  const r = settled(sample(17), "batch");
  assert.deepEqual(r.candidates, { r10: "go", r15: "go", r20: "hold" });
  assert.equal(r.active, "r15");
  assert.equal(r.verdict, "go");
  const r20 = settled(sample(17), "batch", { ...S, reservePercent: 20 });
  assert.equal(r20.active, "r20");
  assert.equal(r20.verdict, "hold");
  assert.ok(Math.abs(r.numbers.freeAfterPercent! - 17) < 1e-9);
});

test("each holding signal holds with its own reason; any one is enough", () => {
  const cases: Array<[Partial<Sample>, string]> = [
    [{ psi: { memorySome10: 12, cpuSome10: 0, source: "host" } }, "memory-pressure"],
    [{ host: "darwin", psi: null, macPressure: "warn" }, "mac-pressure-warn"],
    [{ host: "darwin", psi: null, macPressure: "critical" }, "mac-pressure-critical"],
    [{ load: { avg1: 20, cores: 8, perCore: 2.5 } }, "load-high"],
    [{ memory: { availableBytes: 0.05 * 2 * GiB, totalBytes: 2 * GiB, source: "cgroup" } }, "cgroup-memory"],
  ];
  for (const [o, reason] of cases) {
    const r = settled(sample(50, o), "batch");
    assert.deepEqual([r.verdict, r.reason], ["hold", reason], reason);
  }
  // CPU PSI is reported, never held on by default (psiCpuHold null).
  assert.equal(settled(sample(50, { psi: { memorySome10: 0, cpuSome10: 90, source: "host" } }), "batch").verdict, "go");
  assert.equal(settled(sample(50, { psi: { memorySome10: 0, cpuSome10: 90, source: "host" } }), "batch", { ...S, psiCpuHold: 50 }).reason, "cpu-pressure");
  // A Mac at warn with the setting at critical goes; off ignores the level.
  assert.equal(settled(sample(50, { macPressure: "warn" }), "batch", { ...S, macPressureHold: "critical" }).verdict, "go");
  assert.equal(settled(sample(50, { macPressure: "critical" }), "batch", { ...S, macPressureHold: "off" }).verdict, "go");
  // A null threshold turns its signal off.
  assert.equal(settled(sample(50, { load: { avg1: 99, cores: 1, perCore: 99 } }), "batch", { ...S, loadPerCoreHold: null }).verdict, "go");
});

test("debounce: go → hold only after two consecutive holding samples", () => {
  const a = verdict(sample(5, {}, NOW - 2000), 0, "batch", S, { now: NOW });
  assert.deepEqual([a.verdict, a.reason, a.wouldHold], ["go", "hold-pending", true]);
  // The same sample read again is not a second sample.
  const again = verdict(sample(5, {}, NOW - 2000), 0, "batch", S, { now: NOW, state: a.state });
  assert.equal(again.verdict, "go");
  const b = verdict(sample(5, {}, NOW), 0, "batch", S, { now: NOW, state: again.state });
  assert.deepEqual([b.verdict, b.reason], ["hold", "memory-low"]);
  // One roomy sample in between starts the count again.
  const c = verdict(sample(50, {}, NOW + 2000), 0, "batch", S, { now: NOW + 2000, state: a.state });
  const d = verdict(sample(5, {}, NOW + 4000), 0, "batch", S, { now: NOW + 4000, state: c.state });
  assert.equal(d.verdict, "go");
});

test("hysteresis: once holding on memory, release only at reserve + 3 points", () => {
  const held = settled(sample(10), "batch");
  assert.equal(held.verdict, "hold");
  let state: DebounceState = held.state;
  const step = (pct: number, at: number) => {
    const r = verdict(sample(pct, {}, at), 0, "batch", S, { now: at, state });
    state = r.state;
    return r.verdict;
  };
  assert.equal(step(16, NOW + 2000), "hold", "15 + 1 is not enough");
  assert.equal(step(17.9, NOW + 4000), "hold");
  assert.equal(step(18, NOW + 6000), "go", "reserve + 3 releases");
  // Released: 16 % goes again without the margin.
  assert.equal(step(16, NOW + 8000), "go");
});

test("a reservation counts at once: no debounce on room that admitted starts already took", () => {
  // 20 % free; 1 GiB reserved of 16 GiB leaves 13.75 %.
  const r = verdict(sample(20), GiB, "batch", S, { now: NOW, state: FRESH_STATE });
  assert.deepEqual([r.verdict, r.reason], ["hold", "memory-low"]);
  assert.equal(r.numbers.reservedMiB, 1024);
});

test("reservations: each expires after its ttl or when the measured weight replaces it", () => {
  const res = new Reservations();
  res.add("a", GiB, NOW, 90_000);
  res.add("b", GiB, NOW + 10_000, 90_000);
  assert.equal(res.total(NOW + 10_000), 2 * GiB);
  assert.equal(res.total(NOW + 90_000), GiB, "a expired at 90 s");
  res.measured("b");
  assert.equal(res.total(NOW + 20_000), 0);
  // The same id again replaces its reservation, never doubles it.
  res.add("c", GiB, NOW, 90_000);
  res.add("c", GiB, NOW, 90_000);
  assert.equal(res.total(NOW), GiB);
});

test("a burst of four starts never admits more than the free share allows", () => {
  // 16 GiB with 4.5 GiB available (28 %); r15 leaves room for exactly two 1 GiB starts
  // (2.5 GiB = 15.6 % stays free); the third would leave 9.4 %.
  const res = new Reservations();
  let state = FRESH_STATE;
  const admitted: string[] = [];
  const stream = [0, 0, 0, 0].map((_, i) => ({ ...sample((4.5 / 16) * 100), sampledAt: NOW + i * 100 }));
  for (const [i, s] of stream.entries()) {
    const at = s.sampledAt;
    // The start being judged counts with its own reservation: what stays free after it.
    const own = S.reservationMiB * 2 ** 20;
    const r = verdict(s, res.total(at) + own, "batch", S, { now: at, state });
    state = r.state;
    if (r.verdict !== "hold") {
      admitted.push(`start-${i}`);
      res.add(`start-${i}`, own, at, S.reservationTtlSeconds * 1000);
    }
  }
  assert.deepEqual(admitted, ["start-0", "start-1"]);
  const freeAfter = (4.5 * GiB - res.total(NOW + 400)) / (16 * GiB);
  assert.ok(freeAfter * 100 >= S.reservePercent, `${(freeAfter * 100).toFixed(1)} % stays free`);
});

test("interactive starts are counted too, and still never wait", () => {
  const res = new Reservations();
  let state = FRESH_STATE;
  for (let i = 0; i < 4; i++) {
    const r = verdict(sample((4.5 / 16) * 100), res.total(NOW), "interactive", S, { now: NOW, state });
    state = r.state;
    assert.equal(r.verdict, "go");
    res.add(`i-${i}`, GiB, NOW, 90_000);
  }
  assert.equal(res.total(NOW), 4 * GiB);
  assert.equal(verdict(sample((4.5 / 16) * 100), res.total(NOW), "batch", S, { now: NOW, state }).verdict, "hold");
});
