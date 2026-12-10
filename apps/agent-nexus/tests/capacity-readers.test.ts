import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

import { CAPACITY_DEFAULTS } from "../src/capacity/settings.js";
import { verdict } from "../src/capacity/verdict.js";
import { parseCpuMax, parseMeminfo, parsePressureLevel, parsePsi, parseVmStat, readSample, type ReaderSources } from "../src/capacity/sample.js";

const FIX = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../tests/fixtures/capacity");

interface Fixture {
  platform: NodeJS.Platform;
  files: Record<string, string>;
  run: Record<string, string>;
  totalmem: number;
  freemem: number;
  loadavg: number[];
  cores: number;
  expect: Record<string, unknown>;
}

const load = (name: string): Fixture => JSON.parse(fs.readFileSync(path.join(FIX, name), "utf8"));

function sources(f: Fixture, now = 1_000_000): ReaderSources {
  return {
    platform: f.platform,
    readFile: (p) => f.files[p] ?? null,
    run: async (cmd, args) => f.run[[cmd, ...args].join(" ")] ?? null,
    totalmem: () => f.totalmem,
    freemem: () => f.freemem,
    loadavg: () => f.loadavg,
    cores: () => f.cores,
    now: () => now,
  };
}

for (const name of ["macos-idle.json", "wsl-idle.json", "container-quota.json", "nested-cgroup.json"]) {
  test(`reader: ${name} gives the expected reading`, async () => {
    const f = load(name);
    const s = await readSample(sources(f));
    const e = f.expect;
    assert.equal(s.sampledAt, 1_000_000);
    assert.equal(s.host, e.host);
    assert.deepEqual(s.memory, e.memory);
    assert.equal(s.macPressure, e.macPressure);
    assert.deepEqual(s.psi, e.psi);
    assert.equal(s.cpu, e.cpu);
    if (e.cgroup === null) assert.equal(s.cgroup, null);
    else {
      const { memoryMaxBytes, memoryCurrentBytes, cpuQuotaCores } = s.cgroup!;
      assert.deepEqual({ memoryMaxBytes, memoryCurrentBytes, cpuQuotaCores }, e.cgroup);
    }
    if (e.load === null) assert.equal(s.load, null);
    else {
      const l = e.load as { avg1: number; cores: number };
      assert.equal(s.load!.avg1, l.avg1);
      assert.equal(s.load!.cores, l.cores);
      assert.equal(s.load!.perCore, l.avg1 / l.cores);
    }
  });
}

test("reader: the idle Mac counts cache pages as available, not as used", async () => {
  const s = await readSample(sources(load("macos-idle.json")));
  // os.freemem alone says 3 %; free + speculative + inactive says 45 %.
  assert.ok(s.memory!.availableBytes / s.memory!.totalBytes > 0.4);
});

test("reader: Windows reads available memory and leaves CPU unknown", async () => {
  const s = await readSample({ ...sources(load("macos-idle.json")), platform: "win32", run: async () => assert.fail("Windows runs no probe"), totalmem: () => 32 * 2 ** 30, freemem: () => 12 * 2 ** 30 });
  assert.equal(s.host, "win32");
  assert.deepEqual(s.memory, { availableBytes: 12 * 2 ** 30, totalBytes: 32 * 2 ** 30, source: "os" });
  assert.equal(s.cpu, "unknown");
  assert.equal(s.load, null);
  assert.equal(s.macPressure, null);
});

test("reader: a probe that answers nothing leaves its reading empty, never a guess", async () => {
  const s = await readSample({ ...sources(load("macos-idle.json")), run: async () => null });
  assert.equal(s.memory, null);
  assert.equal(s.macPressure, null);
  // The load average needs no probe.
  assert.equal(s.load!.avg1, 2.5);
});

test("reader: a Linux machine without PSI or meminfo falls back to nothing it cannot read", async () => {
  const s = await readSample({ ...sources(load("wsl-idle.json")), readFile: () => null });
  assert.equal(s.host, "linux");
  assert.equal(s.memory, null);
  assert.equal(s.psi, null);
  assert.equal(s.cgroup, null);
});

test("parsers: CRLF and odd input are read the same or not at all", () => {
  assert.deepEqual(parsePsi("some avg10=4.20 avg60=1.00 avg300=0.10 total=5\r\nfull avg10=1.00 avg60=0 avg300=0 total=1\r\n"), { some10: 4.2 });
  assert.equal(parsePsi("garbage"), null);
  assert.deepEqual(parseMeminfo("MemTotal:  100 kB\r\nMemAvailable:  40 kB\r\n"), { totalBytes: 102400, availableBytes: 40960 });
  assert.equal(parseMeminfo("MemTotal:  100 kB\n"), null);
  assert.equal(parseCpuMax("max 100000"), null);
  assert.equal(parseCpuMax("150000 100000\r\n"), 1.5);
  assert.equal(parseCpuMax("x y"), null);
  assert.equal(parsePressureLevel("1\n"), "normal");
  assert.equal(parsePressureLevel("2"), "warn");
  assert.equal(parsePressureLevel("4"), "critical");
  assert.equal(parsePressureLevel("7"), null);
  assert.equal(parseVmStat("Mach Virtual Memory Statistics: (page size of 4096 bytes)\r\nPages free: 10.\r\nPages inactive: 5.\r\nPages speculative: 1.\r\n"), 16 * 4096);
  assert.equal(parseVmStat("Pages free: 10.\n"), null, "no page size, no reading");
});

test("reader+verdict: a Mac whose probes both failed has no usable signal — unknown, even under a high load", async () => {
  const f = load("macos-idle.json");
  const src = { ...sources(f), run: async () => null, loadavg: () => [80, 60, 40] };
  const settings = { ...CAPACITY_DEFAULTS, hold: true };
  const first = verdict(await readSample(src), 0, "batch", settings, { now: 1_000_000 });
  const second = verdict(await readSample({ ...src, now: () => 1_002_000 }), 0, "batch", settings, { now: 1_002_000, state: first.state });
  assert.deepEqual([first.verdict, first.reason], ["unknown", "no-reading"]);
  assert.deepEqual([second.verdict, second.reason, second.wouldHold], ["unknown", "no-reading", false]);
});

test("reader: the tightest cgroup ancestor binds — by room, with its own memory.current", async () => {
  const f = load("nested-cgroup.json");
  // The leaf itself now carries a finite limit with plenty of room; the slice above it has less.
  f.files["/sys/fs/cgroup/user.slice/user-1000.slice/session-3.scope/memory.max"] = "8589934592\n";
  const s = await readSample(sources(f));
  assert.deepEqual(s.memory, { availableBytes: 2 ** 30, totalBytes: 4 * 2 ** 30, source: "cgroup" });
  assert.equal(s.cgroup!.memoryMaxBytes, 4 * 2 ** 30);
  assert.equal(s.cgroup!.memoryCurrentBytes, 3 * 2 ** 30);
});

test("reader: a CPU quota is a fractional core count, never rounded up and never zero", async () => {
  const f = load("nested-cgroup.json");
  f.files["/sys/fs/cgroup/user.slice/cpu.max"] = "0 100000\n";
  const s = await readSample(sources(f));
  assert.ok(s.load!.cores > 0, "never zero");
  assert.ok(s.load!.cores < 0.5);
  assert.ok(Number.isFinite(s.load!.perCore));
});
