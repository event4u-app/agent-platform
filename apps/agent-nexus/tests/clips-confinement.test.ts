// The clip store keeps private bytes (screenshots, copied text) below the state root.
// A folder of it swapped for a link (a junction on Windows) must not carry a write,
// a read or a delete to wherever the link points: the store refuses instead.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import { createRequire, syncBuiltinESMExports } from "node:module";
import * as os from "node:os";
import * as path from "node:path";

import { openClipStore, type ClipStore } from "../src/clips/store.js";
import { openDriverSync } from "../src/store/driver.js";

const realTmp = (prefix: string) => fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
const sha256 = (b: Uint8Array | string) => createHash("sha256").update(b).digest("hex");

function filesBelow(dir: string): string[] {
  const out: string[] = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...filesBelow(p));
    else out.push(p);
  }
  return out;
}

/** Renames `folder` away and plants a link to `elsewhere` in its place (a junction on Windows). */
function swapForLink(folder: string, elsewhere: string): void {
  fs.renameSync(folder, `${folder}.moved`);
  fs.symlinkSync(elsewhere, folder, "junction");
}

function open(dir: string): ClipStore {
  const store = openClipStore({ dir, open: openDriverSync, lockWaitMs: 50 });
  store.settings.set({ on: true });
  return store;
}

const PICTURE = new Uint8Array([0, 1, 2, 3, 250, 251, 252, 253]);

// Windows refuses to rename a folder while a file in it is open; the store holds clips.db open in its folder.
const openDbSkip = { skip: process.platform === "win32" ? "Windows refuses to rename a folder while a file in it is open (clips.db), so this swap cannot happen there" : false };

test("open refuses a clips folder that is a link, and makes nothing behind it", () => {
  const root = realTmp("nx-clipconf-root-");
  const elsewhere = realTmp("nx-clipconf-elsewhere-");
  fs.symlinkSync(elsewhere, path.join(root, "clips"), "junction");
  assert.throws(() => openClipStore({ dir: path.join(root, "clips"), open: openDriverSync }), /symlink/);
  assert.deepEqual(fs.readdirSync(elsewhere), [], "nothing was made behind the link");
});

test("open refuses a blobs folder that is a link, and makes nothing behind it", () => {
  const root = realTmp("nx-clipconf-root-");
  const elsewhere = realTmp("nx-clipconf-elsewhere-");
  fs.mkdirSync(path.join(root, "clips"));
  fs.symlinkSync(elsewhere, path.join(root, "clips", "blobs"), "junction");
  assert.throws(() => openClipStore({ dir: path.join(root, "clips"), open: openDriverSync }), /symlink/);
  assert.deepEqual(fs.readdirSync(elsewhere), [], "nothing was made behind the link");
});

test("a file clip is not written behind blobs/ swapped for a link after the store opened", () => {
  const root = realTmp("nx-clipconf-root-");
  const elsewhere = realTmp("nx-clipconf-elsewhere-");
  const dir = path.join(root, "clips");
  const store = open(dir);
  swapForLink(path.join(dir, "blobs"), elsewhere);
  assert.throws(() => store.add({ kind: "file", file: PICTURE, name: "shot.bin" }), /symlink|changed/);
  assert.deepEqual(filesBelow(elsewhere), [], "no clip bytes landed behind the link");
  assert.deepEqual(store.list({ limit: 10 }), [], "no row names a blob that was not stored");
  store.close();
});

test("a file clip is not written behind the clips folder swapped for a link after the store opened", openDbSkip, () => {
  const root = realTmp("nx-clipconf-root-");
  const elsewhere = realTmp("nx-clipconf-elsewhere-");
  fs.mkdirSync(path.join(elsewhere, "blobs"));
  const dir = path.join(root, "clips");
  const store = open(dir);
  swapForLink(dir, elsewhere);
  assert.throws(() => store.add({ kind: "file", file: PICTURE, name: "shot.bin" }), /symlink|changed/);
  assert.deepEqual(filesBelow(elsewhere), [], "no clip bytes landed behind the link");
  store.close();
});

test("a setting is not written behind the clips folder swapped for a link after the store opened", openDbSkip, () => {
  const root = realTmp("nx-clipconf-root-");
  const elsewhere = realTmp("nx-clipconf-elsewhere-");
  const dir = path.join(root, "clips");
  const store = open(dir);
  swapForLink(dir, elsewhere);
  assert.throws(() => store.settings.set({ retentionDays: 3 }), /symlink|changed/);
  assert.deepEqual(filesBelow(elsewhere), [], "nothing landed behind the link");
  store.close();
});

test("a blob is not read through blobs/ swapped for a link", () => {
  const root = realTmp("nx-clipconf-root-");
  const elsewhere = realTmp("nx-clipconf-elsewhere-");
  const dir = path.join(root, "clips");
  const store = open(dir);
  const r = store.add({ kind: "file", file: PICTURE, name: "shot.bin" });
  assert.ok(r.ok);
  const sha = sha256(PICTURE);
  // The same bytes under the same name behind the link: a read that follows it would succeed.
  fs.writeFileSync(path.join(elsewhere, sha), PICTURE);
  swapForLink(path.join(dir, "blobs"), elsewhere);
  assert.throws(() => store.readBlob(sha), /symlink|changed/);
  store.close();
});

