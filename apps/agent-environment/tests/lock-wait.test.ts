// A lock another process is deleting is refused by Windows with EPERM, EACCES or EBUSY, not EEXIST; the lock loops
// of this app wait that out. The simulated delete runs on every OS; the processes test is the real evidence on the
// Windows CI rows.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import * as fs from "node:fs";
import { createRequire, syncBuiltinESMExports } from "node:module";
import * as path from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import { withLock } from "../src/home.js";
import { elect, supervise } from "../src/supervisor.js";
import { cli, deps, fixture, tempDir } from "./helpers.js";

const cjsFs = createRequire(import.meta.url)("node:fs") as typeof fs;
const HOME = pathToFileURL(path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "src", "home.js")).href;

/** The first `codes.length` exclusive creates of `target` fail with those codes, as a delete still pending does on Windows. */
function failCreates(target: string, codes: string[], platform: NodeJS.Platform, t: { after: (fn: () => void) => void }): { seen: () => number } {
  const orig = cjsFs.writeFileSync;
  const realPlatform = Object.getOwnPropertyDescriptor(process, "platform")!;
  let seen = 0;
  (cjsFs as { writeFileSync: unknown }).writeFileSync = (file: unknown, ...rest: unknown[]) => {
    const opts = rest[1] as { flag?: string } | undefined;
    if (file === target && opts?.flag === "wx" && seen < codes.length) {
      const e = new Error(`${codes[seen]}: operation not permitted, open '${target}'`) as NodeJS.ErrnoException;
      e.code = codes[seen++];
      throw e;
    }
    return (orig as (...a: unknown[]) => unknown)(file, ...rest);
  };
  syncBuiltinESMExports();
  Object.defineProperty(process, "platform", { value: platform, configurable: true });
  t.after(() => {
    (cjsFs as { writeFileSync: unknown }).writeFileSync = orig;
    syncBuiltinESMExports();
    Object.defineProperty(process, "platform", realPlatform);
  });
  return { seen: () => seen };
}

test("withLock waits out a delete that Windows reports as EPERM, EACCES or EBUSY, then takes the lock", async (t) => {
  const lock = path.join(tempDir(t), "x.lock");
  const f = failCreates(lock, ["EPERM", "EACCES", "EBUSY", "EPERM"], "win32", t);
  assert.equal(await withLock(lock, { what: "the thing", waitMs: 5_000 }, () => "ran"), "ran");
  assert.equal(f.seen(), 4);
  assert.equal(fs.existsSync(lock), false, "released after the work");
});

test("withLock throws EPERM where it is a real error (not Windows)", async (t) => {
  const lock = path.join(tempDir(t), "x.lock");
  failCreates(lock, ["EPERM"], "linux", t);
  await assert.rejects(withLock(lock, { what: "the thing", waitMs: 5_000 }, () => "ran"), (e: any) => e.code === "EPERM");
});

test("withLock ends in its busy error, not a hang, when the delete never finishes", async (t) => {
  const lock = path.join(tempDir(t), "x.lock");
  failCreates(lock, Array(10_000).fill("EBUSY"), "win32", t);
  await assert.rejects(
    withLock(lock, { what: "the thing", waitMs: 150 }, () => "ran"),
    (e: any) => e.exit === 3 && /being released/.test(e.message),
  );
});

test("the supervisor election waits out a pid file being deleted, as Windows reports it, then takes it", async (t) => {
  const f = fixture(t);
  await cli(f, ["up"]);
  const env = { EVENT4U_ENVIRONMENT_HOME: f.home };
  const pidFile = path.join(f.home, "supervisor.pid");
  const seen = failCreates(pidFile, ["EPERM", "EACCES", "EBUSY"], "win32", t);
  const r = await supervise(env, deps(f), { notifier: { notify: async () => ({ sent: true, reason: null }) }, maxRounds: 1 });
  assert.equal(r.exit, "rounds");
  assert.equal(seen.seen(), 3);
});

test("the supervisor election that never sees the pid file's delete finish stands down instead of throwing", async (t) => {
  const f = fixture(t);
  await cli(f, ["up"]);
  const env = { EVENT4U_ENVIRONMENT_HOME: f.home };
  failCreates(path.join(f.home, "supervisor.pid"), Array(100_000).fill("EPERM"), "win32", t);
  const r = await supervise(env, deps(f), { notifier: { notify: async () => ({ sent: true, reason: null }) }, maxRounds: 1 });
  assert.equal(r.exit, "another-supervisor");
});

test("a pid file still empty (its elector has not written it yet) is not taken over; an old empty one is", async (t) => {
  const dir = tempDir(t);
  const pidFile = path.join(dir, "supervisor.pid");
  fs.writeFileSync(pidFile, "");
  assert.equal(elect(pidFile, process.pid), false, "a fresh empty file is another elector's");
  assert.equal(fs.readFileSync(pidFile, "utf8"), "", "and is left alone");
  const old = new Date(Date.now() - 60_000);
  fs.utimesSync(pidFile, old, old);
  assert.equal(elect(pidFile, process.pid), true, "an old empty one is a crash, taken over");
  assert.equal(fs.readFileSync(pidFile, "utf8").trim(), String(process.pid));
});

