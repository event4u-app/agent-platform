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
  let tried = false;
  nodeFs.mkdirSync = ((p: fs.PathLike, o?: fs.MakeDirectoryOptions) => {
    if (!tried && String(p).endsWith("s.lock")) {
      tried = true;
      try {
        fs.renameSync(dir, `${dir}.moved`);
      } catch (e) {
        // The lock is made inside the folder held, and Windows refuses to rename a held folder: the swap cannot happen.
        if (process.platform === "win32" && ["EPERM", "EBUSY", "EACCES"].includes((e as NodeJS.ErrnoException).code ?? "")) return realMkdir(p, o);
        throw e;
      }
      swapped = true;
      fs.symlinkSync(elsewhere, dir, "junction");
    }
    return realMkdir(p, o);
  }) as typeof fs.mkdirSync;
  syncBuiltinESMExports();
  let ran = false;
  try {
    if (process.platform === "win32") withConfinedLock(c, "s", () => (ran = true));
    else assert.throws(() => withConfinedLock(c, "s", () => (ran = true)), /changed/);
  } finally {
    nodeFs.mkdirSync = realMkdir;
    syncBuiltinESMExports();
  }
  assert.ok(tried);
  assert.equal(ran, !swapped);
  assert.deepEqual(fs.readdirSync(elsewhere), [], "no lock left behind the link");
});

test("withConfinedLock (5.5k): the folder swapped for a link before or after any step of taking, holding and releasing the lock leaves nothing behind the link", async () => {
  const { sweep, seedEmpty } = await import("./step-sweep.js");
  const store = (root: string) => path.join(root, "store");
  const r = sweep(
    (root) => fs.mkdirSync(store(root)),
    store,
    (root) => {
      const c = existingConfined(root, ["store"], msg);
      if (c) withConfinedLock(c, "s", () => fs.lstatSync(store(root)), 300);
    },
    // A stale lock of the same name behind the link: a removal by path there would show.
    (victim) => {
      seedEmpty("s.lock")(victim);
      const old = new Date(Date.now() - 60_000);
      fs.utimesSync(path.join(victim, "s.lock"), old, old);
    },
  );
  assert.ok(r.swaps > 0, `${r.steps} steps`);
  assert.deepEqual(r.changes, []);
});

test("withConfinedLock (5.5k): a holder whose lock was taken over learns it from held(), and freshen() never touches the newer lock", () => {
  const root = realTmp("plain-read-");
  fs.mkdirSync(path.join(root, "store"));
  const c = existingConfined(root, ["store"], msg)!;
  const lockDir = path.join(root, "store", "s.lock");
  withConfinedLock(c, "s", (lock) => {
    assert.equal(lock.held(), true);
    assert.equal(lock.freshen(), true);
    // Another taker judged it stale, removed it and made its own (a folder made while ours was still there, so its
    // inode differs even where the file system reuses a removed folder's inode).
    fs.mkdirSync(`${lockDir}.next`);
    fs.rmdirSync(lockDir);
    fs.renameSync(`${lockDir}.next`, lockDir);
    const old = new Date(Date.now() - 60_000);
    fs.utimesSync(lockDir, old, old);
    assert.equal(lock.held(), false);
    assert.equal(lock.freshen(), false);
    assert.ok(Date.now() - fs.statSync(lockDir).mtimeMs > 30_000, "the newer lock's time is left alone");
  });
  assert.ok(fs.existsSync(lockDir), "the release leaves the newer lock");
});
