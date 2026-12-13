import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { createRequire, syncBuiltinESMExports } from "node:module";

import { Store, storeFile } from "../src/store/store.js";
import { openDriver, StoreUnavailable } from "../src/store/driver.js";
import { confineDir, removeConfined, RemovedInPart } from "../src/plain-dir.js";
import { updateLibrary, libraryEntry, libraryAll, searchSessions, keptState, cleanupPeriodDays, vaultCopy, vaultEntry, vaultRestore, vaultDir, vaultBytes, kept, vaultClear, vaultPrune, retentionPlan, vaultRetention, DEFAULT_VAULT_RETENTION, keepOptedOut } from "../src/library.js";

const skip = await openDriver(":memory:").then(
  (d) => (d.close(), false as const),
  (e) => (e instanceof StoreUnavailable ? e.message : (() => { throw e; })()),
);
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "asw-lib-"));
const KEY = "claude/work/7f3c2a91-4b1e";

test("library: pin, name, tags, archive — separate flags, in the store", { skip }, async () => {
  const store = await Store.open(storeFile(tmp()));
  try {
    updateLibrary(store, KEY, { pinned: true, name: "  Release notes 2.11  " });
    updateLibrary(store, KEY, { addTag: "release" });
    updateLibrary(store, KEY, { addTag: "release" });
    updateLibrary(store, KEY, { addTag: "docs", archived: true });
    const e = libraryEntry(store, KEY)!;
    assert.deepEqual([e.name, e.tags, e.pinned, e.archived, e.autoKept], ["Release notes 2.11", ["release", "docs"], true, true, false]);
    updateLibrary(store, KEY, { removeTag: "docs", archived: false, name: "" });
    assert.deepEqual([libraryEntry(store, KEY)!.name, libraryEntry(store, KEY)!.tags, libraryEntry(store, KEY)!.archived], [null, ["release"], false]);
    assert.equal(updateLibrary(store, "claude/work/x", { name: "n".repeat(500) }).name!.length, 120);
    assert.equal(libraryAll(store).length, 2);
    assert.equal(kept(libraryEntry(store, KEY)), true);
    assert.equal(kept(updateLibrary(store, KEY, { pinned: false })), false);
    assert.equal(kept(updateLibrary(store, KEY, { autoKept: true })), true);
  } finally {
    store.close();
  }
});

test("search covers name, tags, summary, folder, branch and PR; all words must match", () => {
  const rows = [
    { key: "a", summary: "wire the event store", cwd: "/code/agent-switch", branch: "feat/event-store", prs: [142] },
    { key: "b", summary: "fix checkout", cwd: "/code/shop", branch: "main", prs: [] },
  ];
  const lib = new Map([["b", { key: "b", name: "Checkout a11y", tags: ["urgent"], pinned: true, archived: false, autoKept: false, updatedAt: "" }]]);
  const keys = (q: string) => searchSessions(rows, lib, q).map((r) => r.key);
  assert.deepEqual(keys("#142"), ["a"]);
  assert.deepEqual(keys("event agent-switch"), ["a"]);
  assert.deepEqual(keys("URGENT"), ["b"]);
  assert.deepEqual(keys("a11y shop"), ["b"]);
  assert.deepEqual(keys("event shop"), []);
  assert.deepEqual(keys(" "), ["a", "b"]);
});

test("keptState: kept with size, at risk with the days Claude leaves, lost without a transcript", () => {
  const now = Date.UTC(2026, 10, 2);
  assert.deepEqual(keptState({ vaultBytes: 2_400_000, transcriptExists: false, mtimeMs: null, periodDays: 30, nowMs: now }), { state: "kept", bytes: 2_400_000 });
  assert.deepEqual(keptState({ vaultBytes: null, transcriptExists: true, mtimeMs: now - 27 * 86_400_000, periodDays: 30, nowMs: now }), { state: "at-risk", daysLeft: 3 });
  assert.deepEqual(keptState({ vaultBytes: null, transcriptExists: true, mtimeMs: now - 40 * 86_400_000, periodDays: 30, nowMs: now }), { state: "at-risk", daysLeft: 0 });
  assert.deepEqual(keptState({ vaultBytes: null, transcriptExists: false, mtimeMs: null, periodDays: 30, nowMs: now }), { state: "lost" });
});

test("cleanupPeriodDays: the account's setting, else Claude's 30", () => {
  const cfg = tmp();
  assert.equal(cleanupPeriodDays(cfg), 30);
  fs.writeFileSync(path.join(cfg, "settings.json"), JSON.stringify({ cleanupPeriodDays: 7 }));
  assert.equal(cleanupPeriodDays(cfg), 7);
  fs.writeFileSync(path.join(cfg, "settings.json"), JSON.stringify({ cleanupPeriodDays: -1 }));
  assert.equal(cleanupPeriodDays(cfg), 30);
});

