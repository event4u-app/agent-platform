// road-to-a-crowd-that-asks-before-it-arrives 2.4, abuse case 4: stop must work.
// The runners are tiny node scripts this file writes; none opens a socket.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { createHash, randomBytes } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { answerRun } from "../src/commands/crowd.js";
import { addRun, claimHost, evidenceDir, findRun, processStart, readCrowd, setOff, updateRun, type CrowdRun } from "../src/crowd-runs.js";
import { awaitStart, crowdOff, crowdSupported, groupAlive, maySignal, reapLost, stopRun, superviseRun, targetReadsAllowed, type RunnerCommand } from "../src/crowd-supervise.js";
import { GeneratorRecorder } from "../src/crowd-generator.js";
import { TargetMachineRecorder } from "../src/crowd-target-machine.js";
import { readRemoteCapacity } from "../src/remote-capacity.js";
import { NO_FACTS } from "../src/start-mode.js";
import { setGuardForTests } from "../src/store-guard.js";
import { guardWrite } from "../src/vendor/secret-guard/index.js";

const posix = process.platform === "win32" ? "process groups are POSIX; Windows uses taskkill /T" : false;
const GRACE = 400;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const dir = () => fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "crowd-sup-")));
let n = 0;

function script(folder: string, name: string, body: string): string {
  const f = path.join(folder, name);
  fs.writeFileSync(f, body);
  return f;
}

/** Ignores SIGTERM and never ends by itself: only SIGKILL stops it. */
const STUBBORN = "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000);\n";
const QUICK = "setTimeout(() => process.exit(0), 100);\n";
/** Writes its pid to argv[2], ignores SIGTERM (noting when it came in argv[3]) and never ends by itself. */
const STUBBORN_PID =
  "const fs = require('fs'); fs.writeFileSync(process.argv[2], String(process.pid)); process.on('SIGTERM', () => { if (process.argv[3]) fs.appendFileSync(process.argv[3], Date.now() + '\\n'); }); setInterval(() => {}, 1000);\n";
/** Appends one line to argv[2] for every start, then ends. */
const MARK = "require('fs').appendFileSync(process.argv[2], 'x\\n'); setTimeout(() => process.exit(0), 100);\n";
const FAILS = "process.exit(3);\n";

/** A run asked for and claimed (starting), with a real visit file inside its project. */
function asked(file: string, seconds = 60, host?: string): CrowdRun {
  if (!files.includes(file)) files.push(file);
  const id = `cr-20261207-${(0xa00000 + n++).toString(16)}`;
  const h = host ?? `127.0.0.1:${4000 + n}`;
  const visitText = "test('v', async () => {});\n";
  fs.writeFileSync(path.join(path.dirname(file), "v.spec.ts"), visitText);
  const run: CrowdRun = {
    id,
    host: h,
    origin: `http://${h}`,
    path: "/",
    targetClass: "local",
    shares: null,
    hosts: [h],
    visit: { file: "v.spec.ts", sha: createHash("sha256").update(visitText).digest("hex") },
    project: path.dirname(file),
    commit: null,
    runner: { name: "fixture", version: null },
    load: { planned: { visitors: 1, model: "closed", seconds, estimatedRequests: seconds, writes: false } },
    state: "asked",
    verdict: { verdict: "run", reason: "fixture" },
    askedAt: new Date().toISOString(),
  };
  const added = addRun(run, file);
  assert.ok("run" in added, JSON.stringify(added));
  return added.run;
}

function started(file: string, seconds = 60, host?: string): CrowdRun {
  const run = asked(file, seconds, host);
  const claim = claimHost(run.id, { file, alive: () => true, via: "window", now: new Date() });
  assert.ok("run" in claim, JSON.stringify(claim));
  return run;
}

const pidIn = (f: string): number | null => (fs.existsSync(f) && fs.readFileSync(f, "utf8") ? Number(fs.readFileSync(f, "utf8")) : null);
function pidAliveNow(pid: number | null): boolean {
  if (pid === null) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

const node = (f: string): RunnerCommand => ({ cmd: process.execPath, args: [f] });

// A failed or timed-out test must not leave a stubborn fixture runner behind.
const files: string[] = [];
const pids: number[] = [];
after(() => {
  setGuardForTests(guardWrite);
  for (const f of files) for (const r of readCrowd(f).runs) if (r.pgid !== undefined) try { process.kill(-r.pgid, "SIGKILL"); } catch { /* gone */ }
  for (const p of pids) try { process.kill(p, "SIGKILL"); } catch { /* gone */ }
});

async function until(cond: () => boolean, ms: number): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (cond()) return true;
    await sleep(25);
  }
  return cond();
}

test("supervise: a runner that ends by itself ends the run planned-end; a failing one runner-failed", { skip: posix }, async () => {
  const d = dir();
  const file = path.join(d, "crowd-runs.json");
  const ok = started(file);
  await superviseRun(ok.id, node(script(d, "quick.cjs", QUICK)), { file, graceMs: GRACE, pollMs: 25 });
  const back = findRun(ok.id, file)!;
  assert.equal(back.state, "ended");
  assert.equal(back.stopReason, "planned-end");
  assert.ok(back.startedAt && back.endedAt);
  assert.equal(typeof back.pgid, "number");
  assert.equal(back.pid, process.pid);
  assert.ok(back.evidence && fs.existsSync(back.evidence), "the evidence folder exists");
  const bad = started(file);
  await superviseRun(bad.id, node(script(d, "fails.cjs", FAILS)), { file, graceMs: GRACE, pollMs: 25 });
  assert.equal(findRun(bad.id, file)!.stopReason, "runner-failed");
});

test("capacity 1.1: a supervised run records its generator, with a sample before the first request and one after the last", { skip: posix }, async () => {
  const d = dir();
  const file = path.join(d, "crowd-runs.json");
  const r = started(file);
  const reads: number[] = [];
  let proxyAt = 0;
  await superviseRun(r.id, node(script(d, "quick.cjs", QUICK)), {
    file,
    graceMs: GRACE,
    pollMs: 25,
    startProxy: async () => ((proxyAt = Date.now()), { port: 1, stats: () => ({ requests: 0, blocked: 0, refusedWrites: 0, throttled: 0, tooMany: 0, statuses: {}, paths: {} }), close: async () => undefined }),
    generator: (host) =>
      new GeneratorRecorder({
        host,
        intervalMs: 20,
        facts: () => ({ os: "linux", cores: 2, memoryMiB: 2048, addresses: ["10.0.0.2"] }),
        resolve: async () => ["127.0.0.1"],
        read: async () => {
          const at = Date.now() + reads.length;
          reads.push(at);
          return { sampledAt: at, verdict: "go", reason: "ok", source: "live", cpu: "known" };
        },
      }),
  });
  const back = findRun(r.id, file)!;
  assert.equal(back.state, "ended");
  const g = back.generator!;
  assert.ok(g, "the record has a generator");
  assert.deepEqual(g.target, ["127.0.0.1"]);
  assert.equal(g.os, "linux");
  assert.ok(g.samples.length >= 2);
  assert.ok(g.samples[0]!.sampledAt <= proxyAt, "the first sample is taken before the gate proxy lets anything through");
  assert.ok(g.samples[g.samples.length - 1]!.sampledAt >= Date.parse(back.endedAt!) - 1000, "the last sample is taken after the run's processes ended");
  // A run refused before its start records no generator.
  const off = started(file);
  setOff(true, file);
  await superviseRun(off.id, node(script(d, "quick.cjs", QUICK)), { file, graceMs: GRACE, pollMs: 25, generator: () => assert.fail("no recording for a refused start") });
  assert.equal(findRun(off.id, file)!.generator, undefined);
  setOff(false, file);
});

const quietGenerator = (host: string) =>
  new GeneratorRecorder({ host, intervalMs: 1000, facts: () => ({ os: "linux", cores: 2, memoryMiB: 2048, addresses: ["10.0.0.2"] }), resolve: async () => [], read: async () => null });
