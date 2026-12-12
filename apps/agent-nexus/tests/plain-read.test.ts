// The read and lock side of the store-root helpers (src/plain-read.ts).
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { createRequire, syncBuiltinESMExports } from "node:module";

import { existingConfined, listConfined, readConfinedText, removeConfined, withConfinedLock } from "../src/plain-read.js";

const nodeFs = createRequire(import.meta.url)("node:fs") as typeof fs;
const realTmp = (prefix: string) => fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
const msg = (d: string) => `${d} is a link`;

test("existingConfined: creates nothing, refuses a linked part, finds a plain folder", () => {
  const root = realTmp("plain-read-");
  assert.equal(existingConfined(root, ["a", "b"], msg), null);
  assert.equal(fs.existsSync(path.join(root, "a")), false, "a lookup creates nothing");
  fs.mkdirSync(path.join(root, "a", "b"), { recursive: true });
  assert.equal(existingConfined(root, ["a", "b"], msg)?.dir, path.join(root, "a", "b"));
  const elsewhere = realTmp("plain-read-out-");
  fs.mkdirSync(path.join(elsewhere, "b"));
  fs.writeFileSync(path.join(elsewhere, "b", "x.json"), "outside");
  fs.rmSync(path.join(root, "a"), { recursive: true });
  fs.symlinkSync(elsewhere, path.join(root, "a"), "junction");
  assert.equal(existingConfined(root, ["a", "b"], msg), null);
  assert.equal(existingConfined(root, ["..", "b"], msg), null);
});

test("listConfined, readConfinedText, removeConfined: nothing behind a folder swapped for a link after the check", () => {
  const root = realTmp("plain-read-");
  const dir = path.join(root, "store");
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, "x.json"), "inside");
  const c = existingConfined(root, ["store"], msg)!;
  assert.equal(readConfinedText(c, "x.json"), "inside");
  assert.deepEqual(listConfined(c), ["x.json"]);
  const elsewhere = realTmp("plain-read-out-");
  fs.writeFileSync(path.join(elsewhere, "x.json"), "outside");
  fs.renameSync(dir, `${dir}.moved`);
  fs.symlinkSync(elsewhere, dir, "junction");
  assert.deepEqual(listConfined(c), []);
  assert.equal(readConfinedText(c, "x.json"), null);
  assert.equal(removeConfined(c, "x.json"), false);
  assert.equal(fs.readFileSync(path.join(elsewhere, "x.json"), "utf8"), "outside", "nothing removed behind the link");
});

test("readConfinedText: a link at the name and a file over the cap read as nothing", () => {
  const root = realTmp("plain-read-");
  fs.mkdirSync(path.join(root, "store"));
  const outside = path.join(realTmp("plain-read-out-"), "secret.json");
  fs.writeFileSync(outside, "outside");
  fs.symlinkSync(outside, path.join(root, "store", "x.json"));
  fs.writeFileSync(path.join(root, "store", "big.json"), "x".repeat(100));
  const c = existingConfined(root, ["store"], msg)!;
  assert.equal(readConfinedText(c, "x.json"), null);
  assert.equal(readConfinedText(c, "big.json", 99), null);
  assert.equal(readConfinedText(c, "big.json", 100), "x".repeat(100));
});

test("withConfinedLock: a lock that never clears (a dangling link at its name) times out instead of spinning", () => {
  const root = realTmp("plain-read-");
  fs.mkdirSync(path.join(root, "store"));
  fs.symlinkSync(path.join(root, "nowhere"), path.join(root, "store", "s.lock"), "junction");
  const c = existingConfined(root, ["store"], msg)!;
  const t0 = Date.now();
  assert.throws(() => withConfinedLock(c, "s", () => 1, 200), /timed out/);
  assert.ok(Date.now() - t0 < 5_000);
});

test("withConfinedLock: a lock made while the folder was swapped is taken back and nothing runs", () => {
  const root = realTmp("plain-read-");
  const dir = path.join(root, "store");
  fs.mkdirSync(dir);
  const c = existingConfined(root, ["store"], msg)!;
  const elsewhere = realTmp("plain-read-out-");
  // The swap lands between the folder check and the lock's mkdir: stage it from the first mkdir call.
  const realMkdir = nodeFs.mkdirSync;
  let swapped = false;
  nodeFs.mkdirSync = ((p: fs.PathLike, o?: fs.MakeDirectoryOptions) => {
    if (!swapped && String(p).endsWith("s.lock")) {
      swapped = true;
      fs.renameSync(dir, `${dir}.moved`);
      fs.symlinkSync(elsewhere, dir, "junction");
    }
    return realMkdir(p, o);
  }) as typeof fs.mkdirSync;
  syncBuiltinESMExports();
  let ran = false;
  try {
    assert.throws(() => withConfinedLock(c, "s", () => (ran = true)), /changed/);
  } finally {
    nodeFs.mkdirSync = realMkdir;
    syncBuiltinESMExports();
  }
  assert.ok(swapped);
  assert.equal(ran, false);
  assert.deepEqual(fs.readdirSync(elsewhere), [], "no lock left behind the link");
});
