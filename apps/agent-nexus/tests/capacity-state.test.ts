import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";

import { admit, capacityStatus, verdictRecord } from "../src/capacity/index.js";
import type { Sample } from "../src/capacity/sample.js";
import { CAPACITY_DEFAULTS, parseCapacityValue, readCapacitySettings, setCapacityHold, setCapacitySetting } from "../src/capacity/settings.js";
import { FRESH_STATE, Reservations, verdict } from "../src/capacity/verdict.js";
import { clearVerdictFile, readVerdictFile, verdictFilePath, writeVerdictFile } from "../src/capacity/verdict-file.js";
import { ROOT, STATE_FILE, readState, setOsNotifications } from "../src/profiles.js";
import { capacityStatusLines, cmdCapacity } from "../src/commands/capacity.js";
import { rpc, type RpcDeps } from "../src/remote.js";
import { createMcpHandler, type McpDeps, type Rpc } from "../src/link/mcp.js";
import { RequestStore } from "../src/link/requests.js";

const GiB = 2 ** 30;
const NOW = 9_000_000;

function sample(freePct: number, at = NOW): Sample {
  return {
    sampledAt: at,
    host: "linux",
    memory: { availableBytes: (16 * GiB * freePct) / 100, totalBytes: 16 * GiB, source: "meminfo" },
    cgroup: null,
    psi: { memorySome10: 0, cpuSome10: 0, source: "host" },
    macPressure: null,
    load: { avg1: 1, cores: 8, perCore: 0.125 },
    cpu: "known",
  };
}

function reset(): void {
  fs.rmSync(STATE_FILE, { force: true });
  clearVerdictFile();
}

function out(f: () => unknown): Promise<string> {
  const lines: string[] = [];
  const log = console.log;
  console.log = (...a: unknown[]) => void lines.push(a.join(" "));
  return Promise.resolve()
    .then(f)
    .finally(() => (console.log = log))
    .then(() => lines.join("\n"));
}

test("settings: absent means the defaults; each key is set, read back and reset", () => {
  reset();
  assert.deepEqual(readCapacitySettings(), CAPACITY_DEFAULTS);
  setCapacitySetting("reservePercent", "20");
  setCapacitySetting("psiCpuHold", "40");
  setCapacitySetting("macPressureHold", "critical");
  setCapacitySetting("loadPerCoreHold", "off");
  assert.deepEqual(readCapacitySettings(), { ...CAPACITY_DEFAULTS, reservePercent: 20, psiCpuHold: 40, macPressureHold: "critical", loadPerCoreHold: null });
  setCapacitySetting("reservePercent", "default");
  setCapacitySetting("loadPerCoreHold", "default");
  assert.equal(readCapacitySettings().reservePercent, 15);
  assert.equal(readCapacitySettings().loadPerCoreHold, 2);
  setCapacityHold(true);
  assert.equal(readCapacitySettings().hold, true);
  setCapacityHold(false);
  assert.equal(readCapacitySettings().hold, false);
});

test("settings: another setting saved later keeps the capacity settings", () => {
  reset();
  setCapacitySetting("reservationMiB", "2048");
  setOsNotifications(true);
  assert.equal(readCapacitySettings().reservationMiB, 2048);
  assert.equal(readState().osNotifications, true);
  // A value in the file this version cannot read is the default, never a crash.
  const raw = JSON.parse(fs.readFileSync(STATE_FILE, "utf8"));
  raw.capacity = { reservePercent: 13, reservationMiB: "lots", hold: "yes" };
  fs.writeFileSync(STATE_FILE, JSON.stringify(raw));
  assert.deepEqual(readCapacitySettings(), CAPACITY_DEFAULTS);
});

test("settings: a value out of range or of the wrong kind is refused with the accepted range", () => {
  assert.throws(() => parseCapacityValue("reservePercent", "12"), /10, 15 or 20/);
  assert.throws(() => parseCapacityValue("reservationMiB", "-1"), /reservationMiB/);
  assert.throws(() => parseCapacityValue("macPressureHold", "loud"), /warn, critical or off/);
  assert.throws(() => parseCapacityValue("nope" as never, "1"), /unknown setting/);
  assert.equal(parseCapacityValue("psiMemoryHold", "12.5"), 12.5);
  assert.equal(parseCapacityValue("psiMemoryHold", "off"), null);
});