const noProxy = async () => ({ port: 1, stats: () => ({ requests: 0, blocked: 0, refusedWrites: 0, throttled: 0, tooMany: 0, statuses: {}, paths: {} }), close: async () => undefined });

test("capacity 2.1: a hung SSH login to the target machine ends within its timeout and never stops the run", { skip: posix }, async () => {
  const d = dir();
  const file = path.join(d, "crowd-runs.json");
  const r = started(file);
  // A stand-in for `ssh` that never answers and never ends by itself.
  const hang = script(d, "ssh-hang.mjs", "setInterval(() => {}, 1000);\n");
  const logins: string[] = [];
  const t0 = Date.now();
  await superviseRun(r.id, node(script(d, "quick.cjs", QUICK)), {
    file,
    graceMs: GRACE,
    pollMs: 25,
    startProxy: noProxy,
    generator: quietGenerator,
    target: () =>
      new TargetMachineRecorder({
        login: "staging.example",
        intervalMs: 20,
        read: (h) => (logins.push(h), readRemoteCapacity(h, { ssh: { command: process.execPath, args: [hang] }, timeoutMs: 300 })),
      }),
  });
  const back = findRun(r.id, file)!;
  assert.equal(back.state, "ended");
  assert.equal(back.stopReason, "planned-end", "the run ends as planned, not stopped by the hung login");
  assert.ok(Date.now() - t0 < 10_000, `the run took ${Date.now() - t0} ms`);
  assert.equal(back.targetMachine?.notSeen, "timeout");
  assert.deepEqual(back.targetMachine?.samples, []);
  assert.ok(logins.length >= 2 && logins.every((h) => h === "staging.example"));
});

test("capacity 2.1: a target machine that answers is recorded beside the generator; off by default nothing is dialled", { skip: posix }, async () => {
  const d = dir();
  const file = path.join(d, "crowd-runs.json");
  const r = started(file);
  let k = 0;
  await superviseRun(r.id, node(script(d, "quick.cjs", QUICK)), {
    file,
    graceMs: GRACE,
    pollMs: 25,
    startProxy: noProxy,
    generator: quietGenerator,
    target: () => new TargetMachineRecorder({ login: "staging.example", intervalMs: 20, read: async () => ({ seen: true, verdict: k++ ? "go" : "hold", reason: k > 1 ? "ok" : "memory-low", sampledAt: 100 + k, readAt: Date.now(), cpu: "known", source: "file" }) }),
  });
  const back = findRun(r.id, file)!;
  assert.equal(back.state, "ended");
  assert.ok((back.targetMachine?.samples.length ?? 0) >= 2);
  assert.equal(back.targetMachine?.samples[0]!.verdict, "hold");
  // The default reads the crowd settings (this test's isolated state): targetRoom is off, so no target machine.
  const plain = started(file);
  await superviseRun(plain.id, node(script(d, "quick.cjs", QUICK)), { file, graceMs: GRACE, pollMs: 25, startProxy: noProxy, generator: quietGenerator });
  assert.equal(findRun(plain.id, file)!.targetMachine, undefined);
});

test("capacity 2.1 (review): the target machine is read only while targetRoom is on, the crowd on, and the run neither stopping nor ended", () => {
  const d = dir();
  const file = path.join(d, "crowd-runs.json");
  const r = started(file);
  const on = () => ({ heldTimings: false, targetRoom: true });
  assert.equal(targetReadsAllowed(r.id, file, on), true);
  assert.equal(targetReadsAllowed(r.id, file, () => ({ heldTimings: false, targetRoom: false })), false, "targetRoom turned off during the run");
  updateRun(r.id, (x) => ({ ...x, state: "stopping", stopReason: "stopped" }), file);
  assert.equal(targetReadsAllowed(r.id, file, on), false, "stop pressed");
  const o = started(file);
  setOff(true, file);
  assert.equal(targetReadsAllowed(o.id, file, on), false, "crowd off");
  setOff(false, file);
  assert.equal(targetReadsAllowed("cr-20261212-ffffff", file, on), false, "no such run");
});

test("capacity 1.1 (review): a stop that ends the record first keeps the generator the supervisor writes after it", { skip: posix }, async () => {
  const d = dir();
  const file = path.join(d, "crowd-runs.json");
  const r = started(file);
  let at = Date.now();
  const sup = superviseRun(r.id, node(script(d, "live.cjs", "setInterval(() => {}, 1000);\n")), {
    file,
    graceMs: GRACE,
    pollMs: 25,
    generator: (host) =>
      new GeneratorRecorder({
        host,
        intervalMs: 60_000,
        readTimeoutMs: 10_000,
        facts: () => ({ os: "linux", cores: 2, memoryMiB: 2048, addresses: ["10.0.0.2"] }),
        resolve: async () => [],
        // The closing reading (notBefore set) is slower than stop's wait for the supervisor.
        read: async (_p, notBefore) => {
          if (notBefore !== undefined) await sleep(GRACE + 3000);
          return { sampledAt: at++, verdict: "go", reason: "ok", source: "live", cpu: "known" };
        },
      }),
  });
  assert.ok(await until(() => findRun(r.id, file)?.state === "running", 10_000));
  const stopped = await stopRun(r.id, { file, graceMs: GRACE });
  assert.equal(stopped.stopped, true, stopped.message);
  assert.equal(findRun(r.id, file)!.state, "ended");
  await sup;
  const back = findRun(r.id, file)!;
  assert.equal(back.stopReason, "stopped");
  assert.equal(back.generator?.samples.length, 2, "the generator is kept although the stop wrote the end first");
});

test("supervise: a run that is not starting is not started", { skip: posix }, async () => {
  const d = dir();
  const file = path.join(d, "crowd-runs.json");
  const r = started(file);
  updateRun(r.id, (x) => ({ ...x, state: "asked" }), file);
  await superviseRun(r.id, node(script(d, "quick.cjs", QUICK)), { file, graceMs: GRACE, pollMs: 25 });
  assert.equal(findRun(r.id, file)!.state, "asked");
  assert.equal(findRun(r.id, file)!.pgid, undefined);
});

test("stop ends a runner that ignores SIGTERM within the grace time", { skip: posix }, async () => {
  const d = dir();
  const file = path.join(d, "crowd-runs.json");
  const r = started(file);
  const sup = superviseRun(r.id, node(script(d, "stubborn.cjs", STUBBORN)), { file, graceMs: GRACE, pollMs: 25 });
  assert.ok(await until(() => findRun(r.id, file)?.state === "running", 5000), "running");
  const pgid = findRun(r.id, file)!.pgid!;
  assert.equal(groupAlive(pgid), true);
  const t0 = Date.now();
  await stopRun(r.id, { file, graceMs: GRACE });
  await sup;
  const took = Date.now() - t0;
  assert.ok(took < GRACE + 1500, `took ${took} ms`);
  assert.equal(groupAlive(pgid), false);
  const back = findRun(r.id, file)!;
  assert.equal(back.state, "ended");
  assert.equal(back.stopReason, "stopped");
});

