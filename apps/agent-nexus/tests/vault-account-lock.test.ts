// environment-repository 5.5k: the vault's copy, restore, retention and clear of one account run under one lock. A
// second actor in ANOTHER PROCESS (a real `vaultCopy`, a second clear, a retention round) acts right after every fs step
// and every store call of a prune, a clear and a restore; afterwards the copy folder and its row agree, and an auto-keep
// opt-out a clear relied on stays on. The lock is a SQLite file of its own (`vaultLockFile`): a holder killed outright
// lets go of it.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { spawn, spawnSync } from "node:child_process";

import { Store, storeFile } from "../src/store/store.js";
import { openDriver, openDriverSync, StoreUnavailable } from "../src/store/driver.js";
import { keepOptedOut, updateLibrary, vaultClear, vaultCopy, vaultEntry, vaultLockFile, vaultPrune, vaultRestore, VaultBusy, VaultSkipped } from "../src/library.js";
import { realTmp, stepped } from "./step-sweep.js";

const skip = await openDriver(":memory:").then(
  (d) => (d.close(), false as const),
  (e) => (e instanceof StoreUnavailable ? e.message : (() => { throw e; })()),
);

const ID = "5d1e-locked";
const KEY = `claude/work/${ID}`;
const account = (root: string) => path.join(root, "vault", "claude", "work");
const copyDir = (root: string) => path.join(account(root), ID);
const sha = (p: string) => crypto.createHash("sha256").update(fs.readFileSync(p)).digest("hex");
type Files = ReturnType<typeof sessionFiles>;

/** A Claude session on disk below `<root>/cfg`: its transcript `body`, and a session folder with one file. */
function sessionFiles(root: string, body: string) {
  const cfg = path.join(root, "cfg");
  const files = {
    transcript: path.join(cfg, "projects", "-repo", `${ID}.jsonl`),
    sessionDir: path.join(cfg, "projects", "-repo", ID),
    fileHistory: path.join(cfg, "file-history", ID),
  };
  fs.mkdirSync(path.join(files.sessionDir, "subagents"), { recursive: true });
  fs.writeFileSync(path.join(files.sessionDir, "subagents", "a.jsonl"), "sub\n");
  fs.mkdirSync(files.fileHistory, { recursive: true });
  fs.writeFileSync(path.join(files.fileHistory, "edit@v1"), "before\n");
  fs.writeFileSync(files.transcript, body);
  return files;
}

/** One real copy in the vault, its row made old so retention prunes it. */
function seeded(store: Store, root: string): Files {
  const files = sessionFiles(root, "first\n");
  vaultCopy(store, root, KEY, files);
  store.db.run("UPDATE vault SET copied_at = '2026-01-01T00:00:00.000Z' WHERE key = ?", KEY);
  return files;
}

/** The copy folder and its row agree: a row names a folder holding the bytes it hashed; no row, no folder. */
function agree(store: Store, root: string, what: string, key = KEY): void {
  const row = vaultEntry(store, key);
  const dir = path.join(root, "vault", ...key.split("/"));
  const transcript = path.join(dir, "transcript.jsonl");
  if (row) assert.ok(fs.existsSync(transcript) && sha(transcript) === row.sha256, `${what}: the row of ${key} stayed but its folder is gone or another one`);
  else assert.ok(!fs.existsSync(dir), `${what}: the folder of ${key} stayed but its row is gone`);
}
const OTHER = `claude/other/${ID}`;

/**
 * Like `stepped`, but a store call (`get`, `all`, `run`) is a step too: the moment between a read of the rows and the
 * next fs call is where another process's copy lands. `after` is never re-entered by what it does itself.
 */
function steppedWithStore(store: Store, after: (i: number) => void, fn: () => void): number {
  let i = 0;
  let inside = false;
  const step = () => {
    if (inside) return;
    inside = true;
    try {
      after(++i);
    } finally {
      inside = false;
    }
  };
  const db = store.db as unknown as Record<"get" | "all" | "run", (...a: unknown[]) => unknown>;
  const saved = { get: db.get, all: db.all, run: db.run };
  for (const k of ["get", "all", "run"] as const) {
    db[k] = function (this: unknown, ...a: unknown[]) {
      try {
        return saved[k].apply(this, a);
      } finally {
        step();
      }
    };
  }
  try {
    stepped(() => step(), fn, { realpath: true });
  } finally {
    Object.assign(db, saved);
  }
  return i;
}

