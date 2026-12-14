// environment-repository 5.5n: a vault copy's publication is recoverable. A copy in another process is stopped outright
// (the process exits) right after each of its fs steps and store calls, between its swap-in and its row among them; the
// next copy, restore or clear of the account then leaves the copy folder and its row agreeing, nothing of the stopped
// publication pending, and a restore brings back the bytes its row hashed. A row write that fails is settled the same way.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { spawnSync } from "node:child_process";

import type { Store } from "../src/store/store.js";
import { vaultClear, vaultCopy, vaultEntry, vaultPrune, vaultRestore, vaultSettle } from "../src/library.js";
import { nodeFs as fsMod, realTmp } from "./step-sweep.js";
import { syncBuiltinESMExports } from "node:module";
import { account, agree, copyDir, KEY, seeded, sessionFiles, skip, withStore, type Files } from "./vault-sweep.js";

const childDir = realTmp("nx-vpub-child-");
const COPIER = path.join(childDir, "copier.mjs");
fs.writeFileSync(
  COPIER,
  `const lib = await import(${JSON.stringify(new URL("../src/library.js", import.meta.url).href)});
const st = await import(${JSON.stringify(new URL("../src/store/store.js", import.meta.url).href)});
const sw = await import(${JSON.stringify(new URL("./vault-sweep.js", import.meta.url).href)});
const [file, root, key, files, stopAt] = JSON.parse(process.argv[2]);
const store = await st.Store.open(file);
const steps = sw.steppedWithStore(store, (i) => { if (i === stopAt) process.exit(70); }, () => lib.vaultCopy(store, root, key, files));
store.close();
process.stdout.write(String(steps));
`,
);

/** A copy of `files` in another process, stopped outright after step `stopAt` (0: never); the steps it took when it ran through. */
function copyStoppedAt(store: Store, root: string, files: Files, stopAt: number): number | "stopped" {
  const r = spawnSync(process.execPath, [COPIER, JSON.stringify([store.file, root, KEY, files, stopAt])], { encoding: "utf8", cwd: childDir });
  if (r.status === 70) return "stopped";
  assert.equal(r.status, 0, r.stderr);
  return Number(r.stdout);
}

const pending = (store: Store): unknown[] =>
  store.db.get("SELECT 1 AS x FROM sqlite_master WHERE name = 'vault_publishing'") ? store.db.all("SELECT * FROM vault_publishing") : [];

const goneAtSource = (files: Files) => {
  fs.rmSync(files.transcript, { force: true });
  fs.rmSync(files.sessionDir, { recursive: true, force: true });
  fs.rmSync(files.fileHistory, { recursive: true, force: true });
};

/** The next operation of the account; afterwards folder and row agree and nothing is pending. */
const NEXT = {
  copy: (store: Store, root: string, files: Files, at: string) => {
    vaultCopy(store, root, KEY, files);
    assert.equal(fs.readFileSync(path.join(copyDir(root), "transcript.jsonl"), "utf8"), fs.readFileSync(files.transcript, "utf8"), at);
  },
  restore: (store: Store, root: string, files: Files, at: string) => {
    // A complete copy existed the whole time once there was a row or a publication record: it must come back.
    const recoverable = !!vaultEntry(store, KEY) || pending(store).length > 0;
    goneAtSource(files);
    try {
      vaultRestore(store, KEY, files);
    } catch (e) {
      assert.ok(!recoverable, `${at}: the restore was refused (${(e as Error).message}) though a complete copy existed`);
      assert.equal(vaultEntry(store, KEY), null, at);
      return;
    }
    assert.equal(fs.readFileSync(files.transcript, "utf8"), fs.readFileSync(path.join(copyDir(root), "transcript.jsonl"), "utf8"), `${at}: restored other bytes than the copy holds`);
  },
  retention: (store: Store, root: string, files: Files, at: string) => {
    // A rule that prunes nothing kept and nothing young: the settling before the plan is what is asked of it.
    vaultPrune(store, root, { maxAgeDays: 3650, maxBytes: null });
    if (vaultEntry(store, KEY)) assert.ok(fs.existsSync(files.transcript), at);
  },
  clear: (store: Store, root: string) => {
    vaultClear(store, root, { provider: "claude", account: "work" });
    assert.equal(vaultEntry(store, KEY), null);
  },
} as const;