test("stop works when the supervisor was killed first", { skip: posix }, async () => {
  const d = dir();
  const file = path.join(d, "crowd-runs.json");
  const r = started(file);
  // The runner writes its pid once it runs: the supervisor is killed only after that, since a holder
  // whose supervisor is gone before the runner starts starts none (and the group ends at once).
  const runnerPid = path.join(d, "runner.pid");
  const runner = { cmd: process.execPath, args: [script(d, "stubborn.cjs", STUBBORN_PID), runnerPid] };
  const module = pathToFileURL(path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "src", "crowd-supervise.js")).href;
  const driver = script(d, "driver.mjs", "const m = await import(process.argv[2]); await m.superviseRun(process.argv[3], JSON.parse(process.argv[4]), { file: process.argv[5], graceMs: Number(process.argv[6]), pollMs: 25 });\n");
  const sup = spawn(process.execPath, [driver, module, r.id, JSON.stringify(runner), file, String(GRACE)], { stdio: "ignore" });
  const exited = new Promise((res) => sup.once("exit", res));
  // Under a loaded machine a spawned supervisor can take long to start: wait on the state, not a fixed time.
  assert.ok(await until(() => findRun(r.id, file)?.state === "running", 30_000), "running");
  assert.ok(await until(() => fs.existsSync(runnerPid), 30_000), "runner started");
  const pgid = findRun(r.id, file)!.pgid!;
  sup.kill("SIGKILL");
  await exited;
  assert.equal(groupAlive(pgid), true, "the runner outlives its supervisor");
  const t0 = Date.now();
  const s = await stopRun(r.id, { file, graceMs: GRACE });
  assert.equal(s.stopped, true, s.message);
  // Far below the run's 60 s ceiling: the stop did the ending, not the ceiling.
  assert.ok(Date.now() - t0 < GRACE + 8000, `took ${Date.now() - t0} ms`);
  assert.equal(groupAlive(pgid), false, "group gone when stop says stopped");
  const back = findRun(r.id, file)!;
  assert.equal(back.state, "ended");
  assert.equal(back.stopReason, "stopped");
  assert.ok(back.endedAt);
});

test("a lost supervisor's runner is ended and its run marked supervisor-lost", { skip: posix }, async () => {
  const d = dir();
  const file = path.join(d, "crowd-runs.json");
  const r = started(file);
  // The runner writes its pid once it runs: the supervisor is killed only after that, since a holder
  // whose supervisor is gone before the runner starts starts none (and the group ends at once).
  const runnerPid = path.join(d, "runner.pid");
  const runner = { cmd: process.execPath, args: [script(d, "stubborn.cjs", STUBBORN_PID), runnerPid] };
  const module = pathToFileURL(path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "src", "crowd-supervise.js")).href;
  const driver = script(d, "driver.mjs", "const m = await import(process.argv[2]); await m.superviseRun(process.argv[3], JSON.parse(process.argv[4]), { file: process.argv[5], graceMs: Number(process.argv[6]), pollMs: 25 });\n");
  const sup = spawn(process.execPath, [driver, module, r.id, JSON.stringify(runner), file, String(GRACE)], { stdio: "ignore" });
  const exited = new Promise((res) => sup.once("exit", res));
  assert.ok(await until(() => findRun(r.id, file)?.state === "running", 30_000), "running");
  assert.ok(await until(() => fs.existsSync(runnerPid), 30_000), "runner started");
  const pgid = findRun(r.id, file)!.pgid!;
  sup.kill("SIGKILL");
  await exited;
  await reapLost({ file, graceMs: GRACE });
  assert.ok(await until(() => !groupAlive(pgid), 5000), "group gone");
  assert.equal(findRun(r.id, file)!.stopReason, "supervisor-lost");
});

test("the duration ceiling: SIGTERM at seconds, SIGKILL at seconds + grace", { skip: posix }, async () => {
  const d = dir();
  const file = path.join(d, "crowd-runs.json");
  const r = started(file, 1);
  const pidFile = path.join(d, "pid");
  const terms = path.join(d, "terms");
  await superviseRun(r.id, { cmd: process.execPath, args: [script(d, "stubborn.cjs", STUBBORN_PID), pidFile, terms] }, { file, graceMs: GRACE, pollMs: 25 });
  const back = findRun(r.id, file)!;
  // The ceiling counts from the run's start (`startedAt`, once its group is spawned and published),
  // not from the call: the start itself (proxy, store writes, spawn) takes as long as the machine makes it.
  const t0 = Date.parse(back.startedAt!);
  const took = Date.now() - t0;
  assert.equal(back.stopReason, "ceiling");
  assert.equal(back.state, "ended");
  assert.equal(groupAlive(back.pgid!), false);
  const firstTerm = Number(fs.readFileSync(terms, "utf8").split("\n")[0]);
  assert.ok(firstTerm - t0 >= 1000 - 50 && firstTerm - t0 < 1000 + 300, `SIGTERM after ${firstTerm - t0} ms`);
  assert.ok(took >= 1000 + GRACE - 50, `took ${took} ms`);
  // The SIGTERM time above is the ceiling itself; the end of the run waits for the reaper, which a loaded machine slows.
  assert.ok(took < 1000 + GRACE + 1500, `took ${took} ms`);
});

test("kill switch: crowd off stops every running run", { skip: posix }, async () => {
  const d = dir();
  const file = path.join(d, "crowd-runs.json");
  const a = started(file);
  const b = started(file);
  const sa = superviseRun(a.id, node(script(d, "s1.cjs", STUBBORN)), { file, graceMs: GRACE, pollMs: 25 });
  const sb = superviseRun(b.id, node(script(d, "s2.cjs", STUBBORN)), { file, graceMs: GRACE, pollMs: 25 });
  assert.ok(await until(() => [a, b].every((x) => findRun(x.id, file)?.state === "running"), 5000));
  const off = await crowdOff({ file, graceMs: GRACE });
  assert.deepEqual(off.failed, []);
  assert.deepEqual([...off.stopped].sort(), [a.id, b.id].sort());
  await Promise.all([sa, sb]);
  for (const x of [a, b]) {
    const back = findRun(x.id, file)!;
    assert.equal(back.state, "ended");
    assert.equal(back.stopReason, "crowd-off");
    assert.equal(groupAlive(back.pgid!), false);
  }
  assert.ok(readCrowd(file).off);
});

// ---- review findings (slice F1) --------------------------------------------------

test("F1-3: a stop asked for while the supervisor launches is honoured; stop says stopped only once the runner is gone", { skip: posix }, async () => {
  const d = dir();
  const file = path.join(d, "crowd-runs.json");
  const r = started(file);
  const pidFile = path.join(d, "pid");
  const sup = superviseRun(r.id, { cmd: process.execPath, args: [script(d, "stubborn.cjs", STUBBORN_PID), pidFile] }, { file, graceMs: GRACE, pollMs: 25 });
  const s = await stopRun(r.id, { file, graceMs: GRACE });
  // A runner launched around the stop has had time to start (and to write its pid) by now.
  await sleep(300);
  const pid = pidIn(pidFile);
  if (pid !== null) pids.push(pid);
  if (s.stopped) assert.equal(pidAliveNow(pid), false, "stop said stopped while the runner still ran");
  await sup;
  assert.equal(pidAliveNow(pidIn(pidFile)), false);
  assert.equal(findRun(r.id, file)!.state, "ended");
});

test("F1-3: a stop before the launch means nothing is spawned", { skip: posix }, async () => {
  const d = dir();
  const file = path.join(d, "crowd-runs.json");
  const r = started(file);
  assert.equal((await stopRun(r.id, { file, graceMs: GRACE })).stopped, true);
  const marker = path.join(d, "spawned");
  await superviseRun(r.id, { cmd: process.execPath, args: [script(d, "mark.cjs", MARK), marker] }, { file, graceMs: GRACE, pollMs: 25 });
  assert.equal(fs.existsSync(marker), false);
  const back = findRun(r.id, file)!;
  assert.equal(back.state, "ended");
  assert.equal(back.stopReason, "stopped");
  assert.equal(back.pgid, undefined);
});

test("F1-3: stop reports failure, and leaves the run unended, when the group is still alive after the grace time", { skip: posix }, async () => {
  const d = dir();
  const file = path.join(d, "crowd-runs.json");
  const r = started(file);
  const pidFile = path.join(d, "pid");
  const sup = superviseRun(r.id, { cmd: process.execPath, args: [script(d, "stubborn.cjs", STUBBORN_PID), pidFile] }, { file, graceMs: 60_000, pollMs: 25 });
  assert.ok(await until(() => findRun(r.id, file)?.state === "running", 30_000), "running");
  assert.ok(await until(() => fs.existsSync(pidFile), 30_000), "runner started");
  // A signal path that does nothing: the group outlives every signal.
  const s = await stopRun(r.id, { file, graceMs: GRACE, signal: () => undefined } as any);
  assert.equal(s.stopped, false, s.message);
  assert.match(s.message, /still|check/i);
  assert.notEqual(findRun(r.id, file)!.state, "ended");
  assert.equal(groupAlive(findRun(r.id, file)!.pgid!), true);
  assert.equal((await stopRun(r.id, { file, graceMs: GRACE })).stopped, true);
  await sup;
  assert.equal(findRun(r.id, file)!.state, "ended");
});

