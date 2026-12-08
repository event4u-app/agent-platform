// road-to-a-crowd-that-asks-before-it-arrives 2.1, 2.2: the crowd run store.
// Every test writes a store under its own temporary folder, never the state root.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

import { addRun, claimHost, CROWD_KEPT, CROWD_RUNS_MAX, CrowdLockLost, CrowdStoreInvalid, CrowdStoreUnreadable, evidenceDir, evidenceRoot, findRun, hostKeys, kept, makeEvidence, markLostRuns, processStart, readCrowd, removeRun, setOff, supervisorGone, updateRun, withCrowd, writeEvidenceFile, type CrowdRun } from "../src/crowd-runs.js";

const tmpFile = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), "crowd-runs-")), "crowd-runs.json");
let n = 0;
const T0 = Date.parse("2026-12-07T10:00:00Z");

function run(over: Partial<CrowdRun> = {}): CrowdRun {
  const id = `cr-20261207-${(n++).toString(16).padStart(6, "0")}`;
  return {
    id,
    host: "127.0.0.1:4173",
    origin: "http://127.0.0.1:4173",
    path: "/shop",
    targetClass: "local",
    shares: null,
    hosts: ["127.0.0.1:4173"],
    visit: { file: "visits/shop.spec.ts", sha: "a".repeat(64) },
    project: "/tmp/project",
    commit: null,
    runner: { name: "unset", version: null },
    load: { planned: { visitors: 5, model: "closed", seconds: 60, estimatedRequests: 300, writes: false } },
    state: "asked",
    verdict: { verdict: "run", reason: "load within the local ceiling" },
    askedAt: new Date(T0).toISOString(),
    ...over,
  };
}

const add = (r: CrowdRun, file: string): CrowdRun => {
  const out = addRun(r, file);
  assert.ok("run" in out, JSON.stringify(out));
  return out.run;
};

test("a run written is read back with its fields; the file is schema 1", () => {
  const file = tmpFile();
  const r = add(run({ entry: "stage", targetClass: "staging", shares: [] }), file);
  assert.deepEqual(findRun(r.id, file), r);
  const raw = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.equal(raw.schema, 1);
  assert.equal(raw.runs.length, 1);
  // Missing, empty and listed shares stay distinct through a write and a read.
  const nul = add(run(), file);
  const listed = add(run({ shares: ["database"] }), file);
  assert.equal(findRun(nul.id, file)!.shares, null);
  assert.deepEqual(findRun(r.id, file)!.shares, []);
  assert.deepEqual(findRun(listed.id, file)!.shares, ["database"]);
});

test("a run that dies half-way still shows as started", () => {
  const file = tmpFile();
  const r = add(run(), file);
  updateRun(r.id, (x) => ({ ...x, state: "running", startedAt: new Date(T0).toISOString(), pid: 999_999_99, pgid: 999_999_98 }), file);
  const back = findRun(r.id, file)!;
  assert.equal(back.state, "running");
  assert.equal(back.startedAt, new Date(T0).toISOString());
});

test("F1-12: a damaged store file is moved aside, never written over, and the crowd counts as off until turned on", () => {
  const file = tmpFile();
  fs.writeFileSync(file, "{ this is not json");
  assert.deepEqual(readCrowd(file).runs, []);
  assert.ok(readCrowd(file).off, "a damaged file reads as off");
  const ask = addRun(run(), file);
  assert.ok("refused" in ask, JSON.stringify(ask));
  const aside = fs.readdirSync(path.dirname(file)).filter((f) => f.startsWith("crowd-runs.json.broken-"));
  assert.equal(aside.length, 1);
  assert.equal(fs.readFileSync(path.join(path.dirname(file), aside[0]!), "utf8"), "{ this is not json");
  assert.ok(readCrowd(file).off, "still off after the recovery write");
  setOff(false, file);
  add(run(), file);
});

test("F1-12: a store of an unknown schema reads as off and is kept aside, not written over", () => {
  const file = tmpFile();
  const text = JSON.stringify({ schema: 2, runs: [] });
  fs.writeFileSync(file, text);
  assert.ok(readCrowd(file).off);
  assert.ok("refused" in addRun(run(), file));
  const aside = fs.readdirSync(path.dirname(file)).filter((f) => f.startsWith("crowd-runs.json.broken-"));
  assert.equal(aside.length, 1);
  assert.equal(fs.readFileSync(path.join(path.dirname(file), aside[0]!), "utf8"), text);
});

