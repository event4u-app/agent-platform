// road-to-a-capacity-measured-from-another-machine 2.1: the target machine's room during a
// crowd run, read over the owner's SSH login (CA4). Every reading is a stand-in; no host is dialled.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { loginHost, TargetMachineRecorder, targetRecorderFor, targetMachineOf, TARGET_INTERVAL_MS } from "../src/crowd-target-machine.js";
import { readCrowd, type CrowdRun } from "../src/crowd-runs.js";
import { readRemoteCapacity, type RemoteCapacityReading } from "../src/remote-capacity.js";

const seen = (sampledAt: number | null, over: Partial<Extract<RemoteCapacityReading, { seen: true }>> = {}): RemoteCapacityReading => ({
  seen: true,
  verdict: "go",
  reason: "ok",
  sampledAt,
  readAt: 1,
  cpu: "known",
  source: "file",
  ...over,
});

const tmp = () => fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "crowd-tm-")));

test("the login is the target's host name without its port; loopback and a bad name have none", () => {
  assert.equal(loginHost("staging.example:8080"), "staging.example");
  assert.equal(loginHost("10.0.0.5"), "10.0.0.5");
  assert.equal(loginHost("[fd00::5]:443"), "fd00::5");
  assert.equal(loginHost("127.0.0.1:3000"), null);
  assert.equal(loginHost("localhost:3000"), null);
  assert.equal(loginHost("[::1]:80"), null);
  assert.equal(loginHost("-oProxyCommand=x"), null);
});

test("off by default: no recorder, so the record has no target machine; on with a loopback target it says local, without a login", async () => {
  assert.equal(targetRecorderFor("staging.example", { targetRoom: false }), null);
  let dialled = 0;
  const local = targetRecorderFor("127.0.0.1:3000", { targetRoom: true }, { read: async () => (dialled++, seen(1)) })!;
  local.begin();
  local.running();
  assert.deepEqual(await local.end(), { samples: [], notSeen: "local" });
  assert.equal(dialled, 0);
  assert.ok(targetRecorderFor("staging.example", { targetRoom: true }) instanceof TargetMachineRecorder);
  assert.equal(TARGET_INTERVAL_MS, 10_000);
});

test("begin never waits on the login; samples come every interval and once more at the end, a repeated sampledAt once", async () => {
  const logins: string[] = [];
  let n = 0;
  const r = new TargetMachineRecorder({
    login: "staging.example",
    intervalMs: 20,
    read: async (h) => {
      logins.push(h);
      n++;
      await new Promise((ok) => setTimeout(ok, 5));
      // The far side's verdict file changes every second reading.
      return seen(1000 + Math.floor(n / 2), { verdict: n === 2 ? "hold" : "go", reason: n === 2 ? "memory-low" : "ok" });
    },
  });
  const t0 = Date.now();
  r.begin();
  assert.ok(Date.now() - t0 < 5);
  r.running();
  await new Promise((ok) => setTimeout(ok, 120));
  const m = await r.end();
  assert.ok(logins.every((h) => h === "staging.example"));
  const at = m.samples.map((s) => s.sampledAt);
  assert.deepEqual(at, [...new Set(at)], "a repeated sampledAt is kept once");
  assert.ok(m.samples.length >= 2);
  assert.ok(m.samples.some((s) => s.verdict === "hold" && s.reason === "memory-low"));
  assert.equal(m.notSeen, undefined);
});

test("a hung login: begin returns at once, every reading ends at its timeout, the end comes within it, and the record says not seen", async () => {
  const r = new TargetMachineRecorder({ login: "box", intervalMs: 20, read: () => new Promise(() => {}), readTimeoutMs: 150 });
  r.begin();
  r.running();
  await new Promise((ok) => setTimeout(ok, 60));
  const t0 = Date.now();
  const m = await r.end();
  assert.ok(Date.now() - t0 < 1000, `end took ${Date.now() - t0} ms`);
  assert.deepEqual(m.samples, []);
  assert.equal(m.notSeen, "timeout");
  assert.ok((m.missed ?? 0) >= 2);
});

test("the reader's own code is kept: remote rpc off reads as off; a later success keeps the samples and counts the miss", async () => {
  const off = new TargetMachineRecorder({ login: "box", read: async () => ({ seen: false, reason: "off" }) });
  off.begin();
  assert.deepEqual(await off.end(), { samples: [], notSeen: "off", missed: 2 });
  let k = 0;
  const mixed = new TargetMachineRecorder({ login: "box", read: async () => (k++ === 0 ? { seen: false, reason: "ssh-failed" } : seen(7)) });
  mixed.begin();
  const m = await mixed.end();
  assert.equal(m.samples.length, 1);
  assert.equal(m.notSeen, "ssh-failed");
  assert.equal(m.missed, 1);
});

