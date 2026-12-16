// The crowd store's lock folder (`<file>.lock`) waits out a lock Windows is
// still deleting. Crowd runs are refused on Windows elsewhere; the lock waits
// all the same.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { countUnderLock, CHILDREN, ROUNDS, onPlatform, pastEveryDeadline, refuseCreates, tempDir } from "./lock-wait-harness.js";

const { withCrowd } = await import("../src/crowd-runs.js");
const MODULE = path.join(path.dirname(fileURLToPath(import.meta.url)), "../src/crowd-runs.js");

test("crowd lock: a lock folder being deleted on Windows (EPERM, EACCES) is waited out, and the change runs", (t) => {
  const file = path.join(tempDir(t, "asw-crowd-lock-"), "crowd-runs.json");
  const fake = refuseCreates("mkdirSync", `${file}.lock`, ["EPERM", "EACCES", "EPERM"]);
  try {
    assert.equal(onPlatform("win32", () => withCrowd(file, () => "ran")), "ran");
    assert.equal(fake.refused(), 3);
    assert.equal(fs.existsSync(`${file}.lock`), false, "released after the change");
  } finally {
    fake.restore();
  }
});

test("crowd lock: the same EPERM off Windows is a real error and is thrown", (t) => {
  const file = path.join(tempDir(t, "asw-crowd-lock-"), "crowd-runs.json");
  const fake = refuseCreates("mkdirSync", `${file}.lock`, ["EPERM"]);
  try {
    assert.throws(() => onPlatform("linux", () => withCrowd(file, () => "ran")), { code: "EPERM" });
  } finally {
    fake.restore();
  }
});

test("crowd lock: a Windows delete that never ends gives up with the timeout message at the deadline", (t) => {
  const file = path.join(tempDir(t, "asw-crowd-lock-"), "crowd-runs.json");
  const fake = refuseCreates("mkdirSync", `${file}.lock`, Array(1000).fill("EPERM"));
  try {
    assert.throws(() => onPlatform("win32", () => pastEveryDeadline(() => withCrowd(file, () => "ran"))), /timed out waiting for the lock/);
  } finally {
    fake.restore();
  }
});

test(`crowd lock: ${CHILDREN} processes taking the lock at once lose no change`, async (t) => {
  const dir = tempDir(t, "asw-crowd-lock-");
  const n = await countUnderLock(MODULE, path.join(dir, "counter"), `m.withCrowd(${JSON.stringify(path.join(dir, "crowd-runs.json"))}, work)`);
  assert.equal(n, CHILDREN * ROUNDS);
});
