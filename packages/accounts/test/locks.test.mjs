// Moved with src/locks.ts from both products. Temp dirs only; no real Claude
// Code process and no real home.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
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
