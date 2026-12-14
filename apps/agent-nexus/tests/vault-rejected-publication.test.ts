// environment-repository 5.5r: a rejected or stopped replacement keeps the old copy and its row, the old copy known by
// its identity (device and inode) and never by its contents; an lstat that fails with anything but "not there" decides
// nothing; a rename back moves only the entry it rejected, or leaves the publication recorded; and a key whose
// publication stays unsettled is skipped by every vault operation (copy, restore, the vault pin, retention, clear).
import { test } from "node:test";
import assert from "node:assert/strict";
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { syncBuiltinESMExports } from "node:module";

import type { Store } from "../src/store/store.js";
import { conversationEntry, keepConversation, keepCopied, onePart, vaultClear, vaultCopy, vaultEntry, vaultPrune, vaultRestore, vaultSettle } from "../src/library.js";
import { nodeFs as fsMod, realTmp, refusedOnWindows, snapshot } from "./step-sweep.js";
import { account, agree, copyDir, ID, KEY, seeded, sessionFiles, skip, steppedWithStore, withStore } from "./vault-sweep.js";

const STAGING = `${ID}.tmp-${process.pid}`;

const pending = (store: Store): unknown[] =>
  store.db.get("SELECT 1 AS x FROM sqlite_master WHERE name = 'vault_publishing'") ? store.db.all("SELECT * FROM vault_publishing") : [];
const reset = (store: Store) => {
  store.db.run("DELETE FROM vault");
  store.db.run("DELETE FROM library");
  if (pending(store).length) store.db.run("DELETE FROM vault_publishing");
};
const ino = (p: string): bigint | null => fs.lstatSync(p, { throwIfNoEntry: false, bigint: true })?.ino ?? null;
const transcriptAt = (p: string) => fs.readFileSync(path.join(p, "transcript.jsonl"), "utf8");
/** Every folder in the account folder whose identity is `id` (the old copy moved aside has a name of its own). */
const foldersWith = (root: string, id: bigint) => fs.readdirSync(account(root)).filter((n) => ino(path.join(account(root), n)) === id);

/** A replacement of a seeded copy: the old row and the old copy's inode, and the session with a changed transcript. */
function replacement(store: Store, root: string) {
  const files = seeded(store, root);
  const old = vaultEntry(store, KEY)!;
  const oldIno = ino(copyDir(root))!;
  fs.writeFileSync(files.transcript, "second\n");
  return { files, old, oldIno };
}

/** The old copy and its row stand: the same row, the very folder at the copy's name, nothing pending. */
function oldKept(store: Store, root: string, old: NonNullable<ReturnType<typeof vaultEntry>>, oldIno: bigint, at: string): void {
  const row = vaultEntry(store, KEY);
  assert.ok(row, `${at}: the old copy's row went`);
  assert.equal(row.sha256, old.sha256, `${at}: the row is not the old copy's`);
  assert.equal(row.copiedAt, old.copiedAt, `${at}: the row is not the old copy's`);
  assert.equal(ino(copyDir(root)), oldIno, `${at}: the folder at the copy's name is not the old copy`);
  assert.equal(transcriptAt(copyDir(root)), "first\n", at);
  agree(store, root, at);
  assert.deepEqual(pending(store), [], `${at}: a publication is still pending`);
}

/**
 * `fn` with every rename of anything into the copy's name refused (as Windows refuses a busy name), the copy's own
 * settling included: what the stopped copy left stays for the next operation.
 */
function renameIntoNameRefused(fn: () => void): void {
  let failed = false;
  const saved = fsMod.renameSync;
  fsMod.renameSync = ((a: fs.PathLike, b: fs.PathLike) => {
    if (String(b) === ID) {
      failed = true;
      throw Object.assign(new Error("EPERM: operation not permitted, rename"), { code: "EPERM" });
    }
    return saved(a, b);
  }) as typeof fs.renameSync;
  syncBuiltinESMExports();
  try {
    fn();
  } finally {
    fsMod.renameSync = saved;
    syncBuiltinESMExports();
  }
  assert.ok(failed, "the rename into place was refused");
}

/** `fn` with the `k`-th lstat failing with EIO (0: none); the number of lstats it made. */
function lstatFailsAt(k: number, fn: () => void): number {
  let n = 0;
  const mut = fsMod as unknown as Record<string, unknown>;
  const saved = fsMod.lstatSync;
  mut.lstatSync = function (this: unknown, ...a: unknown[]) {
    if (++n === k) throw Object.assign(new Error("EIO: i/o error, lstat"), { code: "EIO" });
    return (saved as (...x: unknown[]) => unknown).apply(this, a);
  };
  syncBuiltinESMExports();
  try {
    fn();
  } finally {
    mut.lstatSync = saved;
    syncBuiltinESMExports();
  }
  return n;
}