test("verdict file: written atomically under the state root, read back, stale after 10 s", () => {
  reset();
  assert.equal(verdictFilePath(), path.join(ROOT, "capacity", "verdict.json"));
  assert.equal(readVerdictFile(NOW), null);
  const r = verdict(sample(50), 0, "batch", { ...CAPACITY_DEFAULTS }, { now: NOW, state: FRESH_STATE });
  writeVerdictFile(verdictRecord(sample(50), r, CAPACITY_DEFAULTS, "batch"));
  const fresh = readVerdictFile(NOW + 10_000)!;
  assert.equal(fresh.stale, false);
  assert.equal(fresh.verdict, "go");
  assert.equal(fresh.ageMs, 10_000);
  assert.deepEqual(fresh.record.writer, { pid: process.pid, product: "agent-nexus" });
  assert.deepEqual(Object.keys(fresh.record).sort(), ["active", "candidates", "hold", "reason", "sample", "sampledAt", "tier", "verdict", "version", "wouldHold", "writer"]);
  const old = readVerdictFile(NOW + 10_001)!;
  assert.deepEqual([old.stale, old.verdict, old.reason], [true, "unknown", "stale"]);
  // No temp file left beside it.
  assert.deepEqual(fs.readdirSync(path.dirname(verdictFilePath())), ["verdict.json"]);
  // A broken file reads as no file, never as a verdict.
  fs.writeFileSync(verdictFilePath(), "{not json");
  assert.equal(readVerdictFile(NOW), null);
  assert.equal(clearVerdictFile(), true);
  assert.equal(clearVerdictFile(), false);
});

test("admit: hold off is shadow only — never hold, but says it would", async () => {
  reset();
  const res = new Reservations();
  const a = await admit("batch", { sample: sample(5), now: NOW, reservations: res, state: { ...FRESH_STATE, holding: true, memoryHolding: true } });
  assert.deepEqual([a.verdict, a.wouldHold, a.hold], ["go", true, false]);
  // It started, so it is counted.
  assert.equal(res.total(NOW), GiB);
});

test("admit: hold on holds batch, lets interactive through, and counts each admitted start", async () => {
  reset();
  setCapacityHold(true);
  const res = new Reservations();
  const held = await admit("batch", { sample: sample(5), now: NOW, reservations: res, state: { ...FRESH_STATE, holding: true, memoryHolding: true } });
  assert.deepEqual([held.verdict, held.reason], ["hold", "memory-low"]);
  assert.equal(res.total(NOW), 0, "a held start reserves nothing");
  const mine = await admit("interactive", { sample: sample(5), now: NOW, reservations: res });
  assert.equal(mine.verdict, "go");
  assert.equal(res.total(NOW), GiB);
  // No reading: unknown, and the start goes ahead.
  const blind = await admit("batch", { sample: null, now: NOW, reservations: res });
  assert.equal(blind.verdict, "unknown");
  assert.equal(res.total(NOW), 2 * GiB);
  setCapacityHold(false);
});