/** What the stopped copy publishes: a changed transcript over a copy, a first copy, or the same transcript with a grown file history. */
const KINDS = {
  replacement: (store: Store, root: string, k: number) => {
    const files = seeded(store, root);
    fs.writeFileSync(files.transcript, `second ${k}\n`);
    return files;
  },
  first: (_store: Store, root: string, k: number) => sessionFiles(root, `only ${k}\n`),
  "same transcript": (store: Store, root: string) => {
    const files = seeded(store, root);
    fs.writeFileSync(path.join(files.fileHistory, "edit@v2"), "a longer history than before\n");
    return files;
  },
} as const;

for (const [kind, make] of Object.entries(KINDS))
for (const next of Object.keys(NEXT) as (keyof typeof NEXT)[]) {
  test(`a ${kind} copy stopped after any step is settled by the next ${next}: folder and row agree, nothing pending`, { skip }, async () => {
    await withStore((store) => {
      const plain = realTmp("nx-vpub-count-");
      const pf = make(store, plain, 0);
      const steps = copyStoppedAt(store, plain, pf, 0);
      assert.ok(typeof steps === "number" && steps > 10, `${steps} steps`);
      let stopped = 0;
      for (let k = 1; k <= steps; k++) {
        store.db.run("DELETE FROM vault");
        if (pending(store).length) store.db.run("DELETE FROM vault_publishing");
        store.db.run("DELETE FROM library");
        const root = realTmp("nx-vpub-");
        const files = make(store, root, k);
        if (copyStoppedAt(store, root, files, k) === "stopped") stopped++;
        const at: string = `${kind} copy stopped after step ${k} of ${steps}, then ${next}`;
        NEXT[next](store, root, files, at);
        agree(store, root, at);
        assert.deepEqual(pending(store), [], `${at}: a publication is still pending`);
        // Whatever stays in the account folder is a copy: no staging folder of the stopped copy outlives a clear.
        if (next === "clear") assert.ok(!fs.existsSync(account(root)) || fs.readdirSync(account(root)).length === 0, `${at}: ${fs.existsSync(account(root)) ? fs.readdirSync(account(root)).join(", ") : ""}`);
      }
      // Later runs may take a few steps fewer than the counted one (the store's lock folder exists by then); every step a
      // run took was stopped at.
      assert.ok(stopped >= steps - 10, `${stopped} of ${steps} runs were stopped`);
    });
  });
}

// 5.5r: a replacement stopped before its row commits keeps the old copy and its row, the very folder (by identity); only
// one stopped after its row was written is the new copy.
test("a replacement stopped after any step before its row commits keeps the old copy and its row, by identity", { skip }, async () => {
  await withStore((store) => {
    const plain = realTmp("nx-vpub-keep-count-");
    const steps = copyStoppedAt(store, plain, KINDS.replacement(store, plain, 0), 0);
    assert.ok(typeof steps === "number" && steps > 10, `${steps} steps`);
    for (let k = 1; k <= steps; k++) {
      store.db.run("DELETE FROM vault");
      if (pending(store).length) store.db.run("DELETE FROM vault_publishing");
      store.db.run("DELETE FROM library");
      const root = realTmp("nx-vpub-keep-");
      const files = KINDS.replacement(store, root, k);
      const old = vaultEntry(store, KEY)!;
      const oldIno = fs.lstatSync(copyDir(root), { bigint: true }).ino;
      copyStoppedAt(store, root, files, k);
      const now = vaultEntry(store, KEY);
      assert.ok(now, `replacement stopped after step ${k}: the row went before any settle`);
      const committed = now.sha256 !== old.sha256;
      vaultSettle(store, root, KEY);
      const at: string = `replacement stopped after step ${k} of ${steps}, then a settle`;
      agree(store, root, at);
      assert.deepEqual(pending(store), [], `${at}: a publication is still pending`);
      assert.ok(vaultEntry(store, KEY), `${at}: no row`);
      if (committed) continue;
      assert.equal(vaultEntry(store, KEY)?.copiedAt, old.copiedAt, `${at}: the old copy's row went`);
      assert.equal(fs.lstatSync(copyDir(root), { bigint: true }).ino, oldIno, `${at}: the folder at the copy's name is not the old copy`);
    }
  });
});

