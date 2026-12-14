// environment-repository 5.5n/5.5o, from the Codex review of the lane: `sessions vault <session> restore` settles a copy
// stopped while it was published before it looks for the session; settling publishes a staged copy only if the folder
// renamed into place is the one it verified; and `sessions vault <session>` pins only copies that are still there.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { spawnSync } from "node:child_process";

import { Store, storeFile } from "../src/store/store.js";
import { conversationEntry, keepCopied, onePart, vaultCopy, vaultEntry, vaultSettle } from "../src/library.js";
import { nodeFs as fsMod, realTmp, snapshot, swapForLink } from "./step-sweep.js";
import { syncBuiltinESMExports } from "node:module";
import { agree, ID, KEY, sessionFiles, skip, steppedWithStore, withStore } from "./vault-sweep.js";

const ACCOUNT = (root: string) => path.join(root, "vault", "claude", "work");
const TMP = `${ID}.tmp-424242`;

/**
 * A first copy stopped after its rename aside and before its row: the complete copy under its staging name, its
 * publication record, no row and nothing at the copy's name.
 */
function staged(store: Store, root: string, files: ReturnType<typeof sessionFiles>): void {
  vaultCopy(store, root, KEY, files);
  const m = JSON.parse(fs.readFileSync(path.join(ACCOUNT(root), ID, "manifest.json"), "utf8"));
  assert.ok(typeof m.publication === "string", "a copy names its publication");
  const row = vaultEntry(store, KEY)!;
  fs.renameSync(path.join(ACCOUNT(root), ID), path.join(ACCOUNT(root), TMP));
  store.db.run("DELETE FROM vault WHERE key = ?", KEY);
  store.db.run(
    "INSERT INTO vault_publishing (key, token, tmp, path, sha256, bytes, copied_at, source_mtime) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    KEY,
    m.publication,
    TMP,
    row.path,
    row.sha256,
    row.bytes,
    row.copiedAt,
    row.sourceMtime,
  );
}

test("sessions vault <key> restore: a first copy stopped before its row is found, settled and restored", { skip }, async () => {
  const home = realTmp("nx-vsettle-cli-");
  const cfg = path.join(home, "claude", "work", "config");
  fs.mkdirSync(path.join(cfg, "projects", "-repo"), { recursive: true });
  fs.writeFileSync(path.join(cfg, ".claude.json"), "{}");
  const files = {
    transcript: path.join(cfg, "projects", "-repo", `${ID}.jsonl`),
    sessionDir: path.join(cfg, "projects", "-repo", ID),
    fileHistory: path.join(cfg, "file-history", ID),
  };
  fs.writeFileSync(files.transcript, JSON.stringify({ type: "user", cwd: home }) + "\n");
  const store = await Store.open(storeFile(home));
  try {
    staged(store, home, files);
  } finally {
    store.close();
  }
  fs.rmSync(files.transcript);
  const mod = new URL("../src/commands/library.js", import.meta.url).href;
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", `const { cmdLibrary } = await import(${JSON.stringify(mod)}); await cmdLibrary("vault", ${JSON.stringify(KEY)}, "restore", {});`], { env: { ...process.env, AGENT_SWITCH_HOME: home }, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /Restored claude\/work\/5d1e-locked from the vault/);
  assert.ok(fs.existsSync(files.transcript), "the transcript is back");
  const after = await Store.open(storeFile(home));
  try {
    assert.ok(vaultEntry(after, KEY), "the copy's row is written");
  } finally {
    after.close();
  }
});

test("settling a staged copy: a link swapped in at the staging name at any step is never published", { skip }, async () => {
  await withStore((store) => {
    const plain = realTmp("nx-vsettle-count-");
    staged(store, plain, sessionFiles(plain, "only\n"));
    const steps = steppedWithStore(store, () => {}, () => vaultSettle(store, plain, KEY));
    assert.ok(vaultEntry(store, KEY), "a plain settle publishes the staged copy");
    let swapped = 0;
    for (let k = 0; k <= steps; k++) {
      store.db.run("DELETE FROM vault");
      store.db.run("DELETE FROM vault_publishing");
      const root = realTmp("nx-vsettle-");
      staged(store, root, sessionFiles(root, "only\n"));
      // The victim holds the very same copy, so a check of contents alone would accept it.
      const victim = path.join(realTmp("nx-vsettle-victim-"), "copy");
      fs.cpSync(path.join(ACCOUNT(root), TMP), victim, { recursive: true });
      const before = snapshot(victim);
      const swap = () => {
        const at = path.join(ACCOUNT(root), TMP);
        if (fs.existsSync(at) && !fs.lstatSync(at).isSymbolicLink() && swapForLink(at, victim)) swapped++;
      };
      if (k === 0) swap();
      steppedWithStore(store, (i) => i === k && swap(), () => {
        try {
          vaultSettle(store, root, KEY);
        } catch {
          /* refused */
        }
      });
      const at = path.join(ACCOUNT(root), ID);
      if (vaultEntry(store, KEY)) {
        const st = fs.lstatSync(at);
        assert.ok(st.isDirectory() && !st.isSymbolicLink(), `after step ${k}: a row was written for a link at the copy's name`);
      }
      assert.equal(snapshot(victim), before, `after step ${k}: the victim changed`);
    }
    assert.ok(swapped > 0, "the staging folder was swapped");
  });
});