test("status: a fresh verdict file is read; without one, a live sample", async () => {
  reset();
  const live = await capacityStatus({ now: NOW, sample: async () => sample(50) });
  assert.equal(live.verdict, "go");
  assert.equal(live.source, "live");
  assert.equal(live.writer, null);
  assert.equal(live.stale, false);
  assert.equal(live.hold, false);
  assert.equal(live.waiting, 0);
  assert.deepEqual(Object.keys(live).sort(), ["active", "ageMs", "candidates", "hold", "reason", "sample", "sampledAt", "source", "stale", "verdict", "waiting", "writer"]);
  // A live reading shows the momentary verdict: one full sample is a hold, not a pending one.
  assert.equal((await capacityStatus({ now: NOW, sample: async () => sample(5) })).verdict, "hold");
  const r = verdict(sample(50, NOW - 2000), 0, "batch", CAPACITY_DEFAULTS, { now: NOW });
  writeVerdictFile(verdictRecord(sample(50, NOW - 2000), r, CAPACITY_DEFAULTS, "batch"));
  const file = await capacityStatus({ now: NOW, sample: async () => assert.fail("a fresh file needs no sample") });
  assert.deepEqual([file.source, file.ageMs, file.stale], ["file", 2000, false]);
  assert.deepEqual(file.writer, { pid: process.pid, product: "agent-nexus" });
  const stale = await capacityStatus({ now: NOW + 60_000, sample: async () => null });
  assert.deepEqual([stale.verdict, stale.reason, stale.source], ["unknown", "no-reading", "live"]);
});

test("status: `waiting` counts the members held now, from the file and from a live sample", async () => {
  reset();
  const live = await capacityStatus({ now: NOW, sample: async () => sample(50), waiting: () => 3 });
  assert.deepEqual([live.source, live.waiting], ["live", 3]);
  const r = verdict(sample(50, NOW - 2000), 0, "batch", CAPACITY_DEFAULTS, { now: NOW });
  writeVerdictFile(verdictRecord(sample(50, NOW - 2000), r, CAPACITY_DEFAULTS, "batch"));
  const file = await capacityStatus({ now: NOW, sample: async () => assert.fail("a fresh file needs no sample"), waiting: () => 2 });
  assert.deepEqual([file.source, file.waiting], ["file", 2]);
});

test("cli: capacity hold on|off|status and set, as text and --json", async () => {
  reset();
  assert.equal(await out(() => cmdCapacity("hold", ["status"], { json: true })), JSON.stringify({ hold: false }));
  assert.match(await out(() => cmdCapacity("hold", ["on"], {})), /Capacity hold ON/);
  assert.equal(await out(() => cmdCapacity("hold", ["status"], { json: true })), JSON.stringify({ hold: true }));
  assert.match(await out(() => cmdCapacity("hold", ["off"], {})), /Capacity hold OFF/);
  const set = JSON.parse(await out(() => cmdCapacity("set", ["reservePercent", "10"], { json: true })));
  assert.deepEqual([set.key, set.value, set.settings.reservePercent], ["reservePercent", 10, 10]);
  assert.match(await out(() => cmdCapacity("set", ["reservePercent", "default"], {})), /reservePercent 15 \(default\)/);
  const settings = JSON.parse(await out(() => cmdCapacity("settings", [], { json: true })));
  assert.deepEqual(settings, { settings: CAPACITY_DEFAULTS, defaults: CAPACITY_DEFAULTS });
});

test("cli: capacity status --json carries the readout's shape", async () => {
  reset();
  const r = verdict(sample(50, NOW), 0, "batch", CAPACITY_DEFAULTS, { now: NOW });
  writeVerdictFile(verdictRecord({ ...sample(50), sampledAt: Date.now() }, r, CAPACITY_DEFAULTS, "batch"));
  const j = JSON.parse(await out(() => cmdCapacity("status", [], { json: true })));
  for (const k of ["verdict", "reason", "sampledAt", "ageMs", "stale", "writer", "hold", "sample", "candidates", "active", "waiting"]) assert.ok(k in j, k);
  assert.deepEqual(Object.keys(j.candidates).sort(), ["r10", "r15", "r20"]);
  assert.match(await out(() => cmdCapacity("status", [], {})), /^Machine capacity: go/m);
});

test("remote rpc: capacity.status is a read-only view method, open to the owner's own login", async () => {
  const deps: RpcDeps = { needs: () => ({ items: [] }), answer: async () => ({ status: "rejected", reason: "" }), capacity: async () => ({ verdict: "go" }) };
  const settings = { ssh: true, doors: [] } as never;
  const r = await rpc(JSON.stringify({ id: 1, method: "capacity.status" }), deps, settings);
  assert.deepEqual(r, { id: 1, ok: true, result: { verdict: "go" } });
  const bad = await rpc(JSON.stringify({ id: 2, method: "capacity.status", params: { tier: "batch" } }), deps, settings);
  assert.equal(bad.ok, false);
});

