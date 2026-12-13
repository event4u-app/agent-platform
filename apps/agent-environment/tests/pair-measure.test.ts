// The 2.5 summary rules: median and maximum, alternating order, no pooling
// across machines, no percentile.
import assert from "node:assert/strict";
import { test } from "node:test";

import { median, orderOf, type RunRecord, summarize } from "./pair-measure.js";

const record = (over: Partial<RunRecord>): RunRecord => ({
  profile: "notes",
  pair: 0,
  order: "a-first",
  env: "a",
  machine: { os: "linux", arch: "x64", cpus: 4, memoryBytes: 16e9 },
  engine: { version: "27", os: "Ubuntu", cpus: 4, memoryBytes: 16e9 },
  baseLoad: { load1: 0.5, containers: 0 },
  commits: { app: "abc" },
  images: {},
  dataClass: "synthetic",
  cache: "warm",
  imagesPresent: true,
  secondsToReady: 10,
  readyMeaning: "ready (verified not yet available)",
  memoryPeakBytes: 100,
  diskDeltaBytes: 10,
  leftoversAfterRemove: { containers: 0, volumes: 0, networks: 0, images: 0 },
  ...over,
});

test("median of odd and even counts; an empty list has none", () => {
  assert.equal(median([3, 1, 2]), 2);
  assert.equal(median([4, 1, 3, 2]), 2.5);
  assert.ok(Number.isNaN(median([])));
});

test("paired runs alternate which environment starts first", () => {
  assert.deepEqual([0, 1, 2, 3].map(orderOf), ["a-first", "b-first", "a-first", "b-first"]);
});

test("ten runs give a median and a maximum per value and no percentile", () => {
  const rs = Array.from({ length: 10 }, (_, i) => record({ pair: i, secondsToReady: i + 1, memoryPeakBytes: 100 * (i + 1) }));
  const [s] = summarize(rs);
  assert.equal(s?.runs, 10);
  assert.deepEqual(s?.values.secondsToReady, { median: 5.5, max: 10 });
  assert.deepEqual(s?.values.memoryPeakBytes, { median: 550, max: 1000 });
  assert.ok(!JSON.stringify(s).includes("p95"));
});

test("two machines are summarized apart, never pooled", () => {
  const rs = [record({ secondsToReady: 1 }), record({ secondsToReady: 100, machine: { os: "darwin", arch: "arm64", cpus: 18, memoryBytes: 64e9 }, engine: { version: "29", os: "OrbStack", cpus: 18, memoryBytes: 16e9 } })];
  const s = summarize(rs);
  assert.equal(s.length, 2);
  assert.deepEqual(s.map((x) => x.values.secondsToReady?.max).sort((a, b) => (a as number) - (b as number)), [1, 100]);
});

test("the same machine with another engine version is summarized apart", () => {
  const s = summarize([record({}), record({ engine: { version: "28", os: "Ubuntu", cpus: 4, memoryBytes: 16e9 } })]);
  assert.equal(s.length, 2);
});

test("leftovers count every kind, so one left image shows", () => {
  const [s] = summarize([record({ leftoversAfterRemove: { containers: 0, volumes: 0, networks: 0, images: 2 } })]);
  assert.deepEqual(s?.values.leftoversAfterRemove, { median: 2, max: 2 });
});