test("keepCopied: a clear by another process at any step means no pin of a copy that is gone", { skip }, async () => {
  const childDir = realTmp("nx-vsettle-child-");
  const actor = path.join(childDir, "clear.mjs");
  fs.writeFileSync(
    actor,
    `const lib = await import(${JSON.stringify(new URL("../src/library.js", import.meta.url).href)});
const st = await import(${JSON.stringify(new URL("../src/store/store.js", import.meta.url).href)});
const [file, root] = JSON.parse(process.argv[2]);
const store = await st.Store.open(file);
let out;
try {
  out = lib.vaultClear(store, root, { provider: "claude", account: "work" }, undefined, { lockWaitMs: 0 }).removed.length ? "removed" : "nothing";
} catch (e) {
  out = e instanceof lib.VaultBusy ? "busy" : "error: " + e.message;
}
store.close();
process.stdout.write(out);
`,
  );
  await withStore((store) => {
    const plain = realTmp("nx-vsettle-pin-count-");
    vaultCopy(store, plain, KEY, sessionFiles(plain, "x\n"));
    const steps = steppedWithStore(store, () => {}, () => void keepCopied(store, plain, onePart(KEY), [KEY]));
    const outcomes = new Set<string>();
    for (let k = 0; k <= steps; k++) {
      store.db.run("DELETE FROM vault");
      store.db.run("DELETE FROM library");
      const root = realTmp("nx-vsettle-pin-");
      vaultCopy(store, root, KEY, sessionFiles(root, "x\n"));
      const clear = () => {
        const r = spawnSync(process.execPath, [actor, JSON.stringify([store.file, root])], { encoding: "utf8", cwd: childDir });
        assert.equal(r.status, 0, r.stderr);
        outcomes.add(r.stdout);
      };
      if (k === 0) clear();
      let pinned: ReturnType<typeof keepCopied> = null;
      steppedWithStore(store, (i) => i === k && clear(), () => void (pinned = keepCopied(store, root, onePart(KEY), [KEY])));
      const e = conversationEntry(store, onePart(KEY));
      if (pinned) assert.ok(e?.pinned && vaultEntry(store, KEY), `clear after step ${k}: pinned, yet the copy is gone`);
      else assert.ok(!e?.pinned, `clear after step ${k}: reported unpinned, yet pinned`);
    }
    assert.ok(outcomes.has("removed") && outcomes.has("busy"), [...outcomes].join(", "));
  });
});

test("settling: a staged copy whose transcript cannot be read right now is kept, with its record, for a later settle", { skip }, async () => {
  await withStore((store) => {
    const root = realTmp("nx-vsettle-eio-");
    staged(store, root, sessionFiles(root, "only\n"));
    // Every open of a transcript fails once, as a sharing violation on Windows would.
    const saved = fsMod.openSync;
    let refused = 0;
    fsMod.openSync = ((p: fs.PathLike, ...a: unknown[]) => {
      if (String(p).endsWith("transcript.jsonl")) {
        refused++;
        throw Object.assign(new Error("EBUSY: resource busy or locked, open"), { code: "EBUSY" });
      }
      return (saved as (...x: unknown[]) => number)(p, ...a);
    }) as typeof fs.openSync;
    syncBuiltinESMExports();
    try {
      vaultSettle(store, root, KEY);
    } finally {
      fsMod.openSync = saved;
      syncBuiltinESMExports();
    }
    assert.ok(refused > 0, "the transcript's open was refused");
    assert.ok(fs.existsSync(path.join(ACCOUNT(root), TMP, "transcript.jsonl")), "the staged copy is still there");
    assert.equal(store.db.all("SELECT key FROM vault_publishing").length, 1, "its record too");
    vaultSettle(store, root, KEY);
    assert.ok(vaultEntry(store, KEY), "a later settle publishes it");
    agree(store, root, "after the second settle");
  });
});

test("keepCopied settles first: a replacement stopped after it removed the copy just made is published, not pinned over", { skip }, async () => {
  await withStore((store) => {
    const root = realTmp("nx-vsettle-pinstale-");
    const files = sessionFiles(root, "made\n");
    vaultCopy(store, root, KEY, files);
    const made = vaultEntry(store, KEY)!;
    // Another process's forced copy of a newer transcript removed it and stopped before its own rename into place.
    fs.writeFileSync(files.transcript, "newer\n");
    staged(store, root, files);
    store.db.run("INSERT INTO vault (key, path, sha256, bytes, copied_at, source_mtime) VALUES (?, ?, ?, ?, ?, ?)", KEY, made.path, made.sha256, made.bytes, made.copiedAt, made.sourceMtime);
    const e = keepCopied(store, root, onePart(KEY), [KEY]);
    assert.ok(e?.pinned, "pinned");
    agree(store, root, "after the pin");
    assert.equal(fs.readFileSync(path.join(ACCOUNT(root), ID, "transcript.jsonl"), "utf8"), "newer\n");
  });
});
