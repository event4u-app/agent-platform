// `withLock` (`<file>.agent-switch.lock`) waits out a lock Windows is still
// deleting.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { countUnderLock, CHILDREN, ROUNDS, onPlatform, refuseCreates, tempDir } from "./lock-wait-harness.js";

const { withLock } = await import("../src/claude-settings.js");
const MODULE = path.join(path.dirname(fileURLToPath(import.meta.url)), "../src/claude-settings.js");

test("withLock: a lock being deleted on Windows (EPERM, EACCES) is waited out, and fn runs", (t) => {
  const file = path.join(tempDir(t, "asw-cs-lock-"), "settings.json");
  const fake = refuseCreates("openSync", `${file}.agent-switch.lock`, ["EPERM", "EACCES", "EPERM"]);
  try {
    assert.equal(onPlatform("win32", () => withLock(file, () => 42)), 42);
    assert.equal(fake.refused(), 3);
  } finally {
    fake.restore();
  }
});

test("withLock: the same EPERM off Windows is a real error and is thrown", (t) => {
  const file = path.join(tempDir(t, "asw-cs-lock-"), "settings.json");
  const fake = refuseCreates("openSync", `${file}.agent-switch.lock`, ["EPERM"]);
  try {
    assert.throws(() => onPlatform("linux", () => withLock(file, () => 42)), { code: "EPERM" });
  } finally {
    fake.restore();
  }
});

test(`withLock: ${CHILDREN} processes taking the lock at once lose no change`, async (t) => {
  const dir = tempDir(t, "asw-cs-lock-");
  const n = await countUnderLock(MODULE, path.join(dir, "counter"), `m.withLock(${JSON.stringify(path.join(dir, "settings.json"))}, work)`);
  assert.equal(n, CHILDREN * ROUNDS);
});