test("F1-4: two supervisors for one approval start one runner", { skip: posix }, async () => {
  const d = dir();
  const file = path.join(d, "crowd-runs.json");
  const r = started(file);
  const marker = path.join(d, "spawned");
  const runner = { cmd: process.execPath, args: [script(d, "mark.cjs", MARK), marker] };
  await Promise.all([superviseRun(r.id, runner, { file, graceMs: GRACE, pollMs: 25 }), superviseRun(r.id, runner, { file, graceMs: GRACE, pollMs: 25 })]);
  assert.equal(fs.readFileSync(marker, "utf8"), "x\n");
  assert.equal(findRun(r.id, file)!.stopReason, "planned-end");
});

test("F1-2: a store write that fails after the spawn ends the runner group", { skip: posix }, async () => {
  const d = dir();
  const file = path.join(d, "crowd-runs.json");
  const r = started(file, 2);
  const pidFile = path.join(d, "pid");
  // The guard breaks on the write that publishes the group.
  setGuardForTests((store, text) => (store === "crowd-runs" && text.includes('"pgid"') ? (() => { throw new Error("guard down"); })() : guardWrite(store, text)));
  const t0 = Date.now();
  try {
    await superviseRun(r.id, { cmd: process.execPath, args: [script(d, "stubborn.cjs", STUBBORN_PID), pidFile] }, { file, graceMs: GRACE, pollMs: 25 }).catch(() => undefined);
  } finally {
    setGuardForTests(guardWrite);
  }
  assert.ok(Date.now() - t0 < 2000, `took ${Date.now() - t0} ms: the runner was left to its ceiling`);
  // Give a runner that did start the time to say so; whatever started must be gone.
  await sleep(800);
  const pid = pidIn(pidFile);
  if (pid !== null) pids.push(pid);
  assert.equal(pidAliveNow(pid), false, "a runner was left behind without a record");
});

test("F1-6: Windows is refused before anything is spawned", async () => {
  assert.match(crowdSupported("win32") ?? "", /not supported on Windows/);
  assert.equal(crowdSupported("darwin"), null);
  assert.equal(crowdSupported("linux"), null);
  const d = dir();
  const file = path.join(d, "crowd-runs.json");
  const r = started(file);
  const marker = path.join(d, "spawned");
  await superviseRun(r.id, { cmd: process.execPath, args: [script(d, "mark.cjs", MARK), marker] }, { file, graceMs: GRACE, pollMs: 25, platform: "win32" } as any);
  assert.equal(fs.existsSync(marker), false);
  const back = findRun(r.id, file)!;
  assert.equal(back.state, "ended");
  assert.equal(back.pgid, undefined);
});

test("F1-7: a group whose leader is not the recorded process is not signalled; stop says check manually", { skip: posix }, async () => {
  const d = dir();
  const file = path.join(d, "crowd-runs.json");
  const r = started(file);
  const sup = superviseRun(r.id, node(script(d, "stubborn.cjs", STUBBORN)), { file, graceMs: GRACE, pollMs: 25 });
  assert.ok(await until(() => findRun(r.id, file)?.state === "running", 5000), "running");
  const real = findRun(r.id, file)!;
  assert.ok(typeof (real as any).pgidStart === "string" && (real as any).pgidStart.length > 0, "the leader's start time is recorded");
  updateRun(r.id, (x) => ({ ...x, pgidStart: "ps:Thu Jan  1 00:00:00 1970" }) as any, file);
  const s = await stopRun(r.id, { file, graceMs: GRACE });
  assert.equal(s.stopped, false);
  assert.match(s.message, /could not confirm/);
  assert.equal(groupAlive(real.pgid!), true, "nothing was signalled");
  updateRun(r.id, (x) => ({ ...x, pgidStart: (real as any).pgidStart }) as any, file);
  assert.equal((await stopRun(r.id, { file, graceMs: GRACE })).stopped, true);
  await sup;
  assert.equal(groupAlive(real.pgid!), false);
});

test("F1-1/F1-17: after a supervisor is lost, its host stays taken until the runner group is confirmed gone", { skip: posix }, async () => {
  const d = dir();
  const file = path.join(d, "crowd-runs.json");
  const r = started(file, 60, "127.0.0.1:4999");
  // The runner writes its pid once it runs: the supervisor is killed only after that, since a holder
  // whose supervisor is gone before the runner starts starts none (and the group ends at once).
  const runnerPid = path.join(d, "runner.pid");
  const runner = { cmd: process.execPath, args: [script(d, "stubborn.cjs", STUBBORN_PID), runnerPid] };
  const module = pathToFileURL(path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "src", "crowd-supervise.js")).href;
  const driver = script(d, "driver.mjs", "const m = await import(process.argv[2]); await m.superviseRun(process.argv[3], JSON.parse(process.argv[4]), { file: process.argv[5], graceMs: Number(process.argv[6]), pollMs: 25 });\n");
  const sup = spawn(process.execPath, [driver, module, r.id, JSON.stringify(runner), file, String(GRACE)], { stdio: "ignore" });
  const exited = new Promise((res) => sup.once("exit", res));
  assert.ok(await until(() => findRun(r.id, file)?.state === "running", 30_000), "running");
  assert.ok(await until(() => fs.existsSync(runnerPid), 30_000), "runner started");
  const pgid = findRun(r.id, file)!.pgid!;
  sup.kill("SIGKILL");
  await exited;
  const next = asked(file, 60, "127.0.0.1:4999");
  const refused = claimHost(next.id, { file, via: "window" });
  assert.ok("refused" in refused, JSON.stringify(refused));
  assert.notEqual(findRun(r.id, file)!.state, "ended", "never marked ended while its group lives");
  assert.equal(groupAlive(pgid), true);
  await reapLost({ file, graceMs: GRACE });
  assert.equal(groupAlive(pgid), false);
  assert.equal(findRun(r.id, file)!.state, "ended");
  assert.equal(findRun(r.id, file)!.stopReason, "supervisor-lost");
  assert.ok("run" in claimHost(next.id, { file, via: "window" }));
});

test("F1-17: the start path end to end, with a fixture runner given to answerRun", { skip: posix }, async () => {
  const d = dir();
  const file = path.join(d, "crowd-runs.json");
  const r = asked(file);
  const runner = node(script(d, "quick.cjs", QUICK));
  let supervised: Promise<unknown> | undefined;
  // The window's proof, as the app's Rust side writes it after its native dialog (crowd-confirm.ts).
  const token = randomBytes(32).toString("hex");
  const confirmDir = path.join(d, "crowd-confirm");
  fs.mkdirSync(confirmDir, { mode: 0o700 });
  const now = Date.now();
  fs.writeFileSync(
    path.join(confirmDir, `${r.id}.json`),
    JSON.stringify({ schema: 1, run: r.id, sha256: createHash("sha256").update(token).digest("hex"), created: now, expires: now + 60_000, origin: r.origin, path: r.path, visitors: r.load.planned.visitors, seconds: r.load.planned.seconds, visitSha: r.visit.sha, hosts: r.hosts }),
  );
  await answerRun(
    r.id,
    { start: true, "from-window": true },
    {
      file,
      confirmDir,
      runnerCheck: () => null,
      // The app's own call: off a terminal, no agent above it (this suite may itself run below one).
      answererFacts: () => ({ tty: false, env: {}, host: NO_FACTS }),
      launch: (run: CrowdRun) => {
        supervised = superviseRun(run.id, runner, { file, graceMs: GRACE, pollMs: 25 });
      },
    },
    token,
  );
  assert.ok(supervised, "the supervisor was launched");
  await supervised;
  const back = findRun(r.id, file)!;
  assert.equal(back.answeredVia, "window");
  assert.equal(back.state, "ended");
  assert.equal(back.stopReason, "planned-end");
});

