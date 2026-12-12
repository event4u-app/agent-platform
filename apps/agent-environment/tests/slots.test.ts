// Slots under contention: separate processes reserving at once get distinct
// slots; a lock held by a live process is waited for and then refused; one
// whose process is gone is taken over.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import { withLock } from "../src/home.js";
import { listSlots, releaseSlot, reserveSlot } from "../src/slots.js";
import { tempDir } from "./helpers.js";

const SLOTS = pathToFileURL(path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "src", "slots.js")).href;

function reserveIn(home: string, id: string): Promise<string> {
  const script = `const { reserveSlot } = await import(${JSON.stringify(SLOTS)}); process.stdout.write(String(await reserveSlot({ EVENT4U_ENVIRONMENT_HOME: ${JSON.stringify(home)} }, ${JSON.stringify(id)}, new Date())));`;
  return new Promise((resolve, reject) => {
    const c = spawn(process.execPath, ["--input-type=module", "-e", script], { stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    let err = "";
    c.stdout.on("data", (d) => (out += d));
    c.stderr.on("data", (d) => (err += d));
    c.on("close", (code) => (code === 0 ? resolve(out) : reject(new Error(err))));
  });
}

test("eight processes reserving at once get eight distinct slots", async (t) => {
  const home = path.join(tempDir(t), "home");
  const got = await Promise.all(Array.from({ length: 8 }, (_, i) => reserveIn(home, `shop.t${i}`)));
  assert.deepEqual(got.map(Number).sort((a, b) => a - b), [0, 1, 2, 3, 4, 5, 6, 7]);
  assert.equal(listSlots({ EVENT4U_ENVIRONMENT_HOME: home }).length, 8);
});

test("a slot stays with its environment and is released only on request; the lowest free one is reused", async (t) => {
  const env = { EVENT4U_ENVIRONMENT_HOME: path.join(tempDir(t), "home") };
  const now = new Date();
  assert.equal(await reserveSlot(env, "a.main", now), 0);
  assert.equal(await reserveSlot(env, "b.main", now), 1);
  assert.equal(await reserveSlot(env, "a.main", now), 0, "the same environment keeps its slot");
  assert.equal(await releaseSlot(env, "a.main"), true);
  assert.equal(await releaseSlot(env, "a.main"), false);
  assert.equal(await reserveSlot(env, "c.main", now), 0);
});

test("a lock held by a live process is refused with exit 3 after the wait; a dead holder's lock is taken over", async (t) => {
  const dir = tempDir(t);
  const lock = path.join(dir, "x.lock");
  const holder = spawn(process.execPath, ["-e", "setTimeout(() => {}, 30000)"], { stdio: "ignore" });
  t.after(() => holder.kill());
  fs.writeFileSync(lock, `${holder.pid} token`);
  await assert.rejects(
    withLock(lock, { what: "the thing", waitMs: 200 }, () => "ran"),
    (e: any) => e.exit === 3 && /held by process/.test(e.message),
  );
  const dead = spawnSync(process.execPath, ["-e", "process.stdout.write(String(process.pid))"], { encoding: "utf8" }).stdout;
  fs.writeFileSync(lock, `${dead} token`);
  assert.equal(await withLock(lock, { what: "the thing", waitMs: 200 }, () => "ran"), "ran");
  assert.equal(fs.existsSync(lock), false, "released after the work");
});

test("a lock file still empty (its creator has not written its pid yet) is waited for, not taken over; an old empty one is", async (t) => {
  const dir = tempDir(t);
  const lock = path.join(dir, "x.lock");
  fs.writeFileSync(lock, "");
  await assert.rejects(
    withLock(lock, { what: "the thing", waitMs: 200 }, () => "ran"),
    (e: any) => e.exit === 3,
    "an empty lock is being written by its creator; taking it over hands out the same slot twice",
  );
  const old = new Date(Date.now() - 60_000);
  fs.utimesSync(lock, old, old);
  assert.equal(await withLock(lock, { what: "the thing", waitMs: 200 }, () => "ran"), "ran");
});