// The other process: the same library and store modules, the same store file, waiting for no lock (`lockWaitMs: 0`).
const childDir = realTmp("nx-vlock-child-");
const ACTOR = path.join(childDir, "actor.mjs");
fs.writeFileSync(
  ACTOR,
  `const lib = await import(${JSON.stringify(new URL("../src/library.js", import.meta.url).href)});
const st = await import(${JSON.stringify(new URL("../src/store/store.js", import.meta.url).href)});
const [op, file, root, key, files, nowMs] = JSON.parse(process.argv[2]);
const store = await st.Store.open(file);
let out;
try {
  if (op === "copy") (lib.vaultCopy(store, root, key, files, { lockWaitMs: 0 }), (out = "published"));
  else if (op === "clear") out = lib.vaultClear(store, root, { provider: "claude", account: "work" }, undefined, { lockWaitMs: 0 }).removed.includes(key) ? "removed" : "nothing";
  else if (op === "prune") out = lib.vaultPrune(store, root, { maxAgeDays: 1, maxBytes: null }, nowMs, undefined, { lockWaitMs: 0 }).removed.length ? "pruned" : "nothing";
} catch (e) {
  out = e instanceof lib.VaultBusy ? "busy" : "error: " + e.message;
}
store.close();
process.stdout.write(out);
`,
);
// Now: the seeded rows (copied 2026-01-01) are past the 1-day rule, a copy published during the test is not.
const NOW = Date.now();

/** `op` run by another process against the same store and vault; its outcome word. */
function other(op: "copy" | "clear" | "prune", store: Store, root: string, files: Files | null, key = KEY): string {
  const r = spawnSync(process.execPath, [ACTOR, JSON.stringify([op, store.file, root, key, files, NOW])], { encoding: "utf8", cwd: childDir });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout;
}

/** Every auto-keep opt-out gone (the table exists once the first one was set). */
function clearOptOuts(store: Store): void {
  if (store.db.get("SELECT 1 AS x FROM sqlite_master WHERE name = 'library_keep_cleared'")) store.db.run("DELETE FROM library_keep_cleared");
}

/** Whether another opener could take `file`'s lock right now (a separate SQLite connection; this process's too). */
function lockFree(file: string): boolean {
  const d = openDriverSync(file);
  try {
    d.exec("PRAGMA busy_timeout = 0");
    d.exec("BEGIN IMMEDIATE");
    d.exec("ROLLBACK");
    return true;
  } catch {
    return false;
  } finally {
    d.close();
  }
}

async function withStore(fn: (store: Store) => void): Promise<void> {
  const home = realTmp("nx-vlock-store-");
  const store = await Store.open(storeFile(home));
  try {
    fn(store);
  } finally {
    store.close();
  }
}

const prune = (store: Store, root: string) => void vaultPrune(store, root, { maxAgeDays: 1, maxBytes: null }, NOW);
const clear = (store: Store, root: string) => void vaultClear(store, root, { provider: "claude", account: "work" });
const clearAll = (store: Store, root: string) => void vaultClear(store, root, "all");

for (const [what, op] of [["retention", prune], ["vaultClear of the account", clear], ["vaultClear of everything", clearAll]] as const) {
  test(`${what}: a copy published by another process at any step leaves the copy folder and its row agreeing`, { skip }, async () => {
    await withStore((store) => {
      const plain = realTmp("nx-vlock-count-");
      seeded(store, plain);
      const steps = steppedWithStore(store, () => {}, () => op(store, plain));
      assert.ok(steps > 5, `${steps} steps`);
      const outcomes = new Set<string>();
      for (let k = 0; k <= steps; k++) {
        store.db.run("DELETE FROM vault");
        const root = realTmp("nx-vlock-race-");
        const files = seeded(store, root);
        let published = false;
        const publish = () => {
          fs.writeFileSync(files.transcript, `newer ${k}\n`);
          const o = other("copy", store, root, files);
          published = o === "published";
          outcomes.add(o);
          // The whole vault's clear also meets a first copy into an account it has not seen.
          if (op === clearAll) other("copy", store, root, files, OTHER);
        };
        if (k === 0) publish();
        steppedWithStore(store, (i) => i === k && publish(), () => {
          try {
            op(store, root);
          } catch {
            /* a refusal is a fine outcome; folder and row decide */
          }
        });
        agree(store, root, `${what}, copy published after step ${k}`);
        if (op === clearAll) agree(store, root, `${what}, first copy of another account published after step ${k}`, OTHER);
        // A copy published while retention ran is younger than its rule: whatever retention decided before, it stays.
        if (op === prune && published) {
          const row = vaultEntry(store, KEY);
          assert.ok(row && row.copiedAt !== "2026-01-01T00:00:00.000Z", `after step ${k}: the fresh copy was pruned on the old row's decision`);
        }
        store.db.run("DELETE FROM vault WHERE key = ?", OTHER);
      }
      // Both happened: copies landed outside the operation's hold, and were refused inside it.
      assert.deepEqual([...outcomes].sort(), ["busy", "published"], [...outcomes].join(", "));
    });
  });
}