test("vault: verified copy of transcript, session folder and file history; restore after Claude deleted it", { skip }, async () => {
  const root = tmp();
  const cfg = path.join(root, "cfg");
  const files = {
    transcript: path.join(cfg, "projects", "-repo", "7f3c2a91-4b1e.jsonl"),
    sessionDir: path.join(cfg, "projects", "-repo", "7f3c2a91-4b1e"),
    fileHistory: path.join(cfg, "file-history", "7f3c2a91-4b1e"),
  };
  fs.mkdirSync(path.join(files.sessionDir, "subagents"), { recursive: true });
  fs.mkdirSync(files.fileHistory, { recursive: true });
  fs.writeFileSync(files.transcript, '{"type":"user"}\n');
  fs.writeFileSync(path.join(files.sessionDir, "subagents", "agent-a.jsonl"), "{}\n");
  fs.writeFileSync(path.join(files.fileHistory, "v1"), "old content");
  fs.symlinkSync("/etc/passwd", path.join(files.sessionDir, "escape"));
  const store = await Store.open(storeFile(root));
  try {
    const r = vaultCopy(store, root, KEY, files);
    const dir = vaultDir(root, KEY);
    assert.equal(r.bytes, 16 + 3 + 11);
    assert.ok(fs.existsSync(path.join(dir, "session", "subagents", "agent-a.jsonl")));
    assert.ok(!fs.existsSync(path.join(dir, "session", "escape")), "a symlink is not followed out");
    assert.equal(vaultEntry(store, KEY)!.sha256, r.sha256);
    assert.equal(vaultBytes(store), r.bytes);
    assert.ok(fs.existsSync(files.transcript), "copy, never move");
    if (process.platform !== "win32") assert.equal(fs.statSync(path.join(dir, "transcript.jsonl")).mode & 0o777, 0o600);

    assert.throws(() => vaultRestore(store, KEY, files), /still has its transcript/);
    fs.rmSync(files.transcript);
    fs.rmSync(files.sessionDir, { recursive: true });
    vaultRestore(store, KEY, files);
    assert.equal(fs.readFileSync(files.transcript, "utf8"), '{"type":"user"}\n');
    assert.ok(fs.existsSync(path.join(files.sessionDir, "subagents", "agent-a.jsonl")));

    fs.writeFileSync(path.join(dir, "transcript.jsonl"), "tampered");
    fs.rmSync(files.transcript);
    assert.throws(() => vaultRestore(store, KEY, files), /does not match its hash/);
    assert.throws(() => vaultDir(root, "claude/../x"), /bad session key/);
  } finally {
    store.close();
  }
});

/** A session on disk under `cfg` with a transcript of `body`. */
function sessionFiles(cfg: string, id: string, body: string) {
  const files = {
    transcript: path.join(cfg, "projects", "-repo", `${id}.jsonl`),
    sessionDir: path.join(cfg, "projects", "-repo", id),
    fileHistory: path.join(cfg, "file-history", id),
  };
  fs.mkdirSync(path.dirname(files.transcript), { recursive: true });
  fs.writeFileSync(files.transcript, body);
  return files;
}

const noChmod = process.platform === "win32" || process.getuid?.() === 0 ? "needs a folder the process may not write (POSIX, not root)" : false;
const nodeFs = createRequire(import.meta.url)("node:fs") as typeof fs;

/** `a/f` and `z/f` below `dir`, `z` not writable: a recursive remove of `dir` goes part-way, then stops. */
function stuck(dir: string): void {
  for (const d of ["a", "z"]) {
    fs.mkdirSync(path.join(dir, d), { recursive: true });
    fs.writeFileSync(path.join(dir, d, "f"), "x");
  }
  fs.chmodSync(path.join(dir, "z"), 0o500);
}
/** Lifts `stuck` on every entry of `dir`, under its name or an aside name. */
function lift(dir: string): void {
  for (const n of fs.existsSync(dir) ? fs.readdirSync(dir) : []) {
    try {
      fs.chmodSync(path.join(dir, n, "z"), 0o700);
    } catch {
      /* not one */
    }
  }
}
const asides = (dir: string) => fs.readdirSync(dir).filter((n) => n.endsWith(".removing"));

