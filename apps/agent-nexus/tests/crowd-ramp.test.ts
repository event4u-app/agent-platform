// road-to-a-capacity-measured-from-another-machine 3.1: crowd ramps (CA1, CA6, CA7).
// Against the local fixture target (loopback); nothing here starts a run or opens a socket:
// a child's end is written into the temporary crowd store as its supervisor would.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import {
  advanceRampOfRun,
  advanceRamps,
  askRamp,
  childOutcome,
  declineRamp,
  nextOf,
  parseSteps,
  readRamps,
  setRampsOn,
  stepResult,
  workloadHash,
  type RampFiles,
} from "../src/crowd-ramp.js";
import { readCrowd, setOff, updateRun, type CrowdRun } from "../src/crowd-runs.js";

const VISIT = `import { test } from "@playwright/test";\ntest("shop", async ({ page }) => { await page.goto("/shop"); });\n`;

function world(): { files: Required<RampFiles>; project: string } {
  const h = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "crowd-ramp-")));
  const project = path.join(h, "proj");
  fs.mkdirSync(path.join(project, "visits"), { recursive: true });
  fs.writeFileSync(path.join(project, "visits", "shop.spec.ts"), VISIT);
  return { files: { rampFile: path.join(h, "crowd-ramps.json"), crowdFile: path.join(h, "crowd-runs.json") }, project };
}

const io = { commit: () => null };
const ask = (w: ReturnType<typeof world>, over: Partial<Parameters<typeof askRamp>[0]> = {}) =>
  askRamp({ url: "http://127.0.0.1:4173/shop", seconds: "30", visit: "visits/shop.spec.ts", steps: "1,5", allowHosts: [], project: w.project, cwd: w.project, ...over }, [1, 5, 10, 15, 20], w.files, io);

/** Ends a child as its supervisor would. */
function end(w: ReturnType<typeof world>, id: string, stopReason: CrowdRun["stopReason"], extra: Partial<CrowdRun> = {}): void {
  updateRun(id, (r) => ({ ...r, state: "ended", stopReason, endedAt: new Date().toISOString(), ...extra }), w.files.crowdFile);
  advanceRampOfRun(id, w.files, io);
}

const ramp = (w: ReturnType<typeof world>) => readRamps(w.files.rampFile).ramps[0]!;
const lastChild = (w: ReturnType<typeof world>) => ramp(w).children[ramp(w).children.length - 1]!;
const asked = (w: ReturnType<typeof world>) => readCrowd(w.files.crowdFile).runs.filter((r) => r.state === "asked");

test("parseSteps: rising whole numbers within the ceiling; above it is refused with the number", () => {
  assert.deepEqual(parseSteps("1, 5,10"), { steps: [1, 5, 10] });
  const above = parseSteps("1,10,25");
  assert.ok("refused" in above && /25/.test(above.refused) && /20/.test(above.refused), JSON.stringify(above));
  assert.ok("refused" in parseSteps("5,5"));
  assert.ok("refused" in parseSteps("10,5"));
  assert.ok("refused" in parseSteps("0,5"));
  assert.ok("refused" in parseSteps("1,2,3,4,5,6,7,8,9,10,11"));
  assert.ok("refused" in parseSteps("a"));
});

test("workloadHash: a child's hash holds its size, a ramp's its steps; anything else changes it", () => {
  const base = { visitSha: "b".repeat(64), seconds: 30 };
  assert.equal(workloadHash({ ...base, size: 5 }), workloadHash({ ...base, size: 5 }));
  assert.notEqual(workloadHash({ ...base, size: 5 }), workloadHash({ ...base, size: 10 }));
  assert.notEqual(workloadHash({ ...base, steps: [1, 5] }), workloadHash({ ...base, steps: [1, 5, 10] }));
  assert.notEqual(workloadHash({ ...base, steps: [1, 5] }), workloadHash({ ...base, seconds: 60, steps: [1, 5] }));
  assert.notEqual(workloadHash({ ...base, steps: [1, 5] }), workloadHash({ visitSha: "a".repeat(64), seconds: 30, steps: [1, 5] }));
  assert.notEqual(workloadHash({ ...base, size: 5 }), workloadHash({ ...base, steps: [5] }));
});