/** `store.write` calls `before` ahead of every write and `after` once a write returned false (an "in place?" answered no). */
function onWrite(store: Store, before: () => void, after: () => void): () => void {
  const own = store as unknown as { write: <T>(fn: () => T) => T };
  const saved = own.write;
  own.write = function <T>(this: unknown, fn: () => T): T {
    before();
    const r = saved.call(store, fn) as T;
    if ((r as unknown) === false) after();
    return r;
  };
  return () => void (own.write = saved);
}
const onRejectedWrite = (store: Store, after: () => void) => onWrite(store, () => {}, after);

test("a replacement whose staging folder is swapped for a clone at any step keeps the old copy and its row when it is rejected", { skip }, async () => {
  await withStore((store) => {
    reset(store);
    const plain = realTmp("nx-vrej-count-");
    const pf = replacement(store, plain).files;
    const steps = steppedWithStore(store, () => {}, () => vaultCopy(store, plain, KEY, pf));
    let rejected = 0;
    for (let k = 0; k <= steps; k++) {
      reset(store);
      const root = realTmp("nx-vrej-");
      const { files, old, oldIno } = replacement(store, root);
      const swap = () => {
        const at = path.join(account(root), STAGING);
        if (!fs.existsSync(path.join(at, "manifest.json")) || fs.lstatSync(at).isSymbolicLink()) return;
        const clone = path.join(realTmp("nx-vrej-clone-"), "c");
        fs.cpSync(at, clone, { recursive: true });
        try {
          fs.renameSync(at, path.join(realTmp("nx-vrej-moved-"), "b"));
        } catch (e) {
          if (refusedOnWindows(e)) return;
          throw e;
        }
        fs.renameSync(clone, at);
      };
      let threw = false;
      steppedWithStore(store, (i) => i === k && swap(), () => {
        try {
          vaultCopy(store, root, KEY, files);
        } catch {
          threw = true;
        }
      });
      if (!threw) continue;
      rejected++;
      // Right after the refused copy, and after the account's next operation: the old copy and its row stand.
      oldKept(store, root, old, oldIno, `rejected after step ${k}`);
      vaultSettle(store, root, KEY);
      oldKept(store, root, old, oldIno, `rejected after step ${k}, then a settle`);
    }
    assert.ok(rejected > 0, "a swapped staging folder was rejected");
  });
});

test("the rename back after a rejection moves only the entry it rejected: one put at the name since stays, and so does the record", { skip }, async () => {
  await withStore((store) => {
    reset(store);
    const root = realTmp("nx-vrej-back-");
    const { files, old, oldIno } = replacement(store, root);
    let built: bigint | null = null;
    let cloned = false;
    let intruded = false;
    // The staging folder, once it arrived at the copy's name, is replaced there by a clone (rejected by the check); after
    // the check said no, the clone is replaced by an intruder before the rename back runs.
    const afterStep = () => {
      const stage = path.join(account(root), STAGING);
      if (built === null && fs.existsSync(path.join(stage, "manifest.json"))) built = ino(stage);
      if (!cloned && built !== null && ino(copyDir(root)) === built) {
        const clone = path.join(realTmp("nx-vrej-back-clone-"), "c");
        fs.cpSync(copyDir(root), clone, { recursive: true });
        fs.renameSync(copyDir(root), path.join(realTmp("nx-vrej-back-moved-"), "b"));
        fs.renameSync(clone, copyDir(root));
        cloned = true;
      }
    };
    const restoreWrite = onRejectedWrite(store, () => {
      if (!cloned || intruded) return;
      fs.renameSync(copyDir(root), path.join(realTmp("nx-vrej-back-gone-"), "clone"));
      fs.mkdirSync(copyDir(root));
      fs.writeFileSync(path.join(copyDir(root), "mine"), "intruder");
      intruded = true;
    });
    try {
      steppedWithStore(store, afterStep, () => assert.throws(() => vaultCopy(store, root, KEY, files)));
    } finally {
      restoreWrite();
    }
    assert.ok(cloned && intruded, "the clone was rejected and an intruder put at the name");
    assert.equal(fs.readFileSync(path.join(copyDir(root), "mine"), "utf8"), "intruder", "the intruder was not moved");
    assert.ok(!fs.existsSync(path.join(account(root), STAGING, "mine")), "the intruder was not renamed to the staging name");
    assert.equal(pending(store).length, 1, "the publication stays recorded: settling cannot decide it while the intruder is there");
    assert.equal(vaultEntry(store, KEY)?.sha256, old.sha256, "the old row stays");
    assert.equal(foldersWith(root, oldIno).length, 1, "the old copy is kept, by its identity");
    // Unsettled: a copy is refused, and settling leaves the intruder alone.
    assert.throws(() => vaultCopy(store, root, KEY, files), /not settled/);
    vaultSettle(store, root, KEY);
    assert.equal(fs.readFileSync(path.join(copyDir(root), "mine"), "utf8"), "intruder");
    // Once the intruder is gone, the next settle puts the old copy back under its name.
    fs.rmSync(copyDir(root), { recursive: true });
    vaultSettle(store, root, KEY);
    oldKept(store, root, old, oldIno, "after the intruder went");
  });
});

