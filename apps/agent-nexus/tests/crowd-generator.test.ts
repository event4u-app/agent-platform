// road-to-a-capacity-measured-from-another-machine 1.1: the generator machine on the
// crowd record — its facts, the target's resolved addresses (CA8) and the verdict
// samples (CA3). Every reading here is a stand-in; no real host is resolved.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { GeneratorRecorder, generatorOf, generatorReader, machineFacts, resolveTarget, type GeneratorSample } from "../src/crowd-generator.js";
import { addRun, readCrowd, type CrowdRun } from "../src/crowd-runs.js";
import { writeVerdictFile, type VerdictRecord } from "../src/capacity/verdict-file.js";
import type { Sample } from "../src/capacity/sample.js";

const sample = (at: number, over: Partial<Sample> = {}): Sample => ({
  sampledAt: at,
  host: "linux",
  memory: { availableBytes: 8 * 2 ** 30, totalBytes: 16 * 2 ** 30, source: "meminfo" },
  cgroup: null,
  psi: null,
  macPressure: null,
  load: { avg1: 1, cores: 8, perCore: 0.125 },
  cpu: "known",
  ...over,
});

const record = (at: number, verdict: VerdictRecord["verdict"] = "go"): VerdictRecord => ({
  version: 1,
  verdict,
  reason: verdict === "hold" ? "memory-low" : "ok",
  sampledAt: at,
  tier: "batch",
  writer: { pid: 1, product: "agent-nexus" },
  hold: false,
  wouldHold: verdict === "hold",
  sample: sample(at),
  candidates: { r10: verdict, r15: verdict, r20: verdict },
  active: "r15",
});

const tmp = () => fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "crowd-gen-")));

test("machine facts: OS, cores, total memory and interface addresses — no user or host names", () => {
  const f = machineFacts({
    platform: "linux",
    cores: () => 8,
    totalmem: () => 16 * 2 ** 30,
    interfaces: () => ({ lo: [{ address: "127.0.0.1" }], en0: [{ address: "192.168.1.20" }, { address: "fe80::1%en0" }] }) as any,
  });
  assert.deepEqual(f, { os: "linux", cores: 8, memoryMiB: 16384, addresses: ["127.0.0.1", "192.168.1.20", "fe80::1"] });
  const text = JSON.stringify(f);
  assert.ok(!text.includes(os.userInfo().username) || os.userInfo().username === "linux");
  assert.ok(!text.includes(os.hostname()));
});

test("the target's resolved addresses: every address, a port stripped, none on a failure or a hang", async () => {
  const seen: string[] = [];
  const lookup = async (h: string) => (seen.push(h), [{ address: "10.0.0.5" }, { address: "10.0.0.5" }, { address: "::1" }]);
  assert.deepEqual(await resolveTarget("staging.example:8080", { lookup }), ["10.0.0.5", "::1"]);
  assert.deepEqual(seen, ["staging.example"]);
  assert.deepEqual(await resolveTarget("[::1]:3000", { lookup: async (h) => [{ address: h }] }), ["::1"]);
  assert.deepEqual(await resolveTarget("x.example", { lookup: async () => { throw new Error("ENOTFOUND"); } }), []);
  const t0 = Date.now();
  assert.deepEqual(await resolveTarget("x.example", { lookup: () => new Promise(() => undefined), timeoutMs: 50 }), []);
  assert.ok(Date.now() - t0 < 2000);
});

test("CA3 reader: a fresh verdict file with a new sampledAt is read; a repeated one falls back to a live reading", async () => {
  const d = tmp();
  const file = path.join(d, "capacity", "verdict.json");
  const now = 1_000_000;
  writeVerdictFile(record(now - 1000, "hold"), file);
  let lives = 0;
  const read = generatorReader({ file, now: () => now, live: async () => (lives++, sample(now)) });
  const first = await read(null);
  assert.deepEqual(first, { sampledAt: now - 1000, verdict: "hold", reason: "memory-low", source: "file", cpu: "known" });
  assert.equal(lives, 0);
  // The file did not change since: a live reading instead.
  const second = await read(first!.sampledAt);
  assert.equal(second?.source, "live");
  assert.equal(second?.sampledAt, now);
  assert.equal(lives, 1);
  // A stale file (older than 10 s) is never read as the generator's room.
  writeVerdictFile(record(now - 60_000), file);
  assert.equal((await read(null))?.source, "live");
});