test("way out: clear removes the verdict file alone", async () => {
  reset();
  const r = verdict(sample(50), 0, "batch", CAPACITY_DEFAULTS, { now: NOW });
  writeVerdictFile(verdictRecord(sample(50), r, CAPACITY_DEFAULTS, "batch"));
  assert.match(await out(() => cmdCapacity("clear", [], {})), /removed/);
  assert.equal(fs.existsSync(verdictFilePath()), false);
});

test("mcp: capacity_status is a read verb behind the catalog that answers the readout; absent without its source", async () => {
  const base: McpDeps = {
    version: "9.9.9",
    enabled: () => true,
    status: () => ({}),
    limits: () => ({ v: 1, at: "", accounts: [] }),
    whoami: () => ({ account: null, session: null, source: "test" }),
    store: () => new RequestStore(path.join(ROOT, "mcp-capacity-test"), () => 0),
    request: () => assert.fail("not in this test"),
    decide: () => assert.fail("not in this test"),
    // The catalog serves it; the default door (link alone) has no catalog.
    door: { tier: 2, groups: ["link", "catalog"], readOnly: false, scope: null },
  };
  type Listed = { name: string };
  const listed = (h: (m: Rpc) => unknown) => (h({ jsonrpc: "2.0", id: 1, method: "tools/list" }) as { result: { tools: Listed[] } }).result.tools.map((t) => t.name);
  const call = async (h: (m: Rpc) => unknown, name: string, args: object) =>
    ((await h({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name, arguments: args } })) as { result: { isError: boolean; structuredContent: any } }).result;
  const without = createMcpHandler(base);
  assert.equal((await call(without, "nexus_find", { words: "capacity" })).structuredContent.verbs.length, 0);
  const h = createMcpHandler({ ...base, capacity: async () => ({ verdict: "hold", reason: "memory-low" }) });
  // Not a main tool: the main list keeps its budget.
  assert.equal(listed(h).includes("capacity_status"), false);
  const found = (await call(h, "nexus_find", { words: "capacity" })).structuredContent.verbs;
  assert.deepEqual(found.map((v: { name: string; tier: number }) => [v.name, v.tier]), [["capacity_status", 0]]);
  const r = await call(h, "nexus_read", { name: "capacity_status" });
  assert.equal(r.isError, false);
  assert.deepEqual(r.structuredContent, { name: "capacity_status", result: { verdict: "hold", reason: "memory-low" } });
});

test("admit: a fresh verdict file that holds holds a one-off batch/verify/background admission too", async () => {
  reset();
  setCapacityHold(true);
  const settings = { ...CAPACITY_DEFAULTS, hold: true };
  const busy: Sample = { ...sample(50, NOW - 1000), load: { avg1: 24, cores: 8, perCore: 3 } };
  // The service reached the hold over two samples in a row.
  const first = verdict({ ...busy, sampledAt: NOW - 3000 }, 0, "batch", settings, { now: NOW - 3000 });
  const r = verdict(busy, 0, "batch", settings, { now: NOW - 1000, state: first.state });
  assert.deepEqual([first.reason, r.verdict, r.reason], ["hold-pending", "hold", "load-high"]);
  writeVerdictFile(verdictRecord(busy, r, settings, "batch"));
  const res = new Reservations();
  const noProbe = async (): Promise<Sample> => assert.fail("a fresh verdict file needs no sample");
  for (const tier of ["batch", "verify", "background"] as const) {
    // A new process: its own debounce state is fresh, the service's hold still stands.
    const a = await admit(tier, { now: NOW, reservations: res, state: FRESH_STATE, sampler: noProbe });
    assert.deepEqual([tier, a.verdict, a.reason, a.wouldHold, a.reservation], [tier, "hold", "load-high", true, null]);
  }
  assert.equal(res.total(NOW), 0, "held starts reserve nothing");
  const mine = await admit("interactive", { now: NOW, reservations: res, state: FRESH_STATE, sampler: noProbe });
  assert.deepEqual([mine.verdict, mine.wouldHold], ["go", true]);
  assert.equal(res.total(NOW), GiB);
  setCapacityHold(false);
  const shadow = await admit("batch", { now: NOW, reservations: res, state: FRESH_STATE, sampler: noProbe });
  assert.deepEqual([shadow.verdict, shadow.wouldHold, shadow.hold], ["go", true, false]);
});