test("a refused rename back leaves the publication recorded and the old copy kept, never a row without its copy", { skip }, async () => {
  await withStore((store) => {
    reset(store);
    const root = realTmp("nx-vrej-refused-");
    const { files, old, oldIno } = replacement(store, root);
    let built: bigint | null = null;
    let cloned = false;
    let blocked = false;
    const afterStep = () => {
      const stage = path.join(account(root), STAGING);
      if (built === null && fs.existsSync(path.join(stage, "manifest.json"))) built = ino(stage);
      if (!cloned && built !== null && ino(copyDir(root)) === built) {
        const clone = path.join(realTmp("nx-vrej-refused-clone-"), "c");
        fs.cpSync(copyDir(root), clone, { recursive: true });
        fs.renameSync(copyDir(root), path.join(realTmp("nx-vrej-refused-moved-"), "b"));
        fs.renameSync(clone, copyDir(root));
        cloned = true;
      }
    };
    // A folder with content at the staging name: the rename back is refused there.
    const restoreWrite = onRejectedWrite(store, () => {
      if (!cloned || blocked) return;
      fs.mkdirSync(path.join(account(root), STAGING));
      fs.writeFileSync(path.join(account(root), STAGING, "blocker"), "x");
      blocked = true;
    });
    try {
      steppedWithStore(store, afterStep, () => assert.throws(() => vaultCopy(store, root, KEY, files)));
    } finally {
      restoreWrite();
    }
    assert.ok(cloned && blocked, "the clone was rejected and its rename back blocked");
    assert.equal(vaultEntry(store, KEY)?.sha256, old.sha256, "the old row stays");
    assert.equal(foldersWith(root, oldIno).length, 1, "the old copy is kept, by its identity");
    assert.equal(pending(store).length, 1, "the unresolved state is recorded");
    // The person takes away what stands at the two names; the next settle puts the old copy back.
    fs.rmSync(copyDir(root), { recursive: true });
    fs.rmSync(path.join(account(root), STAGING), { recursive: true });
    vaultSettle(store, root, KEY);
    oldKept(store, root, old, oldIno, "after the clone and the blocker went");
  });
});

test("settling's rename back moves only the entry it rejected", { skip }, async () => {
  await withStore((store) => {
    reset(store);
    const root = realTmp("nx-vrej-sback-");
    const files = sessionFiles(root, "only\n");
    // A first copy whose rename into place was refused: complete under its staging name, recorded.
    renameIntoNameRefused(() => assert.throws(() => vaultCopy(store, root, KEY, files), /EPERM/));
    const built = ino(path.join(account(root), STAGING));
    assert.ok(built !== null && pending(store).length === 1);
    let cloned = false;
    let intruded = false;
    // Once settling renamed the staged copy in, it is replaced there by a clone right before the row's write (whose check
    // then says no); after that answer, the clone is replaced by an intruder before the rename back.
    const restoreWrite = onWrite(
      store,
      () => {
        if (cloned || ino(copyDir(root)) !== built) return;
        const clone = path.join(realTmp("nx-vrej-sback-clone-"), "c");
        fs.cpSync(copyDir(root), clone, { recursive: true });
        fs.renameSync(copyDir(root), path.join(realTmp("nx-vrej-sback-moved-"), "b"));
        fs.renameSync(clone, copyDir(root));
        cloned = true;
      },
      () => {
        if (!cloned || intruded) return;
        fs.renameSync(copyDir(root), path.join(realTmp("nx-vrej-sback-gone-"), "clone"));
        fs.mkdirSync(copyDir(root));
        fs.writeFileSync(path.join(copyDir(root), "mine"), "intruder");
        intruded = true;
      },
    );
    try {
      try {
        vaultSettle(store, root, KEY);
      } catch {
        /* a refused rename back may surface; what stays is checked below */
      }
    } finally {
      restoreWrite();
    }
    assert.ok(cloned && intruded, "settling's rename in was rejected and an intruder put at the name");
    assert.equal(fs.readFileSync(path.join(copyDir(root), "mine"), "utf8"), "intruder", "the intruder was not moved");
    assert.ok(!fs.existsSync(path.join(account(root), STAGING, "mine")), "the intruder was not renamed to the staging name");
    assert.equal(vaultEntry(store, KEY), null, "no row for what is at the name");
    assert.equal(pending(store).length, 1, "the publication stays recorded");
  });
});