test("a run of 1 s still has a sample before and after; a repeated sampledAt is dropped", async () => {
  let t = 5000;
  const readings = [t, t, t + 10, t + 10, t + 20];
  let i = 0;
  const rec = new GeneratorRecorder({
    host: "127.0.0.1:4000",
    intervalMs: 10,
    facts: () => ({ os: "darwin", cores: 4, memoryMiB: 8192, addresses: ["127.0.0.1"] }),
    resolve: async () => ["127.0.0.1"],
    read: async (): Promise<GeneratorSample> => ({ sampledAt: readings[Math.min(i++, readings.length - 1)]!, verdict: "go", reason: "ok", source: "live", cpu: "known" }),
  });
  await rec.begin();
  rec.running();
  await new Promise((r) => setTimeout(r, 40));
  const g = await rec.end();
  assert.equal(g.os, "darwin");
  assert.deepEqual(g.target, ["127.0.0.1"]);
  assert.ok(g.samples.length >= 2, JSON.stringify(g.samples));
  const ats = g.samples.map((s) => s.sampledAt);
  assert.deepEqual(ats, [...new Set(ats)], "no sampledAt twice");
  assert.equal(ats[0], 5000, "the first sample is the one before the run");
  // Without a single tick in between, before and after are both there.
  let j = 0;
  const quick = new GeneratorRecorder({
    host: "127.0.0.1:4000",
    intervalMs: 60_000,
    facts: () => ({ os: "linux", cores: 1, memoryMiB: 1, addresses: [] }),
    resolve: async () => [],
    read: async () => ({ sampledAt: ++j, verdict: "unknown", reason: "no-sample", source: "live", cpu: "unknown" }),
  });
  await quick.begin();
  const q = await quick.end();
  assert.deepEqual(q.samples.map((s) => s.sampledAt), [1, 2]);
});

test("a reading that hangs is no sample and never holds the end", async () => {
  let k = 0;
  const rec = new GeneratorRecorder({
    host: "h:1",
    intervalMs: 5,
    readTimeoutMs: 30,
    facts: () => ({ os: "linux", cores: 1, memoryMiB: null, addresses: [] }),
    resolve: async () => [],
    read: () => (k++ === 1 ? new Promise(() => undefined) : Promise.resolve({ sampledAt: k, verdict: "go" as const, reason: "ok", source: "live" as const, cpu: "known" as const })),
  });
  await rec.begin();
  rec.running();
  await new Promise((r) => setTimeout(r, 20));
  const t0 = Date.now();
  const g = await rec.end();
  assert.ok(Date.now() - t0 < 1000);
  assert.ok(g.samples.length >= 2, JSON.stringify(g.samples));
  assert.ok(k < 20, "ticks while a reading hangs are skipped, not queued");
});

test("a reading that throws is not a sample and never ends the recording", async () => {
  let k = 0;
  const rec = new GeneratorRecorder({
    host: "h:1",
    intervalMs: 60_000,
    facts: () => ({ os: "linux", cores: 1, memoryMiB: null, addresses: [] }),
    resolve: async () => [],
    read: async () => {
      if (k++ === 0) throw new Error("probe broke");
      return { sampledAt: 9, verdict: "go", reason: "ok", source: "live", cpu: "known" };
    },
  });
  await rec.begin();
  const g = await rec.end();
  assert.deepEqual(g.samples.map((s) => s.sampledAt), [9]);
});