test("childOutcome: a stop condition fails, the planned end holds, everything else and any hold is void", () => {
  const ended = (stopReason: CrowdRun["stopReason"], generator?: CrowdRun["generator"]) => ({ state: "ended" as const, stopReason, ...(generator ? { generator } : {}) });
  assert.deepEqual(childOutcome(ended("planned-end")), { outcome: "held" });
  for (const r of ["error-share", "slow", "too-many"] as const) assert.deepEqual(childOutcome(ended(r)), { outcome: "failed", reason: r });
  for (const r of ["stopped", "crowd-off", "supervisor-lost", "runner-failed", "ceiling"] as const) assert.deepEqual(childOutcome(ended(r)), { outcome: "void", reason: r });
  const hold = { os: "darwin", cores: 8, memoryMiB: 1, addresses: [], target: [], samples: [{ sampledAt: 1, verdict: "hold" as const, reason: "memory-low", source: "live" as const, cpu: "known" as const }] };
  assert.deepEqual(childOutcome(ended("planned-end", hold)), { outcome: "void", reason: "generator-hold" });
  assert.deepEqual(childOutcome(ended("slow", hold)), { outcome: "void", reason: "generator-hold" });
  assert.deepEqual(childOutcome({ state: "declined" }), { outcome: "void", reason: "declined" });
  assert.deepEqual(childOutcome(null), { outcome: "void", reason: "missing" });
  for (const state of ["asked", "starting", "running", "stopping"] as const) assert.equal(childOutcome({ state }), null);
});

test("stepResult / nextOf: CA7 — failed in both, unsettled in one, void at once; held moves on", () => {
  assert.equal(stepResult([{ outcome: "held" }]), null);
  assert.deepEqual(stepResult([{ outcome: "held" }, { outcome: "held" }]), { kind: "held" });
  assert.deepEqual(stepResult([{ outcome: "failed", reason: "slow" }, { outcome: "failed", reason: "too-many" }]), { kind: "failed", reason: "slow" });
  assert.deepEqual(stepResult([{ outcome: "held" }, { outcome: "failed", reason: "error-share" }]), { kind: "unsettled", reason: "error-share" });
  assert.deepEqual(stepResult([{ outcome: "void", reason: "stopped" }]), { kind: "void", reason: "stopped" });
  assert.deepEqual(stepResult([{ outcome: "failed", reason: "slow" }, { outcome: "void", reason: "crowd-off" }]), { kind: "void", reason: "crowd-off" });
  const c = (step: number, rep: number, outcome?: "held" | "failed" | "void") => ({ step, rep, run: "cr-20261212-000001", hash: "d".repeat(64), ...(outcome ? { outcome } : {}) });
  assert.deepEqual(nextOf({ steps: [1, 5], children: [] }), { step: 1, rep: 1 });
  assert.deepEqual(nextOf({ steps: [1, 5], children: [c(1, 1, "held")] }), { step: 1, rep: 2 });
  assert.deepEqual(nextOf({ steps: [1, 5], children: [c(1, 1, "held"), c(1, 2, "held")] }), { step: 5, rep: 1 });
  assert.deepEqual(nextOf({ steps: [1, 5], children: [c(1, 1, "held"), c(1, 2, "held"), c(5, 1, "held"), c(5, 2, "held")] }), { result: { kind: "held", step: 5 } });
});

test("crowd ramp ask is refused while ramps are off (the default), and nothing is asked", () => {
  const w = world();
  const r = ask(w);
  assert.ok("refused" in r && /ramps are off/.test(r.refused), JSON.stringify(r));
  assert.equal(readCrowd(w.files.crowdFile).runs.length, 0);
  assert.equal(fs.existsSync(w.files.rampFile), false);
});