test("F1-5: the supervisor refuses a run whose visit changed after it was asked", { skip: posix }, async () => {
  const d = dir();
  const file = path.join(d, "crowd-runs.json");
  const r = started(file);
  fs.writeFileSync(path.join(d, "v.spec.ts"), "test('other', async () => {});\n");
  const marker = path.join(d, "spawned");
  await superviseRun(r.id, { cmd: process.execPath, args: [script(d, "mark.cjs", MARK), marker] }, { file, graceMs: GRACE, pollMs: 25 });
  assert.equal(fs.existsSync(marker), false);
  assert.equal(findRun(r.id, file)!.state, "ended");
});

// ---- review findings (slice F2b) -------------------------------------------------

/** Starts a detached child (its own process group, like Playwright's Chromium) that ignores SIGTERM, writes its pid to argv[2], then stays (or exits after argv[3] ms). */
const DETACHING =
  "const { spawn } = require('child_process'); const fs = require('fs');" +
  "const c = spawn(process.execPath, ['-e', \"process.on('SIGTERM', () => {}); setInterval(() => {}, 1000);\"], { detached: true, stdio: 'ignore' });" +
  "c.unref(); fs.writeFileSync(process.argv[2], String(c.pid));" +
  "if (process.argv[3]) setTimeout(() => process.exit(0), Number(process.argv[3])); else setInterval(() => {}, 1000);\n";

function track(pid: number | null): void {
  if (pid !== null) pids.push(pid);
}

test("F2-3: stop ends a descendant that left the runner's group (detached, ignoring SIGTERM), and says stopped only once it is gone", { skip: posix }, async () => {
  const d = dir();
  const file = path.join(d, "crowd-runs.json");
  const r = started(file);
  const pidFile = path.join(d, "child");
  const sup = superviseRun(r.id, { cmd: process.execPath, args: [script(d, "detach.cjs", DETACHING), pidFile] }, { file, graceMs: GRACE, pollMs: 25 });
  assert.ok(await until(() => findRun(r.id, file)?.state === "running" && pidIn(pidFile) !== null, 8000), "running, child started");
  const child = pidIn(pidFile)!;
  track(child);
  // The holder reads the process table at least every 250 ms.
  await sleep(700);
  const pgid = findRun(r.id, file)!.pgid!;
  assert.notEqual(child, pgid);
  const s = await stopRun(r.id, { file, graceMs: GRACE });
  assert.equal(s.stopped, true, s.message);
  assert.equal(pidAliveNow(child), false, "the detached descendant outlived the stop");
  await sup;
  assert.equal(findRun(r.id, file)!.state, "ended");
});

test("F2-3: a runner that exits after starting a detached descendant does not end the run while the descendant lives", { skip: posix }, async () => {
  const d = dir();
  const file = path.join(d, "crowd-runs.json");
  const r = started(file);
  const pidFile = path.join(d, "child");
  await superviseRun(r.id, { cmd: process.execPath, args: [script(d, "detach.cjs", DETACHING), pidFile, "800"] }, { file, graceMs: GRACE, pollMs: 25 });
  const child = pidIn(pidFile);
  track(child);
  assert.ok(child !== null, "the child started");
  assert.equal(pidAliveNow(child), false, "the run ended while a descendant lived");
  assert.equal(findRun(r.id, file)!.state, "ended");
});

test("F2-3: with the supervisor killed first, stop still ends the detached descendant (from the holder's record)", { skip: posix }, async () => {
  const d = dir();
  const file = path.join(d, "crowd-runs.json");
  const r = started(file);
  const pidFile = path.join(d, "child");
  const runner = { cmd: process.execPath, args: [script(d, "detach.cjs", DETACHING), pidFile] };
  const module = pathToFileURL(path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "src", "crowd-supervise.js")).href;
  const driver = script(d, "driver.mjs", "const m = await import(process.argv[2]); await m.superviseRun(process.argv[3], JSON.parse(process.argv[4]), { file: process.argv[5], graceMs: Number(process.argv[6]), pollMs: 25 });\n");
  const sup = spawn(process.execPath, [driver, module, r.id, JSON.stringify(runner), file, String(GRACE)], { stdio: "ignore" });
  const exited = new Promise((res) => sup.once("exit", res));
  assert.ok(await until(() => findRun(r.id, file)?.state === "running" && pidIn(pidFile) !== null, 15_000), "running, child started");
  const child = pidIn(pidFile)!;
  track(child);
  await sleep(700);
  sup.kill("SIGKILL");
  await exited;
  const s = await stopRun(r.id, { file, graceMs: GRACE });
  assert.equal(s.stopped, true, s.message);
  assert.equal(pidAliveNow(child), false, "the detached descendant outlived the stop");
  assert.equal(findRun(r.id, file)!.state, "ended");
});

const PLAYWRIGHT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "node_modules", "playwright");
function chromiumSkip(): string | false {
  if (posix) return posix;
  try {
    const require = createRequire(import.meta.url);
    const pw = require(PLAYWRIGHT);
    const exe = pw.chromium.executablePath();
    return exe && fs.existsSync(exe) ? false : "Playwright's Chromium is not installed (npx playwright install chromium)";
  } catch {
    return "Playwright is not installed in this app";
  }
}

/** Launches headless Chromium the way Playwright does (detached), writes the browser's pid (its child) to argv[3], and stays. Playwright's own signal handlers are off, so a signalled runner cannot take the browser down with it: only the run's tracking can. */
const BROWSER =
  "const { chromium } = require(process.argv[2]); const fs = require('fs');" +
  "const { execFileSync } = require('child_process');" +
  "(async () => { await chromium.launch({ headless: true, handleSIGTERM: false, handleSIGINT: false, handleSIGHUP: false });" +
  " const rows = execFileSync('ps', ['-A', '-o', 'pid=,ppid=']).toString().split('\\n').map((l) => l.trim().split(/\\s+/).map(Number));" +
  " const child = rows.find((r) => r[1] === process.pid && r[0] > 0);" +
  " fs.writeFileSync(process.argv[3], String(child[0])); setInterval(() => {}, 1000); })().catch((e) => { console.error(e); process.exit(2); });\n";

/** Every process whose ancestry leads to `root`, by the process table. */
function descendants(root: number): Map<number, string> {
  const out = spawnSync("ps", ["-A", "-o", "pid=,ppid=,lstart="], { encoding: "utf8", env: { ...process.env, LC_ALL: "C", TZ: "UTC" } }).stdout;
  const rows = out.split("\n").map((l) => /^\s*(\d+)\s+(\d+)\s+(\S.*?)\s*$/.exec(l)).filter((m): m is RegExpExecArray => !!m).map((m) => ({ pid: Number(m[1]), ppid: Number(m[2]), start: m[3]! }));
  const found = new Map<number, string>();
  for (let grew = true; grew; ) {
    grew = false;
    for (const r of rows) if (!found.has(r.pid) && (r.ppid === root || found.has(r.ppid))) { found.set(r.pid, r.start); grew = true; }
  }
  return found;
}
function stillThere(seen: Map<number, string>): number[] {
  const now = spawnSync("ps", ["-A", "-o", "pid=,lstart="], { encoding: "utf8", env: { ...process.env, LC_ALL: "C", TZ: "UTC" } }).stdout;
  const live = new Map(now.split("\n").map((l) => /^\s*(\d+)\s+(\S.*?)\s*$/.exec(l)).filter((m): m is RegExpExecArray => !!m).map((m) => [Number(m[1]), m[2]!] as const));
  return [...seen].filter(([pid, start]) => live.get(pid) === start).map(([pid]) => pid);
}

