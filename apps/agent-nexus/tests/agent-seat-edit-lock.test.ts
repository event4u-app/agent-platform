// The agent seat record's edit lock (`agent-seat.json.edit`) waits out a lock
// Windows is still deleting.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { countUnderLock, CHILDREN, ROUNDS, onPlatform, pastEveryDeadline, refuseCreates, tempDir } from "./lock-wait-harness.js";

const { withEditLock, agentSeatFileIn, AGENT_SEAT_EDIT_SUFFIX } = await import("../src/agent-seat.js");
const MODULE = path.join(path.dirname(fileURLToPath(import.meta.url)), "../src/agent-seat.js");

test("edit lock: a lock being deleted on Windows (EPERM, EACCES) is waited out, and the edit runs", (t) => {
  const dir = tempDir(t, "asw-seat-edit-");
  const lock = agentSeatFileIn(dir) + AGENT_SEAT_EDIT_SUFFIX;
  const fake = refuseCreates("openSync", lock, ["EPERM", "EACCES", "EPERM"]);
  try {
    assert.equal(onPlatform("win32", () => withEditLock(dir, () => "ran")), "ran");
    assert.equal(fake.refused(), 3);
  } finally {
    fake.restore();
  }
});

test("edit lock: the same EPERM off Windows is a real error and is thrown", (t) => {
  const dir = tempDir(t, "asw-seat-edit-");
  const fake = refuseCreates("openSync", agentSeatFileIn(dir) + AGENT_SEAT_EDIT_SUFFIX, ["EPERM"]);
  try {
    assert.throws(() => onPlatform("linux", () => withEditLock(dir, () => "ran")), { code: "EPERM" });
  } finally {
    fake.restore();
  }
});

test("edit lock: a Windows delete that never ends gives up with the busy message at the deadline", (t) => {
  const dir = tempDir(t, "asw-seat-edit-");
  const fake = refuseCreates("openSync", agentSeatFileIn(dir) + AGENT_SEAT_EDIT_SUFFIX, Array(1000).fill("EPERM"));
  try {
    assert.throws(() => onPlatform("win32", () => pastEveryDeadline(() => withEditLock(dir, () => "ran"))), /being changed by another command/);
  } finally {
    fake.restore();
  }
});

test(`edit lock: ${CHILDREN} processes taking the lock at once lose no edit`, async (t) => {
  const dir = tempDir(t, "asw-seat-edit-");
  const n = await countUnderLock(MODULE, path.join(dir, "counter"), `m.withEditLock(${JSON.stringify(dir)}, work)`);
  assert.equal(n, CHILDREN * ROUNDS);
});
