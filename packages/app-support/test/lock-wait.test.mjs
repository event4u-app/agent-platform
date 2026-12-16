// The one rule every lock loop uses for a create-exclusive open that fails while another process deletes the lock.
import assert from "node:assert/strict";
import { test } from "node:test";

import { beingReleased } from "../src/lock-wait.ts";

const err = (code) => Object.assign(new Error(code), { code });

test("on Windows, EPERM, EACCES and EBUSY are a lock being released", () => {
  for (const code of ["EPERM", "EACCES", "EBUSY"]) assert.equal(beingReleased(err(code), "win32"), true, code);
});

test("on Windows, a held lock (EEXIST) and other errors are not a release", () => {
  for (const code of ["EEXIST", "ENOENT", "ENOSPC", "EROFS", undefined]) assert.equal(beingReleased(err(code), "win32"), false, String(code));
});

test("elsewhere EPERM and EACCES are real errors, never waited out", () => {
  for (const platform of ["darwin", "linux", "freebsd"]) {
    for (const code of ["EPERM", "EACCES", "EBUSY", "EEXIST"]) assert.equal(beingReleased(err(code), platform), false, `${platform} ${code}`);
  }
});

test("a value that is not an error is not a release", () => {
  for (const v of [null, undefined, "EPERM", 42, {}]) assert.equal(beingReleased(v, "win32"), false, String(v));
});

test("without a platform it reads the running one", () => {
  assert.equal(beingReleased(err("EPERM")), process.platform === "win32");
});