test("crowd ramp ask above the ceiling is refused with the number, before anything is written", () => {
  const w = world();
  setRampsOn(true, w.files);
  const r = ask(w, { steps: "5,20,30" });
  assert.ok("refused" in r && /30/.test(r.refused) && /ceiling of 20/.test(r.refused), JSON.stringify(r));
  const long = ask(w, { seconds: "400" });
  assert.ok("refused" in long && /400|300/.test(long.refused), JSON.stringify(long));
  assert.equal(readCrowd(w.files.crowdFile).runs.length, 0);
  assert.equal(readRamps(w.files.rampFile).ramps.length, 0);
});

test("crowd ramp ask records the ramp and asks only its first child; nothing starts", () => {
  const w = world();
  setRampsOn(true, w.files);
  const r = ask(w);
  assert.ok("ramp" in r, JSON.stringify(r));
  assert.deepEqual(r.ramp.steps, [1, 5]);
  assert.equal(r.ramp.state, "open");
  assert.equal(r.ramp.children.length, 1);
  const runs = readCrowd(w.files.crowdFile).runs;
  assert.equal(runs.length, 1);
  assert.equal(runs[0]!.state, "asked");
  assert.equal(runs[0]!.load.planned.visitors, 1);
  assert.equal(runs[0]!.pid, undefined);
  assert.equal(r.ramp.children[0]!.run, runs[0]!.id);
  assert.equal(r.ramp.children[0]!.hash, workloadHash({ visitSha: r.ramp.visit.sha, seconds: 30, size: 1 }));
  assert.equal(r.ramp.hash, workloadHash({ visitSha: r.ramp.visit.sha, seconds: 30, steps: [1, 5] }));
});

test("the default steps come from the setting when --steps is not given", () => {
  const w = world();
  setRampsOn(true, w.files);
  const r = askRamp({ url: "http://127.0.0.1:4173/shop", seconds: "30", visit: "visits/shop.spec.ts", steps: undefined, allowHosts: [], project: w.project, cwd: w.project }, [2, 4], w.files, io);
  assert.ok("ramp" in r);
  assert.deepEqual(r.ramp.steps, [2, 4]);
});

test("each step runs twice; two held steps end the ramp held at the largest", () => {
  const w = world();
  setRampsOn(true, w.files);
  ask(w);
  end(w, lastChild(w).run, "planned-end");
  assert.deepEqual([lastChild(w).step, lastChild(w).rep], [1, 2], "the second repetition is asked");
  assert.equal(asked(w).length, 1, "one child waits at a time");
  end(w, lastChild(w).run, "planned-end");
  assert.deepEqual([lastChild(w).step, lastChild(w).rep], [5, 1]);
  assert.equal(asked(w)[0]!.load.planned.visitors, 5);
  end(w, lastChild(w).run, "planned-end");
  end(w, lastChild(w).run, "planned-end");
  assert.equal(ramp(w).state, "ended");
  assert.deepEqual(ramp(w).result, { kind: "held", step: 5 });
  assert.equal(asked(w).length, 0);
});

test("one failing repetition gives 'unsettled' and ends the ramp", () => {
  const w = world();
  setRampsOn(true, w.files);
  ask(w);
  end(w, lastChild(w).run, "slow");
  assert.equal(ramp(w).state, "open", "a failure in the first repetition still owes the second");
  end(w, lastChild(w).run, "planned-end");
  assert.equal(ramp(w).state, "ended");
  assert.deepEqual(ramp(w).result, { kind: "unsettled", step: 1, reason: "slow" });
  assert.equal(asked(w).length, 0);
});

test("a stop condition in both repetitions fails the step", () => {
  const w = world();
  setRampsOn(true, w.files);
  ask(w);
  end(w, lastChild(w).run, "too-many");
  end(w, lastChild(w).run, "error-share");
  assert.deepEqual(ramp(w).result, { kind: "failed", step: 1, reason: "too-many" });
});

test("a stop button gives 'void' at once; no second repetition, no step above", () => {
  const w = world();
  setRampsOn(true, w.files);
  ask(w);
  end(w, lastChild(w).run, "planned-end");
  end(w, lastChild(w).run, "stopped");
  assert.deepEqual(ramp(w).result, { kind: "void", step: 1, reason: "stopped" });
  assert.equal(ramp(w).children.length, 2);
  assert.equal(asked(w).length, 0);
});

