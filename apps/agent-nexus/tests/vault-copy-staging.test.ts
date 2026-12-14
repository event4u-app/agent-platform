// environment-repository 5.5p: a vault copy publishes only the staging folder it built and hashed. Its staging folder is
// swapped after every fs step and store call of a copy, a first one and a replacement, for a link (to a folder holding the
// very same copy) or for a plain-folder clone of itself (same publication name, same bytes, so a check of contents alone
// would accept either); afterwards no row names a link or the clone, the folder behind the link is untouched, and the
// account's next operation leaves folder and row agreeing with nothing pending. From the Codex review of the step:
// settling never keeps a row for a link at the copy's name, never takes back a complete staged copy while a folder it
// does not recognise holds the copy's name, and a copy never removes or replaces a publication that is not settled.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";

import type { Store } from "../src/store/store.js";
import { vaultCopy, vaultEntry, vaultRestore, vaultSettle } from "../src/library.js";
import { realTmp, refusedOnWindows, snapshot, swapForLink } from "./step-sweep.js";
import { account, agree, copyDir, ID, KEY, seeded, sessionFiles, skip, steppedWithStore, withStore, type Files } from "./vault-sweep.js";

const STAGING = `${ID}.tmp-${process.pid}`;
const GUARD = /was replaced before it was renamed into place/;

const pending = (store: Store): unknown[] =>
  store.db.get("SELECT 1 AS x FROM sqlite_master WHERE name = 'vault_publishing'") ? store.db.all("SELECT * FROM vault_publishing") : [];

/**
 * No row names something other than a plain folder at the copy's name, nor the folder with identity `foreign`. Nothing
 * there is allowed right after a stopped replacement (its publication recorded, settled by the next operation; `agree`
 * is checked after that).
 */
function rowNamesOwnFolder(store: Store, root: string, at: string, foreign: bigint | null): void {
  if (!vaultEntry(store, KEY)) return;
  const st = fs.lstatSync(copyDir(root), { throwIfNoEntry: false, bigint: true });
  if (!st) return assert.ok(pending(store).length > 0, `${at}: a row names a missing folder with nothing pending`);
  assert.ok(st.isDirectory() && !st.isSymbolicLink(), `${at}: a row was written for a link at the copy's name`);
  assert.notEqual(st.ino, foreign, `${at}: a row was written for a folder the copy did not build`);
}

const KINDS = {
  first: (_store: Store, root: string): Files => sessionFiles(root, "only\n"),
  replacement: (store: Store, root: string): Files => {
    const files = seeded(store, root);
    fs.writeFileSync(files.transcript, "second\n");
    return files;
  },
} as const;

const reset = (store: Store) => {
  store.db.run("DELETE FROM vault");
  if (pending(store).length) store.db.run("DELETE FROM vault_publishing");
};

for (const [kind, setup] of Object.entries(KINDS)) {
  for (const by of ["link", "clone"] as const) {
    test(`vault copy (${kind}): its staging folder swapped for a ${by} at any step is never published`, { skip }, async () => {
      await withStore((store) => {
        reset(store);
        const plain = realTmp("nx-vstage-count-");
        const plainFiles = setup(store, plain);
        const steps = steppedWithStore(store, () => {}, () => vaultCopy(store, plain, KEY, plainFiles));
        assert.ok(vaultEntry(store, KEY), "a plain copy writes its row");
        // The link's target holds the copy a plain run made: same transcript, same manifest size.
        const seed = realTmp("nx-vstage-seed-");
        fs.cpSync(copyDir(plain), path.join(seed, "copy"), { recursive: true });
        let swapped = 0;
        let guarded = 0;
        for (let k = 0; k <= steps; k++) {
          reset(store);
          const root = realTmp("nx-vstage-");
          const files = setup(store, root);
          const victim = path.join(realTmp("nx-vstage-victim-"), "copy");
          fs.cpSync(path.join(seed, "copy"), victim, { recursive: true });
          const before = snapshot(victim);
          let foreign: bigint | null = null;
          const swap = () => {
            const at = path.join(account(root), STAGING);
            if (!fs.existsSync(at) || fs.lstatSync(at).isSymbolicLink()) return;
            if (by === "link") {
              if (swapForLink(at, victim)) swapped++;
              return;
            }
            // A clone of the staging folder as it stands, renamed in where it was.
            const clone = path.join(realTmp("nx-vstage-clone-"), "c");
            fs.cpSync(at, clone, { recursive: true });
            try {
              fs.renameSync(at, `${at}.moved`);
            } catch (e) {
              if (refusedOnWindows(e)) return;
              throw e;
            }
            fs.renameSync(clone, at);
            // A clone swapped in before the copy pinned its staging folder is the folder it then builds; one that replaces
            // a staging folder already holding its manifest replaces what the copy built and hashed.
            if (fs.existsSync(path.join(at, "manifest.json"))) foreign = fs.lstatSync(at, { bigint: true }).ino;
            swapped++;
          };
          steppedWithStore(store, (i) => i === k && swap(), () => {
            try {
              vaultCopy(store, root, KEY, files);
            } catch (e) {
              if (GUARD.test((e as Error).message)) guarded++;
            }
          });
          rowNamesOwnFolder(store, root, `${kind}, after step ${k}`, foreign);
          assert.equal(snapshot(victim), before, `${kind}, after step ${k}: the folder behind the link changed`);
          // The account's next operation settles what the copy left recorded.
          vaultSettle(store, root, KEY);
          // Settling knows the staging folder's identity from the record, so a clone that carries the publication name and
          // hash is not published by it either.
          rowNamesOwnFolder(store, root, `${kind}, after step ${k} and a settle`, foreign);
          agree(store, root, `${kind}, after step ${k} and a settle`);
          assert.deepEqual(pending(store), [], `${kind}, after step ${k} and a settle: a publication is still pending`);
          assert.equal(snapshot(victim), before, `${kind}, after step ${k} and a settle: the folder behind the link changed`);
        }
        assert.ok(swapped > 0, "the staging folder was swapped");
        // The swap right before the rename into place is refused by this check and by no earlier one.
        assert.ok(guarded > 0, "the copy's own identity check refused a swapped staging folder");
      });
    });
  }
}