test("with the real reader and a stand-in ssh that hangs, the recording ends within the timeout", async () => {
  const d = tmp();
  const script = path.join(d, "ssh.mjs");
  fs.writeFileSync(script, "setInterval(() => {}, 1000);\n");
  const r = targetRecorderFor("staging.example", { targetRoom: true }, { read: (h) => readRemoteCapacity(h, { ssh: { command: process.execPath, args: [script] }, timeoutMs: 200 }) })!;
  r.begin();
  const t0 = Date.now();
  const m = await r.end();
  assert.ok(Date.now() - t0 < 2000, `took ${Date.now() - t0} ms`);
  assert.equal(m.notSeen, "timeout");
});

test("the stored shape: known fields only, no host name; an older record without it still reads", () => {
  const d = tmp();
  const file = path.join(d, "crowd-runs.json");
  const base: CrowdRun = {
    id: "cr-20261212-abc123",
    host: "staging.example",
    origin: "http://staging.example",
    path: "/",
    targetClass: "staging",
    shares: null,
    hosts: ["staging.example"],
    visit: { file: "v.spec.ts", sha: "a".repeat(64) },
    project: d,
    commit: null,
    runner: { name: "fixture", version: null },
    load: { planned: { visitors: 1, model: "closed", seconds: 1, estimatedRequests: 1, writes: false } },
    state: "asked",
    verdict: { verdict: "run", reason: "fixture" },
    askedAt: new Date().toISOString(),
  };
  fs.writeFileSync(file, JSON.stringify({ schema: 1, runs: [base] }));
  assert.equal(readCrowd(file).runs[0]!.targetMachine, undefined);
  const raw = JSON.parse(fs.readFileSync(file, "utf8"));
  raw.runs[0].targetMachine = {
    login: "staging.example",
    samples: [
      { sampledAt: 5, readAt: 6, verdict: "hold", reason: "Memory LOW", cpu: "known", source: "file", extra: 1 },
      { sampledAt: 5, readAt: 7, verdict: "go", reason: "ok", cpu: "known", source: "file" },
      { sampledAt: null, readAt: 8, verdict: "unknown", reason: "no-reading", cpu: "unknown", source: "live" },
      { sampledAt: 9, readAt: 9, verdict: "maybe" },
    ],
    notSeen: "timeout",
    missed: 3,
  };
  fs.writeFileSync(file, JSON.stringify(raw));
  const tm = readCrowd(file).runs[0]!.targetMachine!;
  assert.deepEqual(tm, {
    samples: [
      { sampledAt: 5, readAt: 6, verdict: "hold", reason: "other", cpu: "known", source: "file" },
      { sampledAt: null, readAt: 8, verdict: "unknown", reason: "no-reading", cpu: "unknown", source: "live" },
    ],
    notSeen: "timeout",
    missed: 3,
  });
  assert.ok(!JSON.stringify(tm).includes("staging.example"));
  assert.equal(targetMachineOf({ samples: [], notSeen: "rm -rf" }), undefined);
  assert.equal(targetMachineOf(null), undefined);
});

// Review findings (Codex, 2026-12-12).
test("review: once reading is no longer allowed (run stopped, crowd off, targetRoom off) no further login is made, not even the closing one", async () => {
  let allowed = true;
  let logins = 0;
  const r = new TargetMachineRecorder({ login: "box", intervalMs: 10, allowed: () => allowed, read: async () => (logins++, seen(logins)) });
  r.begin();
  r.running();
  await new Promise((ok) => setTimeout(ok, 40));
  allowed = false;
  await new Promise((ok) => setTimeout(ok, 5));
  const before = logins;
  await new Promise((ok) => setTimeout(ok, 40));
  await r.end();
  assert.equal(logins, before, "no login after reading stopped being allowed");
});

test("review: an end that meets a hung reading in flight waits one timeout in all, not two", async () => {
  const r = new TargetMachineRecorder({ login: "box", intervalMs: 10, readTimeoutMs: 300, read: () => new Promise(() => {}) });
  r.begin();
  await new Promise((ok) => setTimeout(ok, 30));
  const t0 = Date.now();
  await r.end();
  assert.ok(Date.now() - t0 < 450, `end took ${Date.now() - t0} ms`);
});

test("review: a stored reason the verdict does not define reads as other", () => {
  assert.equal(targetMachineOf({ samples: [{ sampledAt: 1, readAt: 1, verdict: "go", reason: "buildbox-17", cpu: "known", source: "file" }] })!.samples[0]!.reason, "other");
});
