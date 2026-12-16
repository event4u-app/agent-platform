// environment-repository 5.5s: every vault step is a look followed by an act by plain name in the held account folder,
// so a process of the same user can replace the entry in between. The protocol (ADR-012 § The vault's looks and acts):
// an act either reaches the entry looked at or fails safely. Proven here by a sweep that, after every fs and store step
// of each vault operation, replaces each entry of the account folder with a foreign folder (the entry itself moved out
// of the vault, as that process would), then holds the operation and the next settle to two invariants:
//   1. the foreign folder is never removed or written: it stays, byte for byte;
//   2. no vault row and no publication record ever names it (by its identity) as a copy.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";

import type { Store } from "../src/store/store.js";
import { vaultClear, vaultCopy, vaultPrune, vaultRestore, vaultSettle } from "../src/library.js";
import { syncBuiltinESMExports } from "node:module";
import { nodeFs, realTmp, refusedOnWindows, snapshot } from "./step-sweep.js";
import { account, KEY, seeded, sessionFiles, skip, steppedWithStore, withStore, type Files } from "./vault-sweep.js";

const reset = (store: Store) => {
  store.db.run("DELETE FROM vault");
  store.db.run("DELETE FROM library");
  if (store.db.get("SELECT 1 AS x FROM sqlite_master WHERE name = 'vault_publishing'")) store.db.run("DELETE FROM vault_publishing");
};

interface Op {
  name: string;
  setup: (store: Store, root: string) => Files;
  run: (store: Store, root: string, files: Files) => void;
}

const OPS: Op[] = [
  {
    name: "a copy replacing the copy",
    setup: (store, root) => {
      const files = seeded(store, root);
      fs.writeFileSync(files.transcript, "second\n");
      return files;
    },
    run: (store, root, files) => void vaultCopy(store, root, KEY, files),
  },
  { name: "a first copy", setup: (_store, root) => (fs.mkdirSync(account(root), { recursive: true }), sessionFiles(root, "first\n")), run: (store, root, files) => void vaultCopy(store, root, KEY, files) },
  {
    name: "a restore",
    setup: (store, root) => {
      const files = seeded(store, root);
      fs.rmSync(files.transcript);
      fs.rmSync(files.sessionDir, { recursive: true });
      fs.rmSync(files.fileHistory, { recursive: true });
      return files;
    },
    run: (store, _root, files) => vaultRestore(store, KEY, files),
  },
  { name: "retention", setup: seeded, run: (store, root) => void vaultPrune(store, root, { maxAgeDays: 1, maxBytes: null }, Date.UTC(2026, 11, 5)) },
  { name: "a clear", setup: seeded, run: (store, root) => void vaultClear(store, root, { provider: "claude", account: "work" }) },
];

/** The account folder's entries, sorted; none when it is not there (or is not a plain folder). */
function entries(root: string): string[] {
  try {
    const st = fs.lstatSync(account(root));
    if (!st.isDirectory()) return [];
    return fs.readdirSync(account(root)).sort();
  } catch {
    return [];
  }
}

/** Every identity a row or a record names as a copy (decimal inode text; the device is the same in one tmp folder). */
function namedInodes(store: Store): string[] {
  const out: string[] = [];
  for (const r of store.db.all<any>("SELECT folder_ino FROM vault")) if (r.folder_ino != null) out.push(String(r.folder_ino));
  if (store.db.get("SELECT 1 AS x FROM sqlite_master WHERE name = 'vault_publishing'")) {
    for (const r of store.db.all<any>("SELECT tmp_ino, old_ino FROM vault_publishing")) for (const v of [r.tmp_ino, r.old_ino]) if (v != null) out.push(String(v));
  }
  return out;
}