test("vaultCopy (5.5i): replacing a copy whose removal stops part-way still swaps the new copy in; the next copy finishes the rest", { skip: skip || noChmod }, async () => {
  const root = tmp();
  const store = await Store.open(storeFile(root));
  const key = "claude/work/8888-part";
  const acc = path.join(root, "vault", "claude", "work");
  try {
    const files = sessionFiles(path.join(root, "cfg"), "8888-part", "old\n");
    vaultCopy(store, root, key, files);
    const dir = vaultDir(root, key);
    stuck(dir);
    fs.writeFileSync(files.transcript, "new\n");
    const r = vaultCopy(store, root, key, files);
    assert.equal(fs.readFileSync(path.join(dir, "transcript.jsonl"), "utf8"), "new\n");
    assert.equal(JSON.parse(fs.readFileSync(path.join(dir, "manifest.json"), "utf8")).sha256, r.sha256);
    assert.equal(vaultEntry(store, key)!.sha256, r.sha256);
    assert.equal(asides(acc).length, 1, fs.readdirSync(acc).join(", "));
    lift(acc);
    vaultCopy(store, root, key, files);
    assert.deepEqual(asides(acc), []);
  } finally {
    lift(acc);
    store.close();
  }
});

test("vaultCopy (5.5i): a stopped remove left in the account folder is finished by the next copy there", { skip: skip || noChmod }, async () => {
  const root = tmp();
  const store = await Store.open(storeFile(root));
  const acc = path.join(root, "vault", "claude", "work");
  try {
    const files = sessionFiles(path.join(root, "cfg"), "8889-left", "x\n");
    vaultCopy(store, root, "claude/work/8889-left", files);
    stuck(path.join(acc, "junk"));
    const c = confineDir(root, ["vault", "claude", "work"], (d) => `${d} is a link`);
    assert.throws(() => removeConfined(c, "junk", { recursive: true }), RemovedInPart);
    assert.equal(asides(acc).length, 1);
    lift(acc);
    vaultCopy(store, root, "claude/work/8889-left", files);
    assert.deepEqual(asides(acc), []);
  } finally {
    lift(acc);
    store.close();
  }
});

test("vaultClear (5.5i): a stopped remove in an account folder is finished before the account is cleared", { skip: skip || noChmod }, async () => {
  const root = tmp();
  const store = await Store.open(storeFile(root));
  const acc = path.join(root, "vault", "claude", "work");
  try {
    vaultCopy(store, root, "claude/work/8890-clr", sessionFiles(path.join(root, "cfg"), "8890-clr", "x\n"));
    stuck(path.join(acc, "junk"));
    assert.throws(() => removeConfined(confineDir(root, ["vault", "claude", "work"], (d) => `${d} is a link`), "junk", { recursive: true }), RemovedInPart);
    const aside = fs.readdirSync(acc).find((n) => n.endsWith(".removing"))!;
    // Still not removable: the clear says where the rest stays, never a silent success (5.5i review).
    const stuckClear = vaultClear(store, root, { provider: "claude", account: "work" });
    assert.deepEqual(stuckClear.removed, ["claude/work/8890-clr"]);
    assert.deepEqual(stuckClear.left, [path.join(fs.realpathSync.native(acc), aside)]);
    vaultCopy(store, root, "claude/work/8890-clr", sessionFiles(path.join(root, "cfg"), "8890-clr", "x\n"));
    lift(acc);
    const clear = vaultClear(store, root, { provider: "claude", account: "work" });
    assert.deepEqual(clear.removed, ["claude/work/8890-clr"]);
    assert.equal("left" in clear, false);
    assert.equal(fs.existsSync(acc), false, fs.existsSync(acc) ? fs.readdirSync(acc).join(", ") : "");
  } finally {
    lift(acc);
    store.close();
  }
});

test("vaultPrune (5.5j): a copy whose remove stops part-way is pruned by name, and the next copy into the account finishes the rest", { skip: skip || noChmod }, async () => {
  const root = tmp();
  const store = await Store.open(storeFile(root));
  const acc = path.join(root, "vault", "claude", "work");
  try {
    const files = sessionFiles(path.join(root, "cfg"), "8891-prune", "x\n");
    vaultCopy(store, root, "claude/work/8891-prune", files);
    stuck(vaultDir(root, "claude/work/8891-prune"));
    store.db.run("UPDATE vault SET copied_at = ? WHERE key = ?", "2026-01-01T00:00:00.000Z", "claude/work/8891-prune");
    const r = vaultPrune(store, root, { maxAgeDays: 1, maxBytes: null }, Date.UTC(2026, 11, 5));
    assert.deepEqual(r.removed, ["claude/work/8891-prune"]);
    assert.equal(vaultEntry(store, "claude/work/8891-prune"), null);
    assert.equal(fs.existsSync(vaultDir(root, "claude/work/8891-prune")), false, "the copy's name is free");
    assert.equal(asides(acc).length, 1, fs.readdirSync(acc).join(", "));
    lift(acc);
    vaultCopy(store, root, "claude/work/8892-next", sessionFiles(path.join(root, "cfg"), "8892-next", "y\n"));
    assert.deepEqual(asides(acc), []);
  } finally {
    lift(acc);
    store.close();
  }
});