test("vaultClear: tidying the emptied provider folder never strands another account's copy published meanwhile", { skip }, async () => {
  await withStore((store) => {
    const SECOND = `claude/other/${ID}`;
    const THIRD = `claude/third/${ID}`;
    const plain = realTmp("nx-vlock-tidy-count-");
    seeded(store, plain);
    const steps = steppedWithStore(store, () => {}, () => clear(store, plain));
    let published = 0;
    for (let k = 1; k < steps; k++) {
      store.db.run("DELETE FROM vault");
      const root = realTmp("nx-vlock-tidy-");
      const files = seeded(store, root);
      // Two other processes publish the first copy of two other accounts of the same provider, one step apart: the
      // second recreates the provider folder should the clear have moved it away in between.
      const outcomes: string[] = [];
      steppedWithStore(store, (i) => {
        if (i === k) outcomes.push(other("copy", store, root, files, SECOND));
        if (i === k + 1) outcomes.push(other("copy", store, root, files, THIRD));
      }, () => {
        try {
          clear(store, root);
        } catch {
          /* refused */
        }
      });
      if (outcomes.includes("published")) published++;
      for (const [key, o] of [[SECOND, outcomes[0]], [THIRD, outcomes[1]]] as const) {
        agree(store, root, `tidy, step ${k}`, key);
        if (o === "published") assert.ok(vaultEntry(store, key), `after step ${k}: ${key} was published and must stay`);
      }
    }
    assert.ok(published > 0, "the other processes did publish");
  });
});

test("vaultClear: a clear whose copy was refused does not set back an auto-keep opt-out a clear in another process relied on", { skip }, async () => {
  await withStore((store) => {
    const plain = realTmp("nx-vlock-optout-count-");
    seeded(store, plain);
    const steps = steppedWithStore(store, () => {}, () => clear(store, plain));
    let busy = 0;
    for (let k = 1; k <= steps; k++) {
      store.db.run("DELETE FROM vault");
      clearOptOuts(store);
      const root = realTmp("nx-vlock-optout-");
      const files = seeded(store, root);
      let otherRemoved = false;
      steppedWithStore(store, (i) => {
        if (i !== k) return;
        // Another clear of the account removes the copy, then a copy is put back at its name (a new folder): the first
        // clear's removal of the folder it listed is refused.
        const o = other("clear", store, root, null);
        otherRemoved = o === "removed";
        if (o === "busy") busy++;
        fs.writeFileSync(files.transcript, `again ${k}\n`);
        other("copy", store, root, files);
      }, () => {
        try {
          clear(store, root);
        } catch {
          /* refused */
        }
      });
      if (otherRemoved) assert.equal(keepOptedOut(store, KEY), true, `after step ${k}: the other clear removed the copy, so the opt-out stays on`);
      agree(store, root, `opt-out case, step ${k}`);
    }
    assert.ok(busy > 0, "the other clear met the lock");
  });
});

