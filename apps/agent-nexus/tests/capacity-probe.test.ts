import { test } from "node:test";
import assert from "node:assert/strict";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

import { Prober } from "../src/capacity/probe.js";

const HUNG = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../tests/fixtures/capacity/hung-probe.mjs");

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

async function gone(pid: number, ms = 2000): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (!alive(pid)) return true;
    await new Promise((r) => setTimeout(r, 20));
  }
  return !alive(pid);
}

test("probe: a hung probe answers nothing within 1 s and is ended, no process left", async () => {
  const p = new Prober();
  const t0 = Date.now();
  const out = await p.run(process.execPath, [HUNG]);
  const took = Date.now() - t0;
  assert.equal(out, null);
  assert.ok(took < 1000, `took ${took} ms`);
  assert.ok(p.lastPid !== null);
  assert.ok(await gone(p.lastPid!), `probe ${p.lastPid} still runs`);
  // The slot frees once the ended process is reaped.
  const end = Date.now() + 2000;
  while (p.busy && Date.now() < end) await new Promise((r) => setTimeout(r, 10));
  assert.equal(p.busy, false);
});

test("probe: at most one probe process alive at a time", async () => {
  const p = new Prober({ timeoutMs: 400 });
  const first = p.run(process.execPath, [HUNG]);
  assert.equal(p.busy, true);
  // A second call while the first runs starts nothing and answers nothing.
  assert.equal(await p.run(process.execPath, ["-e", "process.stdout.write('x')"]), null);
  assert.equal(p.spawned, 1);
  assert.equal(await first, null);
  assert.ok(await gone(p.lastPid!));
  // While the ended process is not reaped yet, still nothing new starts.
  assert.ok(p.spawned === 1);
});

test("probe: after a hang it backs off exponentially, and a success resets it", async () => {
  let now = 0;
  const p = new Prober({ timeoutMs: 300, baseBackoffMs: 1000, maxBackoffMs: 8000, now: () => now });
  const reaped = async () => {
    const end = Date.now() + 2000;
    while (p.busy && Date.now() < end) await new Promise((r) => setTimeout(r, 10));
  };
  assert.equal(await p.run(process.execPath, [HUNG]), null);
  await reaped();
  assert.equal(p.failures, 1);
  assert.equal(p.nextTryAt, 1000);
  // Inside the back-off nothing is started.
  now = 500;
  assert.equal(await p.run(process.execPath, ["-e", "process.stdout.write('ok')"]), null);
  assert.equal(p.spawned, 1);
  now = 1000;
  assert.equal(await p.run(process.execPath, [HUNG]), null);
  assert.equal(p.nextTryAt, 1000 + 2000, "the wait doubles");
  await reaped();
  now = 3000;
  assert.equal(await p.run(process.execPath, ["-e", "process.stdout.write('ok')"]), "ok");
  assert.equal(p.failures, 0);
  assert.equal(p.nextTryAt, 0);
});

test("probe: a command that fails or does not exist answers nothing", async () => {
  const p = new Prober({ baseBackoffMs: 0 });
  assert.equal(await p.run(process.execPath, ["-e", "process.exit(3)"]), null);
  assert.equal(await p.run(path.join(path.dirname(HUNG), "no-such-probe-binary"), []), null);
  assert.equal(p.busy, false);
});