test("F2-3: after a stop, no headless Chromium process from the run remains (real browser)", { skip: chromiumSkip(), timeout: 120_000 }, async () => {
  const d = dir();
  const file = path.join(d, "crowd-runs.json");
  const r = started(file);
  const pidFile = path.join(d, "browser");
  const sup = superviseRun(r.id, { cmd: process.execPath, args: [script(d, "browser.cjs", BROWSER), PLAYWRIGHT, pidFile] }, { file, graceMs: 2000, pollMs: 50 });
  assert.ok(await until(() => findRun(r.id, file)?.state === "running" && pidIn(pidFile) !== null, 60_000), "the browser started");
  const browser = pidIn(pidFile)!;
  track(browser);
  await sleep(1000);
  const pgid = findRun(r.id, file)!.pgid!;
  const seen = descendants(pgid);
  assert.ok(seen.has(browser), "the browser descends from the run");
  for (const pid of seen.keys()) track(pid);
  const s = await stopRun(r.id, { file, graceMs: 2000 });
  assert.equal(s.stopped, true, s.message);
  await sup;
  assert.deepEqual(stillThere(seen), [], "processes of the run outlived the stop");
  assert.equal(findRun(r.id, file)!.state, "ended");
});

test("F2-6: the start recheck runs outside the store's lock; a crowd off written meanwhile is honoured and kept", { skip: posix }, async () => {
  const d = dir();
  const file = path.join(d, "crowd-runs.json");
  const r = started(file);
  const marker = path.join(d, "spawned");
  const t0 = Date.now();
  await superviseRun(r.id, { cmd: process.execPath, args: [script(d, "mark.cjs", MARK), marker] }, {
    file,
    graceMs: GRACE,
    pollMs: 25,
    // A slow recheck (the visit's hash) during which the person turns the crowd off.
    check: () => {
      setOff(true, file);
      return null;
    },
  });
  assert.ok(Date.now() - t0 < 3000, `took ${Date.now() - t0} ms: the off waited for a lock held across the recheck`);
  assert.equal(fs.existsSync(marker), false, "the runner was spawned although the crowd was turned off");
  assert.ok(readCrowd(file).off, "the off flag was written over");
  const back = findRun(r.id, file)!;
  assert.equal(back.state, "ended");
  assert.equal(back.stopReason, "crowd-off");
});

test("F2-7: a planted evidence folder (holding a symlink) is not used; nothing is spawned or written through it", { skip: posix }, async () => {
  const d = dir();
  const file = path.join(d, "crowd-runs.json");
  const r = started(file);
  const victim = path.join(d, "victim.txt");
  fs.writeFileSync(victim, "keep");
  fs.mkdirSync(evidenceDir(r.id, file), { recursive: true });
  fs.symlinkSync(victim, path.join(evidenceDir(r.id, file), "crowd.config.mjs"));
  const marker = path.join(d, "spawned");
  await superviseRun(r.id, { cmd: process.execPath, args: [script(d, "mark.cjs", MARK), marker], files: { "crowd.config.mjs": "export default {};" } }, { file, graceMs: GRACE, pollMs: 25 });
  assert.equal(fs.readFileSync(victim, "utf8"), "keep");
  assert.equal(fs.existsSync(marker), false);
  const back = findRun(r.id, file)!;
  assert.equal(back.state, "ended");
  assert.equal(back.stopReason, "runner-failed");
  assert.match(back.note ?? "", /not empty/);
});

/** Writes `line` (a JSONL record) to the run's records file, then exits with argv[2]. */
const WRITES_THEN_EXITS = "const fs = require('fs'); fs.appendFileSync(require('path').join(process.env.AGENT_NEXUS_CROWD_EVIDENCE, 'visits.jsonl'), process.argv[3].replace('NOW', Date.now()) + '\\n'); process.exit(Number(process.argv[2]));\n";

test("F2-11: a refusal in the final batch is evaluated; a non-zero exit is runner-failed even with an end record", { skip: posix }, async () => {
  const d = dir();
  const file = path.join(d, "crowd-runs.json");
  const f = script(d, "writes.cjs", WRITES_THEN_EXITS);
  // A poll longer than the run: the records are first read after the end.
  const refused = started(file);
  await superviseRun(refused.id, { cmd: process.execPath, args: [f, "0", '{"t":"refused","why":"two tests","at":NOW}'] }, { file, graceMs: GRACE, pollMs: 3000 });
  assert.equal(findRun(refused.id, file)!.stopReason, "runner-failed");
  const ended = started(file);
  await superviseRun(ended.id, { cmd: process.execPath, args: [f, "1", '{"t":"end","status":"failed","at":NOW}'] }, { file, graceMs: GRACE, pollMs: 25 });
  assert.equal(findRun(ended.id, file)!.stopReason, "runner-failed");
  assert.match(findRun(ended.id, file)!.note ?? "", /exited with 1/);
  const fine = started(file);
  await superviseRun(fine.id, { cmd: process.execPath, args: [f, "0", '{"t":"end","status":"passed","at":NOW}'] }, { file, graceMs: GRACE, pollMs: 25 });
  assert.equal(findRun(fine.id, file)!.stopReason, "planned-end");
});

/** Removes the run's records file (as a reporter whose appends fail would leave it unwritten), then stays. */
const LOSES_RECORDS = "require('fs').rmSync(require('path').join(process.env.AGENT_NEXUS_CROWD_EVIDENCE, 'visits.jsonl')); setInterval(() => {}, 1000);\n";

test("F2-12: a runner whose records go missing or never arrive is stopped runner-failed with a note", { skip: posix }, async () => {
  const d = dir();
  const file = path.join(d, "crowd-runs.json");
  const missing = started(file);
  const t0 = Date.now();
  await superviseRun(missing.id, node(script(d, "loses.cjs", LOSES_RECORDS)), { file, graceMs: GRACE, pollMs: 25 });
  assert.ok(Date.now() - t0 < 10_000, `took ${Date.now() - t0} ms`);
  assert.equal(findRun(missing.id, file)!.stopReason, "runner-failed");
  assert.match(findRun(missing.id, file)!.note ?? "", /records file disappeared/);
  const silent = started(file);
  await superviseRun(silent.id, node(script(d, "stubborn.cjs", STUBBORN)), { file, graceMs: GRACE, pollMs: 25, recordsTimeoutMs: 600 });
  assert.equal(findRun(silent.id, file)!.stopReason, "runner-failed");
  assert.match(findRun(silent.id, file)!.note ?? "", /no record/);
});

test("F2-13: a group whose leader runs as another process is never signalled as leaderless", () => {
  assert.equal(maySignal("ours", false, true), true);
  assert.equal(maySignal("unconfirmed", false, false), false);
  assert.equal(maySignal("unconfirmed", true, false), true, "leader gone: the supervisor that watched the group may end it");
  assert.equal(maySignal("unconfirmed", true, true), false, "leader present with another start time: not this run's");
});

test("F2-13: the supervisor records its own identity beside its pid", { skip: posix }, async () => {
  const d = dir();
  const file = path.join(d, "crowd-runs.json");
  const r = started(file);
  await superviseRun(r.id, node(script(d, "quick.cjs", QUICK)), { file, graceMs: GRACE, pollMs: 25 });
  assert.equal(findRun(r.id, file)!.pidStart, processStart(process.pid));
});

test("F2: a proxy that cannot start means nothing is spawned; the run ends with the reason", { skip: posix }, async () => {
  const d = dir();
  const file = path.join(d, "crowd-runs.json");
  const r = started(file);
  const marker = path.join(d, "spawned");
  await superviseRun(r.id, { cmd: process.execPath, args: [script(d, "mark.cjs", MARK), marker] }, { file, graceMs: GRACE, pollMs: 25, startProxy: async () => { throw new Error("no port"); } });
  assert.equal(fs.existsSync(marker), false);
  const back = findRun(r.id, file)!;
  assert.equal(back.state, "ended");
  assert.match(back.note ?? "", /proxy could not start/);
});

