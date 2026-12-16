// A lock folder another process is deleting is refused by Windows with EPERM, EACCES or EBUSY, not EEXIST;
// withConfinedLock waits that out. Simulated here on every OS; the processes test is in the apps.
import assert from "node:assert/strict";
import * as fs from "node:fs";
import { createRequire, syncBuiltinESMExports } from "node:module";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";

import { confineDir } from "../src/plain-dir.ts";
import { withConfinedLock } from "../src/plain-read.ts";

const cjsFs = createRequire(import.meta.url)("node:fs");

function failMkdirs(codes, platform, t) {
  const orig = cjsFs.mkdirSync;
  const realPlatform = Object.getOwnPropertyDescriptor(process, "platform");
  let seen = 0;
  cjsFs.mkdirSync = (dir, ...rest) => {
    if (path.basename(String(dir)) === "x.lock" && seen < codes.length) {
      const e = new Error(`${codes[seen]}: operation not permitted, mkdir '${dir}'`);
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

function folder(t) {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "as-clock-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return confineDir(root, ["store"], (d) => `${d} is not a plain folder`);
}

test("withConfinedLock waits out a lock folder being deleted, as Windows reports it, then takes it", (t) => {
  const c = folder(t);
  const f = failMkdirs(["EPERM", "EACCES", "EBUSY", "EPERM"], "win32", t);
  assert.equal(withConfinedLock(c, "x", () => "ran", 5_000), "ran");
  assert.equal(f.seen(), 4);
  assert.equal(fs.existsSync(path.join(c.dir, "x.lock")), false);
});

test("withConfinedLock throws EPERM where it is a real error (not Windows)", (t) => {
  const c = folder(t);
  failMkdirs(["EPERM"], "linux", t);
  assert.throws(() => withConfinedLock(c, "x", () => "ran", 5_000), (e) => e.code === "EPERM");
});

test("withConfinedLock ends in an error, not a hang, when the delete never finishes", (t) => {
  const c = folder(t);
  failMkdirs(Array(100_000).fill("EBUSY"), "win32", t);
  assert.throws(() => withConfinedLock(c, "x", () => "ran", 150), (e) => /being removed|timed out waiting/.test(e.message));
});
