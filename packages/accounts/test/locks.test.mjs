// Moved with src/locks.ts from both products. Temp dirs only; no real Claude
// Code process and no real home.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import { createRequire, syncBuiltinESMExports } from "node:module";
import * as path from "node:path";

import { withFileLockSync, withProperLock } from "../src/locks.ts";

function tmpTarget() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "accounts-lock-"));
  const target = path.join(dir, "home");
  return { dir, target, lockDir: `${target}.lock` };
}

test("withProperLock holds the lock during fn and releases it after", async () => {
  const { dir, target, lockDir } = tmpTarget();
  try {
    let heldDuringFn = false;
    const result = await withProperLock(target, () => {
      heldDuringFn = fs.existsSync(lockDir);
      return 42;
    });
    assert.equal(result, 42);
    assert.equal(heldDuringFn, true);
    assert.equal(fs.existsSync(lockDir), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("withProperLock releases the lock even when fn throws", async () => {
  const { dir, target, lockDir } = tmpTarget();
  try {
    await assert.rejects(
      withProperLock(target, () => {
        throw new Error("boom");
      }),
      /boom/,
    );
    assert.equal(fs.existsSync(lockDir), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("withProperLock takes over a stale lock (mtime older than 10s)", async () => {
  const { dir, target, lockDir } = tmpTarget();
  try {
    fs.mkdirSync(lockDir);
    const old = new Date(Date.now() - 20_000);
    fs.utimesSync(lockDir, old, old);
    let ran = false;
    await withProperLock(target, () => {
      ran = true;
    });
    assert.equal(ran, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("withProperLock times out against a fresh, held lock", async () => {
  const { dir, target, lockDir } = tmpTarget();
  try {
    fs.mkdirSync(lockDir);
    await assert.rejects(withProperLock(target, () => undefined, 300), /timed out waiting for Claude Code's lock/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("withFileLockSync holds the lock during fn, releases it after and on throw", () => {
  const { dir, target, lockDir } = tmpTarget();
  try {
    assert.equal(withFileLockSync(target, () => fs.existsSync(lockDir)), true);
    assert.equal(fs.existsSync(lockDir), false);
    assert.throws(() => withFileLockSync(target, () => { throw new Error("boom"); }), /boom/);
    assert.equal(fs.existsSync(lockDir), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("withFileLockSync takes over a stale lock and times out against a fresh one", () => {
  const { dir, target, lockDir } = tmpTarget();
  try {
    fs.mkdirSync(lockDir);
    const old = new Date(Date.now() - 20_000);
    fs.utimesSync(lockDir, old, old);
    assert.equal(withFileLockSync(target, () => 7), 7);
    fs.mkdirSync(lockDir);
    assert.throws(() => withFileLockSync(target, () => undefined, 100), /timed out waiting for the lock/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// A lock folder another process is deleting is refused by Windows with EPERM, EACCES or EBUSY, not EEXIST.
const cjsFs = createRequire(import.meta.url)("node:fs");

function failMkdirs(target, codes, platform, t) {
  const orig = cjsFs.mkdirSync;
  const realPlatform = Object.getOwnPropertyDescriptor(process, "platform");
  let seen = 0;
  cjsFs.mkdirSync = (dir, ...rest) => {
    if (dir === target && seen < codes.length) {
      const e = new Error(`${codes[seen]}: operation not permitted, mkdir '${target}'`);
      e.code = codes[seen++];
      throw e;
    }
    return orig(dir, ...rest);
  };
  syncBuiltinESMExports();
  Object.defineProperty(process, "platform", { value: platform, configurable: true });
  t.after(() => {
    cjsFs.mkdirSync = orig;
    syncBuiltinESMExports();
    Object.defineProperty(process, "platform", realPlatform);
  });
  return { seen: () => seen };
}

for (const [name, run] of [
  ["withProperLock", (target, fn, ms) => withProperLock(target, fn, ms)],
  ["withFileLockSync", async (target, fn, ms) => withFileLockSync(target, fn, ms)],
]) {
  test(`${name} waits out a lock folder being deleted, as Windows reports it, then takes it`, async (t) => {
    const { dir, target, lockDir } = tmpTarget();
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const f = failMkdirs(lockDir, ["EPERM", "EACCES", "EBUSY", "EPERM"], "win32", t);
    assert.equal(await run(target, () => "ran", 5_000), "ran");
    assert.equal(f.seen(), 4);
    assert.equal(fs.existsSync(lockDir), false);
  });

  test(`${name} throws EPERM where it is a real error (not Windows)`, async (t) => {
    const { dir, target, lockDir } = tmpTarget();
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    failMkdirs(lockDir, ["EPERM"], "linux", t);
    await assert.rejects(run(target, () => "ran", 5_000), (e) => e.code === "EPERM");
  });

  test(`${name} ends in an error, not a hang, when the delete never finishes`, async (t) => {
    const { dir, target, lockDir } = tmpTarget();
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    failMkdirs(lockDir, Array(100_000).fill("EBUSY"), "win32", t);
    await assert.rejects(run(target, () => "ran", 150), (e) => e.code === "EBUSY" || /timed out/.test(e.message));
  });
}