test("vaultClear (5.5j): a copy whose remove stops part-way is named in left by where its rest stays", { skip: skip || noChmod }, async () => {
  const root = tmp();
  const store = await Store.open(storeFile(root));
  const acc = path.join(root, "vault", "claude", "work");
  try {
    vaultCopy(store, root, "claude/work/8893-part", sessionFiles(path.join(root, "cfg"), "8893-part", "x\n"));
    stuck(vaultDir(root, "claude/work/8893-part"));
    const r = vaultClear(store, root, { provider: "claude", account: "work" });
    assert.deepEqual(r.removed, ["claude/work/8893-part"]);
    const aside = asides(acc);
    assert.equal(aside.length, 1, fs.readdirSync(acc).join(", "));
    assert.deepEqual(r.left, [path.join(fs.realpathSync.native(acc), aside[0]!)]);
    assert.equal(vaultEntry(store, "claude/work/8893-part"), null);
    lift(acc);
    const again = vaultClear(store, root, { provider: "claude", account: "work" });
    assert.equal("left" in again, false);
    assert.equal(fs.existsSync(acc), false);
  } finally {
    lift(acc);
    store.close();
  }
});

test("vaultRestore (5.5i): a take-back that stops part-way is named in the original error, and the other writes are still taken back", { skip: skip || noChmod }, async () => {
  const root = tmp();
  const store = await Store.open(storeFile(root));
  const key = "claude/work/9999-back";
  const files = sessionFiles(path.join(root, "cfg"), "9999-back", "t\n");
  const project = path.dirname(files.transcript);
  const realOpen = nodeFs.openSync;
  try {
    stuck(files.sessionDir);
    fs.chmodSync(path.join(files.sessionDir, "z"), 0o700);
    fs.mkdirSync(files.fileHistory, { recursive: true });
    fs.writeFileSync(path.join(files.fileHistory, "v1"), "old");
    vaultCopy(store, root, key, files);
    fs.rmSync(files.transcript);
    fs.rmSync(files.sessionDir, { recursive: true });
    fs.rmSync(files.fileHistory, { recursive: true });
    // A dangling link at the transcript's name: its exclusive write meets EEXIST after the folders went back.
    fs.symlinkSync(path.join(root, "nowhere"), files.transcript);
    (nodeFs as { openSync: unknown }).openSync = function (this: unknown, ...a: unknown[]) {
      // Just before the transcript is written, the restored session folder becomes one a remove stops in.
      if (a[0] === path.basename(files.transcript)) fs.chmodSync(path.join(files.sessionDir, "z"), 0o500);
      return (realOpen as (...x: unknown[]) => number).apply(this, a);
    };
    syncBuiltinESMExports();
    assert.throws(
      () => vaultRestore(store, key, files),
      (e: NodeJS.ErrnoException) => {
        assert.equal(e.code, "EEXIST");
        const aside = asides(project)[0];
        assert.ok(aside, fs.readdirSync(project).join(", "));
        assert.match(e.message, /could not be taken back: .*removed in part/);
        assert.ok(e.message.includes(aside), e.message);
        return true;
      },
    );
    assert.equal(fs.existsSync(files.fileHistory), false, "the file history written after it was still taken back");
    assert.equal(fs.existsSync(files.sessionDir), false);
  } finally {
    (nodeFs as { openSync: unknown }).openSync = realOpen;
    syncBuiltinESMExports();
    lift(project);
    store.close();
  }
});

test("retentionPlan: unkept copies past the age go, then the oldest unkept until the size fits; kept copies never", () => {
  const now = Date.UTC(2026, 11, 5);
  const day = 86_400_000;
  const rows = [
    { key: "claude/a/old-unkept", bytes: 100, copiedAt: new Date(now - 120 * day).toISOString() },
    { key: "claude/a/old-pinned", bytes: 100, copiedAt: new Date(now - 200 * day).toISOString() },
    { key: "claude/a/mid-unkept", bytes: 100, copiedAt: new Date(now - 20 * day).toISOString() },
    { key: "claude/a/new-unkept", bytes: 100, copiedAt: new Date(now - 1 * day).toISOString() },
  ];
  const keptKeys = new Set(["claude/a/old-pinned"]);
  assert.deepEqual(retentionPlan(rows, keptKeys, { maxAgeDays: 90, maxBytes: null }, now), ["claude/a/old-unkept"]);
  assert.deepEqual(retentionPlan(rows, keptKeys, { maxAgeDays: 90, maxBytes: 200 }, now), ["claude/a/old-unkept", "claude/a/mid-unkept"], "oldest first until 200 bytes fit");
  assert.deepEqual(retentionPlan(rows, keptKeys, { maxAgeDays: null, maxBytes: 50 }, now), ["claude/a/old-unkept", "claude/a/mid-unkept", "claude/a/new-unkept"], "a kept copy stays even over the cap");
  assert.deepEqual(retentionPlan(rows, keptKeys, { maxAgeDays: null, maxBytes: null }, now), []);
});