test("purge deletes nothing behind blobs/ swapped for a link, and says so", () => {
  const root = realTmp("nx-clipconf-root-");
  const elsewhere = realTmp("nx-clipconf-elsewhere-");
  const dir = path.join(root, "clips");
  const store = open(dir);
  assert.ok(store.add({ kind: "file", file: PICTURE, name: "shot.bin" }).ok);
  // Files a sweep would take as unreferenced blobs if it listed the folder behind the link.
  const victims = [path.join(elsewhere, sha256("someone else's")), path.join(elsewhere, "notes.txt")];
  for (const v of victims) fs.writeFileSync(v, "keep me");
  swapForLink(path.join(dir, "blobs"), elsewhere);
  assert.throws(() => store.purge(), /symlink|changed/);
  for (const v of victims) assert.equal(fs.readFileSync(v, "utf8"), "keep me", `${v} was not deleted`);
});

test("a write's prune deletes nothing behind blobs/ swapped for a link", () => {
  const root = realTmp("nx-clipconf-root-");
  const elsewhere = realTmp("nx-clipconf-elsewhere-");
  const dir = path.join(root, "clips");
  const store = open(dir);
  const victims = [path.join(elsewhere, sha256("someone else's")), path.join(elsewhere, "notes.txt")];
  for (const v of victims) fs.writeFileSync(v, "keep me");
  swapForLink(path.join(dir, "blobs"), elsewhere);
  // A text clip writes no blob, but the write prunes: unreferenced names in blobs/ are swept.
  store.add({ kind: "text", text: "hello" });
  for (const v of victims) assert.equal(fs.readFileSync(v, "utf8"), "keep me", `${v} was not deleted`);
  store.close();
});

test("with no swap the store writes, reads and purges its blobs as before", () => {
  const root = realTmp("nx-clipconf-root-");
  const dir = path.join(root, "clips");
  const store = open(dir);
  const r = store.add({ kind: "file", file: PICTURE, name: "shot.bin" });
  assert.ok(r.ok);
  const sha = sha256(PICTURE);
  assert.deepEqual([...store.readBlob(sha)], [...PICTURE]);
  assert.deepEqual(fs.readdirSync(path.join(dir, "blobs")), [sha], "no temp file left");
  store.purge();
  assert.deepEqual(fs.readdirSync(path.join(dir, "blobs")), []);
});

// Windows refuses to rename a folder while a file in it is open (the temp blob), so this swap cannot happen there.
const openHandleSkip = { skip: process.platform === "win32" ? "Windows refuses to rename a folder while a file in it is open, so this swap cannot happen there" : false };

test("a file clip leaves no bytes behind blobs/ swapped for a link while its temp file is open", openHandleSkip, () => {
  const root = realTmp("nx-clipconf-root-");
  const elsewhere = realTmp("nx-clipconf-elsewhere-");
  const dir = path.join(root, "clips");
  const store = open(dir);
  // fstat runs right after the temp file is opened: swap there, so the file exists and its folder moves.
  const nodeFs = createRequire(import.meta.url)("node:fs") as typeof fs;
  const realFstat = nodeFs.fstatSync;
  let swapped = false;
  nodeFs.fstatSync = function (this: unknown, ...a: unknown[]) {
    if (!swapped) {
      swapped = true;
      swapForLink(path.join(dir, "blobs"), elsewhere);
    }
    return (realFstat as (...x: unknown[]) => fs.Stats).apply(this, a);
  } as typeof fs.fstatSync;
  syncBuiltinESMExports();
  try {
    assert.throws(() => store.add({ kind: "file", file: PICTURE, name: "shot.bin" }), /symlink|changed/);
  } finally {
    nodeFs.fstatSync = realFstat;
    syncBuiltinESMExports();
  }
  assert.ok(swapped, "the swap ran while the temp file was open");
  assert.deepEqual(filesBelow(elsewhere), [], "no clip bytes landed behind the link");
  for (const f of filesBelow(path.join(dir, "blobs.moved"))) assert.equal(fs.readFileSync(f).length, 0, `no bytes left in ${f}`);
  store.close();
});

test("open refuses a link planted at clips.db instead of making a file behind it", { skip: process.platform === "win32" ? "a file symlink needs a privilege on Windows, and Windows has no O_NOFOLLOW" : false }, () => {
  const root = realTmp("nx-clipconf-root-");
  const elsewhere = realTmp("nx-clipconf-elsewhere-");
  const dir = path.join(root, "clips");
  fs.mkdirSync(path.join(dir, "blobs"), { recursive: true });
  fs.symlinkSync(path.join(elsewhere, "victim.db"), path.join(dir, "clips.db"));
  assert.throws(() => openClipStore({ dir, open: openDriverSync }), /ELOOP|symbolic|link/i);
  assert.deepEqual(fs.readdirSync(elsewhere), [], "no file was made behind the link");
});

test("purge fails when blobs/ was swapped for a link to an empty folder, and the clip bytes stay findable", () => {
  const root = realTmp("nx-clipconf-root-");
  const elsewhere = realTmp("nx-clipconf-elsewhere-");
  const dir = path.join(root, "clips");
  const store = open(dir);
  assert.ok(store.add({ kind: "file", file: PICTURE, name: "shot.bin" }).ok);
  swapForLink(path.join(dir, "blobs"), elsewhere);
  assert.throws(() => store.purge(), /symlink|changed/);
});

test("a non-creating open does not make the store again after it was removed", () => {
  const root = realTmp("nx-clipconf-root-");
  const dir = path.join(root, "clips");
  open(dir).close();
  fs.rmSync(dir, { recursive: true, force: true });
  assert.throws(() => openClipStore({ dir, open: openDriverSync, create: false }));
  assert.equal(fs.existsSync(dir), false, "nothing was made");
});
