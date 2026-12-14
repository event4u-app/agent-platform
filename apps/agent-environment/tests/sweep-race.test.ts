// sweep decides on a listing taken before any lock. Another process may extend
// a clock (lifetime --keep / --extend, start) between that listing and the
// environment lock; the locked step then has to decide again on what it reads
// under the lock, or it stops or deletes what is no longer due.
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";

import { reconcile, sweep } from "../src/sweep.js";
import { cli, type Clock, deps, type Fixture, fixture, MANIFEST, mkTree, START } from "./helpers.js";

const H = 3_600_000;

const statePath = (f: Fixture, id: string): string => path.join(f.home, "environments", id, "state.json");
const readRec = (f: Fixture, id: string): any => JSON.parse(fs.readFileSync(statePath(f, id), "utf8"));
const writeRec = (f: Fixture, rec: any): void => fs.writeFileSync(statePath(f, rec.id), `${JSON.stringify(rec, null, 2)}\n`);

/**
 * Runs sweep while this process holds `id`'s environment lock, applies `change`
 * once sweep has listed and is waiting for that lock, then lets it go.
 */
async function sweepRacing(f: Fixture, clock: Clock, id: string, change: () => void) {
  return racing(f, id, change, () => sweep({ EVENT4U_ENVIRONMENT_HOME: f.home }, deps(f, { clock })));
}

async function racing<T>(f: Fixture, id: string, change: () => void, run: () => Promise<T>): Promise<T> {
  const lock = path.join(f.home, "environments", `${id}.lock`);
  fs.writeFileSync(lock, `${process.pid} held-by-test`, { flag: "wx" });
  const running = run();
  try {
    change();
  } finally {
    fs.rmSync(lock, { force: true });
  }
  return running;
}

test("a lifetime extended after sweep listed, before it took the lock: nothing is stopped", async (t) => {
  const f = fixture(t);
  const clock: Clock = { t: START };
  assert.equal((await cli(f, ["up", "--for", "1h"], { clock })).code, 0);
  clock.t += 2 * H;
  const before = f.engine.calls.length;
  const r = await sweepRacing(f, clock, "shop.main", () => {
    const rec = readRec(f, "shop.main");
    rec.clocks.lifetime = { ...rec.clocks.lifetime, value: "24h", deadline: new Date(clock.t + 24 * H).toISOString() };
    writeRec(f, rec);
  });
  assert.deepEqual(r.actions, [], "the record read under the lock is not past its lifetime");
  assert.equal(readRec(f, "shop.main").state, "ready");
  assert.equal(f.engine.calls.slice(before).filter((c) => c.args.includes("stop")).length, 0, "the engine stopped nothing");
});

test("a retention extended after sweep listed, before it took the lock: nothing is removed", async (t) => {
  const f = fixture(t);
  const clock: Clock = { t: START };
  assert.equal((await cli(f, ["up", "--for", "1h"], { clock })).code, 0);
  clock.t += 2 * H;
  assert.equal((await cli(f, ["sweep"], { clock })).code, 0);
  assert.equal(readRec(f, "shop.main").state, "stopped");
  clock.t += 8 * 24 * H;
  const r = await sweepRacing(f, clock, "shop.main", () => {
    const rec = readRec(f, "shop.main");
    rec.clocks.retention = { ...rec.clocks.retention, deadline: new Date(clock.t + 7 * 24 * H).toISOString() };
    writeRec(f, rec);
  });
  assert.deepEqual(r.actions, []);
  assert.equal(readRec(f, "shop.main").state, "stopped", "the record stays");
  assert.ok(f.engine.databases.has("ae_shop_0_main"), "its data stays");
});

test("a dead operation's record replaced by a newer one after sweep listed: the newer record is not overwritten", async (t) => {
  const f = fixture(t);
  const clock: Clock = { t: START };
  // shop.a lists first and makes sweep wait for its lock; shop.main has a dead `up --detach`.
  mkTree(f, "a");
  assert.equal((await cli(f, ["up", "--tree", "a", "--for", "1h"], { clock })).code, 0);
  assert.equal((await cli(f, ["up", "--detach"], { clock })).code, 0);
  assert.equal(readRec(f, "shop.main").state, "starting");
  clock.t += 2 * H;
  const r = await sweepRacing(f, clock, "shop.a", () => {
    const rec = readRec(f, "shop.main");
    writeRec(f, { ...rec, state: "ready", op: null, reason: null });
  });
  assert.deepEqual(r.actions.map((a) => [a.env, a.action]), [["shop.a", "stopped"]]);
  assert.equal(readRec(f, "shop.main").state, "ready", "the newer record stays");
});