test("vaultRetention: library.json's numbers, off as null, else the default", () => {
  assert.deepEqual(DEFAULT_VAULT_RETENTION, { maxAgeDays: 90, maxBytes: null });
  assert.deepEqual(vaultRetention({}), DEFAULT_VAULT_RETENTION);
  assert.deepEqual(vaultRetention({ vaultMaxAgeDays: 30, vaultMaxBytes: 1_000_000 }), { maxAgeDays: 30, maxBytes: 1_000_000 });
  assert.deepEqual(vaultRetention({ vaultMaxAgeDays: null, vaultMaxBytes: null }), { maxAgeDays: null, maxBytes: null });
  assert.deepEqual(vaultRetention({ vaultMaxAgeDays: -3, vaultMaxBytes: "x" }), DEFAULT_VAULT_RETENTION, "a bad value falls back");
});

test("vaultPrune removes the planned copies only; the originals stay; a kept copy still restores", { skip }, async () => {
  const root = tmp();
  const cfg = path.join(root, "cfg");
  const store = await Store.open(storeFile(root));
  try {
    const keep = sessionFiles(cfg, "1111-keep", '{"type":"user","n":1}\n');
    const drop = sessionFiles(cfg, "2222-drop", '{"type":"user","n":2}\n');
    vaultCopy(store, root, "claude/work/1111-keep", keep);
    vaultCopy(store, root, "claude/work/2222-drop", drop);
    store.db.run("UPDATE vault SET copied_at = ? WHERE key = ?", "2026-01-01T00:00:00.000Z", "claude/work/2222-drop");
    store.db.run("UPDATE vault SET copied_at = ? WHERE key = ?", "2026-01-01T00:00:00.000Z", "claude/work/1111-keep");
    updateLibrary(store, "claude/work/1111-keep", { pinned: true });
    const r = vaultPrune(store, root, { maxAgeDays: 90, maxBytes: null }, Date.UTC(2026, 11, 5));
    assert.deepEqual(r.removed, ["claude/work/2222-drop"]);
    assert.ok(r.bytes > 0);
    assert.equal(vaultEntry(store, "claude/work/2222-drop"), null);
    assert.ok(!fs.existsSync(vaultDir(root, "claude/work/2222-drop")), "the copy's folder is gone");
    assert.ok(fs.existsSync(drop.transcript), "the provider's own transcript is never touched");
    // The kept copy still restores, its hash intact.
    fs.rmSync(keep.transcript);
    vaultRestore(store, "claude/work/1111-keep", keep);
    assert.equal(fs.readFileSync(keep.transcript, "utf8"), '{"type":"user","n":1}\n');
  } finally {
    store.close();
  }
});

test("vaultClear: one account's copies, or all of them; transcripts stay", { skip }, async () => {
  const root = tmp();
  const store = await Store.open(storeFile(root));
  try {
    const a = sessionFiles(path.join(root, "cfg-work"), "3333-a", "a\n");
    const b = sessionFiles(path.join(root, "cfg-home"), "4444-b", "b\n");
    const c = sessionFiles(path.join(root, "cfg-cx"), "5555-c", "c\n");
    vaultCopy(store, root, "claude/work/3333-a", a);
    vaultCopy(store, root, "claude/home/4444-b", b);
    vaultCopy(store, root, "codex/work/5555-c", c);
    // An interrupted copy left behind under the account is removed with it.
    fs.mkdirSync(`${vaultDir(root, "claude/work/3333-a")}.tmp-99`, { recursive: true });

    const one = vaultClear(store, root, { provider: "claude", account: "work" });
    assert.deepEqual(one.removed, ["claude/work/3333-a"]);
    assert.ok(!fs.existsSync(path.join(root, "vault", "claude", "work")), "the account's vault folder is gone");
    assert.ok(vaultEntry(store, "claude/home/4444-b") && vaultEntry(store, "codex/work/5555-c"), "other accounts and providers keep theirs");
    assert.ok(fs.existsSync(a.transcript));
    assert.throws(() => vaultClear(store, root, { provider: "claude", account: "../x" }), /bad account/);

    const all = vaultClear(store, root, "all");
    assert.deepEqual(all.removed.sort(), ["claude/home/4444-b", "codex/work/5555-c"]);
    assert.equal(vaultBytes(store), 0);
    assert.ok(!fs.existsSync(path.join(root, "vault")));
    assert.ok(fs.existsSync(b.transcript) && fs.existsSync(c.transcript));
    assert.deepEqual(vaultClear(store, root, "all").removed, [], "nothing left: a no-op");
  } finally {
    store.close();
  }
});

