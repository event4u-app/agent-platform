// environment-repository 5.5o: what decides a vault operation is written and read under the account's lock. Another
// process pins, unpins or auto-keeps (`keepConversation`, `keepAuto`, as `sessions pin|unpin` and the background round
// do) right after every fs step and store call of a prune, a clear and a restore, and once after it: while the operation
// holds the lock the write is refused (VaultBusy), a pin or auto-keep that landed keeps its copy, an auto-keep after a
// clear does not keep the conversation again, and a restore puts the copy where the copy it read says it came from.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { spawn, spawnSync } from "node:child_process";

import type { Store } from "../src/store/store.js";
import { conversationEntry, keepOptedOut, onePart, updateLibrary, vaultClear, vaultEntry, vaultLockFile, vaultPrune, vaultRestore } from "../src/library.js";
import { realTmp } from "./step-sweep.js";
import { agree, copyDir, ID, KEY, lockFree, seeded, skip, steppedWithStore, withStore, type Files } from "./vault-sweep.js";

// The other process: the same library and store modules, the same store file, waiting for no lock (`lockWaitMs: 0`).
const childDir = realTmp("nx-vkeep-child-");
const ACTOR = path.join(childDir, "actor.mjs");
fs.writeFileSync(
  ACTOR,
  `const lib = await import(${JSON.stringify(new URL("../src/library.js", import.meta.url).href)});
const st = await import(${JSON.stringify(new URL("../src/store/store.js", import.meta.url).href)});
const [op, file, root, key, files] = JSON.parse(process.argv[2]);
const store = await st.Store.open(file);
const conv = lib.onePart(key);
let out;
try {
  if (op === "pin") out = lib.keepConversation(store, root, conv, () => ({ pinned: true }), { lockWaitMs: 0 }) ? "written" : "nothing";
  else if (op === "unpin") out = lib.keepConversation(store, root, conv, () => ({ pinned: false }), { lockWaitMs: 0 }) ? "written" : "nothing";
  else if (op === "autokeep") out = lib.keepAuto(store, root, conv, true, { lockWaitMs: 0 }) ? "written" : "nothing";
  else if (op === "copy") (lib.vaultCopy(store, root, key, files, { lockWaitMs: 0 }), (out = "published"));
  else if (op === "pin-then-mark") (lib.keepConversation(store, root, conv, () => ({ pinned: true }), { lockWaitMs: 5000 }), (await import("node:fs")).writeFileSync(files, "x"), (out = "written"));
} catch (e) {
  out = e instanceof lib.VaultBusy ? "busy" : "error: " + e.message;
}
store.close();
process.stdout.write(out);
`,
);
const NOW = Date.now();

type Write = "pin" | "unpin" | "autokeep";
function other(op: Write | "copy", store: Store, root: string, files: Files | null = null): string {
  const r = spawnSync(process.execPath, [ACTOR, JSON.stringify([op, store.file, root, KEY, files])], { encoding: "utf8", cwd: childDir });
  assert.equal(r.status, 0, r.stderr);
  assert.ok(!r.stdout.startsWith("error"), r.stdout);
  return r.stdout;
}

const reset = (store: Store) => {
  store.db.run("DELETE FROM vault");
  store.db.run("DELETE FROM library");
  if (store.db.get("SELECT 1 AS x FROM sqlite_master WHERE name = 'library_keep_cleared'")) store.db.run("DELETE FROM library_keep_cleared");
};
const goneAtSource = (files: Files) => {
  fs.rmSync(files.transcript, { force: true });
  fs.rmSync(files.sessionDir, { recursive: true, force: true });
  fs.rmSync(files.fileHistory, { recursive: true, force: true });
};
/** Where the copy now in the vault says its transcript came from (what `sessions vault <s> restore` reads). */
const manifestFiles = (root: string): Files => JSON.parse(fs.readFileSync(path.join(copyDir(root), "manifest.json"), "utf8")).source;