test("vaultClear of an account with rows but no folder: a clear in another process at any step does not set back the opt-out", { skip }, async () => {
  await withStore((store) => {
    // A row whose copy folder (and account folder) is gone: the clear has nothing to remove, only rows to drop.
    const stale = (root: string) => {
      store.db.run("DELETE FROM vault");
      clearOptOuts(store);
      store.db.run("INSERT INTO vault (key, path, sha256, bytes, copied_at, source_mtime) VALUES (?, ?, 'x', 5, '2026-01-01T00:00:00.000Z', 0)", KEY, copyDir(root));
    };
    const plain = realTmp("nx-vlock-stale-count-");
    stale(plain);
    const steps = steppedWithStore(store, () => {}, () => clear(store, plain));
    let busy = 0;
    for (let k = 1; k <= steps; k++) {
      const root = realTmp("nx-vlock-stale-");
      stale(root);
      let otherRemoved = false;
      steppedWithStore(store, (i) => {
        if (i !== k) return;
        const o = other("clear", store, root, null);
        otherRemoved = o === "removed";
        if (o === "busy") busy++;
      }, () => clear(store, root));
      if (otherRemoved) assert.equal(keepOptedOut(store, KEY), true, `after step ${k}`);
      assert.equal(vaultEntry(store, KEY), null, `after step ${k}: the stale row went`);
    }
    assert.ok(busy > 0, "the other clear met the lock although the account has no folder");
  });
});

test("restore reads the copy under the account's lock: retention in another process at any step never removes it mid-read", { skip }, async () => {
  await withStore((store) => {
    const plain = realTmp("nx-vlock-restore-count-");
    const pf = seeded(store, plain);
    fs.rmSync(pf.transcript);
    fs.rmSync(pf.sessionDir, { recursive: true });
    fs.rmSync(pf.fileHistory, { recursive: true });
    // The steps after which the restore holds the account's lock, measured on a plain run.
    const held: number[] = [];
    const lock = vaultLockFile(store, plain, "claude", "work");
    const steps = steppedWithStore(store, (i) => void (lockFree(lock) || held.push(i)), () => vaultRestore(store, KEY, pf));
    assert.ok(held.length > 3, `held after ${held.length} of ${steps} steps`);
    let inside = 0;
    for (let k = 1; k <= steps; k++) {
      store.db.run("DELETE FROM vault");
      const root = realTmp("nx-vlock-restore-");
      const files = seeded(store, root);
      fs.rmSync(files.transcript);
      fs.rmSync(files.sessionDir, { recursive: true });
      fs.rmSync(files.fileHistory, { recursive: true });
      let restored = false;
      let pruned = "";
      steppedWithStore(store, (i) => {
        if (i !== k) return;
        // The original is back meanwhile (so retention may prune the copy), then retention runs; only a transcript put
        // there here is taken away again, never one the restore wrote.
        const putHere = !fs.existsSync(files.transcript);
        if (putHere) fs.writeFileSync(files.transcript, "first\n");
        pruned = other("prune", store, root, null);
        if (putHere) fs.rmSync(files.transcript, { force: true });
      }, () => {
        try {
          vaultRestore(store, KEY, files);
          restored = true;
        } catch {
          /* refused */
        }
      });
      if (held.includes(k)) {
        inside++;
        assert.equal(pruned, "nothing", `after step ${k}: retention in another process removed the copy while the restore held it`);
        assert.ok(restored, `after step ${k}: the restore holding the account was not disturbed`);
      }
      if (restored) {
        assert.equal(fs.readFileSync(files.transcript, "utf8"), "first\n", `after step ${k}`);
        assert.equal(fs.readFileSync(path.join(files.sessionDir, "subagents", "a.jsonl"), "utf8"), "sub\n", `after step ${k}: the session folder came back whole`);
        assert.equal(fs.readFileSync(path.join(files.fileHistory, "edit@v1"), "utf8"), "before\n", `after step ${k}: the file history came back whole`);
      } else {
        assert.ok(!fs.existsSync(files.sessionDir) && !fs.existsSync(files.fileHistory), `after step ${k}: a refused restore leaves no half-written session folder or file history`);
        assert.ok(!fs.existsSync(files.transcript), `after step ${k}: nor a transcript`);
      }
      agree(store, root, `restore, step ${k}`);
    }
    assert.equal(inside, held.length);
  });
});