test("vaultClear never deletes through a symlinked vault folder, and never outside the vault", { skip: skip || (process.platform === "win32" ? "symlinks need privileges on Windows" : false) }, async () => {
  const root = tmp();
  const store = await Store.open(storeFile(root));
  try {
    // The real profile dir, reachable through a planted link at vault/claude.
    const outside = path.join(root, "real-profile");
    fs.mkdirSync(path.join(outside, "work", "projects"), { recursive: true });
    fs.writeFileSync(path.join(outside, "work", "projects", "t.jsonl"), "precious\n");
    fs.mkdirSync(path.join(root, "vault"), { recursive: true });
    fs.symlinkSync(outside, path.join(root, "vault", "claude"));
    assert.throws(() => vaultClear(store, root, { provider: "claude", account: "work" }), /symlink/);
    assert.ok(fs.existsSync(path.join(outside, "work", "projects", "t.jsonl")), "nothing behind the link is touched");
    assert.throws(() => vaultClear(store, root, "all"), /symlink/);
    assert.ok(fs.existsSync(path.join(outside, "work", "projects", "t.jsonl")));

    // The account folder itself a link.
    fs.unlinkSync(path.join(root, "vault", "claude"));
    fs.mkdirSync(path.join(root, "vault", "claude"));
    fs.symlinkSync(path.join(outside, "work"), path.join(root, "vault", "claude", "work"));
    assert.throws(() => vaultClear(store, root, { provider: "claude", account: "work" }), /symlink/);
    assert.ok(fs.existsSync(path.join(outside, "work", "projects", "t.jsonl")));

    // The whole vault a link.
    fs.rmSync(path.join(root, "vault"), { recursive: true });
    fs.symlinkSync(outside, path.join(root, "vault"));
    assert.throws(() => vaultClear(store, root, "all"), /symlink/);
    assert.ok(fs.existsSync(path.join(outside, "work", "projects", "t.jsonl")));
  } finally {
    store.close();
  }
});

test("vaultClear with no rows removes only folders that are vault copies", { skip }, async () => {
  const root = tmp();
  const store = await Store.open(storeFile(root));
  try {
    const a = sessionFiles(path.join(root, "cfg"), "3333-a", "a\n");
    vaultCopy(store, root, "claude/work/3333-a", a);
    store.db.run("DELETE FROM vault"); // a lost row: the folder carries its manifest
    const acct = path.join(root, "vault", "claude", "work");
    fs.mkdirSync(path.join(acct, "notes"));
    fs.writeFileSync(path.join(acct, "notes", "mine.txt"), "not a vault copy");
    fs.writeFileSync(path.join(acct, "stray.txt"), "a file");
    fs.mkdirSync(`${vaultDir(root, "claude/work/3333-a")}.tmp-42`);
    const r = vaultClear(store, root, { provider: "claude", account: "work" });
    assert.deepEqual(r.removed, ["claude/work/3333-a"]);
    assert.ok(!fs.existsSync(vaultDir(root, "claude/work/3333-a")), "the verified copy goes");
    assert.ok(!fs.existsSync(`${vaultDir(root, "claude/work/3333-a")}.tmp-42`), "an interrupted copy goes");
    assert.ok(fs.existsSync(path.join(acct, "notes", "mine.txt")) && fs.existsSync(path.join(acct, "stray.txt")), "anything else stays");
    assert.ok(fs.existsSync(a.transcript));
  } finally {
    store.close();
  }
});

test("vaultPrune never deletes through a symlinked vault folder", { skip: skip || (process.platform === "win32" ? "symlinks need privileges on Windows" : false) }, async () => {
  const root = tmp();
  const store = await Store.open(storeFile(root));
  try {
    const f = sessionFiles(path.join(root, "cfg"), "2222-drop", "d\n");
    vaultCopy(store, root, "claude/work/2222-drop", f);
    store.db.run("UPDATE vault SET copied_at = ?", "2026-01-01T00:00:00.000Z");
    // Swap the account folder for a link to a look-alike outside the vault.
    const outside = path.join(root, "elsewhere");
    fs.mkdirSync(path.join(outside, "2222-drop"), { recursive: true });
    fs.writeFileSync(path.join(outside, "2222-drop", "keep.txt"), "x");
    fs.rmSync(path.join(root, "vault", "claude", "work"), { recursive: true });
    fs.symlinkSync(outside, path.join(root, "vault", "claude", "work"));
    const r = vaultPrune(store, root, { maxAgeDays: 90, maxBytes: null }, Date.UTC(2026, 11, 5));
    assert.deepEqual(r.removed, []);
    assert.ok(fs.existsSync(path.join(outside, "2222-drop", "keep.txt")));
  } finally {
    store.close();
  }
});