const OPS = {
  retention: (store: Store, root: string) => void vaultPrune(store, root, { maxAgeDays: 1, maxBytes: null }, NOW),
  clear: (store: Store, root: string) => void vaultClear(store, root, { provider: "claude", account: "work" }),
  restore: (store: Store, root: string) => void vaultRestore(store, KEY, () => manifestFiles(root)),
} as const;

/** One fresh vault for `op`: an old copy (pinned first when the write is an unpin); for a restore its original is gone. */
function setup(store: Store, op: keyof typeof OPS, write: Write, root: string): Files {
  reset(store);
  const files = seeded(store, root);
  if (write === "unpin") updateLibrary(store, KEY, { pinned: true });
  if (op === "restore") goneAtSource(files);
  return files;
}

for (const op of Object.keys(OPS) as (keyof typeof OPS)[]) {
  for (const write of ["pin", "unpin", "autokeep"] as const) {
    test(`${op}: ${{ pin: "a pin", unpin: "an unpin", autokeep: "an auto-keep" }[write]} by another process at any step is refused while the account is locked, and decides nothing behind it`, { skip }, async () => {
      await withStore((store) => {
        const plain = realTmp("nx-vkeep-count-");
        setup(store, op, write, plain);
        const lock = vaultLockFile(store, plain, "claude", "work");
        const held: number[] = [];
        const steps = steppedWithStore(store, (i) => void (lockFree(lock) || held.push(i)), () => OPS[op](store, plain));
        // Retention of a pinned copy plans nothing and takes no lock: the unpin then decides only the next round.
        const locks = !(op === "retention" && write === "unpin");
        if (locks) assert.ok(held.length > 1, `${op}: held after ${held.length} of ${steps} steps`);
        const outcomes = new Set<string>();
        // 0: before the operation; steps + 1: once it returned.
        for (let k = 0; k <= steps + 1; k++) {
          const root = realTmp("nx-vkeep-race-");
          const files = setup(store, op, write, root);
          let outcome = "";
          const act = () => void outcomes.add((outcome = other(write, store, root)));
          if (k === 0) act();
          let failed: unknown = null;
          steppedWithStore(store, (i) => i === k && act(), () => {
            try {
              OPS[op](store, root);
            } catch (e) {
              failed = e;
            }
          });
          if (k === steps + 1) act();
          const at = `${op}, ${write} after step ${k}`;
          if (held.includes(k)) assert.equal(outcome, "busy", `${at}: written while the account was locked`);
          agree(store, root, at);
          const entry = conversationEntry(store, onePart(KEY));
          // (Once retention returned, a pin finds the copy gone; `sessions pin` then copies it again.)
          if (op === "retention" && outcome === "written" && write !== "unpin" && k <= steps)
            assert.ok(vaultEntry(store, KEY) && fs.existsSync(path.join(copyDir(root), "transcript.jsonl")), `${at}: kept, yet its copy was pruned`);
          if (op === "clear" && write === "autokeep" && !vaultEntry(store, KEY))
            assert.ok(!entry?.autoKept && keepOptedOut(store, KEY), `${at}: the cleared conversation is auto-kept again`);
          if (op === "restore") {
            assert.equal(failed, null, `${at}: the restore failed: ${String(failed)}`);
            assert.equal(fs.readFileSync(files.transcript, "utf8"), "first\n", at);
          }
        }
        if (locks) assert.ok(outcomes.has("busy"), `the lock was met: ${[...outcomes].join(", ")}`);
      });
    });
  }
}

