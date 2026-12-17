// environment-repository 5.5m (residue): the vault's lock folder is made below the store's folder. That folder is the
// one the store was opened in, held by its identity from the open, so a store folder swapped for a link afterwards gets
// no `vault-locks` made behind the link: the vault step is refused and the link's target is left as it was.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";

import { Store, storeFile } from "../src/store/store.js";
import { vaultCopy, vaultLockFile } from "../src/library.js";
import { realTmp } from "./step-sweep.js";
import { KEY, sessionFiles, skip } from "./vault-sweep.js";

// Windows: a folder holding a file SQLite has open cannot be renamed, so the swap cannot happen there.
const swapSkip = skip || (process.platform === "win32" ? "Windows refuses to rename a folder holding an open database" : false);

test("5.5m: a store folder swapped for a link after the open gets no vault-locks made behind the link", { skip: swapSkip }, async () => {
  const home = realTmp("nx-vlfold-");
  const file = storeFile(home);
  const store = await Store.open(file);
  try {
    const root = realTmp("nx-vlfold-root-");
    const files = sessionFiles(root, "first\n");
    const folder = path.dirname(file);
    const elsewhere = realTmp("nx-vlfold-elsewhere-");
    fs.renameSync(folder, path.join(home, "store-moved"));
    fs.symlinkSync(elsewhere, folder, "dir");
    assert.throws(() => vaultCopy(store, root, KEY, files), /changed/);
    assert.deepEqual(fs.readdirSync(elsewhere), [], "nothing was made behind the link");
    assert.ok(!fs.existsSync(path.join(root, "vault", "claude", "work", "5d1e-locked")), "no copy was made");
  } finally {
    store.close();
  }
});

test("5.5m: a store opened through a linked folder keeps its locks in the folder it was opened in", { skip }, async () => {
  const home = realTmp("nx-vlfold-linked-");
  const real = realTmp("nx-vlfold-real-");
  fs.symlinkSync(real, path.join(home, "store"), process.platform === "win32" ? "junction" : "dir");
  const store = await Store.open(storeFile(home));
  try {
    const root = realTmp("nx-vlfold-linked-root-");
    vaultCopy(store, root, KEY, sessionFiles(root, "first\n"));
    const lock = path.basename(vaultLockFile(store, root, "claude", "work"));
    assert.ok(fs.existsSync(path.join(real, "vault-locks", lock)), "the lock is in the folder the store was opened in");
  } finally {
    store.close();
  }
});