test("F2: the runner factory gets the proxy's port and the evidence folder; routes hit are recorded without a query", { skip: posix }, async () => {
  const d = dir();
  const file = path.join(d, "crowd-runs.json");
  const r = started(file);
  let given: { proxyPort: number; evidence: string } | undefined;
  let closed = false;
  await superviseRun(
    r.id,
    (_run, o) => {
      given = o;
      return node(script(d, "quick.cjs", QUICK));
    },
    {
      file,
      graceMs: GRACE,
      pollMs: 25,
      startProxy: async () => ({
        port: 45678,
        stats: () => ({ requests: 3, blocked: 0, refusedWrites: 0, throttled: 0, tooMany: 0, statuses: { "200": 3 }, paths: { "/shop": 2, "/a?x=1": 1 } }),
        close: async () => {
          closed = true;
        },
      }),
    },
  );
  assert.equal(given?.proxyPort, 45678);
  assert.equal(given?.evidence, findRun(r.id, file)!.evidence);
  assert.ok(closed, "the proxy was closed");
  const back = findRun(r.id, file)!;
  assert.deepEqual(back.routesHit, { "/shop": 2, "/a": 1 });
  assert.equal(back.load.asRun?.estimatedRequests, 3);
});

test("F2-14: answer --start reports what the supervisor recorded: running, or the reason it did not start", { skip: posix }, async () => {
  const d = dir();
  const file = path.join(d, "crowd-runs.json");
  const r = started(file);
  setTimeout(() => updateRun(r.id, (x) => ({ ...x, state: "running", startedAt: new Date().toISOString(), pgid: 999_999, pgidStart: "ps:x" }), file), 300);
  const ok = await awaitStart(r.id, { file, waitMs: 5000, pollMs: 20 });
  assert.ok("started" in ok, JSON.stringify(ok));
  const no = started(file);
  setTimeout(() => updateRun(no.id, (x) => ({ ...x, state: "ended", stopReason: "runner-failed", note: "not started: the gate proxy could not start (no port)", endedAt: new Date().toISOString() }), file), 200);
  const refused = await awaitStart(no.id, { file, waitMs: 5000, pollMs: 20 });
  assert.ok("refused" in refused && /proxy could not start/.test(refused.refused), JSON.stringify(refused));
  const slow = started(file);
  const pending = await awaitStart(slow.id, { file, waitMs: 300, pollMs: 20 });
  assert.ok("pending" in pending, JSON.stringify(pending));
});

// ---- review round 3 (slice F3b) ----------------------------------------------------

const MODULE = () => pathToFileURL(path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "src", "crowd-supervise.js")).href;

/**
 * A supervisor in its own process whose `afterSpawn` seam kills it with SIGKILL.
 *
 * The holder checks once, after writing `holder.json`, whether its supervisor is still its parent.
 * A SIGKILL is not that check's "gone" until the killed process is torn down, and a loaded machine can
 * run the holder at any point meanwhile, so both crash points are ordered against the check, not timed:
 * - `held`: the holder is stopped (SIGSTOP) before its first act, then the supervisor kills itself.
 *   `out` gets `{ pid, early }`: the holder's pid, and whether it was stopped before writing `holder.json`.
 *   The caller lets it go on (SIGCONT) once this promise resolved, i.e. once the supervisor was reaped.
 * - `unpublished`: the holder has written `holder.json` and passed its check, the supervisor is alive
 *   and has not published the group. The supervisor gives a runner time to appear at `out` (up to 3 s),
 *   stops the holder (SIGSTOP) so a stop can still find it, and kills itself: a supervisor gone between
 *   the spawn and the publication of the group.
 * - `eof`: as `unpublished`, but the holder is left running: it must end by itself on the closed pipe.
 * - `hung`: as `eof`, but the supervisor stops itself (SIGSTOP) instead of dying, so the pipe stays
 *   open; it writes its pid to `out` first. The caller kills it.
 */
function crashingSupervisor(d: string, file: string, id: string, runner: RunnerCommand, when: "held" | "unpublished" | "eof" | "hung", out: string) {
  const driver = script(
    d,
    `crash-${when}.mjs`,
    "import * as fs from 'node:fs'; import * as path from 'node:path'; import { spawnSync } from 'node:child_process';\n" +
      "const [mod, id, runner, file, grace, when, out] = process.argv.slice(2);\n" +
      "const m = await import(mod);\n" +
      "const stopped = (pid) => {\n" +
      "  if (process.platform === 'linux') { try { const s = fs.readFileSync('/proc/' + pid + '/stat', 'utf8'); return s.slice(s.lastIndexOf(')') + 2).startsWith('T'); } catch { return false; } }\n" +
      "  return String(spawnSync('ps', ['-o', 'stat=', '-p', String(pid)]).stdout ?? '').trim().startsWith('T');\n" +
      "};\n" +
      "await m.superviseRun(id, JSON.parse(runner), { file, graceMs: Number(grace), pollMs: 25, afterSpawn: ({ pid, evidence }) => {\n" +
      "  if (when === 'held') {\n" +
      "    process.kill(pid, 'SIGSTOP');\n" +
      "    for (const end = Date.now() + 10000; !stopped(pid) && Date.now() < end; ) {}\n" +
      "    fs.writeFileSync(out, JSON.stringify({ pid, early: stopped(pid) && !fs.existsSync(path.join(evidence, 'holder.json')) }));\n" +
      "  } else {\n" +
      "    for (const end = Date.now() + 30000; !fs.existsSync(path.join(evidence, 'holder.json')) && Date.now() < end; ) {}\n" +
      "    if (when === 'hung') { fs.writeFileSync(out, String(process.pid)); process.kill(process.pid, 'SIGSTOP'); return; }\n" +
      "    for (const end = Date.now() + 3000; !fs.existsSync(out) && Date.now() < end; ) {}\n" +
      "    if (when === 'unpublished') {\n" +
      "      process.kill(pid, 'SIGSTOP');\n" +
      "      for (const end = Date.now() + 10000; !stopped(pid) && Date.now() < end; ) {}\n" +
      "    }\n" +
      "  }\n" +
      "  process.kill(process.pid, 'SIGKILL');\n" +
      "} });\n",
  );
  const sup = spawn(process.execPath, [driver, MODULE(), id, JSON.stringify(runner), file, String(GRACE), when, out], { stdio: "ignore" });
  return new Promise<void>((res) => sup.once("exit", () => res()));
}

test("F3-4: a supervisor killed between the spawn and the publication: no runner starts; stop finds the holder and ends it; the host stays taken until then", { skip: posix, timeout: 60_000 }, async () => {
  const d = dir();
  const file = path.join(d, "crowd-runs.json");
  const r = started(file, 60, "127.0.0.1:4801");
  const pidFile = path.join(d, "pid");
  await crashingSupervisor(d, file, r.id, { cmd: process.execPath, args: [script(d, "stubborn.cjs", STUBBORN_PID), pidFile] }, "unpublished", pidFile);
  const crashed = findRun(r.id, file)!;
  assert.equal(crashed.pgid, undefined, "the group was never published");
  assert.ok(crashed.evidence, "the evidence folder was published before the spawn");
  const holder = JSON.parse(fs.readFileSync(path.join(crashed.evidence, "holder.json"), "utf8")).pid as number;
  pids.push(holder);
  const runner = pidIn(pidFile);
  if (runner !== null) pids.push(runner);
  // The supervisor never said `go`: a runner started now would run with no one checking its stop conditions.
  assert.equal(runner, null, "a runner started before its group was published");
  // A second trace: only a holder that started its runner writes the tracked processes.
  assert.equal(fs.existsSync(path.join(crashed.evidence, "procs.json")), false, "the holder began tracking a run before its group was published");
  assert.equal(pidAliveNow(holder), true, "the holder, stopped by the test, outlives its supervisor");
  // Another run on the same host is refused while the holder lives.
  const other = asked(file, 60, "127.0.0.1:4801");
  assert.ok("refused" in claimHost(other.id, { file, via: "window" }), "the host stays taken while the holder lives");
  const s = await stopRun(r.id, { file, graceMs: GRACE });
  assert.equal(s.stopped, true, s.message);
  assert.equal(pidAliveNow(holder), false, "the holder outlived the stop");
  assert.equal(findRun(r.id, file)!.state, "ended");
  assert.ok("run" in claimHost(other.id, { file, via: "window" }), "the host is free once the holder is gone");
  await stopRun(other.id, { file, graceMs: GRACE });
});