test("a copy started from inside a retention or clear that holds the account is refused at once (VaultBusy), never waited on", { skip }, async () => {
  await withStore((store) => {
    for (const [what, op] of [["retention", prune], ["clear", clear]] as const) {
      const root = realTmp("nx-vlock-nested-");
      const files = seeded(store, root);
      const lock = vaultLockFile(store, root, "claude", "work");
      const outcomes: unknown[] = [];
      // At the first step at which the operation holds the account's lock, a copy of the same account starts in this
      // process with the default wait.
      steppedWithStore(store, () => {
        if (outcomes.length || lockFree(lock)) return;
        const t = Date.now();
        try {
          vaultCopy(store, root, KEY, files);
          outcomes.push("published");
        } catch (e) {
          outcomes.push(e);
        }
        assert.ok(Date.now() - t < 1_000, `${what}: answered at once`);
      }, () => op(store, root));
      assert.equal(outcomes.length, 1, `${what}: the lock was seen held`);
      assert.ok(outcomes[0] instanceof VaultBusy, `${what}: ${String(outcomes[0])}`);
    }
  });
});

test("a copy's onlyIf is asked once the account's lock is held; false copies nothing (VaultSkipped)", { skip }, async () => {
  await withStore((store) => {
    const root = realTmp("nx-vlock-onlyif-");
    const files = seeded(store, root);
    const before = vaultEntry(store, KEY);
    const lock = vaultLockFile(store, root, "claude", "work");
    let askedHeld: boolean | null = null;
    fs.writeFileSync(files.transcript, "changed\n");
    assert.throws(() => vaultCopy(store, root, KEY, files, { onlyIf: () => ((askedHeld = !lockFree(lock)), false) }), VaultSkipped);
    assert.equal(askedHeld, true, "asked while the lock was held");
    assert.deepEqual(vaultEntry(store, KEY), before, "nothing published");
    assert.equal(fs.readFileSync(path.join(copyDir(root), "transcript.jsonl"), "utf8"), "first\n");
    assert.deepEqual(fs.readdirSync(account(root)), [ID], "no staging folder left");
    vaultCopy(store, root, KEY, files, { onlyIf: () => true });
    assert.equal(fs.readFileSync(path.join(copyDir(root), "transcript.jsonl"), "utf8"), "changed\n");
  });
});

test("retention: a session pinned at any step before retention takes the account's lock keeps its copy", { skip }, async () => {
  await withStore((store) => {
    const plain = realTmp("nx-vlock-pin-count-");
    seeded(store, plain);
    const lock = vaultLockFile(store, plain, "claude", "work");
    let firstHeld = 0;
    const steps = steppedWithStore(store, (i) => void (!firstHeld && !lockFree(lock) && (firstHeld = i)), () => prune(store, plain));
    assert.ok(firstHeld > 1, `the lock is first held after step ${firstHeld} of ${steps}`);
    for (let k = 0; k < firstHeld; k++) {
      store.db.run("DELETE FROM vault");
      store.db.run("DELETE FROM library");
      const root = realTmp("nx-vlock-pin-");
      seeded(store, root);
      const pin = () => void updateLibrary(store, KEY, { pinned: true });
      if (k === 0) pin();
      steppedWithStore(store, (i) => i === k && pin(), () => prune(store, root));
      assert.ok(vaultEntry(store, KEY) && fs.existsSync(path.join(copyDir(root), "transcript.jsonl")), `pinned after step ${k}: the copy stays`);
    }
  });
});

test("retention: an original deleted at any step before retention takes the account's lock keeps its copy (it may be the last)", { skip }, async () => {
  await withStore((store) => {
    const plain = realTmp("nx-vlock-last-count-");
    seeded(store, plain);
    const lock = vaultLockFile(store, plain, "claude", "work");
    let firstHeld = 0;
    steppedWithStore(store, (i) => void (!firstHeld && !lockFree(lock) && (firstHeld = i)), () => prune(store, plain));
    assert.ok(firstHeld > 1);
    for (let k = 1; k < firstHeld; k++) {
      store.db.run("DELETE FROM vault");
      const root = realTmp("nx-vlock-last-");
      const files = seeded(store, root);
      steppedWithStore(store, (i) => void (i === k && fs.rmSync(files.transcript, { force: true })), () => prune(store, root));
      assert.ok(vaultEntry(store, KEY) && fs.existsSync(path.join(copyDir(root), "transcript.jsonl")), `original gone after step ${k}: the copy stays`);
    }
  });
});