test("F1-12: a row that does not read is never dropped by a write; the write is refused and the crowd reads as off", () => {
  const file = tmpFile();
  const good = run();
  const text = JSON.stringify({ schema: 1, runs: [good, { id: "not-a-run", state: "running" }] });
  fs.writeFileSync(file, text);
  assert.ok(readCrowd(file).off);
  assert.throws(() => addRun(run(), file), CrowdStoreInvalid);
  assert.throws(() => setOff(true, file), CrowdStoreInvalid);
  assert.equal(fs.readFileSync(file, "utf8"), text);
});

test("a store file that cannot be read refuses the write", { skip: process.platform === "win32" || process.getuid?.() === 0 ? "needs POSIX permissions as a non-root user" : false }, () => {
  const file = tmpFile();
  add(run(), file);
  fs.chmodSync(file, 0o000);
  try {
    assert.throws(() => addRun(run(), file), CrowdStoreUnreadable);
  } finally {
    fs.chmodSync(file, 0o600);
  }
});

test("trim: ended and declined runs beyond the last 50 go, with their evidence; asked and running stay", () => {
  const file = tmpFile();
  const old: CrowdRun[] = [];
  for (let i = 0; i < CROWD_KEPT + 5; i++) {
    const r = add(run({ state: i % 2 ? "ended" : "declined", endedAt: new Date(T0).toISOString() }), file);
    old.push(r);
    if (i < 5) makeEvidence(r.id, file);
  }
  const keep = add(run(), file);
  // The oldest five were written first, so they are last in the newest-first list.
  const left = readCrowd(file).runs;
  assert.equal(left.filter((r) => r.state === "ended" || r.state === "declined").length, CROWD_KEPT);
  assert.ok(left.some((r) => r.id === keep.id));
  for (const r of old.slice(0, 5)) {
    assert.equal(findRun(r.id, file), null, r.id);
    assert.equal(fs.existsSync(evidenceDir(r.id, file)), false, r.id);
  }
});

test("remove deletes the run and its evidence folder; a running run is not removed", () => {
  const file = tmpFile();
  const r = add(run({ state: "ended" }), file);
  const dir = makeEvidence(r.id, file);
  fs.writeFileSync(path.join(dir, "summary.json"), "{}");
  assert.equal(removeRun(r.id, file), "removed");
  assert.equal(fs.existsSync(dir), false);
  assert.equal(findRun(r.id, file), null);
  const live = add(run({ state: "running", pid: process.pid }), file);
  assert.equal(removeRun(live.id, file), "active");
  assert.equal(removeRun("cr-20990101-ffffff", file), "missing");
});

test("evidenceDir refuses an id that is not a run id (no path out of the evidence folder)", () => {
  const file = tmpFile();
  for (const bad of ["../x", "cr-1/../../x", "", "sw-20261207-abcdef"]) assert.throws(() => evidenceDir(bad, file), /not a crowd run id/, bad);
});

test("2.2: two runs on one host — the second start is refused while the first runs", () => {
  const file = tmpFile();
  const a = add(run(), file);
  const b = add(run(), file);
  const other = add(run({ host: "localhost:9000", origin: "http://localhost:9000", hosts: ["localhost:9000"] }), file);
  const alive = () => true;
  const first = claimHost(a.id, { file, alive, via: "terminal", now: new Date(T0) });
  assert.ok("run" in first);
  assert.equal(first.run.state, "starting");
  assert.equal(first.run.answeredVia, "terminal");
  const second = claimHost(b.id, { file, alive, via: "window", now: new Date(T0) });
  assert.ok("refused" in second);
  assert.match(second.refused, new RegExp(`127\\.0\\.0\\.1:4173.*${a.id}`));
  assert.equal(findRun(b.id, file)!.state, "asked");
  // Another host is free.
  assert.ok("run" in claimHost(other.id, { file, alive, via: "window", now: new Date(T0) }));
});