test("a share extended after sweep listed, before it took the lock: it stays shared", async (t) => {
  const f = fixture(t, MANIFEST.replace("  caches: [redis]\n", "  caches: [redis]\n  class: synthetic\n"));
  const clock: Clock = { t: START };
  const http = async (url: string) => ({ ok: true, detail: url.startsWith("http://192.168.") ? "HTTP 401" : "HTTP 200" });
  assert.equal((await cli(f, ["up"], { clock })).code, 0);
  assert.equal((await cli(f, ["share", "--for", "20m"], { tty: true, env: { USER: "mathias" }, http, clock })).code, 0);
  clock.t += 21 * 60_000;
  const r = await sweepRacing(f, clock, "shop.main", () => {
    const rec = readRec(f, "shop.main");
    writeRec(f, { ...rec, share: { ...rec.share, until: new Date(clock.t + H).toISOString() } });
  });
  assert.deepEqual(r.actions, []);
  const rec = readRec(f, "shop.main");
  assert.equal(rec.bind.shared, true, "still bound off loopback");
  assert.notEqual(rec.share, null);
});

/** What a `start` that finished in between leaves: a fresh record. */
function restarted(f: Fixture, clock: Clock): void {
  const rec = readRec(f, "shop.main");
  writeRec(f, { ...rec, state: "ready", reason: null, updated: new Date(clock.t + 1).toISOString() });
}

test("reconcile: a record written again after it listed (a start finished) is not stopped on the old listing", async (t) => {
  const f = fixture(t);
  const clock: Clock = { t: START };
  assert.equal((await cli(f, ["up", "--for", "8h"], { clock })).code, 0);
  clock.t += H;
  for (const c of f.engine.containers.values()) c.state = "exited";
  const before = f.engine.calls.length;
  const r = await racing(f, "shop.main", () => restarted(f, clock), () => reconcile({ EVENT4U_ENVIRONMENT_HOME: f.home }, deps(f, { clock })));
  assert.deepEqual(r, []);
  assert.equal(readRec(f, "shop.main").state, "ready");
  assert.equal(f.engine.calls.slice(before).filter((c) => c.args.includes("stop")).length, 0, "the engine stopped nothing");
});

test("reconcile: a record written again after it listed is not overwritten as degraded", async (t) => {
  const f = fixture(t);
  const clock: Clock = { t: START };
  assert.equal((await cli(f, ["up", "--for", "8h"], { clock })).code, 0);
  (f.engine.containers.get("ae-shop-0-web-1") as { state: string }).state = "exited";
  const r = await racing(f, "shop.main", () => restarted(f, clock), () => reconcile({ EVENT4U_ENVIRONMENT_HOME: f.home }, deps(f, { clock })));
  assert.deepEqual(r, []);
  assert.equal(readRec(f, "shop.main").state, "ready", "the newer record stays");
});

test("reconcile: a degraded write never waits on a held lock (every status runs it; the window reads with 10 s)", async (t) => {
  const f = fixture(t);
  const clock: Clock = { t: START };
  assert.equal((await cli(f, ["up", "--for", "8h"], { clock })).code, 0);
  (f.engine.containers.get("ae-shop-0-web-1") as { state: string }).state = "exited";
  const lock = path.join(f.home, "environments", "shop.main.lock");
  fs.writeFileSync(lock, `${process.pid} held-by-test`, { flag: "wx" });
  const began = Date.now();
  let r;
  try {
    r = await reconcile({ EVENT4U_ENVIRONMENT_HOME: f.home }, deps(f, { clock }));
  } finally {
    fs.rmSync(lock, { force: true });
  }
  assert.ok(Date.now() - began < 2_000, `reconcile waited ${Date.now() - began} ms on the lock`);
  assert.deepEqual(r, [], "a busy environment is decided by the next round, not reported as an error");
  assert.equal(readRec(f, "shop.main").state, "ready");
});