test("admit: a fresh verdict file that says go is judged again with this process's reservations on top", async () => {
  reset();
  setCapacityHold(true);
  const r = verdict(sample(20, NOW - 1000), 0, "batch", CAPACITY_DEFAULTS, { now: NOW - 1000 });
  assert.equal(r.verdict, "go");
  writeVerdictFile(verdictRecord(sample(20, NOW - 1000), r, CAPACITY_DEFAULTS, "batch"));
  const res = new Reservations();
  res.add("earlier", GiB, NOW, 90_000);
  const a = await admit("batch", { now: NOW, reservations: res, state: FRESH_STATE, sampler: async () => assert.fail("no sample") });
  assert.deepEqual([a.verdict, a.reason], ["hold", "memory-low"]);
  setCapacityHold(false);
});

test("admit: an interactive start never waits for a probe — go at once, and still counted", async () => {
  reset();
  setCapacityHold(true);
  const res = new Reservations();
  const a = await admit("interactive", { now: NOW, reservations: res, sampler: async () => assert.fail("interactive never waits for a probe") });
  assert.equal(a.verdict, "go");
  assert.notEqual(a.reservation, null);
  assert.equal(res.total(NOW), GiB);
  setCapacityHold(false);
});

test("verdict file: a partially valid record reads as no file — status and admit fall back to a live reading", async () => {
  reset();
  const r = verdict(sample(50), 0, "batch", CAPACITY_DEFAULTS, { now: NOW });
  const good = verdictRecord(sample(50), r, CAPACITY_DEFAULTS, "batch");
  const { candidates: _c, ...noCandidates } = good;
  const bad: unknown[] = [
    { ...good, sample: {} },
    noCandidates,
    { ...good, candidates: { r10: "go", r15: "maybe", r20: "go" } },
    { ...good, candidates: { r10: "go", r15: "go" } },
    { ...good, active: "r99" },
    { ...good, tier: "urgent" },
    { ...good, hold: "yes" },
    { ...good, wouldHold: undefined },
    { ...good, version: 2 },
    { ...good, sample: { ...good.sample, memory: { availableBytes: 1 } } },
    { ...good, sample: { ...good.sample, macPressure: undefined } },
    { ...good, sample: { ...good.sample, load: { avg1: 1 } } },
    { ...good, sample: { ...good.sample, psi: { memorySome10: "high", cpuSome10: null, source: "host" } } },
    { ...good, sample: { ...good.sample, cgroup: { memoryMaxBytes: 1 } } },
    { ...good, sample: { ...good.sample, host: "plan9" } },
  ];
  fs.mkdirSync(path.dirname(verdictFilePath()), { recursive: true });
  for (const b of bad) {
    const label = JSON.stringify(b).slice(0, 120);
    fs.writeFileSync(verdictFilePath(), JSON.stringify(b));
    assert.equal(readVerdictFile(NOW), null, label);
    const s = await capacityStatus({ now: NOW, sample: async () => sample(50), waiting: () => 0 });
    assert.equal(s.source, "live", label);
    assert.doesNotThrow(() => capacityStatusLines(s), label);
    const a = await admit("batch", { now: NOW, reservations: new Reservations(), state: FRESH_STATE, sampler: async () => sample(50) });
    assert.equal(a.verdict, "go", label);
  }
  writeVerdictFile(good);
  assert.ok(readVerdictFile(NOW), "a whole record still reads");
  assert.doesNotThrow(() => capacityStatusLines({ ...good, ageMs: 0, stale: false, waiting: 0, source: "file" }));
});
