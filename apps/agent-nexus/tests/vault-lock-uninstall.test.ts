// environment-repository 5.5m (residue): a vault lock is held on the file SQLite opened, so a lock file removed while
// held lets another opener make a new one and two vault steps of one account run at once. The one thing in Nexus that
// removes lock files is `uninstall --force`; it takes every vault lock first, without waiting, and stops when one is
// held elsewhere, before anything is removed.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";

import { openDriverSync } from "../src/store/driver.js";
import { holdEveryVaultLock, VaultBusy } from "../src/library.js";
import { realTmp } from "./step-sweep.js";
import { skip } from "./vault-sweep.js";

/** A lock file in `<store>/vault-locks` held by another connection, as a running copy holds it. */
function heldElsewhere(store: string, name = "a.db"): { close: () => void } {
  fs.mkdirSync(path.join(store, "vault-locks"), { recursive: true });
  const db = openDriverSync(path.join(store, "vault-locks", name));
  db.exec("BEGIN IMMEDIATE");
  return { close: () => (db.exec("ROLLBACK"), db.close()) };
}

/** Whether another connection can take the lock at `file` right now. */
function free(file: string): boolean {
  const db = openDriverSync(file);
  try {
    db.exec("PRAGMA busy_timeout = 0");
    db.exec("BEGIN IMMEDIATE");
    db.exec("ROLLBACK");
    return true;
  } catch {
    return false;
  } finally {
    db.close();
  }
}

test("5.5m: no vault-locks folder: nothing to hold", { skip }, () => {
  const release = holdEveryVaultLock(realTmp("nx-vlu-none-"));
  release();
});

test("5.5m: every free vault lock is held until released", { skip }, () => {
  const store = realTmp("nx-vlu-free-");
  for (const n of ["a.db", "b.db"]) heldElsewhere(store, n).close();
  const release = holdEveryVaultLock(store);
  try {
    for (const n of ["a.db", "b.db"]) assert.equal(free(path.join(store, "vault-locks", n)), false, `${n} is held`);
  } finally {
    release();
  }
  for (const n of ["a.db", "b.db"]) assert.equal(free(path.join(store, "vault-locks", n)), true, `${n} is let go`);
});

test("5.5m: a vault lock held elsewhere stops it at once, and the others it took are let go", { skip }, () => {
  const store = realTmp("nx-vlu-busy-");
  heldElsewhere(store, "a.db").close();
  const other = heldElsewhere(store, "b.db");
  try {
    assert.throws(() => holdEveryVaultLock(store), (e: unknown) => e instanceof VaultBusy && /a vault copy, restore, retention or clear is running/.test((e as Error).message));
    assert.equal(free(path.join(store, "vault-locks", "a.db")), true, "the lock it took first was let go");
  } finally {
    other.close();
  }
});

test("5.5m: a link at a lock's name is not opened", { skip: skip || (process.platform === "win32" ? "a file link needs a privilege on Windows" : false) }, () => {
  const store = realTmp("nx-vlu-link-");
  fs.mkdirSync(path.join(store, "vault-locks"));
  const theirs = path.join(realTmp("nx-vlu-theirs-"), "theirs.db");
  fs.writeFileSync(theirs, "theirs");
  fs.symlinkSync(theirs, path.join(store, "vault-locks", "x.db"));
  holdEveryVaultLock(store)();
  assert.equal(fs.readFileSync(theirs, "utf8"), "theirs");
});
