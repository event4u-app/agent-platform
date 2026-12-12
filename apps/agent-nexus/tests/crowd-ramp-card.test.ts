// road-to-a-capacity-measured-from-another-machine 3.1: the ramp card (CA1, CA7, CA8).
import { test } from "node:test";
import assert from "node:assert/strict";

import { rampCardOf, rampCardText, separationOf } from "../src/crowd-ramp-card.js";
import type { CrowdRamp } from "../src/crowd-ramp.js";
import type { CrowdRun } from "../src/crowd-runs.js";

const RAMP: CrowdRamp = {
  id: "rp-20261212-abcdef",
  createdAt: "2026-12-12T10:00:00.000Z",
  host: "127.0.0.1:4173",
  origin: "http://127.0.0.1:4173",
  path: "/shop",
  targetClass: "local",
  project: "/tmp/p",
  visit: { file: "visits/shop.spec.ts", sha: "b".repeat(64) },
  allowHosts: [],
  seconds: 30,
  steps: [1, 5, 10],
  hash: "c".repeat(64),
  ceiling: { maxVisitors: 20, maxSeconds: 300 },
  state: "open",
  children: [],
};

const run = (id: string, over: Partial<CrowdRun> = {}): CrowdRun => ({
  id,
  host: "127.0.0.1:4173",
  origin: "http://127.0.0.1:4173",
  path: "/shop",
  targetClass: "local",
  shares: null,
  hosts: ["127.0.0.1:4173"],
  visit: { file: "visits/shop.spec.ts", sha: "b".repeat(64) },
  project: "/tmp/p",
  commit: null,
  runner: { name: "unset", version: null },
  load: { planned: { visitors: 1, model: "closed", seconds: 30, estimatedRequests: 30, writes: false } },
  state: "asked",
  verdict: { verdict: "run", reason: "" },
  askedAt: "2026-12-12T10:00:00.000Z",
  ...over,
});

const gen = (addresses: string[], target: string[], extra: Record<string, unknown> = {}) => ({ os: "darwin", cores: 8, memoryMiB: 16384, addresses, target, samples: [], ...extra });

test("rampCardOf: steps, repetitions, total time, ceiling and the ramp hash; it starts nothing", () => {
  const c = rampCardOf(RAMP, new Map(), true);
  assert.equal(c.id, RAMP.id);
  assert.equal(c.target, "http://127.0.0.1:4173/shop");
  assert.deepEqual(c.steps, [1, 5, 10]);
  assert.equal(c.repetitions, 2);
  assert.equal(c.runs, 6);
  assert.equal(c.totalSeconds, 180);
  assert.deepEqual(c.ceiling, { maxVisitors: 20, maxSeconds: 300 });
  assert.equal(c.hash, RAMP.hash);
  assert.equal(c.confirmedBy, "each-run");
  assert.match(c.honesty, /each/i);
  assert.deepEqual(
    c.stepResults.map((s) => s.result),
    ["not-run", "not-run", "not-run"],
  );
});

test("rampCardOf: the child waiting for an answer is named, and the step shows it", () => {
  const ramp: CrowdRamp = { ...RAMP, children: [{ step: 1, rep: 1, run: "cr-20261212-000001", hash: "d".repeat(64) }] };
  const c = rampCardOf(ramp, new Map([["cr-20261212-000001", run("cr-20261212-000001")]]), true);
  assert.deepEqual(c.current, { run: "cr-20261212-000001", step: 1, rep: 1, state: "asked" });
  assert.equal(c.stepResults[0]!.result, "waiting");
  assert.equal(c.canDecline, true);
});