/**
 * A replacement stopped after its old copy went and before its row (5.5n's state): the old row, the new copy complete
 * under the staging name with its record, nothing at the copy's name. Returns the old row's values.
 */
function stoppedReplacement(store: Store, root: string): void {
  const files = seeded(store, root);
  const old = vaultEntry(store, KEY)!;
  fs.writeFileSync(files.transcript, "second\n");
  vaultCopy(store, root, KEY, files);
  const m = JSON.parse(fs.readFileSync(path.join(copyDir(root), "manifest.json"), "utf8"));
  const row = vaultEntry(store, KEY)!;
  fs.renameSync(copyDir(root), path.join(account(root), STAGING));
  store.db.run("UPDATE vault SET sha256 = ?, bytes = ?, copied_at = ?, source_mtime = ? WHERE key = ?", old.sha256, old.bytes, old.copiedAt, old.sourceMtime, KEY);
  store.db.run(
    "INSERT INTO vault_publishing (key, token, tmp, path, sha256, bytes, copied_at, source_mtime) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    KEY,
    m.publication,
    STAGING,
    row.path,
    row.sha256,
    row.bytes,
    row.copiedAt,
    row.sourceMtime,
  );
}

test("settling: a link at the copy's name, with the old copy gone, drops the row that named it", { skip }, async () => {
  await withStore((store) => {
    reset(store);
    const root = realTmp("nx-vstage-link-");
    stoppedReplacement(store, root);
    // The staged copy was taken away; a link stands at the copy's name.
    fs.rmSync(path.join(account(root), STAGING), { recursive: true });
    const victim = realTmp("nx-vstage-linkv-");
    fs.writeFileSync(path.join(victim, "keep"), "x");
    fs.symlinkSync(victim, copyDir(root), "junction");
    vaultSettle(store, root, KEY);
    assert.equal(vaultEntry(store, KEY), null, "no row names the link");
    assert.deepEqual(pending(store), [], "nothing pending");
    assert.equal(fs.readFileSync(path.join(victim, "keep"), "utf8"), "x", "the link's target is untouched");
  });
});

test("settling: a complete staged copy is kept, with its record, while a folder it does not recognise holds the copy's name", { skip }, async () => {
  await withStore((store) => {
    reset(store);
    const root = realTmp("nx-vstage-foreign-");
    stoppedReplacement(store, root);
    const stage = path.join(account(root), STAGING);
    const before = snapshot(stage);
    // The old row's transcript with someone else's session files: a hash check of the transcript alone would accept it.
    fs.mkdirSync(path.join(copyDir(root), "session"), { recursive: true });
    fs.writeFileSync(path.join(copyDir(root), "transcript.jsonl"), "first\n");
    fs.writeFileSync(path.join(copyDir(root), "session", "planted"), "x");
    fs.writeFileSync(path.join(copyDir(root), "manifest.json"), JSON.stringify({ bytes: 1, publication: crypto.randomUUID() }));
    vaultSettle(store, root, KEY);
    assert.equal(snapshot(stage), before, "the complete staged copy is still there");
    assert.equal(pending(store).length, 1, "its publication is still recorded");
    // A copy now refuses rather than remove or replace the publication not settled.
    assert.throws(() => vaultCopy(store, root, KEY, sessionFiles(realTmp("nx-vstage-foreign-src-"), "third\n")), /not settled/);
    assert.equal(snapshot(stage), before, "the staged copy survives the refused copy");
    assert.equal(pending(store).length, 1, "the record survives the refused copy");
    // Nor is anything restored from the folder at the name under the old row.
    const dest = sessionFiles(realTmp("nx-vstage-foreign-dst-"), "unused\n");
    fs.rmSync(dest.transcript);
    assert.throws(() => vaultRestore(store, KEY, dest), /not settled/);
    assert.ok(!fs.existsSync(dest.transcript), "nothing was restored");
    // Once the foreign folder is gone, the next settle publishes the staged copy.
    fs.rmSync(copyDir(root), { recursive: true });
    vaultSettle(store, root, KEY);
    agree(store, root, "after the foreign folder went");
    assert.equal(fs.readFileSync(path.join(copyDir(root), "transcript.jsonl"), "utf8"), "second\n");
  });
});