test("restore: the destinations are those of the copy it reads, also when another process republished it from another project folder before the lock", { skip }, async () => {
  await withStore((store) => {
    const prepare = (root: string) => {
      reset(store);
      goneAtSource(seeded(store, root));
    };
    const plain = realTmp("nx-vkeep-dest-count-");
    prepare(plain);
    const lock = vaultLockFile(store, plain, "claude", "work");
    const held: number[] = [];
    const steps = steppedWithStore(store, (i) => void (lockFree(lock) || held.push(i)), () => OPS.restore(store, plain));
    const lastHeld = Math.max(...held);
    let moved = 0;
    for (let k = 0; k <= lastHeld; k++) {
      const root = realTmp("nx-vkeep-dest-");
      prepare(root);
      let outcome = "";
      const republish = () => {
        // The session now lives in another project folder; its copy is made from there, then its original goes again.
        // Only its transcript and session folder: the file history's folder is shared with the restore's destination.
        const projects = path.join(root, "cfg", "projects", "-elsewhere");
        const elsewhere = { transcript: path.join(projects, `${ID}.jsonl`), sessionDir: path.join(projects, ID), fileHistory: path.join(root, "cfg", "file-history", ID) };
        fs.mkdirSync(elsewhere.sessionDir, { recursive: true });
        fs.writeFileSync(path.join(elsewhere.sessionDir, "s.txt"), "s\n");
        fs.writeFileSync(elsewhere.transcript, `moved ${k}\n`);
        outcome = other("copy", store, root, elsewhere);
        fs.rmSync(projects, { recursive: true });
      };
      if (k === 0) republish();
      steppedWithStore(store, (i) => i === k && republish(), () => OPS.restore(store, root));
      const at = `republished after step ${k} of ${steps}`;
      if (held.includes(k)) assert.equal(outcome, "busy", at);
      const want = manifestFiles(root);
      const body = fs.readFileSync(path.join(copyDir(root), "transcript.jsonl"), "utf8");
      assert.ok(fs.existsSync(want.transcript) && fs.readFileSync(want.transcript, "utf8") === body, `${at}: not restored where the copy it read came from (${want.transcript})`);
      const notThere = [path.join(root, "cfg", "projects", "-repo", `${ID}.jsonl`), path.join(root, "cfg", "projects", "-elsewhere", `${ID}.jsonl`)].filter((p) => p !== want.transcript);
      for (const p of notThere) assert.ok(!fs.existsSync(p), `${at}: restored to ${p} too`);
      if (outcome === "published") moved++;
      agree(store, root, at);
    }
    assert.ok(moved > 0, "the other process did republish before the lock");
  });
});

test("a name, tag or archive write reads and writes the entry in one store transaction: a pin another process writes after its read stays", { skip }, async () => {
  const home = realTmp("nx-vkeep-tx-");
  const { Store, storeFile } = await import("../src/store/store.js");
  const store = await Store.open(storeFile(home));
  try {
    const root = realTmp("nx-vkeep-tx-root-");
    const steps = steppedWithStore(store, () => {}, () => void updateLibrary(store, KEY, { archived: true }));
    assert.ok(steps >= 2, `${steps} steps`);
    for (let k = 1; k < steps; k++) {
      reset(store);
      updateLibrary(store, KEY, { name: "before" });
      const mark = path.join(realTmp("nx-vkeep-tx-mark-"), "pinned");
      let child: ReturnType<typeof spawn> | null = null;
      steppedWithStore(store, (i) => {
        if (i !== k) return;
        // Another process pins; this one waits a while for it, as a slow archive would, then goes on.
        child = spawn(process.execPath, [ACTOR, JSON.stringify(["pin-then-mark", store.file, root, KEY, mark])], { cwd: childDir, stdio: "ignore" });
        const nap = new Int32Array(new SharedArrayBuffer(4));
        for (let t = 0; t < 100 && !fs.existsSync(mark); t++) Atomics.wait(nap, 0, 0, 20);
      }, () => void updateLibrary(store, KEY, { archived: true }));
      await new Promise((r) => child!.once("exit", r));
      assert.ok(fs.existsSync(mark), `after step ${k}: the pin was written`);
      const e = conversationEntry(store, onePart(KEY));
      assert.ok(e?.pinned && e.archived && e.name === "before", `after step ${k}: ${JSON.stringify(e)}`);
    }
  } finally {
    store.close();
  }
});