/** Holds `file`'s lock in another process until killed; resolves once it is held. */
async function holder(file: string): Promise<ReturnType<typeof spawn>> {
  const driver = new URL("../src/store/driver.js", import.meta.url).href;
  const child = spawn(process.execPath, ["-e", `const d = (await import(${JSON.stringify(driver)})).openDriverSync(${JSON.stringify(file)}); d.exec("BEGIN IMMEDIATE"); process.stdout.write("held"); setInterval(() => {}, 1000);`, "--input-type=module"], { stdio: ["ignore", "pipe", "inherit"] });
  await new Promise<void>((resolve, reject) => {
    child.stdout!.once("data", () => resolve());
    child.once("exit", (c) => reject(new Error(`holder exited ${c}`)));
  });
  return child;
}

test("the account's lock: a live holder in another process refuses a copy, a restore and a clear (VaultBusy, nothing changed); a holder killed outright lets go of it", { skip }, async () => {
  const home = realTmp("nx-vlock-store-");
  const store = await Store.open(storeFile(home));
  try {
    const root = realTmp("nx-vlock-held-");
    const files = seeded(store, root);
    const before = vaultEntry(store, KEY)!;
    const file = vaultLockFile(store, root, "claude", "work");
    assert.ok(fs.existsSync(file), "the lock file sits beside the store");
    assert.ok(!path.relative(path.dirname(store.file), file).startsWith(".."), file);
    const child = await holder(file);
    try {
      fs.writeFileSync(files.transcript, "second\n");
      assert.throws(() => vaultCopy(store, root, KEY, files, { lockWaitMs: 50 }), VaultBusy);
      assert.deepEqual(vaultEntry(store, KEY), before, "nothing published while another process holds the account");
      assert.deepEqual(fs.readdirSync(account(root)), [ID], "and nothing made in the account folder");
      assert.throws(() => vaultClear(store, root, { provider: "claude", account: "work" }, undefined, { lockWaitMs: 50 }), VaultBusy);
      // Another spelling of the account is the same folder on a case-insensitive volume, so it is the same lock.
      assert.throws(() => vaultClear(store, root, { provider: "claude", account: "Work" }, undefined, { lockWaitMs: 50 }), VaultBusy);
      assert.equal(vaultPrune(store, root, { maxAgeDays: 1, maxBytes: null }, NOW, undefined, { lockWaitMs: 50 }).removed.length, 0, "retention leaves it to the next round");
      const gone = sessionFiles(realTmp("nx-vlock-held-restore-"), "x");
      fs.rmSync(gone.transcript);
      assert.throws(() => vaultRestore(store, KEY, gone, { lockWaitMs: 50 }), VaultBusy);
      assert.ok(vaultEntry(store, KEY) && fs.existsSync(copyDir(root)));
    } finally {
      child.kill("SIGKILL");
      await new Promise((r) => child.once("exit", r));
    }
    const t = Date.now();
    vaultCopy(store, root, KEY, files, { lockWaitMs: 50 });
    assert.ok(Date.now() - t < 5_000);
    assert.equal(fs.readFileSync(path.join(copyDir(root), "transcript.jsonl"), "utf8"), "second\n", "the killed holder's lock is gone with it");
  } finally {
    store.close();
  }
});

test("nothing of the lock is made in the vault, and the lock is free after every operation, also one that throws", { skip }, async () => {
  await withStore((store) => {
    const root = realTmp("nx-vlock-gone-");
    const files = seeded(store, root);
    const free = (what: string) => {
      assert.deepEqual(fs.existsSync(account(root)) ? fs.readdirSync(account(root)).filter((n) => n !== ID) : [], [], `${what}: only copies in the account folder`);
      const d = openDriverSync(vaultLockFile(store, root, "claude", "work"));
      try {
        d.exec("PRAGMA busy_timeout = 0");
        d.exec("BEGIN IMMEDIATE");
        d.exec("ROLLBACK");
      } finally {
        d.close();
      }
    };
    free("after the copy");
    fs.rmSync(files.transcript);
    vaultRestore(store, KEY, files);
    free("after the restore");
    assert.throws(() => vaultRestore(store, KEY, files)); // the transcript is there: refused
    free("after a refused restore");
    store.db.run("UPDATE vault SET copied_at = '2026-01-01T00:00:00.000Z' WHERE key = ?", KEY);
    fs.rmSync(files.transcript);
    prune(store, root); // the original is gone: kept
    free("after retention");
    const r = vaultClear(store, root, { provider: "claude", account: "work" });
    assert.deepEqual([r.removed, r.left], [[KEY], undefined]);
    assert.ok(!fs.existsSync(account(root)), "the emptied account folder still goes");
    free("after the clear");
  });
});