test("the record: generator reads back whole; unknown fields and bad samples are dropped; older records read without it", () => {
  const g = generatorOf({
    os: "linux",
    cores: 8,
    memoryMiB: 1024,
    addresses: ["10.0.0.2", 5],
    target: ["10.0.0.5"],
    samples: [
      { sampledAt: 1, verdict: "go", reason: "ok", source: "file", cpu: "known", body: "secret" },
      { sampledAt: 1, verdict: "hold", reason: "x", source: "live", cpu: "known" },
      { sampledAt: 2, verdict: "maybe", reason: "x", source: "live", cpu: "known" },
      { sampledAt: 3, verdict: "hold", reason: "load-high", source: "live", cpu: "unknown" },
    ],
    user: "me",
  });
  assert.deepEqual(g, {
    os: "linux",
    cores: 8,
    memoryMiB: 1024,
    addresses: ["10.0.0.2"],
    target: ["10.0.0.5"],
    samples: [
      { sampledAt: 1, verdict: "go", reason: "ok", source: "file", cpu: "known" },
      { sampledAt: 3, verdict: "hold", reason: "load-high", source: "live", cpu: "unknown" },
    ],
  });
  assert.equal(generatorOf(undefined), undefined);
  assert.equal(generatorOf("x"), undefined);

  const d = tmp();
  const file = path.join(d, "crowd-runs.json");
  const base: CrowdRun = {
    id: "cr-20261212-abc123",
    host: "127.0.0.1:4000",
    origin: "http://127.0.0.1:4000",
    path: "/",
    targetClass: "local",
    shares: null,
    hosts: ["127.0.0.1:4000"],
    visit: { file: "v.spec.ts", sha: "a".repeat(64) },
    project: d,
    commit: null,
    runner: { name: "fixture", version: null },
    load: { planned: { visitors: 1, model: "closed", seconds: 1, estimatedRequests: 1, writes: false } },
    state: "asked",
    verdict: { verdict: "run", reason: "fixture" },
    askedAt: new Date().toISOString(),
  };
  // An older record (written before 1.1) has no generator: it still reads, crowd stays on.
  fs.writeFileSync(file, JSON.stringify({ schema: 1, runs: [base] }));
  const old = readCrowd(file);
  assert.equal(old.off, undefined);
  assert.equal(old.runs[0]!.generator, undefined);
  // A record with one reads it back.
  fs.writeFileSync(file, JSON.stringify({ schema: 1, runs: [{ ...base, generator: g }] }));
  assert.deepEqual(readCrowd(file).runs[0]!.generator, g);
  fs.rmSync(file);
  assert.ok("run" in addRun({ ...base, id: "cr-20261212-abc124" }, file));
});

// Review findings (Codex, 2026-12-12).
test("CA3: the closing sample is never a file reading older than the end", async () => {
  const d = tmp();
  const file = path.join(d, "capacity", "verdict.json");
  let now = 1_000_000;
  writeVerdictFile(record(now - 500), file);
  const read = generatorReader({ file, now: () => now, live: async () => sample(now) });
  // Fresh and newer than the previous sample, but taken before the end: a live reading instead.
  const closing = await read(now - 5000, now);
  assert.equal(closing?.source, "live");
  assert.equal(closing?.sampledAt, now);
  // A file reading taken at or after the end is fine.
  writeVerdictFile(record(now + 10), file);
  now += 20;
  assert.equal((await read(now - 5000, now - 20))?.source, "file");
});

test("a verdict path that is not a regular file is never opened (a FIFO would block)", { skip: process.platform === "win32" ? "no FIFOs" : false }, async () => {
  const d = tmp();
  const file = path.join(d, "capacity", "verdict.json");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const { spawnSync } = await import("node:child_process");
  assert.equal(spawnSync("mkfifo", [file]).status, 0);
  const read = generatorReader({ file, now: () => 5, live: async () => sample(5) });
  const s = await read(null);
  assert.equal(s?.source, "live");
});

test("readings that fail, hang or are skipped count as missed", async () => {
  let k = 0;
  const rec = new GeneratorRecorder({
    host: "h:1",
    intervalMs: 5,
    readTimeoutMs: 30,
    facts: () => ({ os: "linux", cores: 1, memoryMiB: null, addresses: [] }),
    resolve: async () => [],
    read: () => {
      k++;
      if (k === 2) return Promise.reject(new Error("probe broke"));
      if (k === 3) return new Promise(() => undefined);
      return Promise.resolve({ sampledAt: k, verdict: "go" as const, reason: "ok", source: "live" as const, cpu: "known" as const });
    },
  });
  await rec.begin();
  rec.running();
  await new Promise((r) => setTimeout(r, 80));
  const g = await rec.end();
  assert.ok((g.missed ?? 0) >= 2, `missed ${g.missed}`);
  // A clean recording carries no missed count.
  let j = 0;
  const clean = new GeneratorRecorder({ host: "h:1", intervalMs: 60_000, facts: () => ({ os: "linux", cores: 1, memoryMiB: null, addresses: [] }), resolve: async () => [], read: async () => ({ sampledAt: ++j, verdict: "go", reason: "ok", source: "live", cpu: "known" }) });
  await clean.begin();
  assert.equal((await clean.end()).missed, undefined);
});