test("a generator hold voids the step even on a planned end", () => {
  const w = world();
  setRampsOn(true, w.files);
  ask(w);
  const hold = { os: "darwin", cores: 8, memoryMiB: 1, addresses: ["127.0.0.1"], target: ["127.0.0.1"], samples: [{ sampledAt: 1, verdict: "hold" as const, reason: "memory-low", source: "live" as const, cpu: "known" as const }] };
  end(w, lastChild(w).run, "planned-end", { generator: hold });
  assert.deepEqual(ramp(w).result, { kind: "void", step: 1, reason: "generator-hold" });
});

test("the kill switch ends the ramp: the waiting child is declined, nothing more is asked", () => {
  const w = world();
  setRampsOn(true, w.files);
  ask(w);
  const child = lastChild(w).run;
  setOff(true, w.files.crowdFile);
  advanceRamps(w.files, io);
  assert.deepEqual(ramp(w).result, { kind: "void", step: 1, reason: "crowd-off" });
  assert.equal(readCrowd(w.files.crowdFile).runs.find((r) => r.id === child)!.state, "declined");
});

test("the kill switch while a child runs: the ramp ends when the child does", () => {
  const w = world();
  setRampsOn(true, w.files);
  ask(w);
  const child = lastChild(w).run;
  updateRun(child, (r) => ({ ...r, state: "running" }), w.files.crowdFile);
  setOff(true, w.files.crowdFile);
  advanceRamps(w.files, io);
  assert.equal(ramp(w).state, "open", "a running child is the crowd's to stop");
  end(w, child, "crowd-off");
  assert.deepEqual(ramp(w).result, { kind: "void", step: 1, reason: "crowd-off" });
  assert.equal(readCrowd(w.files.crowdFile).runs.length, 1, "nothing new asked while off");
});

test("crowd ramp off refuses a new ramp and ends one whose child waits for an answer", () => {
  const w = world();
  setRampsOn(true, w.files);
  ask(w);
  const child = lastChild(w).run;
  setRampsOn(false, w.files);
  assert.deepEqual(ramp(w).result, { kind: "void", step: 1, reason: "ramps-off" });
  assert.equal(readCrowd(w.files.crowdFile).runs.find((r) => r.id === child)!.state, "declined");
  const r = ask(w);
  assert.ok("refused" in r && /ramps are off/.test(r.refused));
});

test("a declined child voids the ramp", () => {
  const w = world();
  setRampsOn(true, w.files);
  ask(w);
  const child = lastChild(w).run;
  updateRun(child, (r) => ({ ...r, state: "declined" }), w.files.crowdFile);
  advanceRampOfRun(child, w.files, io);
  assert.deepEqual(ramp(w).result, { kind: "void", step: 1, reason: "declined" });
});

test("crowd ramp decline ends an open ramp and declines its waiting child; a running child must be stopped", () => {
  const w = world();
  setRampsOn(true, w.files);
  const a = ask(w);
  assert.ok("ramp" in a);
  const child = lastChild(w).run;
  updateRun(child, (r) => ({ ...r, state: "running" }), w.files.crowdFile);
  const busy = declineRamp(a.ramp.id, w.files, io);
  assert.ok("refused" in busy && /crowd stop/.test(busy.refused), JSON.stringify(busy));
  updateRun(child, (r) => ({ ...r, state: "asked" }), w.files.crowdFile);
  const d = declineRamp(a.ramp.id, w.files, io);
  assert.ok("ramp" in d);
  assert.deepEqual(d.ramp.result, { kind: "void", step: 1, reason: "ramp-declined" });
  assert.equal(readCrowd(w.files.crowdFile).runs[0]!.state, "declined");
  assert.ok("refused" in declineRamp(a.ramp.id, w.files, io), "an ended ramp is not declined twice");
});

test("a visit that changed between steps ends the ramp instead of asking a different workload", () => {
  const w = world();
  setRampsOn(true, w.files);
  ask(w);
  fs.writeFileSync(path.join(w.project, "visits", "shop.spec.ts"), VISIT.replace("/shop", "/cart"));
  end(w, lastChild(w).run, "planned-end");
  assert.equal(ramp(w).state, "ended");
  assert.equal(ramp(w).result!.kind, "void");
  assert.equal(ramp(w).result!.reason, "ask-refused");
  assert.equal(asked(w).length, 0);
});