test("rampCardOf/rampCardText: on Windows the waiting child is said to be unstartable here, never pointed at --start", () => {
  const ramp: CrowdRamp = { ...RAMP, children: [{ step: 1, rep: 1, run: "cr-20261212-000001", hash: "d".repeat(64) }] };
  const runs = new Map([["cr-20261212-000001", run("cr-20261212-000001")]]);
  const win = rampCardOf(ramp, runs, true, "win32");
  assert.match(win.answerBlocked ?? "", /not supported on Windows/);
  const winText = rampCardText(win).join("\n");
  assert.match(winText, /Cannot start here: crowd runs are not supported on Windows/);
  assert.doesNotMatch(winText, /--start/);
  const mac = rampCardOf(ramp, runs, true, "darwin");
  assert.equal(mac.answerBlocked, undefined);
  assert.match(rampCardText(mac).join("\n"), /waits for your answer \(agent-nexus crowd answer cr-20261212-000001 --start/);
  const running = rampCardOf(ramp, new Map([["cr-20261212-000001", run("cr-20261212-000001", { state: "running" })]]), true, "win32");
  assert.equal(running.answerBlocked, undefined, "only an asked child is blocked from an answer");
  assert.equal(rampCardOf(RAMP, new Map(), true, "win32").answerBlocked, undefined, "no child, nothing to answer");
});

test("rampCardOf: a running child cannot be declined through the ramp (stop it instead)", () => {
  const ramp: CrowdRamp = { ...RAMP, children: [{ step: 1, rep: 1, run: "cr-20261212-000001", hash: "d".repeat(64) }] };
  const c = rampCardOf(ramp, new Map([["cr-20261212-000001", run("cr-20261212-000001", { state: "running" })]]), true);
  assert.equal(c.stepResults[0]!.result, "running");
  assert.equal(c.canDecline, false);
});

test("rampCardOf: decided steps carry CA7's result, and the ramp's end is said", () => {
  const ramp: CrowdRamp = {
    ...RAMP,
    state: "ended",
    result: { kind: "unsettled", step: 5, reason: "slow" },
    children: [
      { step: 1, rep: 1, run: "cr-20261212-000001", hash: "d".repeat(64), outcome: "held" },
      { step: 1, rep: 2, run: "cr-20261212-000002", hash: "d".repeat(64), outcome: "held" },
      { step: 5, rep: 1, run: "cr-20261212-000003", hash: "e".repeat(64), outcome: "failed", reason: "slow" },
      { step: 5, rep: 2, run: "cr-20261212-000004", hash: "e".repeat(64), outcome: "held" },
    ],
  };
  const c = rampCardOf(ramp, new Map(), true);
  assert.deepEqual(
    c.stepResults.map((s) => s.result),
    ["held", "unsettled", "not-run"],
  );
  assert.deepEqual(c.result, { kind: "unsettled", step: 5, reason: "slow" });
  assert.equal(c.canDecline, false);
  const text = rampCardText(c).join("\n");
  assert.match(text, /unsettled at 5 visitors/);
  assert.match(text, /Step 10: +not run/);
});

test("separationOf: loopback, an address of the generator's own, or nothing resolved is never 'apart' (CA8)", () => {
  assert.equal(separationOf([]), "not-proven");
  assert.equal(separationOf([run("cr-20261212-000001", { generator: gen(["127.0.0.1", "192.168.1.5"], ["127.0.0.1"]) })]), "same-machine");
  assert.equal(separationOf([run("cr-20261212-000001", { generator: gen(["127.0.0.1", "192.168.1.5"], ["192.168.1.5"]) })]), "same-machine");
  assert.equal(separationOf([run("cr-20261212-000001", { generator: gen(["127.0.0.1", "192.168.1.5"], []) })]), "not-proven");
  assert.equal(separationOf([run("cr-20261212-000001", { generator: gen(["192.168.1.5"], ["192.168.1.9"], { addressesCut: true }) })]), "not-proven");
  assert.equal(separationOf([run("cr-20261212-000001", { generator: gen(["127.0.0.1", "192.168.1.5"], ["192.168.1.9"]) })]), "apart");
  // This machine in other spellings: a v4-mapped loopback, the unspecified address, a mapped own address.
  for (const target of [["::ffff:127.0.0.1"], ["0.0.0.0"], ["::"], ["::ffff:192.168.1.5"]])
    assert.equal(separationOf([run("cr-20261212-000001", { generator: gen(["127.0.0.1", "192.168.1.5"], target) })]), "same-machine", target[0]);
  // One child on the same machine is enough to say so, whatever the others show.
  assert.equal(
    separationOf([run("cr-20261212-000001", { generator: gen(["192.168.1.5"], ["192.168.1.9"]) }), run("cr-20261212-000002", { generator: gen(["192.168.1.5"], ["::1"]) })]),
    "same-machine",
  );
});

test("review 6: a child whose record is gone (removed, trimmed) leaves separation not proven, never 'apart'", () => {
  const ramp: CrowdRamp = {
    ...RAMP,
    children: [
      { step: 1, rep: 1, run: "cr-20261212-000001", hash: "d".repeat(64), outcome: "held" },
      { step: 1, rep: 2, run: "cr-20261212-000002", hash: "d".repeat(64), outcome: "held" },
    ],
  };
  const apart = run("cr-20261212-000002", { state: "ended", stopReason: "planned-end", generator: gen(["192.168.1.5"], ["192.168.1.9"]) });
  assert.equal(rampCardOf(ramp, new Map([["cr-20261212-000002", apart]]), true).separation, "not-proven");
  const both = new Map([["cr-20261212-000001", run("cr-20261212-000001", { state: "ended", stopReason: "planned-end", generator: gen(["192.168.1.5"], ["192.168.1.9"]) })], ["cr-20261212-000002", apart]]);
  assert.equal(rampCardOf(ramp, both, true).separation, "apart");
});

test("rampCardText: a same-machine ramp says no capacity statement comes from it", () => {
  const ramp: CrowdRamp = { ...RAMP, children: [{ step: 1, rep: 1, run: "cr-20261212-000001", hash: "d".repeat(64) }] };
  const c = rampCardOf(ramp, new Map([["cr-20261212-000001", run("cr-20261212-000001", { state: "ended", stopReason: "planned-end", generator: gen(["127.0.0.1"], ["127.0.0.1"]) })]]), true);
  assert.equal(c.separation, "same-machine");
  assert.match(rampCardText(c).join("\n"), /no capacity statement/);
});