test("CA8: an address list longer than the cap says it was cut; a reason that is not a code is not kept", () => {
  const many = Array.from({ length: 300 }, (_, i) => `10.0.${Math.floor(i / 250)}.${i % 250}`);
  const f = machineFacts({ platform: "linux", cores: () => 1, totalmem: () => 1, interfaces: () => ({ eth: many.map((address) => ({ address })) }) as any });
  assert.equal(f.addresses.length < 300, true);
  assert.equal(f.addressesCut, true);
  const g = generatorOf({ os: "linux", cores: 1, addresses: many, addressesCut: true, target: [], samples: [{ sampledAt: 1, verdict: "hold", reason: "memory probe failed on build-host", source: "live", cpu: "known" }] })!;
  assert.equal(g.addressesCut, true);
  assert.equal(g.samples[0]!.reason, "other");
  assert.equal(generatorOf({ os: "linux", cores: 1, addresses: [], target: [], samples: [], missed: 3 })!.missed, 3);
});

test("a hung lookup or reading still times out when nothing else keeps the process alive", async () => {
  // The timeout is the only thing that settles the wait: an unref'd timer lets the
  // process end with the supervisor still waiting, on every Node version.
  const { spawnSync } = await import("node:child_process");
  const mod = new URL("../src/crowd-generator.js", import.meta.url).href;
  const script = `
    const m = await import(${JSON.stringify(mod)});
    const target = await m.resolveTarget("x.example", { lookup: () => new Promise(() => undefined), timeoutMs: 30 });
    const rec = new m.GeneratorRecorder({
      host: "h:1", intervalMs: 60000, readTimeoutMs: 30,
      facts: () => ({ os: "linux", cores: 1, memoryMiB: null, addresses: [] }),
      resolve: async () => [],
      read: () => new Promise(() => undefined),
    });
    await rec.begin();
    const g = await rec.end();
    console.log(JSON.stringify({ target, samples: g.samples.length, missed: g.missed }));
  `;
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", script], { encoding: "utf8", timeout: 10_000 });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(JSON.parse(r.stdout.trim()), { target: [], samples: 0, missed: 2 });
});

test("a lookup or reading that answers early leaves no timer holding the process", async () => {
  // A minute-long timeout that outlived its answer would keep an idle process
  // alive past the 10 s kill below.
  const { spawnSync } = await import("node:child_process");
  const mod = new URL("../src/crowd-generator.js", import.meta.url).href;
  const script = `
    const m = await import(${JSON.stringify(mod)});
    const target = await m.resolveTarget("x.example", { lookup: async () => [{ address: "10.0.0.1" }], timeoutMs: 60000 });
    let n = 0;
    const rec = new m.GeneratorRecorder({
      host: "h:1", intervalMs: 60000, readTimeoutMs: 60000,
      facts: () => ({ os: "linux", cores: 1, memoryMiB: null, addresses: [] }),
      resolve: async () => [],
      read: async () => ({ sampledAt: ++n, verdict: "go", reason: "ok", source: "live", cpu: "known" }),
    });
    await rec.begin();
    const g = await rec.end();
    console.log(JSON.stringify({ target, samples: g.samples.length }));
  `;
  const t0 = Date.now();
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", script], { encoding: "utf8", timeout: 10_000 });
  assert.equal(r.status, 0, r.stderr || `killed after ${Date.now() - t0} ms`);
  assert.deepEqual(JSON.parse(r.stdout.trim()), { target: ["10.0.0.1"], samples: 2 });
});