// The second elector's pid file is a new file, or keeps the inode (rewritten in place, as when ext4 hands a freed
// inode out again at once); and the volume may refuse hard links.
for (const [reuse, noLinks] of [[false, false], [true, false], [false, true]] as const) {
  const label = reuse ? " (rewritten in place, inode kept)" : noLinks ? " on a volume without hard links" : "";
  test(`taking over a dead supervisor's pid file never removes one a second elector wrote in between${label}`, (t) => {
    const dir = tempDir(t);
    const pidFile = path.join(dir, "supervisor.pid");
    const dead = spawnSync(process.execPath, ["-e", "process.stdout.write(String(process.pid))"], { encoding: "utf8" }).stdout;
    fs.writeFileSync(pidFile, `${dead}\n`);
    const holder = spawn(process.execPath, ["-e", "setTimeout(() => {}, 30000)"], { stdio: "ignore" });
    t.after(() => holder.kill());
    // Another elector removes the dead pid file and writes its own between this elector's read and its rename.
    const orig = cjsFs.renameSync;
    let raced = false;
    (cjsFs as { renameSync: unknown }).renameSync = (from: unknown, to: unknown) => {
      if (from === pidFile && !raced) {
        raced = true;
        if (reuse) {
          cjsFs.writeFileSync(pidFile, `${holder.pid}\n`);
        } else {
          orig.call(cjsFs, pidFile, `${pidFile}.other-aside`);
          cjsFs.rmSync(`${pidFile}.other-aside`);
          cjsFs.writeFileSync(pidFile, `${holder.pid}\n`, { flag: "wx" });
        }
      }
      return orig.call(cjsFs, from as string, to as string);
    };
    const origLink = cjsFs.linkSync;
    if (noLinks) {
      (cjsFs as { linkSync: unknown }).linkSync = () => {
        throw Object.assign(new Error("ENOTSUP: operation not supported, link"), { code: "ENOTSUP" });
      };
    }
    syncBuiltinESMExports();
    t.after(() => {
      (cjsFs as { renameSync: unknown }).renameSync = orig;
      (cjsFs as { linkSync: unknown }).linkSync = origLink;
      syncBuiltinESMExports();
    });
    assert.equal(elect(pidFile, process.pid), false, "the live second elector holds it");
    assert.equal(fs.readFileSync(pidFile, "utf8").trim(), String(holder.pid), "its pid file is still in place");
  });
}

test("the supervisor election throws EPERM where it is a real error (not Windows)", async (t) => {
  const f = fixture(t);
  await cli(f, ["up"]);
  const env = { EVENT4U_ENVIRONMENT_HOME: f.home };
  failCreates(path.join(f.home, "supervisor.pid"), ["EPERM"], "linux", t);
  await assert.rejects(supervise(env, deps(f), { notifier: { notify: async () => ({ sent: true, reason: null }) }, maxRounds: 1 }), (e: any) => e.code === "EPERM");
});

test("six processes taking the lock at once, fifteen times each, lose no update of the counter it guards", async (t) => {
  const dir = tempDir(t);
  const lock = path.join(dir, "counter.lock");
  const counter = path.join(dir, "counter");
  fs.writeFileSync(counter, "0");
  const script = `const { withLock } = await import(${JSON.stringify(HOME)});
for (let i = 0; i < 15; i++) {
  await withLock(${JSON.stringify(lock)}, { what: "the counter", waitMs: 60000 }, async () => {
    const { readFileSync, writeFileSync } = await import("node:fs");
    writeFileSync(${JSON.stringify(counter)}, String(Number(readFileSync(${JSON.stringify(counter)}, "utf8")) + 1));
  });
}`;
  const run = () =>
    new Promise<void>((resolve, reject) => {
      const c = spawn(process.execPath, ["--input-type=module", "-e", script], { stdio: ["ignore", "ignore", "pipe"] });
      let err = "";
      c.stderr.on("data", (d) => (err += d));
      c.on("close", (code) => (code === 0 ? resolve() : reject(new Error(err))));
    });
  await Promise.all(Array.from({ length: 6 }, run));
  assert.equal(fs.readFileSync(counter, "utf8"), String(6 * 15));
});

const SUPERVISOR = pathToFileURL(path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "src", "supervisor.js")).href;

test("six processes electing a supervisor at once, fifteen terms each, never hold the pid file together", async (t) => {
  const dir = tempDir(t);
  const pidFile = path.join(dir, "supervisor.pid");
  const counter = path.join(dir, "counter.txt");
  // Created exclusively on entering a term and removed on leaving: a second holder at the same time fails on it.
  const inside = path.join(dir, "inside");
  fs.writeFileSync(counter, "0");
  // Each term: win the election, bump the counter, then give the pid file back the way supervise does.
  const script = `const { elect } = await import(${JSON.stringify(SUPERVISOR)});
const { readFileSync, writeFileSync, rmSync } = await import("node:fs");
const nap = new Int32Array(new SharedArrayBuffer(4));
for (let term = 0; term < 15; ) {
  if (!elect(${JSON.stringify(pidFile)}, process.pid)) { Atomics.wait(nap, 0, 0, 2); continue; }
  writeFileSync(${JSON.stringify(inside)}, String(process.pid), { flag: "wx" });
  writeFileSync(${JSON.stringify(counter)}, String(Number(readFileSync(${JSON.stringify(counter)}, "utf8")) + 1));
  if (Number(readFileSync(${JSON.stringify(pidFile)}, "utf8").trim()) !== process.pid) throw new Error("lost the pid file mid-term");
  rmSync(${JSON.stringify(inside)});
  rmSync(${JSON.stringify(pidFile)}, { force: true });
  term++;
}`;
  const run = () =>
    new Promise<void>((resolve, reject) => {
      const c = spawn(process.execPath, ["--input-type=module", "-e", script], { stdio: ["ignore", "ignore", "pipe"] });
      let err = "";
      c.stderr.on("data", (d) => (err += d));
      c.on("close", (code) => (code === 0 ? resolve() : reject(new Error(`exit ${code}: ${err}`))));
    });
  await Promise.all(Array.from({ length: 6 }, run));
  assert.equal(Number(fs.readFileSync(counter, "utf8")), 90);
  assert.equal(fs.existsSync(pidFile), false);
});
