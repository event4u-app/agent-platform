// remote.json's lock (`<file>.lock`) and its replace wait out a file Windows is
// still deleting or holding open.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import { createRequire, syncBuiltinESMExports } from "node:module";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { countUnderLock, CHILDREN, ROUNDS, onPlatform, pastEveryDeadline, refuseCreates, tempDir } from "./lock-wait-harness.js";

const { withRemoteLock, replaceRetrying } = await import("../src/remote.js");
const MODULE = path.join(path.dirname(fileURLToPath(import.meta.url)), "../src/remote.js");

test("remote lock: a lock being deleted on Windows (EPERM, EACCES, EBUSY) is waited out, and fn runs", (t) => {
  const file = path.join(tempDir(t, "asw-remote-lock-"), "remote.json");
  const fake = refuseCreates("openSync", `${file}.lock`, ["EPERM", "EACCES", "EBUSY"]);
  try {
    assert.equal(onPlatform("win32", () => withRemoteLock(file, () => "ran")), "ran");
    assert.equal(fake.refused(), 3);
    assert.equal(fs.existsSync(`${file}.lock`), false, "released after fn");
  } finally {
    fake.restore();
  }
});

test("remote lock: the same EPERM off Windows is a real error and is thrown", (t) => {
  const file = path.join(tempDir(t, "asw-remote-lock-"), "remote.json");
  for (const platform of ["linux", "darwin"] as const) {
    const fake = refuseCreates("openSync", `${file}.lock`, ["EPERM"]);
    try {
      assert.throws(() => onPlatform(platform, () => withRemoteLock(file, () => "ran")), { code: "EPERM" }, platform);
    } finally {
      fake.restore();
    }
  }
});

test("remote lock: a Windows delete that never ends gives up with the busy message at the deadline", (t) => {
  const file = path.join(tempDir(t, "asw-remote-lock-"), "remote.json");
  const fake = refuseCreates("openSync", `${file}.lock`, Array(1000).fill("EPERM"));
  try {
    assert.throws(() => onPlatform("win32", () => pastEveryDeadline(() => withRemoteLock(file, () => "ran"))), /remote\.json is being changed by another agent-nexus; try again/);
  } finally {
    fake.restore();
  }
});

test("replaceRetrying: a target held open on Windows (EBUSY) is retried; off Windows it throws and drops the temp file", (t) => {
  const dir = tempDir(t, "asw-remote-lock-");
  const file = path.join(dir, "remote.json");
  const cjsFs = createRequire(import.meta.url)("node:fs") as Record<string, (...a: unknown[]) => unknown>;
  const orig = cjsFs.renameSync!;
  let refusals = 0;
  cjsFs.renameSync = (...a: unknown[]) => {
    if (a[1] === file && refusals > 0) {
      refusals--;
      throw Object.assign(new Error("EBUSY"), { code: "EBUSY" });
    }
    return orig(...a);
  };
  syncBuiltinESMExports();
  try {
    fs.writeFileSync(`${file}.a.tmp`, "a");
    refusals = 2;
    onPlatform("win32", () => replaceRetrying(`${file}.a.tmp`, file));
    assert.equal(fs.readFileSync(file, "utf8"), "a");
    fs.writeFileSync(`${file}.b.tmp`, "b");
    refusals = 1;
    assert.throws(() => onPlatform("linux", () => replaceRetrying(`${file}.b.tmp`, file)), { code: "EBUSY" });
    assert.equal(fs.readFileSync(file, "utf8"), "a");
    assert.deepEqual(fs.readdirSync(dir), ["remote.json"], "the temp file is dropped");
  } finally {
    cjsFs.renameSync = orig;
    syncBuiltinESMExports();
  }
});

test(`remote lock: ${CHILDREN} processes taking the lock at once lose no change`, async (t) => {
  const dir = tempDir(t, "asw-remote-lock-");
  const n = await countUnderLock(MODULE, path.join(dir, "counter"), `m.withRemoteLock(${JSON.stringify(path.join(dir, "remote.json"))}, work)`);
  assert.equal(n, CHILDREN * ROUNDS);
});