test("a claim takes only the row that was checked: a row changed since is refused and stays asked", () => {
  const file = tmpFile();
  const a = add(run(), file);
  const checked = findRun(a.id, file)!;
  updateRun(a.id, (r) => ({ ...r, load: { ...r.load, planned: { ...r.load.planned, visitors: r.load.planned.visitors + 1 } } }), file);
  const out = claimHost(a.id, { file, alive: () => true, via: "window", now: new Date(T0), expect: checked });
  assert.ok("refused" in out);
  assert.match(out.refused, /changed since it was confirmed/);
  assert.equal(findRun(a.id, file)!.state, "asked");
  const same = findRun(a.id, file)!;
  assert.ok("run" in claimHost(a.id, { file, alive: () => true, via: "window", now: new Date(T0), expect: same }));
});

test("2.2: a run whose supervisor is gone is ended supervisor-lost and its host is free again", () => {
  const file = tmpFile();
  const a = add(run(), file);
  const b = add(run(), file);
  updateRun(a.id, (x) => ({ ...x, state: "running", pid: 4242, pgid: 4243, startedAt: new Date(T0).toISOString() }), file);
  const dead = (pid: number) => pid !== 4242;
  const out = claimHost(b.id, { file, alive: dead, group: () => "gone", via: "window", now: new Date(T0 + 1000) } as any);
  assert.ok("run" in out, JSON.stringify(out));
  const lost = findRun(a.id, file)!;
  assert.equal(lost.state, "ended");
  assert.equal(lost.stopReason, "supervisor-lost");
  assert.equal(lost.endedAt, new Date(T0 + 1000).toISOString());
  assert.deepEqual(out.lost.map((r) => r.id), [a.id]);
});

test("markLostRuns: a start that never got a supervisor is lost after a minute, not before", () => {
  const doc = { schema: 1 as const, runs: [run({ state: "starting", answeredAt: new Date(T0).toISOString() })] };
  assert.deepEqual(markLostRuns(doc, () => true, new Date(T0 + 30_000)), []);
  assert.equal(markLostRuns(doc, () => true, new Date(T0 + 61_000)).length, 1);
  assert.equal(doc.runs[0]!.stopReason, "supervisor-lost");
});

test("a declined or ended run cannot be started; a new ask is a new run", () => {
  const file = tmpFile();
  for (const state of ["declined", "ended", "running"] as const) {
    const r = add(run({ host: `h-${state}:1` }), file);
    updateRun(r.id, (x) => ({ ...x, state }), file);
    const out = claimHost(r.id, { file, alive: () => true, via: "window", now: new Date(T0) });
    assert.ok("refused" in out, state);
    assert.match(out.refused, new RegExp(state));
  }
});

test("kill switch: while off, asks and starts are refused; on again, they are not", () => {
  const file = tmpFile();
  const r = add(run(), file);
  setOff(true, file, new Date(T0));
  assert.equal(readCrowd(file).off?.at, new Date(T0).toISOString());
  const ask = addRun(run(), file);
  assert.ok("refused" in ask);
  assert.match(ask.refused, /crowd off/);
  const start = claimHost(r.id, { file, alive: () => true, via: "terminal", now: new Date(T0) });
  assert.ok("refused" in start);
  assert.match(start.refused, /crowd off/);
  setOff(false, file, new Date(T0));
  assert.equal(readCrowd(file).off, undefined);
  assert.ok("run" in claimHost(r.id, { file, alive: () => true, via: "terminal", now: new Date(T0) }));
});

test("a record with a query, userinfo or unknown field is cleaned on read", () => {
  const file = tmpFile();
  const r = run();
  fs.writeFileSync(file, JSON.stringify({ schema: 1, runs: [{ ...r, path: "/a?token=x", origin: "http://u:p@127.0.0.1:4173", body: "secret", headers: { cookie: "c" } }] }));
  const back = readCrowd(file).runs[0]!;
  assert.equal(back.path, "/a");
  assert.equal(back.origin, "http://127.0.0.1:4173");
  assert.equal((back as any).body, undefined);
  assert.equal((back as any).headers, undefined);
});

// ---- review findings (slice F1) --------------------------------------------------