test("a damaged ramp store reads as ramps off and is never written over", () => {
  const w = world();
  fs.writeFileSync(w.files.rampFile, "{ not json");
  assert.equal(readRamps(w.files.rampFile).on, undefined);
  assert.throws(() => setRampsOn(true, w.files), /could not be read as a ramp store/);
  assert.equal(fs.readFileSync(w.files.rampFile, "utf8"), "{ not json");
});

// ---- review findings ---------------------------------------------------------------------

test("review 2: a ramp save that fails after its child was asked declines that child (no orphan to start)", () => {
  const w = world();
  setRampsOn(true, w.files);
  assert.throws(
    () =>
      askRamp({ url: "http://127.0.0.1:4173/shop", seconds: "30", visit: "visits/shop.spec.ts", steps: "1,5", allowHosts: [], project: w.project, cwd: w.project }, [1], w.files, {
        ...io,
        beforeCommit: () => {
          throw new Error("disk full");
        },
      }),
    /disk full/,
  );
  const runs = readCrowd(w.files.crowdFile).runs;
  assert.equal(runs.length, 1);
  assert.equal(runs[0]!.state, "declined");
  assert.equal(readRamps(w.files.rampFile).ramps.length, 0);
});

test("review 3: a writer whose file changed under it (a lock taken over) writes nothing over the other writer", () => {
  const w = world();
  setRampsOn(true, w.files);
  ask(w);
  const child = lastChild(w).run;
  updateRun(child, (r) => ({ ...r, state: "ended", stopReason: "planned-end" }), w.files.crowdFile);
  const other = fs.readFileSync(w.files.rampFile, "utf8").replace(/"on": \{[^}]*\},\n\s*/, "");
  assert.throws(() => advanceRamps(w.files, { ...io, beforeCommit: () => fs.writeFileSync(w.files.rampFile, other) }), /changed while/);
  assert.equal(fs.readFileSync(w.files.rampFile, "utf8"), other, "the other writer's ramps-off stays");
  assert.equal(readRamps(w.files.rampFile).on, undefined);
});

test("review 5: ramps off ends a ramp whose child runs; turning ramps on again does not revive it", () => {
  const w = world();
  setRampsOn(true, w.files);
  ask(w);
  const child = lastChild(w).run;
  updateRun(child, (r) => ({ ...r, state: "running" }), w.files.crowdFile);
  setRampsOn(false, w.files);
  assert.deepEqual(ramp(w).result, { kind: "void", step: 1, reason: "ramps-off" });
  setRampsOn(true, w.files);
  end(w, child, "planned-end");
  assert.equal(ramp(w).state, "ended");
  assert.equal(readCrowd(w.files.crowdFile).runs.length, 1, "no second repetition asked");
});

test("review 7: a store with a repeated repetition, an unknown step or falling steps does not read (ramps off)", () => {
  const w = world();
  setRampsOn(true, w.files);
  ask(w);
  const good = JSON.parse(fs.readFileSync(w.files.rampFile, "utf8"));
  const c = good.ramps[0].children[0];
  for (const bad of [
    { ...good.ramps[0], children: [{ ...c, outcome: "held" }, { ...c, outcome: "held" }] },
    { ...good.ramps[0], children: [{ ...c, step: 7 }] },
    { ...good.ramps[0], children: [{ ...c, rep: 3 }] },
    { ...good.ramps[0], steps: [5, 1] },
    { ...good.ramps[0], steps: [1, 50] },
  ]) {
    fs.writeFileSync(w.files.rampFile, JSON.stringify({ ...good, ramps: [bad] }));
    assert.equal(readRamps(w.files.rampFile).on, undefined, JSON.stringify(bad).slice(0, 80));
    assert.equal(readRamps(w.files.rampFile).ramps.length, 0);
    assert.throws(() => setRampsOn(true, w.files), /could not be read as a ramp store/);
  }
});