test("a replacement whose row write fails keeps the old copy and its row: the next restore brings that back", { skip }, async () => {
  await withStore((store) => {
    const root = realTmp("nx-vpub-rowfail-");
    const files = seeded(store, root);
    fs.writeFileSync(files.transcript, "second\n");
    const db = store.db as unknown as { run: (sql: string, ...a: unknown[]) => unknown };
    const run = db.run;
    db.run = function (this: unknown, sql: string, ...a: unknown[]) {
      if (/^\s*INSERT INTO vault \(/.test(sql)) throw new Error("disk I/O error");
      return run.call(this, sql, ...a);
    };
    try {
      assert.throws(() => vaultCopy(store, root, KEY, files), /disk I\/O error/);
    } finally {
      db.run = run;
    }
    NEXT.restore(store, root, files, "after a failed row write");
    assert.equal(fs.readFileSync(files.transcript, "utf8"), "first\n", "the old copy came back (5.5r)");
    agree(store, root, "after a failed row write");
    assert.deepEqual(pending(store), []);
  });
});

test("settling never publishes a record onto a copy that only shares its transcript (another copy's folder at the name)", { skip }, async () => {
  await withStore((store) => {
    const root = realTmp("nx-vpub-ident-");
    const files = seeded(store, root);
    const before = vaultEntry(store, KEY)!;
    // A publication of the same transcript with more bytes, whose staging folder is gone (a settle stopped after taking it
    // back): the folder at the name is the old copy, with the very transcript the record hashed.
    store.db.run("INSERT INTO vault_publishing (key, token, tmp, path, sha256, bytes, copied_at, source_mtime) VALUES (?, 'not-this-copy', ?, ?, ?, ?, ?, 0)", KEY, `${KEY.split("/")[2]}.tmp-1`, before.path, before.sha256, before.bytes + 99, "2026-12-01T00:00:00.000Z");
    goneAtSource(files);
    vaultRestore(store, KEY, files);
    assert.equal(vaultEntry(store, KEY)!.bytes, before.bytes, "the old copy keeps its own row");
    agree(store, root, "after settling");
    assert.deepEqual(pending(store), []);
  });
});

test("a replacement whose rename into place fails keeps the old copy and its row: the next restore brings that back", { skip }, async () => {
  await withStore((store) => {
    const root = realTmp("nx-vpub-renamefail-");
    const files = seeded(store, root);
    fs.writeFileSync(files.transcript, "second\n");
    // The rename into place fails after the old copy went (as Windows refuses a folder a process holds open).
    let failed = false;
    const saved = fsMod.renameSync;
    fsMod.renameSync = ((a: fs.PathLike, b: fs.PathLike) => {
      if (!failed && String(b) === KEY.split("/")[2]) {
        failed = true;
        throw Object.assign(new Error("EPERM: operation not permitted, rename"), { code: "EPERM" });
      }
      return saved(a, b);
    }) as typeof fs.renameSync;
    syncBuiltinESMExports();
    try {
      assert.throws(() => vaultCopy(store, root, KEY, files), /EPERM/);
    } finally {
      fsMod.renameSync = saved;
      syncBuiltinESMExports();
    }
    assert.ok(failed, "the rename into place was refused");
    goneAtSource(files);
    vaultRestore(store, KEY, files);
    assert.equal(fs.readFileSync(files.transcript, "utf8"), "first\n", "the old copy came back (5.5r)");
    agree(store, root, "after a refused rename");
    assert.deepEqual(pending(store), []);
  });
});