test("F1-1: a lost run whose runner group is still alive keeps its host; the new start is refused", () => {
  const file = tmpFile();
  const a = add(run(), file);
  const b = add(run(), file);
  updateRun(a.id, (x) => ({ ...x, state: "running", pid: 4242, pgid: 4243, startedAt: new Date(T0).toISOString() }), file);
  for (const group of ["ours", "unconfirmed"]) {
    const out = claimHost(b.id, { file, alive: () => false, group: () => group, via: "window", now: new Date(T0 + 1000) } as any);
    assert.ok("refused" in out, `${group}: ${JSON.stringify(out)}`);
    assert.notEqual(findRun(a.id, file)!.state, "ended", group);
    assert.equal(findRun(b.id, file)!.state, "asked");
  }
});

test("F1-11: retention never drops a run that is not ended or declined", () => {
  const live = Array.from({ length: CROWD_RUNS_MAX + 20 }, () => run({ state: "asked" }));
  const done = Array.from({ length: CROWD_KEPT + 5 }, () => run({ state: "ended" }));
  const left = kept([...live, ...done]);
  assert.equal(left.filter((r) => r.state === "asked").length, live.length);
  assert.ok(left.filter((r) => r.state === "ended").length <= CROWD_KEPT);
});

test("F1-11: a new run whose id is taken gets a fresh id; the stored row is not replaced", () => {
  const file = tmpFile();
  const first = add(run({ host: "localhost:1" }), file);
  const second = add(run({ id: first.id, host: "localhost:2" }), file);
  assert.notEqual(second.id, first.id);
  assert.match(second.id, /^cr-[0-9]{8}-[0-9a-f]{6}$/);
  assert.equal(findRun(first.id, file)!.host, "localhost:1");
  assert.equal(findRun(second.id, file)!.host, "localhost:2");
});

test("F1-13: an evidence folder reached through a symlinked crowd-runs folder is refused and never removed through it", { skip: process.platform === "win32" ? "symlinks need privileges on Windows" : false }, () => {
  const file = tmpFile();
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), "crowd-outside-"));
  fs.symlinkSync(outside, path.join(path.dirname(file), "crowd-runs"));
  const r = add(run({ state: "ended" }), file);
  assert.throws(() => makeEvidence(r.id, file), /outside|symlink/);
  assert.equal(fs.existsSync(path.join(outside, r.id)), false);
  fs.mkdirSync(path.join(outside, r.id));
  fs.writeFileSync(path.join(outside, r.id, "keep"), "x");
  assert.equal(removeRun(r.id, file), "removed");
  assert.equal(fs.existsSync(path.join(outside, r.id, "keep")), true, "nothing outside the state folder was removed");
});

test("F1-14: addRun returns the stored, cleaned run", () => {
  const file = tmpFile();
  const CORPUS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../../tests/fixtures/secrets");
  const token = /gh[p]_\w+/.exec(fs.readFileSync(path.join(CORPUS, "found", "github-pat.txt"), "utf8").split("{{cut}}").join(""))![0];
  const out = add(run({ path: `/shop/${token}` }), file);
  assert.doesNotMatch(JSON.stringify(out), new RegExp(token));
  assert.deepEqual(out, findRun(out.id, file));
});

// ---- review findings (slice F2b) -------------------------------------------------

test("F2-6: a write whose file changed under it (a stolen lock) is refused and does not write over the other writer", () => {
  const file = tmpFile();
  add(run(), file);
  const other = JSON.stringify({ schema: 1, off: { at: "2026-12-07T10:00:00.000Z" }, runs: [] });
  assert.throws(
    () =>
      withCrowd(file, (doc) => {
        // Another writer took the lock (stolen as stale) and wrote `crowd off` meanwhile.
        fs.writeFileSync(file, other);
        doc.runs = [];
      }),
    CrowdLockLost,
  );
  assert.equal(fs.readFileSync(file, "utf8"), other);
  assert.equal(readCrowd(file).off?.at, "2026-12-07T10:00:00.000Z");
});