test("F3-4: a holder past its check whose supervisor dies before the publication ends by itself on the closed pipe, with no runner", { skip: posix, timeout: 60_000 }, async () => {
  const d = dir();
  const file = path.join(d, "crowd-runs.json");
  const r = started(file);
  const pidFile = path.join(d, "pid");
  await crashingSupervisor(d, file, r.id, { cmd: process.execPath, args: [script(d, "stubborn.cjs", STUBBORN_PID), pidFile] }, "eof", pidFile);
  const crashed = findRun(r.id, file)!;
  const holder = JSON.parse(fs.readFileSync(path.join(crashed.evidence!, "holder.json"), "utf8")).pid as number;
  pids.push(holder);
  assert.ok(await until(() => !pidAliveNow(holder), 10_000), "the holder ended by itself");
  const runner = pidIn(pidFile);
  if (runner !== null) pids.push(runner);
  assert.equal(runner, null, "a runner started although its supervisor was gone");
  assert.equal(fs.existsSync(path.join(crashed.evidence!, "procs.json")), false, "the holder began tracking a run");
  const s = await stopRun(r.id, { file, graceMs: GRACE });
  assert.equal(s.stopped, true, s.message);
  assert.equal(findRun(r.id, file)!.state, "ended");
});

test("F3-4: a supervisor that hangs before the publication: the holder gives up after the planned run time, with no runner", { skip: posix, timeout: 60_000 }, async () => {
  const d = dir();
  const file = path.join(d, "crowd-runs.json");
  const r = started(file, 2);
  const pidFile = path.join(d, "pid");
  const supFile = path.join(d, "supervisor");
  const done = crashingSupervisor(d, file, r.id, { cmd: process.execPath, args: [script(d, "stubborn.cjs", STUBBORN_PID), pidFile] }, "hung", supFile);
  assert.ok(await until(() => pidIn(supFile) !== null, 30_000), "the supervisor stopped itself");
  const sup = pidIn(supFile)!;
  pids.push(sup);
  try {
    const evidence = findRun(r.id, file)!.evidence!;
    const holder = JSON.parse(fs.readFileSync(path.join(evidence, "holder.json"), "utf8")).pid as number;
    pids.push(holder);
    // The pipe stays open (its supervisor is only stopped): the holder ends on its own deadline. Its
    // stopped parent cannot reap it, so an ended holder shows as a zombie (Z), not as gone.
    const ended = () => !pidAliveNow(holder) || /^Z/.test(String(spawnSync("ps", ["-o", "stat=", "-p", String(holder)]).stdout ?? "").trim());
    assert.ok(await until(ended, 10_000), "the holder waited past the planned run time");
    assert.equal(pidIn(pidFile), null, "a runner started without a go");
  } finally {
    process.kill(sup, "SIGKILL");
    await done;
  }
  const s = await stopRun(r.id, { file, graceMs: GRACE });
  assert.equal(s.stopped, true, s.message);
  assert.equal(findRun(r.id, file)!.state, "ended");
});

test("F3-4: a supervisor killed right after the spawn: the holder starts no runner, and stop ends the run", { skip: posix, timeout: 60_000 }, async () => {
  const d = dir();
  const file = path.join(d, "crowd-runs.json");
  const r = started(file);
  const marker = path.join(d, "spawned");
  const heldFile = path.join(d, "held.json");
  await crashingSupervisor(d, file, r.id, { cmd: process.execPath, args: [script(d, "mark.cjs", MARK), marker] }, "held", heldFile);
  const held = JSON.parse(fs.readFileSync(heldFile, "utf8")) as { pid: number; early: boolean };
  pids.push(held.pid);
  assert.equal(held.early, true, "the holder was stopped before its first act");
  // The supervisor is reaped: the holder's check now runs with its supervisor gone.
  process.kill(held.pid, "SIGCONT");
  assert.ok(await until(() => !pidAliveNow(held.pid), 10_000), "the holder ended by itself");
  assert.equal(fs.existsSync(marker), false, "a runner started although its supervisor was gone");
  const s = await stopRun(r.id, { file, graceMs: GRACE });
  assert.equal(s.stopped, true, s.message);
  assert.equal(findRun(r.id, file)!.state, "ended");
});

test("F3-10: a FIFO swapped in for the records file does not block the supervisor; the run stops runner-failed", { skip: posix, timeout: 60_000 }, async () => {
  const d = dir();
  const file = path.join(d, "crowd-runs.json");
  const r = started(file);
  const driver = script(d, "driver.mjs", "const m = await import(process.argv[2]); await m.superviseRun(process.argv[3], JSON.parse(process.argv[4]), { file: process.argv[5], graceMs: Number(process.argv[6]), pollMs: 25 });\n");
  const sup = spawn(process.execPath, [driver, MODULE(), r.id, JSON.stringify(node(script(d, "stubborn.cjs", STUBBORN))), file, String(GRACE)], { stdio: "ignore" });
  let exited = false;
  sup.once("exit", () => (exited = true));
  try {
    assert.ok(await until(() => findRun(r.id, file)?.state === "running", 30_000), "running");
    const ev = findRun(r.id, file)!.evidence!;
    const fifo = path.join(d, "fifo");
    assert.equal(spawnSync("mkfifo", [fifo]).status, 0);
    fs.renameSync(fifo, path.join(ev, "visits.jsonl"));
    assert.ok(await until(() => exited, 15_000), "the supervisor hung on the FIFO");
    const back = findRun(r.id, file)!;
    assert.equal(back.state, "ended");
    assert.equal(back.stopReason, "runner-failed");
    // Two detectors can see the swap first: the supervisor ("…replaced by something that is not a file") or the record reader ("…not a regular file").
    assert.match(back.note ?? "", /not a (regular )?file/);
  } finally {
    if (!exited) sup.kill("SIGKILL");
    const pg = findRun(r.id, file)?.pgid;
    if (pg) try { process.kill(-pg, "SIGKILL"); } catch { /* gone */ }
  }
});

test("F3-11: a stop whose locked update fails reports failure and says check manually, never stopped", { skip: posix }, async () => {
  const d = dir();
  const file = path.join(d, "crowd-runs.json");
  const r = started(file);
  const sup = superviseRun(r.id, node(script(d, "stubborn.cjs", STUBBORN)), { file, graceMs: GRACE, pollMs: 25 });
  assert.ok(await until(() => findRun(r.id, file)?.state === "running", 10_000), "running");
  setGuardForTests((store, text) => (store === "crowd-runs" && text.includes('"stopping"') ? (() => { throw new Error("guard down"); })() : guardWrite(store, text)));
  let s;
  try {
    s = await stopRun(r.id, { file, graceMs: GRACE });
  } finally {
    setGuardForTests(guardWrite);
  }
  assert.equal(s.stopped, false, s.message);
  assert.match(s.message, /check manually/);
  await stopRun(r.id, { file, graceMs: GRACE });
  await sup;
  assert.equal(findRun(r.id, file)!.state, "ended");
});

test("F3-13: answer --start says started only when the run has a start time and a group", { skip: posix }, async () => {
  const d = dir();
  const file = path.join(d, "crowd-runs.json");
  const a = started(file);
  updateRun(a.id, (x) => ({ ...x, state: "stopping", stopReason: "stopped" }), file);
  assert.ok("pending" in (await awaitStart(a.id, { file, waitMs: 200, pollMs: 20 })), "a stop before the start is not a start");
  const b = started(file);
  updateRun(b.id, (x) => ({ ...x, state: "running", startedAt: new Date().toISOString() }), file);
  assert.ok("pending" in (await awaitStart(b.id, { file, waitMs: 200, pollMs: 20 })), "no group, no start");
  for (const x of [a, b]) updateRun(x.id, (y) => ({ ...y, state: "ended", endedAt: new Date().toISOString() }), file);
});