/** The first and the replacement copy, stopped with a complete staged copy and its record; the bytes that copy holds. */
const STOPPED = {
  "first, between its rename into place and its row": (store: Store, root: string) => {
    const files = sessionFiles(root, "only\n");
    failRowWrite(store, () => assert.throws(() => vaultCopy(store, root, KEY, files), /disk I\/O error/));
    return "only\n";
  },
  "first, its rename into place refused": (store: Store, root: string) => {
    const files = sessionFiles(root, "only\n");
    renameIntoNameRefused(() => assert.throws(() => vaultCopy(store, root, KEY, files), /EPERM/));
    return "only\n";
  },
  "replacement, its rename into place refused": (store: Store, root: string) => {
    const { files } = replacement(store, root);
    renameIntoNameRefused(() => assert.throws(() => vaultCopy(store, root, KEY, files), /EPERM/));
    return "first\n";
  },
} as const;

function failRowWrite(store: Store, fn: () => void): void {
  const db = store.db as unknown as { run: (sql: string, ...a: unknown[]) => unknown };
  const run = db.run;
  db.run = function (this: unknown, sql: string, ...a: unknown[]) {
    if (/^\s*INSERT INTO vault \(/.test(sql)) throw new Error("disk I/O error");
    return run.call(this, sql, ...a);
  };
  try {
    fn();
  } finally {
    db.run = run;
  }
}

/** Every transcript in the account folder, under any name (an aside name included), one level down. */
function transcriptsIn(root: string): string[] {
  const out: string[] = [];
  for (const n of fs.readdirSync(account(root))) {
    const t = path.join(account(root), n, "transcript.jsonl");
    if (fs.existsSync(t)) out.push(fs.readFileSync(t, "utf8"));
  }
  return out;
}

for (const [what, stop] of Object.entries(STOPPED)) {
  test(`settling a ${what} copy: an lstat failing at any of its steps decides nothing, a complete copy is never removed`, { skip }, async () => {
    await withStore((store) => {
      reset(store);
      const plain = realTmp("nx-vrej-eio-count-");
      stop(store, plain);
      const lstats = lstatFailsAt(0, () => vaultSettle(store, plain, KEY));
      assert.ok(lstats > 5, `${lstats} lstats`);
      for (let k = 1; k <= lstats; k++) {
        reset(store);
        const root = realTmp("nx-vrej-eio-");
        const kept = stop(store, root);
        lstatFailsAt(k, () => {
          try {
            vaultSettle(store, root, KEY);
          } catch {
            /* a failed lstat may surface as the settle's error; what it left is checked below */
          }
        });
        const at = `${what}: lstat ${k} of ${lstats} failed`;
        assert.ok(transcriptsIn(root).includes(kept), `${at}: the complete copy is gone`);
        // A row never names something other than its copy, also right after the failed settle.
        const row = vaultEntry(store, KEY);
        if (row && fs.existsSync(copyDir(root))) agree(store, root, at);
        vaultSettle(store, root, KEY);
        agree(store, root, `${at}, then a settle`);
        assert.ok(vaultEntry(store, KEY), `${at}, then a settle: no row`);
        assert.equal(transcriptAt(copyDir(root)), kept, `${at}, then a settle`);
        assert.deepEqual(pending(store), [], `${at}, then a settle: still pending`);
      }
    });
  });
}

/**
 * A replacement stopped right after its publication was recorded: the old copy still at its name, the staged copy
 * complete, the record. Then the old copy is swapped for a foreign folder holding the old row's very transcript and size
 * (another session's files beside them): only its identity tells it from the old copy.
 */
function foreignAtName(store: Store, root: string): { staged: string } {
  const { files, old } = replacement(store, root);
  // Stopped at the first rename after the record (the one that would move the old copy out of the way); every rename
  // after it fails too, so the copy's own settling leaves the state as it is.
  const db = store.db as unknown as { run: (sql: string, ...a: unknown[]) => unknown };
  const run = db.run;
  let recorded = false;
  db.run = function (this: unknown, sql: string, ...a: unknown[]) {
    const r = run.call(this, sql, ...a);
    if (/INSERT OR REPLACE INTO vault_publishing/.test(sql)) recorded = true;
    return r;
  };
  const rename = fsMod.renameSync;
  fsMod.renameSync = ((a: fs.PathLike, b: fs.PathLike) => {
    if (recorded) throw new Error("stopped after the record");
    return rename(a, b);
  }) as typeof fs.renameSync;
  syncBuiltinESMExports();
  try {
    assert.throws(() => vaultCopy(store, root, KEY, files), /stopped after the record/);
  } finally {
    db.run = run;
    fsMod.renameSync = rename;
    syncBuiltinESMExports();
  }
  const stage = path.join(account(root), STAGING);
  assert.ok(fs.existsSync(path.join(stage, "manifest.json")), "the staged copy is complete");
  const foreign = path.join(realTmp("nx-vrej-foreign-"), "f");
  fs.cpSync(copyDir(root), foreign, { recursive: true });
  fs.mkdirSync(path.join(foreign, "session"), { recursive: true });
  fs.writeFileSync(path.join(foreign, "session", "planted"), "someone else's");
  const m = JSON.parse(fs.readFileSync(path.join(foreign, "manifest.json"), "utf8"));
  fs.writeFileSync(path.join(foreign, "manifest.json"), JSON.stringify({ ...m, publication: crypto.randomUUID() }));
  assert.equal(JSON.parse(fs.readFileSync(path.join(foreign, "manifest.json"), "utf8")).bytes, old.bytes);
  fs.rmSync(copyDir(root), { recursive: true });
  fs.renameSync(foreign, copyDir(root));
  return { staged: stage };
}

test("settling never takes a foreign folder with the old copy's transcript and size for the old copy", { skip }, async () => {
  await withStore((store) => {
    reset(store);
    const root = realTmp("nx-vrej-same-");
    const { staged } = foreignAtName(store, root);
    const before = snapshot(staged);
    const foreign = snapshot(copyDir(root));
    vaultSettle(store, root, KEY);
    assert.ok(fs.existsSync(staged), "the complete staged copy is kept");
    assert.equal(snapshot(staged), before, "the complete staged copy is kept as it was");
    assert.equal(snapshot(copyDir(root)), foreign, "the foreign folder is left as it is");
    assert.equal(pending(store).length, 1, "the publication stays recorded");
  });
});

/**
 * A key settling cannot decide (5.5p's case, kept on purpose): a complete staged copy beside a folder at the copy's name
 * that is neither the old copy nor the publication. The row is old enough for retention to prune.
 */
function unsettled(store: Store, root: string): { snap: () => string } {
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
  fs.mkdirSync(copyDir(root));
  fs.writeFileSync(path.join(copyDir(root), "transcript.jsonl"), "someone else's\n");
  // It names the session's transcript as its source, so nothing but the unsettled publication stops retention from it.
  fs.writeFileSync(path.join(copyDir(root), "manifest.json"), JSON.stringify({ key: KEY, bytes: 1, publication: crypto.randomUUID(), source: files }));
  vaultSettle(store, root, KEY);
  assert.equal(pending(store).length, 1, "settling leaves it recorded");
  return { snap: () => snapshot(account(root)) };
}

test("an unsettled key is skipped by the vault pin: nothing pinned, nothing changed", { skip }, async () => {
  await withStore((store) => {
    reset(store);
    const root = realTmp("nx-vrej-pin-");
    const { snap } = unsettled(store, root);
    const before = snap();
    assert.throws(() => keepCopied(store, root, onePart(KEY), [KEY]), /not settled/);
    assert.ok(!store.db.get("SELECT 1 AS x FROM library WHERE key = ? AND pinned = 1", KEY), "nothing is pinned");
    assert.equal(snap(), before);
    assert.equal(pending(store).length, 1);
  });
});

test("an unsettled key is skipped by retention: its row and its folders stay", { skip }, async () => {
  await withStore((store) => {
    reset(store);
    const root = realTmp("nx-vrej-prune-");
    const { snap } = unsettled(store, root);
    const before = snap();
    const row = vaultEntry(store, KEY);
    const out = vaultPrune(store, root, { maxAgeDays: 1, maxBytes: null });
    assert.deepEqual(out.removed, [], "nothing pruned");
    assert.deepEqual(vaultEntry(store, KEY), row, "the row stays");
    assert.equal(snap(), before, "the folders stay");
    assert.equal(pending(store).length, 1);
  });
});

test("an unsettled key is never chosen by retention's plan: under a size cap the next copy is pruned instead", { skip }, async () => {
  await withStore((store) => {
    reset(store);
    const root = realTmp("nx-vrej-prune-cap-");
    unsettled(store, root);
    const other = "claude/work/7a7a-other";
    vaultCopy(store, root, other, sessionFiles(root, "other\n", "-other"));
    store.db.run("UPDATE vault SET copied_at = '2026-06-01T00:00:00.000Z' WHERE key = ?", other);
    const total = Number(store.db.get<{ n: number }>("SELECT sum(bytes) AS n FROM vault")!.n);
    const out = vaultPrune(store, root, { maxAgeDays: null, maxBytes: total - 1 });
    assert.deepEqual(out.removed, [other], "the copy that can be pruned is; the unsettled one is never chosen");
    assert.ok(vaultEntry(store, KEY), "the unsettled key keeps its row");
  });
});

test("an unsettled key is skipped by retention also when its publication is recorded after the plan", { skip }, async () => {
  await withStore((store) => {
    reset(store);
    const root = realTmp("nx-vrej-prune-late-");
    const { snap } = unsettled(store, root);
    // The record is taken away before the prune plans and put back right before the removal's own settling looks.
    const rec = store.db.get<Record<string, unknown>>("SELECT * FROM vault_publishing WHERE key = ?", KEY)!;
    store.db.run("DELETE FROM vault_publishing WHERE key = ?", KEY);
    const before = snap();
    const row = vaultEntry(store, KEY);
    const db = store.db as unknown as { all: (sql: string, ...a: unknown[]) => unknown };
    const all = db.all;
    let back = false;
    db.all = function (this: unknown, sql: string, ...a: unknown[]) {
      if (!back && /^SELECT \* FROM vault_publishing WHERE substr/.test(sql)) {
        back = true;
        const cols = Object.keys(rec);
        store.db.run(`INSERT INTO vault_publishing (${cols.join(", ")}) VALUES (${cols.map(() => "?").join(", ")})`, ...cols.map((c) => rec[c] as string | number | null));
      }
      return all.call(this, sql, ...a);
    };
    let out: ReturnType<typeof vaultPrune>;
    try {
      out = vaultPrune(store, root, { maxAgeDays: 1, maxBytes: null });
    } finally {
      db.all = all;
    }
    assert.ok(back, "the record came back during the removal");
    assert.deepEqual(out.removed, [], "nothing pruned");
    assert.deepEqual(vaultEntry(store, KEY), row, "the row stays");
    assert.equal(snap(), before, "the folders stay");
  });
});

test("an unsettled key is skipped by a clear: its row, its folders and its record stay, and the clear names them", { skip }, async () => {
  await withStore((store) => {
    reset(store);
    const root = realTmp("nx-vrej-clear-");
    const { snap } = unsettled(store, root);
    const before = snap();
    const row = vaultEntry(store, KEY);
    const out = vaultClear(store, root, { provider: "claude", account: "work" });
    assert.deepEqual(out.removed, [], "nothing removed");
    assert.deepEqual(vaultEntry(store, KEY), row, "the row stays");
    assert.equal(snap(), before, "the folders stay");
    assert.equal(pending(store).length, 1, "the record stays");
    assert.ok(out.left?.some((p) => p.endsWith(ID)), `the clear names what stayed: ${JSON.stringify(out.left)}`);
    // And the restore is refused, as before.
    const dest = sessionFiles(realTmp("nx-vrej-clear-dst-"), "unused\n");
    fs.rmSync(dest.transcript);
    assert.throws(() => vaultRestore(store, KEY, dest), /not settled/);
  });
});

// From the Codex review of 5.5r.

/** An aside entry in the account folder that a live process (this one's parent) holds: `recoverAsides` leaves it. */
function liveAside(root: string, of: string): string {
  const name = `.${of}.${process.ppid}-${crypto.randomBytes(4).toString("hex")}00000000.aside`;
  return path.join(account(root), name);
}

test("settling decides nothing while an aside entry stays in the account folder: a live process's rename, or a listing that fails", { skip }, async () => {
  for (const how of ["live", "unlistable"] as const) {
    await withStore((store) => {
      reset(store);
      const root = realTmp(`nx-vrej-aside-${how}-`);
      const files = sessionFiles(root, "only\n");
      renameIntoNameRefused(() => assert.throws(() => vaultCopy(store, root, KEY, files), /EPERM/));
      const stage = path.join(account(root), STAGING);
      // The staging folder half-way through another process's rename, under its aside name: a live process's, or a gone
      // one's whose aside a listing that fails never shows to recoverAsides.
      const at = how === "live" ? liveAside(root, STAGING) : path.join(account(root), `.${STAGING}.4194300-${crypto.randomBytes(4).toString("hex")}00000000.aside`);
      fs.renameSync(stage, at);
      const mut = fsMod as unknown as Record<string, unknown>;
      const readdir = fsMod.readdirSync;
      if (how === "unlistable") {
        mut.readdirSync = function (this: unknown, ...a: unknown[]) {
          if (String(a[0]) === ".") throw Object.assign(new Error("EIO: i/o error, scandir"), { code: "EIO" });
          return (readdir as (...x: unknown[]) => unknown).apply(this, a);
        };
        syncBuiltinESMExports();
      }
      try {
        try {
          vaultSettle(store, root, KEY);
        } catch {
          /* checked below */
        }
      } finally {
        mut.readdirSync = readdir;
        syncBuiltinESMExports();
      }
      assert.equal(pending(store).length, 1, `${how}: the publication stays recorded`);
      assert.equal(transcriptAt(at), "only\n", `${how}: the complete copy is where it was`);
      assert.equal(vaultEntry(store, KEY), null, `${how}: no row`);
    });
  }
});

test("a folder swapped in at the copy's name before the copy looks is not taken for the old copy, even with its very contents", { skip }, async () => {
  await withStore((store) => {
    reset(store);
    const root = realTmp("nx-vrej-preswap-");
    const { files } = replacement(store, root);
    // Before the copy runs: the old copy replaced by a clone of itself (same transcript, same manifest).
    const clone = path.join(realTmp("nx-vrej-preswap-clone-"), "c");
    fs.cpSync(copyDir(root), clone, { recursive: true });
    fs.rmSync(copyDir(root), { recursive: true });
    fs.renameSync(clone, copyDir(root));
    const foreign = ino(copyDir(root));
    // The copy stops with its staged copy complete (its rename into place refused), and the next settle finishes it.
    renameIntoNameRefused(() => assert.throws(() => vaultCopy(store, root, KEY, files)));
    vaultSettle(store, root, KEY);
    assert.notEqual(ino(copyDir(root)), foreign, "the foreign folder was taken for the old copy");
    assert.equal(transcriptAt(copyDir(root)), "second\n", "the complete staged copy was published");
    agree(store, root, "after the settle");
    assert.deepEqual(pending(store), []);
  });
});

test("a committed publication whose copy left its name keeps the old copy aside and its record: nothing is removed on a guess", { skip }, async () => {
  await withStore((store) => {
    reset(store);
    const root = realTmp("nx-vrej-committed-");
    const { files, oldIno } = replacement(store, root);
    // The removal of the old copy after the commit fails (its first rename refused): the record stays, committed.
    const db = store.db as unknown as { run: (sql: string, ...a: unknown[]) => unknown };
    const run = db.run;
    let committed = false;
    db.run = function (this: unknown, sql: string, ...a: unknown[]) {
      const r = run.call(this, sql, ...a);
      if (/SET committed = 1/.test(sql)) committed = true;
      return r;
    };
    const rename = fsMod.renameSync;
    fsMod.renameSync = ((a: fs.PathLike, b: fs.PathLike) => {
      if (committed) throw Object.assign(new Error("EPERM: operation not permitted, rename"), { code: "EPERM" });
      return rename(a, b);
    }) as typeof fs.renameSync;
    syncBuiltinESMExports();
    try {
      vaultCopy(store, root, KEY, files);
    } finally {
      db.run = run;
      fsMod.renameSync = rename;
      syncBuiltinESMExports();
    }
    assert.ok(committed && pending(store).length === 1, "committed, the old copy not yet removed");
    // The new copy is taken away from its name before the next settle.
    fs.renameSync(copyDir(root), path.join(realTmp("nx-vrej-committed-away-"), "c"));
    vaultSettle(store, root, KEY);
    assert.equal(foldersWith(root, oldIno).length, 1, "the old copy is still there");
    assert.equal(pending(store).length, 1, "the record stays");
  });
});

test("an account folder reached through a linked provider folder is not taken for an absent one", { skip }, async () => {
  await withStore((store) => {
    reset(store);
    const root = realTmp("nx-vrej-linkedup-");
    const files = sessionFiles(root, "only\n");
    renameIntoNameRefused(() => assert.throws(() => vaultCopy(store, root, KEY, files), /EPERM/));
    const provider = path.join(root, "vault", "claude");
    const away = path.join(realTmp("nx-vrej-linkedup-away-"), "claude");
    fs.renameSync(provider, away);
    fs.symlinkSync(realTmp("nx-vrej-linkedup-empty-"), provider, "junction");
    try {
      vaultSettle(store, root, KEY);
    } catch {
      /* checked below */
    }
    assert.equal(pending(store).length, 1, "the publication stays recorded");
    assert.ok(fs.existsSync(path.join(away, "work", STAGING, "transcript.jsonl")), "the complete copy is untouched");
  });
});

/** A record of another part of the conversation that settling cannot decide: a live process's aside in the account. */
const OTHER = "claude/work/9b9b-part";
function otherPartUnsettled(store: Store, root: string): void {
  store.db.run(
    "INSERT INTO vault_publishing (key, token, tmp, path, sha256, bytes, copied_at, source_mtime) VALUES (?, 't', ?, ?, 'x', 1, '2026-12-01T00:00:00.000Z', 0)",
    OTHER,
    "9b9b-part.tmp-1",
    path.join(account(root), "9b9b-part"),
  );
  fs.writeFileSync(liveAside(root, "9b9b-part"), "held");
}
const CONV = { root: KEY, parts: [KEY, OTHER] };

test("the vault pin is refused while another part of the conversation is unsettled", { skip }, async () => {
  await withStore((store) => {
    reset(store);
    const root = realTmp("nx-vrej-pinpart-");
    seeded(store, root);
    otherPartUnsettled(store, root);
    assert.throws(() => keepCopied(store, root, CONV, [KEY]), /not settled/);
    assert.ok(!conversationEntry(store, CONV)?.pinned, "nothing is pinned");
  });
});

test("a clear of one part keeps the conversation's pin while another part is unsettled", { skip }, async () => {
  await withStore((store) => {
    reset(store);
    const root = realTmp("nx-vrej-clearpart-");
    seeded(store, root);
    keepConversation(store, root, CONV, () => ({ pinned: true }));
    otherPartUnsettled(store, root);
    vaultClear(store, root, { provider: "claude", account: "work" }, () => CONV);
    assert.ok(conversationEntry(store, CONV)?.pinned, "the pin stays while a part is unsettled");
  });
});

test("a restore refuses a folder at the copy's name that is not the row's folder, even with the row's transcript", { skip }, async () => {
  await withStore((store) => {
    reset(store);
    const root = realTmp("nx-vrej-restore-id-");
    const files = seeded(store, root);
    const clone = path.join(realTmp("nx-vrej-restore-id-clone-"), "c");
    fs.cpSync(copyDir(root), clone, { recursive: true });
    fs.writeFileSync(path.join(clone, "session", "planted"), "someone else's");
    fs.rmSync(copyDir(root), { recursive: true });
    fs.renameSync(clone, copyDir(root));
    fs.rmSync(files.transcript);
    fs.rmSync(files.sessionDir, { recursive: true });
    assert.throws(() => vaultRestore(store, KEY, files), /not the folder its row names/);
    assert.ok(!fs.existsSync(files.transcript), "nothing was restored");
    assert.ok(!fs.existsSync(path.join(files.sessionDir, "planted")), "nothing of the foreign folder was restored");
  });
});

test("a copy stopped before its publication is recorded takes back only its own staging folder", { skip }, async () => {
  await withStore((store) => {
    reset(store);
    const plain = realTmp("nx-vrej-own-count-");
    const steps = steppedWithStore(store, () => {}, () => vaultCopy(store, plain, KEY, sessionFiles(plain, "only\n")));
    let swapped = 0;
    for (let k = 1; k <= steps; k++) {
      reset(store);
      const root = realTmp("nx-vrej-own-");
      const files = sessionFiles(root, "only\n");
      let done = false;
      const swap = () => {
        const at = path.join(account(root), STAGING);
        // Once the copy pinned and began filling its staging folder (a folder at the name before that is the one it
        // builds, 5.5p), and before its publication is recorded.
        if (done || !fs.existsSync(path.join(at, "transcript.jsonl")) || fs.existsSync(path.join(at, "manifest.json")) || pending(store).length) return;
        try {
          fs.renameSync(at, path.join(realTmp("nx-vrej-own-moved-"), "b"));
        } catch (e) {
          if (refusedOnWindows(e)) return;
          throw e;
        }
        fs.mkdirSync(at);
        fs.writeFileSync(path.join(at, "mine"), "someone else's");
        done = true;
        swapped++;
      };
      steppedWithStore(store, (i) => i === k && swap(), () => {
        try {
          vaultCopy(store, root, KEY, files);
        } catch {
          /* the swap makes the copy fail; what it took back is checked below */
        }
      });
      if (done) assert.equal(fs.readFileSync(path.join(account(root), STAGING, "mine"), "utf8"), "someone else's", `after step ${k}: a folder the copy did not make was removed`);
    }
    assert.ok(swapped > 0, "the staging folder was swapped before the record");
  });
});