test("F2-7: a run's evidence folder is made fresh and its files are never written through a symlink", { skip: process.platform === "win32" ? "symlinks need privileges on Windows" : false }, () => {
  const file = tmpFile();
  const r = add(run({ state: "ended" }), file);
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), "crowd-victim-"));
  const victim = path.join(outside, "victim.txt");
  fs.writeFileSync(victim, "keep");
  fs.mkdirSync(evidenceRoot(file), { recursive: true });
  // A symlink planted where the run's folder goes.
  fs.symlinkSync(outside, evidenceDir(r.id, file));
  assert.throws(() => makeEvidence(r.id, file), /symlink|outside/);
  fs.unlinkSync(evidenceDir(r.id, file));
  // A folder that already holds something (here a symlink to the victim).
  fs.mkdirSync(evidenceDir(r.id, file));
  fs.symlinkSync(victim, path.join(evidenceDir(r.id, file), "crowd.config.mjs"));
  assert.throws(() => makeEvidence(r.id, file), /not empty/);
  fs.rmSync(evidenceDir(r.id, file), { recursive: true });
  // A symlink planted after the folder was made.
  const dir = makeEvidence(r.id, file);
  fs.symlinkSync(victim, path.join(dir, "crowd.config.mjs"));
  assert.throws(() => writeEvidenceFile(dir, "crowd.config.mjs", "export default {}"));
  fs.symlinkSync(path.join(outside, "made.txt"), path.join(dir, "visits.jsonl"));
  assert.throws(() => writeEvidenceFile(dir, "visits.jsonl", ""));
  assert.equal(fs.readFileSync(victim, "utf8"), "keep");
  assert.equal(fs.existsSync(path.join(outside, "made.txt")), false, "nothing was created through a dangling symlink");
  // A plain name only.
  assert.throws(() => writeEvidenceFile(dir, "../x", ""), /plain name/);
  writeEvidenceFile(dir, "ok.txt", "fine");
  assert.equal(fs.readFileSync(path.join(dir, "ok.txt"), "utf8"), "fine");
  assert.throws(() => writeEvidenceFile(dir, "ok.txt", "again"), "a file is written once");
});

test("F2-9: localhost, 127.0.0.x and [::1] on one port are one destination, and a run's extra hosts are occupied too", () => {
  const file = tmpFile();
  const alive = () => true;
  const now = new Date(T0);
  const a = add(run({ host: "localhost:4173", origin: "http://localhost:4173", hosts: ["localhost:4173", "api.dev.test:8080"] }), file);
  assert.ok("run" in claimHost(a.id, { file, alive, via: "window", now }));
  for (const [host, hosts] of [
    ["127.0.0.1:4173", ["127.0.0.1:4173"]],
    ["[::1]:4173", ["[::1]:4173"]],
    ["127.0.0.2:4173", ["127.0.0.2:4173"]],
    ["api.dev.test:8080", ["api.dev.test:8080"]],
    ["web.dev.test:3000", ["web.dev.test:3000", "api.dev.test:8080"]],
    ["web.dev.test:3001", ["web.dev.test:3001", "127.0.0.1:4173"]],
  ] as const) {
    const b = add(run({ host, origin: `http://${host}`, hosts: [...hosts] }), file);
    const out = claimHost(b.id, { file, alive, via: "window", now });
    assert.ok("refused" in out, `${host} ${hosts.join(",")}: ${JSON.stringify(out)}`);
    assert.match(out.refused, new RegExp(a.id));
  }
  // Another port is another destination.
  const c = add(run({ host: "127.0.0.1:5000", origin: "http://127.0.0.1:5000", hosts: ["127.0.0.1:5000"] }), file);
  assert.ok("run" in claimHost(c.id, { file, alive, via: "window", now }));
  // A host without a port is reachable on 80 and 443.
  assert.deepEqual(hostKeys("LocalHost").sort(), ["loopback:443", "loopback:80"]);
  assert.deepEqual(hostKeys("[::1]:4173"), ["loopback:4173"]);
  assert.deepEqual(hostKeys("Api.Dev.Test:8080"), ["api.dev.test:8080"]);
});

test("F2-13: a start time that cannot be read never makes a live supervisor count as lost", () => {
  const live = { pid: process.pid, pidStart: "ps:Thu Jan  1 00:00:00 1970" };
  assert.equal(supervisorGone(live, () => true, () => null), false, "unreadable identity: kept, the host stays taken");
  assert.equal(supervisorGone(live, () => false, () => null), true, "a dead pid is lost whatever the identity");
  if (process.platform === "win32") {
    // Windows: the start time is not read (crowd runs are refused there), so a live pid is never taken for lost.
    assert.equal(processStart(process.pid), null);
    assert.equal(supervisorGone(live), false);
  }
});