test("vaultPrune keeps an unkept copy whose original transcript is gone: it may be the last one", { skip }, async () => {
  const root = tmp();
  const store = await Store.open(storeFile(root));
  try {
    const sole = sessionFiles(path.join(root, "cfg"), "6666-sole", "s\n");
    const dup = sessionFiles(path.join(root, "cfg"), "7777-dup", "d\n");
    vaultCopy(store, root, "claude/work/6666-sole", sole);
    vaultCopy(store, root, "claude/work/7777-dup", dup);
    store.db.run("UPDATE vault SET copied_at = ?", "2026-01-01T00:00:00.000Z");
    fs.rmSync(sole.transcript); // Claude's cleanup took the original
    const r = vaultPrune(store, root, { maxAgeDays: 90, maxBytes: 1 }, Date.UTC(2026, 11, 5));
    assert.deepEqual(r.removed, ["claude/work/7777-dup"]);
    assert.ok(vaultEntry(store, "claude/work/6666-sole"));
    // No manifest to say where it came from: kept as well.
    fs.rmSync(path.join(vaultDir(root, "claude/work/6666-sole"), "manifest.json"));
    assert.deepEqual(vaultPrune(store, root, { maxAgeDays: 90, maxBytes: 1 }, Date.UTC(2026, 11, 5)).removed, []);
  } finally {
    store.close();
  }
});

test("vaultClear records the person's opt-out; a new pin lifts it", { skip }, async () => {
  const root = tmp();
  const store = await Store.open(storeFile(root));
  try {
    const a = sessionFiles(path.join(root, "cfg"), "3333-a", "a\n");
    updateLibrary(store, "claude/work/3333-a", { autoKept: true });
    vaultCopy(store, root, "claude/work/3333-a", a);
    assert.equal(keepOptedOut(store, "claude/work/3333-a"), false);
    vaultClear(store, root, { provider: "claude", account: "work" });
    assert.equal(keepOptedOut(store, "claude/work/3333-a"), true);
    updateLibrary(store, "claude/work/3333-a", { pinned: true });
    assert.equal(keepOptedOut(store, "claude/work/3333-a"), false);
  } finally {
    store.close();
  }
});