test("settling: a staged copy never complete beside a folder that is not the row's copy drops the row, keeps the folder", { skip }, async () => {
  await withStore((store) => {
    reset(store);
    const root = realTmp("nx-vstage-norow-");
    stoppedReplacement(store, root);
    fs.rmSync(path.join(account(root), STAGING, "manifest.json"));
    fs.mkdirSync(copyDir(root));
    fs.writeFileSync(path.join(copyDir(root), "transcript.jsonl"), "someone else's\n");
    const before = snapshot(copyDir(root));
    vaultSettle(store, root, KEY);
    assert.equal(vaultEntry(store, KEY), null, "no row names a folder that is not its copy");
    assert.deepEqual(pending(store), [], "nothing pending");
    assert.equal(snapshot(copyDir(root)), before, "the folder at the name is left as it is");
  });
});

test("settling: a complete staged copy is published over a link at the copy's name, the link removed and never followed", { skip }, async () => {
  await withStore((store) => {
    reset(store);
    const root = realTmp("nx-vstage-overlink-");
    stoppedReplacement(store, root);
    const victim = realTmp("nx-vstage-overlinkv-");
    fs.writeFileSync(path.join(victim, "keep"), "x");
    fs.symlinkSync(victim, copyDir(root), "junction");
    vaultSettle(store, root, KEY);
    const st = fs.lstatSync(copyDir(root));
    assert.ok(st.isDirectory() && !st.isSymbolicLink(), "the staged copy stands at the copy's name");
    agree(store, root, "after settling over a link");
    assert.equal(fs.readFileSync(path.join(copyDir(root), "transcript.jsonl"), "utf8"), "second\n");
    assert.deepEqual(pending(store), [], "nothing pending");
    assert.deepEqual(fs.readdirSync(victim), ["keep"], "the link's target is untouched");
  });
});

test("the publication table: an older table gains the staging identity, and a second adder meanwhile is no error", { skip }, async () => {
  await withStore((store) => {
    store.db.exec("DROP TABLE IF EXISTS vault_publishing");
    store.db.exec("CREATE TABLE vault_publishing (key TEXT PRIMARY KEY, token TEXT NOT NULL, tmp TEXT NOT NULL, path TEXT NOT NULL, sha256 TEXT NOT NULL, bytes INTEGER NOT NULL, copied_at TEXT NOT NULL, source_mtime REAL NOT NULL)");
    // Another process adds the first column after this one read the table's columns.
    const db = store.db as unknown as { all: (...a: unknown[]) => unknown };
    const all = db.all;
    let added = false;
    db.all = function (this: unknown, ...a: unknown[]) {
      const out = all.apply(this, a);
      if (!added && String(a[0]).startsWith("PRAGMA table_info(vault_publishing)")) {
        added = true;
        store.db.exec("ALTER TABLE vault_publishing ADD COLUMN tmp_dev TEXT");
      }
      return out;
    };
    try {
      vaultSettle(store, realTmp("nx-vstage-schema-"), KEY);
    } finally {
      db.all = all;
    }
    const cols = (store.db.all("PRAGMA table_info(vault_publishing)") as { name: string }[]).map((c) => c.name);
    assert.ok(cols.includes("tmp_dev") && cols.includes("tmp_ino"), "both columns are there");
    // And 5.5r's: where the old copy waits, its identity, and the commit mark; the vault row's own folder identity.
    for (const c of ["old_name", "old_dev", "old_ino", "committed"]) assert.ok(cols.includes(c), c);
    const rowCols = (store.db.all("PRAGMA table_info(vault)") as { name: string }[]).map((c) => c.name);
    assert.ok(rowCols.includes("folder_dev") && rowCols.includes("folder_ino"), "the row's folder identity");
  });
});