test("F2-13: a supervisor pid now held by another process counts as lost; the real one does not", { skip: process.platform === "win32" ? "process start times are read on POSIX only; the Windows behaviour is asserted in the test above" : false }, () => {
  const start = processStart(process.pid);
  assert.ok(start, "this process's start time is readable");
  const doc = { schema: 1 as const, runs: [run({ state: "running", pid: process.pid, pidStart: "ps:Thu Jan  1 00:00:00 1970" } as any)] };
  assert.equal(markLostRuns(doc, () => true, new Date(T0), () => "gone").length, 1, "same pid, another start time: lost");
  const mine = { schema: 1 as const, runs: [run({ state: "running", pid: process.pid, pidStart: start } as any)] };
  assert.deepEqual(markLostRuns(mine, () => true, new Date(T0), () => "gone"), []);
  // Through the claim, without overrides: the host is free again.
  const file = tmpFile();
  const a = add(run(), file);
  updateRun(a.id, (x) => ({ ...x, state: "running", pid: process.pid, pidStart: "ps:Thu Jan  1 00:00:00 1970", startedAt: new Date(T0).toISOString() }) as CrowdRun, file);
  const b = add(run(), file);
  assert.ok("run" in claimHost(b.id, { file, via: "window" }));
  assert.equal(findRun(a.id, file)!.stopReason, "supervisor-lost");
});

test("F2: a run's note and routes hit are kept; a query in a route is dropped", () => {
  const file = tmpFile();
  const r = add(run({ state: "ended", note: "the runner's records stopped arriving", routesHit: { "/shop": 3, "/a?token=x": 1 } } as any), file);
  const back = findRun(r.id, file)! as any;
  assert.equal(back.note, "the runner's records stopped arriving");
  assert.deepEqual(back.routesHit, { "/shop": 3, "/a": 1 });
});

// ---- review round 3 (slice F3b) ----------------------------------------------------

/** Makes the store's lock look abandoned (older than its staleness limit), as a writer that paused would leave it. */
function ageLock(file: string): void {
  const old = new Date(Date.now() - 60_000);
  fs.utimesSync(`${file}.lock`, old, old);
}

test("F3-5: a writer paused between its temp file and the rename loses to a writer that took the stale lock; crowd off stays", () => {
  const file = tmpFile();
  const r = add(run(), file);
  assert.throws(
    () =>
      withCrowd(
        file,
        (doc) => {
          doc.runs = [];
        },
        {
          beforeCommit: () => {
            ageLock(file);
            setOff(true, file);
          },
        },
      ),
    CrowdLockLost,
  );
  assert.ok(readCrowd(file).off, "the crowd off saved meanwhile stays");
  assert.ok(findRun(r.id, file), "the paused writer's change was not written");
  assert.deepEqual(fs.readdirSync(path.dirname(file)).filter((f) => f.endsWith(".tmp")), [], "no temp file is left behind");
});

test("F3-5: a writer whose lock was taken over is refused even when the other writer saved the same text", () => {
  const file = tmpFile();
  add(run(), file);
  const before = fs.readFileSync(file, "utf8");
  assert.throws(
    () =>
      withCrowd(
        file,
        (doc) => {
          doc.off = { at: "2026-12-07T10:00:00.000Z" };
        },
        {
          beforeCommit: () => {
            ageLock(file);
            withCrowd(file, () => undefined);
          },
        },
      ),
    CrowdLockLost,
  );
  assert.equal(fs.readFileSync(file, "utf8"), before);
  assert.equal(readCrowd(file).off, undefined);
});

test("F3-4: a lock left by a writer that died is taken over at once, not after the staleness time", () => {
  const file = tmpFile();
  add(run(), file);
  const dead = spawnSync(process.execPath, ["-e", "process.stdout.write(String(process.pid))"], { encoding: "utf8" });
  const pid = Number(dead.stdout);
  assert.ok(pid > 0);
  fs.mkdirSync(`${file}.lock`);
  fs.writeFileSync(path.join(`${file}.lock`, "owner"), JSON.stringify({ token: "x".repeat(32), pid }));
  const t0 = Date.now();
  setOff(true, file);
  assert.ok(Date.now() - t0 < 2000, `took ${Date.now() - t0} ms`);
  assert.ok(readCrowd(file).off);
  assert.equal(fs.existsSync(`${file}.lock`), false, "the lock is released");
});
