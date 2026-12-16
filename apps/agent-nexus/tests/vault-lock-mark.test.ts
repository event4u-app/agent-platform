// environment-repository 5.5m: SQLite opens a vault lock by a path it builds (`getcwd` and the name), so a lock folder
// swapped and put back within that open can leave the lock on another file while the entry checked afterwards is the
// right one. Each lock file carries a mark in its SQLite header, written through a checked descriptor and only read by
// SQLite: a lock taken on a file without this mark is refused, and that file is never written.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { syncBuiltinESMExports } from "node:module";

import type { Store } from "../src/store/store.js";
import { openDriverSync } from "../src/store/driver.js";
import { vaultLockFile, vaultRestore } from "../src/library.js";
import { nodeFs, realTmp } from "./step-sweep.js";
import { KEY, seeded, skip, withStore } from "./vault-sweep.js";

const header = (file: string) => {
  const b = Buffer.alloc(72);
  const fd = fs.openSync(file, "r");
  try {
    fs.readSync(fd, b, 0, 72, 0);
  } finally {
    fs.closeSync(fd);
  }
  return { magic: b.subarray(0, 15).toString("latin1"), mark: b.readInt32BE(60), kind: b.readUInt32BE(68) };
};

/** Another SQLite database with a row of its own: what a link or a swap would put in front of SQLite. */
function foreignDb(dir: string): string {
  const file = path.join(dir, "theirs.db");
  const d = openDriverSync(file);
  d.exec("CREATE TABLE t (v TEXT); INSERT INTO t VALUES ('theirs')");
  d.close();
  return file;
}

const lockOf = (store: Store, root: string) => vaultLockFile(store, root, "claude", "work");

test("5.5m: a lock file made before marks (empty) is marked on its next use, and the lock still works", { skip }, async () => {
  await withStore((store) => {
    const root = realTmp("nx-vmark-legacy-");
    const lock = lockOf(store, root);
    fs.mkdirSync(path.dirname(lock), { recursive: true });
    fs.writeFileSync(lock, "");
    const files = seeded(store, root);
    const h = header(lock);
    assert.deepEqual([h.magic, h.kind], ["SQLite format 3", 0x4e584c4b]);
    assert.equal(fs.statSync(lock).size, 4096);
    fs.rmSync(files.transcript);
    vaultRestore(store, KEY, files);
    assert.ok(fs.existsSync(files.transcript), "the restore ran under the marked lock");
    assert.equal(header(lock).mark, h.mark, "the mark is written once");
  });
});

test("5.5m: a file at the lock's name that is not a vault lock is refused and left as it was", { skip }, async () => {
  await withStore((store) => {
    const root = realTmp("nx-vmark-foreign-");
    const files = seeded(store, root);
    const lock = lockOf(store, root);
    fs.rmSync(lock);
    fs.copyFileSync(foreignDb(realTmp("nx-vmark-theirs-")), lock);
    const before = fs.readFileSync(lock);
    fs.rmSync(files.transcript);
    assert.throws(() => vaultRestore(store, KEY, files), /is not a vault lock/);
    assert.ok(!fs.existsSync(files.transcript), "nothing was restored");
    assert.ok(fs.readFileSync(lock).equals(before), "the file at the lock's name was written");
  });
});

// Windows: SQLite opens without FILE_SHARE_DELETE, so the file it holds cannot be renamed away and this swap cannot happen.
const swapSkip = skip || (process.platform === "win32" ? "Windows refuses to rename a file SQLite holds open" : false);

test("5.5m: SQLite holding another file than the checked entry (swapped in for the open, put back after) is refused; that file is never written", { skip: swapSkip }, async () => {
  await withStore((store) => {
    const root = realTmp("nx-vmark-swap-");
    const files = seeded(store, root);
    const lock = lockOf(store, root);
    const name = path.basename(lock);
    const theirs = foreignDb(realTmp("nx-vmark-theirs-"));
    const theirBytes = fs.readFileSync(theirs);
    const realOpen = nodeFs.openSync;
    const realClose = nodeFs.closeSync;
    const realLstat = nodeFs.lstatSync;
    let markFd: number | null = null;
    let phase = "before" as "before" | "swapped" | "back";
    // The lock folder is the working directory while these run: plain names act in it.
    (nodeFs as { openSync: unknown }).openSync = function (this: unknown, p: fs.PathLike, ...rest: unknown[]) {
      const fd = (realOpen as (...a: unknown[]) => number).call(this, p, ...rest);
      if (phase === "before" && String(p) === name) markFd = fd;
      return fd;
    };
    (nodeFs as { closeSync: unknown }).closeSync = function (this: unknown, fd: number) {
      (realClose as (fd: number) => void).call(this, fd);
      // Right after the mark was read, before SQLite opens the name: another database takes the name.
      if (phase === "before" && fd === markFd) {
        fs.renameSync(name, `${name}.ours`);
        fs.copyFileSync(theirs, name);
        phase = "swapped";
      }
    };
    (nodeFs as { lstatSync: unknown }).lstatSync = function (this: unknown, p: fs.PathLike, ...rest: unknown[]) {
      // Once SQLite holds the other file, at the check of the entry: the lock file is back under its name.
      if (phase === "swapped" && String(p) === name) {
        fs.renameSync(name, `${name}.theirs`);
        fs.renameSync(`${name}.ours`, name);
        phase = "back";
      }
      return (realLstat as (...a: unknown[]) => unknown).call(this, p, ...rest);
    };
    syncBuiltinESMExports();
    fs.rmSync(files.transcript);
    let error: unknown = null;
    try {
      vaultRestore(store, KEY, files);
    } catch (e) {
      error = e;
    } finally {
      (nodeFs as { openSync: unknown }).openSync = realOpen;
      (nodeFs as { closeSync: unknown }).closeSync = realClose;
      (nodeFs as { lstatSync: unknown }).lstatSync = realLstat;
      syncBuiltinESMExports();
    }
    assert.equal(phase, "back", "the swap around SQLite's open never happened");
    assert.match(String((error as Error | null)?.message), /the lock SQLite took is not on/);
    assert.ok(!fs.existsSync(files.transcript), "the restore ran under a lock on another file");
    assert.ok(fs.readFileSync(`${lock}.theirs`).equals(theirBytes), "the other database was written");
  });
});