test("libraryRound: open PR → auto-kept and vaulted; merged > 24 h → archived once; an unarchive sticks", { skip }, async () => {
  const { execFileSync, spawnSync } = await import("node:child_process");
  const home = fs.realpathSync(tmp());
  const repo = path.join(home, "repo");
  fs.mkdirSync(repo);
  const g = (...a: string[]) => execFileSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@t", ...a], { encoding: "utf8" });
  g("init", "-q", "-b", "main");
  fs.writeFileSync(path.join(repo, "a"), "1");
  g("add", ".");
  g("commit", "-qm", "one");
  g("remote", "add", "origin", "git@github.com:o/r.git");
  g("update-ref", "refs/remotes/origin/main", "HEAD");
  g("branch", "-q", "-u", "origin/main");
  const sha = g("rev-parse", "HEAD").trim();
  const cfg = path.join(home, "claude", "work", "config");
  fs.mkdirSync(path.join(cfg, "projects", "-repo"), { recursive: true });
  fs.writeFileSync(path.join(cfg, ".claude.json"), "{}");
  fs.writeFileSync(path.join(cfg, "projects", "-repo", "8888-round.jsonl"), JSON.stringify({ type: "user", cwd: repo }) + "\n");
  const pr = (lifecycle: string, updatedAt: string) => ({ "o/r": { fetchedAt: new Date().toISOString(), rateRemaining: null, rateLimit: null, prs: [{ repo: "o/r", number: 7, url: "", headRepo: "o/r", headSha: sha, lifecycle, mergeable: "MERGEABLE", review: "NONE", ci: "SUCCESS", failingChecks: [], updatedAt }] } });
  const round = () => {
    const mod = new URL("../src/commands/library.js", import.meta.url).href;
    const r = spawnSync(process.execPath, ["--input-type=module", "-e", `const { libraryRound } = await import(${JSON.stringify(mod)}); console.log(JSON.stringify(await libraryRound()));`], { env: { ...process.env, AGENT_SWITCH_HOME: home }, encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    const out = JSON.parse(r.stdout.trim().split("\n").pop()!);
    // The session works in the main checkout: no tree of its own to offer or name (4.5).
    assert.deepEqual(out.trees, { offered: [], named: [] });
    delete out.trees;
    return out;
  };
  const KEY8 = "claude/work/8888-round";
  const entry = async () => {
    const st = await Store.open(storeFile(home));
    try {
      return libraryEntry(st, KEY8);
    } finally {
      st.close();
    }
  };

  fs.writeFileSync(path.join(home, "pr-cache.json"), JSON.stringify(pr("OPEN", new Date().toISOString())));
  assert.deepEqual(round(), { autoKept: 1, released: 0, archived: 0, copied: 1, pruned: 0 });
  assert.ok(fs.existsSync(path.join(home, "vault", "claude", "work", "8888-round", "transcript.jsonl")));
  assert.deepEqual(round(), { autoKept: 0, released: 0, archived: 0, copied: 0, pruned: 0 }, "unchanged transcript: nothing to copy");

  // The person clears the copy: the open PR does not auto-keep it again, until they keep it themselves.
  const sc = await Store.open(storeFile(home));
  vaultClear(sc, home, { provider: "claude", account: "work" });
  sc.close();
  assert.deepEqual(round(), { autoKept: 0, released: 0, archived: 0, copied: 0, pruned: 0 }, "a cleared session stays cleared");
  assert.equal((await entry())!.autoKept, false);
  assert.ok(!fs.existsSync(path.join(home, "vault", "claude", "work", "8888-round")));
  const sp = await Store.open(storeFile(home));
  updateLibrary(sp, KEY8, { pinned: true });
  updateLibrary(sp, KEY8, { pinned: false });
  sp.close();
  assert.deepEqual(round(), { autoKept: 1, released: 0, archived: 0, copied: 1, pruned: 0 }, "kept again: auto-keep is back");

  fs.writeFileSync(path.join(home, "pr-cache.json"), JSON.stringify(pr("MERGED", new Date(Date.now() - 2 * 86_400_000).toISOString())));
  assert.deepEqual(round(), { autoKept: 0, released: 1, archived: 1, copied: 0, pruned: 0 }, "a released copy is younger than the cap");
  assert.equal((await entry())!.archived, true);

  const st = await Store.open(storeFile(home));
  updateLibrary(st, KEY8, { archived: false });
  st.close();
  assert.equal(round().archived, 0, "the user's unarchive sticks");
  assert.equal((await entry())!.archived, false);

  // `sessions library --json`: the page's rows, from the store plus the session on disk.
  // The command module only: the CLI entry would load every command into the coverage run.
  const mod = new URL("../src/commands/library.js", import.meta.url).href;
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", `const { cmdLibrary } = await import(${JSON.stringify(mod)}); await cmdLibrary("library", undefined, undefined, { json: true });`], { env: { ...process.env, AGENT_SWITCH_HOME: home }, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  const l = JSON.parse(r.stdout);
  assert.equal(l.autoKeep, true);
  assert.ok(l.vaultBytes > 0);
  assert.equal(l.entries.length, 1);
  const e = l.entries[0];
  assert.equal(e.key, KEY8);
  assert.deepEqual([e.pinned, e.archived, e.autoKept, e.branch, e.canResume], [false, false, false, "main", true]);
  assert.deepEqual(e.pr, { number: 7, lifecycle: "MERGED" });
  assert.equal(e.kept.state, "kept");
  assert.equal(e.cwd, repo);

  // Released and older than the cap: the round prunes the copy; the transcript stays.
  const st2 = await Store.open(storeFile(home));
  st2.db.run("UPDATE vault SET copied_at = ? WHERE key = ?", new Date(Date.now() - 100 * 86_400_000).toISOString(), KEY8);
  st2.close();
  assert.equal(round().pruned, 1);
  assert.ok(!fs.existsSync(path.join(home, "vault", "claude", "work", "8888-round")));
  assert.ok(fs.existsSync(path.join(cfg, "projects", "-repo", "8888-round.jsonl")));
});

// A pinned session older than the 50 newest of its account keeps its own summary and folder (audit #70).
test("library facts outside the recent sessions: read from the transcript, else the vault copy", async () => {
  const { headerFacts } = await import("../src/commands/library.js");
  const dir = tmp();
  const line = (o: object) => JSON.stringify(o) + "\n";
  const transcript = path.join(dir, "t.jsonl");
  fs.writeFileSync(transcript, line({ type: "summary", summary: "Release notes" }) + line({ type: "user", cwd: "/code/app" }));
  assert.deepEqual(headerFacts(KEY, transcript, null), { summary: "Release notes", cwd: "/code/app" });
  // The transcript is gone: the vault copy answers.
  const vault = path.join(dir, "vault");
  fs.mkdirSync(vault);
  fs.writeFileSync(path.join(vault, "transcript.jsonl"), line({ type: "user", cwd: "/code/kept" }) + line({ type: "summary", summary: "Kept one" }));
  assert.deepEqual(headerFacts(KEY, path.join(dir, "gone.jsonl"), vault), { summary: "Kept one", cwd: "/code/kept" });
  assert.deepEqual(headerFacts(KEY, path.join(dir, "gone.jsonl"), null), { summary: null, cwd: null });
  // A Codex rollout names its folder in its meta line.
  const rollout = path.join(dir, "rollout.jsonl");
  fs.writeFileSync(rollout, line({ type: "session_meta", payload: { cwd: "/code/cx" } }));
  assert.equal(headerFacts("codex/x/019a", rollout, null).cwd, "/code/cx");
});