/** The entry at `name` moved out of the vault and a foreign folder put in its place; null when that could not be done. */
function replaceWithForeign(root: string, name: string): { ino: string; snap: string; where: string } | null {
  const at = path.join(account(root), name);
  const away = path.join(realTmp("nx-vla-away-"), "e");
  try {
    fs.renameSync(at, away);
  } catch (e) {
    if (refusedOnWindows(e) || (e as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw e;
  }
  fs.mkdirSync(at);
  fs.writeFileSync(path.join(at, "transcript.jsonl"), "someone else's\n");
  fs.writeFileSync(path.join(at, "manifest.json"), JSON.stringify({ key: KEY, bytes: 1, publication: crypto.randomUUID() }));
  fs.writeFileSync(path.join(at, "marker"), crypto.randomUUID());
  return { ino: String(fs.lstatSync(at, { bigint: true }).ino), snap: snapshot(at), where: at };
}

/** Where a folder with inode `ino` is below `dir` (the vault may have moved it), or null. */
function findIno(dir: string, ino: string): string | null {
  let names: string[];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return null;
  }
  for (const n of names) {
    const p = path.join(dir, n);
    const st = fs.lstatSync(p, { bigint: true });
    if (String(st.ino) === ino && st.isDirectory()) return p;
    if (st.isDirectory() && !st.isSymbolicLink()) {
      const deeper = findIno(p, ino);
      if (deeper) return deeper;
    }
  }
  return null;
}

/** `fn` with every inode an lstat returned collected in `seen` (what the vault looked at). */
function looking(seen: Set<string>, fn: () => void): void {
  const saved = nodeFs.lstatSync;
  (nodeFs as { lstatSync: unknown }).lstatSync = function (this: unknown, ...a: unknown[]) {
    const st = (saved as (...x: unknown[]) => fs.Stats | fs.BigIntStats | undefined).apply(this, a);
    if (st) seen.add(String(st.ino));
    return st;
  };
  syncBuiltinESMExports();
  try {
    fn();
  } finally {
    (nodeFs as { lstatSync: unknown }).lstatSync = saved;
    syncBuiltinESMExports();
  }
}

/**
 * A foreign folder the vault looked at (an lstat returned it) may be removed: the vault owns its names and clears what
 * it finds there, by the identity it saw (5.5r). One it never looked at was reached by an act meant for another entry.
 */
function holds(store: Store, root: string, foreign: { ino: string; snap: string }, seen: Set<string>, at: string): void {
  const where = findIno(root, foreign.ino);
  if (!where) {
    assert.ok(seen.has(foreign.ino), `${at}: the foreign folder was removed without being looked at`);
  } else {
    const now = snapshot(where);
    if (now !== foreign.snap) assert.fail(`${at}: the foreign folder was written\nbefore:\n${foreign.snap}\nafter:\n${now}`);
  }
  assert.ok(!namedInodes(store).includes(foreign.ino), `${at}: a row or a record names the foreign folder as a copy`);
}

for (const op of OPS) {
  test(`5.5s: ${op.name} — an entry replaced between any look and its act is never removed, written or named`, { skip }, async () => {
    await withStore((store) => {
      // The entries of the account folder after each step of an undisturbed run: how many there are to replace.
      reset(store);
      const plain = realTmp("nx-vla-count-");
      const pf = op.setup(store, plain);
      const counts: number[] = [0];
      steppedWithStore(store, () => counts.push(entries(plain).length), () => {
        try {
          op.run(store, plain, pf);
        } catch {
          /* counted all the same */
        }
      });
      let swaps = 0;
      for (let k = 1; k < counts.length; k++) {
        for (let j = 0; j < counts[k]!; j++) {
          reset(store);
          const root = realTmp("nx-vla-");
          const files = op.setup(store, root);
          const put: { foreign: { ino: string; snap: string; where: string } | null } = { foreign: null };
          const seen = new Set<string>();
          const looked = new Set<string>();
          looking(looked, () =>
            steppedWithStore(store, (i) => {
              if (i !== k || put.foreign) return;
              const names = entries(root);
              if (j < names.length) put.foreign = replaceWithForeign(root, names[j]!);
              looked.clear(); // only looks after the swap count
            }, () => {
              try {
                op.run(store, root, files);
              } catch {
                /* a refusal is a safe failure; the invariants decide */
              }
            }),
          );
          for (const x of looked) seen.add(x);
          const foreign = put.foreign;
          if (!foreign) continue;
          swaps++;
          const at = `${op.name}, entry ${j} replaced after step ${k}`;
          holds(store, root, foreign, seen, at);
          looking(seen, () => {
            try {
              vaultSettle(store, root, KEY);
            } catch {
              /* settling may refuse; the invariants decide */
            }
          });
          holds(store, root, foreign, seen, `${at}, then a settle`);
        }
      }
      assert.ok(swaps > 0, `${op.name}: no entry was replaced`);
    });
  });
}
