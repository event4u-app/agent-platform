// road-to-every-store-kept-inside-its-root Phase 2 (2.5-2.7): vault copies,
// session transfer / trash / restore, and the file journal keep everything
// below their root (the Nexus state root or a profile's config folder) when a
// folder on the way is a link (a junction on Windows): nothing lands, is read
// or is removed behind it, on the destination side and on the source side.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import { createRequire, syncBuiltinESMExports } from "node:module";
import * as os from "node:os";
import * as path from "node:path";

import { Store, storeFile } from "../src/store/store.js";
import { openDriver, StoreUnavailable } from "../src/store/driver.js";
import { vaultCopy, vaultDir, vaultRestore } from "../src/library.js";
import {
  cleanupForkVehicle,
  deleteSession,
  locateSession,
  restoreSession,
  sweepTrash,
  transferCodexSession,
  transferSession,
  trashedSessionExists,
} from "../src/sessions.js";
import { Journal } from "../src/files/journal.js";
import { trash, undo, writeFiles } from "../src/files/ops.js";
import { treeHash } from "../src/files/hash.js";
import { world } from "./files-helpers.js";

const WIN = process.platform === "win32";
const realTmp = (prefix: string) => fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
/** A folder link: a junction on Windows (no privilege needed), a symlink elsewhere. */
const linkDir = (target: string, link: string) => fs.symlinkSync(target, link, "junction");
/** Swaps the folder `dir` for a link to `target`, keeping the old folder aside. */
const swapForLink = (dir: string, target: string) => {
  fs.renameSync(dir, `${dir}.aside`);
  linkDir(target, dir);
};

function filesBelow(dir: string): string[] {
  const out: string[] = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...filesBelow(p));
    else out.push(p);
  }
  return out;
}

const skipStore = await openDriver(":memory:").then(
  (d) => (d.close(), false as const),
  (e) => (e instanceof StoreUnavailable ? e.message : (() => { throw e; })()),
);

// ---- 2.5 vault copies ----

const VKEY = "claude/work/7f3c2a91-4b1e";

function vaultSession(base: string) {
  const cfg = path.join(base, "cfg");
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
  return files;
}

test("2.5 a vault copy is not made behind vault/ that is a link", { skip: skipStore }, async () => {
  const root = realTmp("asw-p2b-root-");
  const elsewhere = realTmp("asw-p2b-elsewhere-");
  const files = vaultSession(realTmp("asw-p2b-src-"));
  linkDir(elsewhere, path.join(root, "vault"));
  const store = await Store.open(storeFile(root));
  try {
    assert.throws(() => vaultCopy(store, root, VKEY, files), /link/);
  } finally {
    store.close();
  }
  assert.deepEqual(filesBelow(elsewhere), [], "nothing landed behind the link");
});

test("2.5 a vault copy is not made behind the account's vault folder that is a link", { skip: skipStore }, async () => {
  const root = realTmp("asw-p2b-root-");
  const elsewhere = realTmp("asw-p2b-elsewhere-");
  const files = vaultSession(realTmp("asw-p2b-src-"));
  fs.mkdirSync(path.join(root, "vault", "claude"), { recursive: true });
  linkDir(elsewhere, path.join(root, "vault", "claude", "work"));
  const store = await Store.open(storeFile(root));
  try {
    assert.throws(() => vaultCopy(store, root, VKEY, files), /link/);
  } finally {
    store.close();
  }
  assert.deepEqual(filesBelow(elsewhere), []);
});

test("2.5 an old copy that is a link is replaced, never written or emptied through", { skip: skipStore }, async () => {
  const root = realTmp("asw-p2b-root-");
  const elsewhere = realTmp("asw-p2b-elsewhere-");
  fs.writeFileSync(path.join(elsewhere, "keep.txt"), "theirs");
  const files = vaultSession(realTmp("asw-p2b-src-"));
  fs.mkdirSync(path.dirname(vaultDir(root, VKEY)), { recursive: true });
  linkDir(elsewhere, vaultDir(root, VKEY));
  const store = await Store.open(storeFile(root));
  try {
    vaultCopy(store, root, VKEY, files);
  } finally {
    store.close();
  }
  assert.deepEqual(filesBelow(elsewhere), [path.join(elsewhere, "keep.txt")], "the folder behind the link is untouched");
  assert.ok(fs.lstatSync(vaultDir(root, VKEY)).isDirectory(), "the copy is a plain folder in the vault");
  assert.equal(fs.readFileSync(path.join(vaultDir(root, VKEY), "transcript.jsonl"), "utf8"), '{"type":"user"}\n');
});

test("2.5 with no link the vault copy and its restore work as before", { skip: skipStore }, async () => {
  const root = realTmp("asw-p2b-root-");
  const files = vaultSession(realTmp("asw-p2b-src-"));
  const store = await Store.open(storeFile(root));
  try {
    const r = vaultCopy(store, root, VKEY, files);
    const dir = vaultDir(root, VKEY);
    assert.equal(r.bytes, 16 + 3 + 11);
    assert.deepEqual(fs.readdirSync(path.dirname(dir)).sort(), [path.basename(dir)], "no temp folder left");
    assert.ok(fs.existsSync(path.join(dir, "session", "subagents", "agent-a.jsonl")));
    assert.ok(fs.existsSync(path.join(dir, "file-history", "v1")));
    assert.equal(JSON.parse(fs.readFileSync(path.join(dir, "manifest.json"), "utf8")).sha256, r.sha256);
    vaultCopy(store, root, VKEY, files); // a second copy replaces the first
    fs.rmSync(files.transcript);
    vaultRestore(store, VKEY, files);
    assert.equal(fs.readFileSync(files.transcript, "utf8"), '{"type":"user"}\n');
  } finally {
    store.close();
  }
});

/** A vaulted session whose transcript is gone again, ready to restore. */
async function vaulted(): Promise<{ root: string; files: ReturnType<typeof vaultSession>; store: Store }> {
  const root = realTmp("asw-p2b-root-");
  const files = vaultSession(realTmp("asw-p2b-src-"));
  const store = await Store.open(storeFile(root));
  vaultCopy(store, root, VKEY, files);
  fs.rmSync(files.transcript);
  fs.rmSync(files.sessionDir, { recursive: true });
  fs.rmSync(files.fileHistory, { recursive: true });
  return { root, files, store };
}

test("2.5 a restore writes nothing into a project folder that is a link", { skip: skipStore }, async () => {
  const { files, store } = await vaulted();
  const elsewhere = realTmp("asw-p2b-elsewhere-");
  try {
    fs.rmSync(path.dirname(files.transcript), { recursive: true });
    linkDir(elsewhere, path.dirname(files.transcript));
    assert.throws(() => vaultRestore(store, VKEY, files), /link/);
  } finally {
    store.close();
  }
  assert.deepEqual(filesBelow(elsewhere), [], "nothing restored behind the link");
});

test("2.5 a restore writes no file history into a file-history folder that is a link", { skip: skipStore }, async () => {
  const { files, store } = await vaulted();
  const elsewhere = realTmp("asw-p2b-elsewhere-");
  try {
    fs.rmSync(path.dirname(files.fileHistory), { recursive: true });
    linkDir(elsewhere, path.dirname(files.fileHistory));
    assert.throws(() => vaultRestore(store, VKEY, files), /link/);
  } finally {
    store.close();
  }
  assert.deepEqual(filesBelow(elsewhere), [], "nothing restored behind the link");
});

test("2.5 a restore reads nothing from a vault folder swapped for a link", { skip: skipStore }, async () => {
  const { root, files, store } = await vaulted();
  const elsewhere = realTmp("asw-p2b-elsewhere-");
  try {
    // A look-alike copy with the same, matching transcript and a planted file history.
    fs.cpSync(vaultDir(root, VKEY), elsewhere, { recursive: true });
    fs.writeFileSync(path.join(elsewhere, "file-history", "v1"), "planted");
    swapForLink(vaultDir(root, VKEY), elsewhere);
    assert.throws(() => vaultRestore(store, VKEY, files), /link|vault/);
  } finally {
    store.close();
  }
  assert.equal(fs.existsSync(files.transcript), false, "no transcript restored from behind the link");
  assert.equal(fs.existsSync(path.join(files.fileHistory, "v1")), false, "no planted file history restored");
});

// ---- 2.6 transfer, trash and restore ----

/**
 * What `share on --history` leaves: `<cfg>/projects` moved into another profile's folder
 * (`<base>/shared-cfg/projects`), a link to it in its place, and the share manifest naming it.
 * Returns the shared projects folder.
 */
function shareHistory(base: string, cfg: string): string {
  const shared = path.join(base, "shared-cfg", "projects");
  fs.mkdirSync(path.dirname(shared), { recursive: true });
  if (fs.existsSync(path.join(cfg, "projects"))) fs.renameSync(path.join(cfg, "projects"), shared);
  else fs.mkdirSync(shared);
  linkDir(shared, path.join(cfg, "projects"));
  fs.writeFileSync(path.join(cfg, ".agent-switch-shared.json"), JSON.stringify({ links: ["projects"], tool: "agent-switch" }));
  return shared;
}

const UID = "0b6c1e2a-1111-4222-8333-944455556666";

/** A Claude session in `<base>/src` (with a checkpoint folder unless told otherwise) and an empty `<base>/tgt`. */
function claudeFixture(opts: { checkpoint?: boolean } = {}) {
  const base = realTmp("asw-p2b-claude-");
  const src = path.join(base, "src");
  const proj = path.join(src, "projects", "-repo");
  fs.mkdirSync(proj, { recursive: true });
  fs.writeFileSync(path.join(proj, `${UID}.jsonl`), '{"type":"user"}\n');
  if (opts.checkpoint !== false) {
    fs.mkdirSync(path.join(proj, UID, "subagents"), { recursive: true });
    fs.writeFileSync(path.join(proj, UID, "subagents", "a.jsonl"), "{}\n");
  }
  const tgt = path.join(base, "tgt");
  fs.mkdirSync(tgt);
  return { base, src, proj, tgt, loc: locateSession(src, UID)! };
}

/** `elsewhere` holding what looks like the session: what a swapped project folder would lead to. */
function lookalike(elsewhere: string) {
  fs.writeFileSync(path.join(elsewhere, `${UID}.jsonl`), "not yours\n");
  fs.mkdirSync(path.join(elsewhere, UID));
  fs.writeFileSync(path.join(elsewhere, UID, "x"), "not yours\n");
  return filesBelow(elsewhere).sort();
}

test("2.6 a transfer copies nothing behind the target's project folder that is a link", () => {
  const f = claudeFixture();
  const elsewhere = realTmp("asw-p2b-elsewhere-");
  fs.mkdirSync(path.join(f.tgt, "projects"));
  linkDir(elsewhere, path.join(f.tgt, "projects", "-repo"));
  assert.throws(() => transferSession(f.loc, f.tgt, false), /link/);
  assert.deepEqual(filesBelow(elsewhere), []);
  assert.ok(fs.existsSync(f.loc.jsonl) && fs.existsSync(path.join(f.proj, UID, "subagents", "a.jsonl")), "the source stays whole");
});

test("2.6 a transfer copies no checkpoint into a link planted at its name in the target", () => {
  const f = claudeFixture();
  const elsewhere = realTmp("asw-p2b-elsewhere-");
  fs.mkdirSync(path.join(f.tgt, "projects", "-repo"), { recursive: true });
  linkDir(elsewhere, path.join(f.tgt, "projects", "-repo", UID));
  assert.throws(() => transferSession(f.loc, f.tgt, false), /link/);
  assert.deepEqual(filesBelow(elsewhere), []);
  assert.ok(fs.existsSync(f.loc.jsonl), "the source transcript stays");
});

test("2.6 a transfer neither reads nor removes through a source project folder swapped for a link", () => {
  const f = claudeFixture();
  const elsewhere = realTmp("asw-p2b-elsewhere-");
  const before = lookalike(elsewhere);
  swapForLink(f.proj, elsewhere);
  assert.throws(() => transferSession(f.loc, f.tgt, false), /link/);
  assert.deepEqual(filesBelow(elsewhere).sort(), before, "nothing removed behind the link");
  assert.deepEqual(fs.existsSync(path.join(f.tgt, "projects")) ? filesBelow(path.join(f.tgt, "projects")) : [], [], "nothing read from behind the link into the target");
});

test("2.6 the fork cleanup removes nothing behind the target's project folder that is a link", () => {
  const tgt = realTmp("asw-p2b-tgt-");
  const elsewhere = realTmp("asw-p2b-elsewhere-");
  const before = lookalike(elsewhere);
  fs.mkdirSync(path.join(tgt, "projects"));
  linkDir(elsewhere, path.join(tgt, "projects", "-repo"));
  cleanupForkVehicle(tgt, "-repo", UID);
  assert.deepEqual(filesBelow(elsewhere).sort(), before);
});

test("2.6 trashing moves nothing behind a trash folder that is a link, and leaves the session in place", () => {
  const f = claudeFixture();
  const elsewhere = realTmp("asw-p2b-elsewhere-");
  linkDir(elsewhere, path.join(f.src, ".agent-switch-trash"));
  assert.throws(() => deleteSession(f.loc, { now: 1000 }), /link/);
  assert.deepEqual(filesBelow(elsewhere), []);
  assert.ok(fs.existsSync(f.loc.jsonl) && fs.existsSync(path.join(f.proj, UID, "subagents", "a.jsonl")));
});

test("2.6 trashing or purging takes nothing through a source project folder swapped for a link", () => {
  for (const purge of [false, true]) {
    const f = claudeFixture();
    const elsewhere = realTmp("asw-p2b-elsewhere-");
    const before = lookalike(elsewhere);
    swapForLink(f.proj, elsewhere);
    assert.throws(() => deleteSession(f.loc, { purge, now: 1000 }));
    assert.deepEqual(filesBelow(elsewhere).sort(), before, `nothing removed behind the link (purge ${purge})`);
    const trash = path.join(f.src, ".agent-switch-trash");
    assert.deepEqual(fs.existsSync(trash) ? filesBelow(trash) : [], [], "nothing carried into the trash");
  }
});

test("2.6 a restore moves nothing out of a trash entry swapped for a link", () => {
  const f = claudeFixture();
  const res = deleteSession(f.loc, { now: 1000 });
  const entryProjects = path.join(f.src, ".agent-switch-trash", res.trashId!, "projects");
  const elsewhere = realTmp("asw-p2b-elsewhere-");
  fs.mkdirSync(path.join(elsewhere, "-repo"));
  const before = lookalike(path.join(elsewhere, "-repo"));
  swapForLink(entryProjects, elsewhere);
  assert.throws(() => restoreSession(f.src, res.trashId!), /link/);
  assert.deepEqual(filesBelow(path.join(elsewhere, "-repo")).sort(), before, "nothing taken from behind the link");
  assert.equal(fs.existsSync(f.loc.jsonl), false, "nothing restored from behind the link");
});

test("2.6 a restore puts nothing behind the profile's project folder that is a link", () => {
  const f = claudeFixture();
  const res = deleteSession(f.loc, { now: 1000 });
  const elsewhere = realTmp("asw-p2b-elsewhere-");
  fs.rmSync(f.proj, { recursive: true, force: true });
  linkDir(elsewhere, f.proj);
  assert.throws(() => restoreSession(f.src, res.trashId!), /link/);
  assert.deepEqual(filesBelow(elsewhere), []);
  assert.ok(trashedSessionExists(f.src, res.trashId!), "the trash entry stays");
});

test("2.6 the trash sweep and lookup go nowhere through a trash folder that is a link", () => {
  const cfg = realTmp("asw-p2b-cfg-");
  const elsewhere = realTmp("asw-p2b-elsewhere-");
  const old = path.join(elsewhere, `1000-${UID}`);
  fs.mkdirSync(old);
  fs.writeFileSync(path.join(old, "manifest.json"), "{}");
  linkDir(elsewhere, path.join(cfg, ".agent-switch-trash"));
  assert.equal(sweepTrash(cfg, 1000 + 8 * 24 * 60 * 60 * 1000), 0);
  assert.ok(fs.existsSync(path.join(old, "manifest.json")), "nothing removed behind the link");
  assert.equal(trashedSessionExists(cfg, `1000-${UID}`), false, "nothing read through the link");
});

test("2.6 a Codex transfer neither reads nor removes through a source date folder swapped for a link", () => {
  const base = realTmp("asw-p2b-codex-");
  const src = path.join(base, "src");
  const rel = path.join("sessions", "2026", "07", "14", "rollout-2026-07-14T10-00-00-0001.jsonl");
  fs.mkdirSync(path.dirname(path.join(src, rel)), { recursive: true });
  fs.writeFileSync(path.join(src, rel), '{"type":"session_meta"}\n');
  const tgt = path.join(base, "tgt");
  fs.mkdirSync(tgt);
  const elsewhere = realTmp("asw-p2b-elsewhere-");
  fs.mkdirSync(path.join(elsewhere, "14"));
  fs.writeFileSync(path.join(elsewhere, "14", path.basename(rel)), "not yours\n");
  swapForLink(path.join(src, "sessions", "2026", "07"), elsewhere);
  assert.throws(() => transferCodexSession({ configDir: src, rollout: path.join(src, rel), rel }, tgt), /link/);
  assert.equal(fs.readFileSync(path.join(elsewhere, "14", path.basename(rel)), "utf8"), "not yours\n", "nothing removed behind the link");
  assert.equal(fs.existsSync(path.join(tgt, rel)), false, "nothing read from behind the link");
});

test("2.6 with no link transfer, trash and restore round-trip as before", () => {
  const f = claudeFixture();
  const t = transferSession(f.loc, f.tgt, false);
  assert.equal(fs.readFileSync(t.targetJsonl, "utf8"), '{"type":"user"}\n');
  assert.ok(fs.existsSync(path.join(f.tgt, "projects", "-repo", UID, "subagents", "a.jsonl")));
  assert.equal(fs.existsSync(f.loc.jsonl), false);
  assert.equal(fs.existsSync(path.join(f.proj, UID)), false);
  const loc = locateSession(f.tgt, UID)!;
  const mtime = fs.statSync(loc.jsonl).mtimeMs;
  const del = deleteSession(loc, { now: 1000 });
  assert.equal(fs.existsSync(loc.jsonl), false);
  assert.ok(trashedSessionExists(f.tgt, del.trashId!));
  const r = restoreSession(f.tgt, del.trashId!);
  assert.equal(fs.readFileSync(r.restored, "utf8"), '{"type":"user"}\n');
  assert.ok(fs.existsSync(path.join(f.tgt, "projects", "-repo", UID, "subagents", "a.jsonl")));
  assert.ok(Math.abs(fs.statSync(r.restored).mtimeMs - mtime) < 1000, "trash and restore keep the transcript's time");
  assert.equal(trashedSessionExists(f.tgt, del.trashId!), false);
  assert.equal(sweepTrash(f.tgt, Date.now()), 0);
  // A Codex rollout still moves.
  const cbase = realTmp("asw-p2b-codex-");
  const rel = path.join("sessions", "2026", "07", "14", "rollout-2026-07-14T10-00-00-0001.jsonl");
  fs.mkdirSync(path.dirname(path.join(cbase, "src", rel)), { recursive: true });
  fs.writeFileSync(path.join(cbase, "src", rel), "x\n");
  fs.mkdirSync(path.join(cbase, "tgt"));
  transferCodexSession({ configDir: path.join(cbase, "src"), rollout: path.join(cbase, "src", rel), rel }, path.join(cbase, "tgt"));
  assert.equal(fs.readFileSync(path.join(cbase, "tgt", rel), "utf8"), "x\n");
  assert.equal(fs.existsSync(path.join(cbase, "src", rel)), false);
});

test("2.6 a profile whose projects/ is the shared history link still trashes, restores and hands a session over", () => {
  const f = claudeFixture();
  // share on --history: the profile's projects/ is the link share made to another profile's tree.
  const shared = shareHistory(f.base, f.src);
  const del = deleteSession(locateSession(f.src, UID)!, { now: 1000 });
  assert.equal(fs.existsSync(path.join(shared, "-repo", `${UID}.jsonl`)), false);
  restoreSession(f.src, del.trashId!);
  assert.equal(fs.readFileSync(path.join(shared, "-repo", `${UID}.jsonl`), "utf8"), '{"type":"user"}\n');
  transferSession(locateSession(f.src, UID)!, f.tgt, false);
  assert.ok(fs.existsSync(path.join(f.tgt, "projects", "-repo", `${UID}.jsonl`)));
  assert.equal(fs.existsSync(path.join(shared, "-repo", `${UID}.jsonl`)), false);
});

// ---- 2.7 file journal ----

test("2.7 nothing is journalled behind a journal folder that is a link", () => {
  const w = world();
  const elsewhere = realTmp("asw-p2b-elsewhere-");
  linkDir(elsewhere, w.deps.journal.dir);
  const shown = treeHash(path.join(w.root, "a.txt"))!;
  assert.throws(() => writeFiles(w.deps, [{ root: w.root, path: "a.txt", content: Buffer.from("beta\n"), expect: shown }]), /link/);
  assert.deepEqual(filesBelow(elsewhere), [], "no entry, pre-image or pending write behind the link");
  assert.equal(fs.readFileSync(path.join(w.root, "a.txt"), "utf8"), "alpha\n", "the file was not written");
});

test("2.7 an entry is not saved into its folder once that is swapped for a link", () => {
  const base = realTmp("asw-p2b-journal-");
  const j = new Journal(path.join(base, "journal"));
  const e = j.begin("write", [], []);
  const elsewhere = realTmp("asw-p2b-elsewhere-");
  swapForLink(j.entryDir(e.id), elsewhere);
  assert.throws(() => j.save(e), /link/);
  assert.deepEqual(filesBelow(elsewhere), []);
  assert.throws(() => j.load(e.id), /no journal entry/, "an entry is not read through a link");
});

test("2.7 undo writes no bytes taken through a pre-image folder swapped for a link", () => {
  const w = world();
  const shown = treeHash(path.join(w.root, "a.txt"))!;
  const r = writeFiles(w.deps, [{ root: w.root, path: "a.txt", content: Buffer.from("beta\n"), expect: shown }]);
  const elsewhere = realTmp("asw-p2b-elsewhere-");
  fs.writeFileSync(path.join(elsewhere, "write-0"), "planted\n");
  swapForLink(path.dirname(w.deps.journal.preImagePath(r.entry, "write-0")), elsewhere);
  try {
    undo(w.deps);
  } catch {
    /* refusing is fine; writing the planted bytes is not */
  }
  assert.notEqual(fs.readFileSync(path.join(w.root, "a.txt"), "utf8"), "planted\n");
  assert.deepEqual(filesBelow(elsewhere), [path.join(elsewhere, "write-0")]);
});

test("2.7 journal drop, clear and prune remove nothing behind a journal folder that is a link", () => {
  const w = world();
  const elsewhere = realTmp("asw-p2b-elsewhere-");
  const old = path.join(elsewhere, "1000000000000-0000abcd");
  fs.mkdirSync(old);
  fs.writeFileSync(path.join(old, "entry.json"), JSON.stringify({ id: "1000000000000-0000abcd", state: "applied", createdAt: new Date(1e12).toISOString() }));
  linkDir(elsewhere, w.deps.journal.dir);
  assert.throws(() => w.deps.journal.drop("1000000000000-0000abcd"));
  try {
    w.deps.journal.clear();
  } catch {
    /* refused is fine */
  }
  w.deps.journal.prune();
  assert.ok(fs.existsSync(path.join(old, "entry.json")), "nothing removed behind the link");
});

test("2.7 with no link a write is journalled with its pre-image and undone", () => {
  const w = world();
  const shown = treeHash(path.join(w.root, "a.txt"))!;
  const r = writeFiles(w.deps, [{ root: w.root, path: "a.txt", content: Buffer.from("beta\n"), expect: shown }]);
  assert.equal(fs.readFileSync(path.join(w.root, "a.txt"), "utf8"), "beta\n");
  assert.equal(fs.readFileSync(w.deps.journal.preImagePath(r.entry, "write-0"), "utf8"), "alpha\n");
  assert.equal(w.deps.journal.load(r.entry).state, "applied");
  const u = undo(w.deps);
  assert.equal(u.ok, true);
  assert.equal(fs.readFileSync(path.join(w.root, "a.txt"), "utf8"), "alpha\n");
  assert.equal(w.deps.journal.list().length, 1);
});

// ---- review findings on 2.5-2.7 ----

const fsCjs = createRequire(import.meta.url)("node:fs") as typeof fs;

/**
 * Runs `fn` while closing the read descriptor of `file` (the copy's source) first runs `then`:
 * the moment right after a copy finished and before anything removes the source.
 */
function afterCopyOf<T>(file: string, then: () => void, fn: () => T): T {
  const open = fsCjs.openSync;
  const close = fsCjs.closeSync;
  const watched = new Set<number>();
  let fired = false;
  fsCjs.openSync = ((p: fs.PathLike, flags?: fs.OpenMode, mode?: fs.Mode) => {
    const fd = open(p, flags ?? "r", mode);
    if (!fired && String(p) === file && typeof flags === "number" && (flags & 3) === fs.constants.O_RDONLY) watched.add(fd);
    return fd;
  }) as typeof fs.openSync;
  fsCjs.closeSync = ((fd: number) => {
    close(fd);
    if (watched.delete(fd) && !fired) {
      fired = true;
      then();
    }
  }) as typeof fs.closeSync;
  syncBuiltinESMExports();
  try {
    return fn();
  } finally {
    fsCjs.openSync = open;
    fsCjs.closeSync = close;
    syncBuiltinESMExports();
  }
}

/** A pid that no process has any more. */
const deadPid = () => Number(execFileSync(process.execPath, ["-e", "process.stdout.write(String(process.pid))"], { encoding: "utf8" }));

test("review 1: a journal lock planted as a link is refused, and the pid behind it is never read", () => {
  const base = realTmp("asw-p2b-journal-");
  const j = new Journal(path.join(base, "journal"));
  fs.mkdirSync(j.dir);
  const elsewhere = realTmp("asw-p2b-elsewhere-");
  // A live pid behind the link: read through it, the lock would look held and be waited for.
  fs.writeFileSync(path.join(elsewhere, "pid"), String(process.ppid));
  linkDir(elsewhere, path.join(j.dir, ".lock"));
  assert.throws(() => j.lock(200), /link/);
  assert.deepEqual(filesBelow(elsewhere), [path.join(elsewhere, "pid")], "nothing written or removed behind the link");
});

test("review 1: releasing a journal lock after the journal folder was swapped leaves the other writer's lock", () => {
  const base = realTmp("asw-p2b-journal-");
  const j = new Journal(path.join(base, "journal"));
  const unlock = j.lock(200);
  fs.renameSync(j.dir, `${j.dir}.aside`);
  fs.mkdirSync(path.join(j.dir, ".lock"), { recursive: true });
  fs.writeFileSync(path.join(j.dir, ".lock", "pid"), String(process.ppid));
  unlock();
  assert.equal(fs.readFileSync(path.join(j.dir, ".lock", "pid"), "utf8"), String(process.ppid), "the other writer's lock stays");
});

test("review 1: a journal lock left by a dead process in the plain folder is taken over and released", () => {
  const base = realTmp("asw-p2b-journal-");
  const j = new Journal(path.join(base, "journal"));
  fs.mkdirSync(path.join(j.dir, ".lock"), { recursive: true });
  fs.writeFileSync(path.join(j.dir, ".lock", "pid"), String(deadPid()));
  const unlock = j.lock(500);
  assert.equal(fs.readFileSync(path.join(j.dir, ".lock", "pid"), "utf8"), String(process.pid));
  unlock();
  assert.equal(fs.existsSync(path.join(j.dir, ".lock")), false);
  assert.deepEqual(fs.readdirSync(j.dir), [], "no lock set aside is left");
});

test("review 2: a vault copy reads no transcript through a project folder that is a link", { skip: skipStore }, async () => {
  const root = realTmp("asw-p2b-root-");
  const base = realTmp("asw-p2b-src-");
  const files = vaultSession(base);
  const elsewhere = path.join(realTmp("asw-p2b-elsewhere-"), "-repo");
  fs.renameSync(path.dirname(files.transcript), elsewhere);
  linkDir(elsewhere, path.dirname(files.transcript));
  const store = await Store.open(storeFile(root));
  try {
    assert.throws(() => vaultCopy(store, root, VKEY, files), /link/);
  } finally {
    store.close();
  }
  assert.equal(fs.existsSync(vaultDir(root, VKEY)), false, "nothing kept from behind the link");
});

test("review 2: a vault copy reads no file history through a file-history folder that is a link", { skip: skipStore }, async () => {
  const root = realTmp("asw-p2b-root-");
  const files = vaultSession(realTmp("asw-p2b-src-"));
  const elsewhere = realTmp("asw-p2b-elsewhere-");
  fs.renameSync(path.dirname(files.fileHistory), path.join(elsewhere, "fh"));
  linkDir(path.join(elsewhere, "fh"), path.dirname(files.fileHistory));
  const store = await Store.open(storeFile(root));
  try {
    assert.throws(() => vaultCopy(store, root, VKEY, files), /link/);
  } finally {
    store.close();
  }
  assert.equal(fs.existsSync(vaultDir(root, VKEY)), false);
});

test("review 2: the vault copy's hash is the bytes copied, matched against the bytes read from the source", { skip: skipStore }, async () => {
  const root = realTmp("asw-p2b-root-");
  const files = vaultSession(realTmp("asw-p2b-src-"));
  const store = await Store.open(storeFile(root));
  try {
    // The transcript replaced right after it was copied: the kept copy is not what the source holds now.
    assert.throws(
      () => afterCopyOf(files.transcript, () => { fs.writeFileSync(`${files.transcript}.n`, "replaced\n"); fs.renameSync(`${files.transcript}.n`, files.transcript); }, () => vaultCopy(store, root, VKEY, files)),
      /changed/,
    );
  } finally {
    store.close();
  }
  assert.equal(fs.existsSync(vaultDir(root, VKEY)), false, "no copy kept");
});

/** A profile `<base>/cfg` whose projects/ is a link the person did not make with `share` (no manifest names it). */
function foreignProjectsLink(cfg: string): string {
  const elsewhere = path.join(realTmp("asw-p2b-elsewhere-"), "projects");
  if (fs.existsSync(path.join(cfg, "projects"))) fs.renameSync(path.join(cfg, "projects"), elsewhere);
  else fs.mkdirSync(elsewhere);
  linkDir(elsewhere, path.join(cfg, "projects"));
  return elsewhere;
}

test("review 3: transfer, trash, restore and the fork cleanup refuse a projects/ link share did not make", () => {
  // transfer from it
  let f = claudeFixture();
  let elsewhere = foreignProjectsLink(f.src);
  let before = filesBelow(elsewhere).sort();
  assert.throws(() => transferSession(locateSession(f.src, UID)!, f.tgt, false), /projects/);
  assert.deepEqual(filesBelow(elsewhere).sort(), before, "nothing taken from behind the link");
  // transfer into it
  f = claudeFixture();
  elsewhere = foreignProjectsLink(f.tgt);
  assert.throws(() => transferSession(f.loc, f.tgt, false), /projects/);
  assert.deepEqual(filesBelow(elsewhere), [], "nothing put behind the link");
  assert.ok(fs.existsSync(f.loc.jsonl));
  // trash and purge
  for (const purge of [false, true]) {
    f = claudeFixture();
    elsewhere = foreignProjectsLink(f.src);
    before = filesBelow(elsewhere).sort();
    assert.throws(() => deleteSession(locateSession(f.src, UID)!, { purge, now: 1000 }), /projects/);
    assert.deepEqual(filesBelow(elsewhere).sort(), before, `nothing removed behind the link (purge ${purge})`);
  }
  // restore into it
  f = claudeFixture();
  const del = deleteSession(f.loc, { now: 1000 });
  elsewhere = foreignProjectsLink(f.src);
  assert.throws(() => restoreSession(f.src, del.trashId!), /projects/);
  assert.deepEqual(filesBelow(elsewhere), []);
  assert.ok(trashedSessionExists(f.src, del.trashId!));
  // fork cleanup
  const tgt = realTmp("asw-p2b-tgt-");
  fs.mkdirSync(path.join(tgt, "projects", "-repo"), { recursive: true });
  elsewhere = foreignProjectsLink(tgt);
  before = lookalike(path.join(elsewhere, "-repo"));
  cleanupForkVehicle(tgt, "-repo", UID);
  assert.deepEqual(filesBelow(path.join(elsewhere, "-repo")).sort(), before);
});

test("review 3: a vault copy and restore refuse a projects/ link share did not make, and work through the shared history", { skip: skipStore }, async () => {
  const root = realTmp("asw-p2b-root-");
  const base = realTmp("asw-p2b-src-");
  const files = vaultSession(base);
  const store = await Store.open(storeFile(root));
  try {
    const elsewhere = foreignProjectsLink(path.join(base, "cfg"));
    assert.throws(() => vaultCopy(store, root, VKEY, files), /projects/);
    fs.rmSync(path.join(base, "cfg", "projects"));
    fs.renameSync(elsewhere, path.join(base, "cfg", "projects"));
    vaultCopy(store, root, VKEY, files);
    fs.rmSync(path.join(base, "cfg", "projects"), { recursive: true });
    fs.rmSync(files.fileHistory, { recursive: true });
    const other = foreignProjectsLink(path.join(base, "cfg"));
    assert.throws(() => vaultRestore(store, VKEY, files), /projects/);
    assert.deepEqual(filesBelow(other), [], "nothing restored behind the link");
    fs.rmSync(path.join(base, "cfg", "projects"));
    const shared = shareHistory(base, path.join(base, "cfg"));
    vaultRestore(store, VKEY, files);
    assert.equal(fs.readFileSync(path.join(shared, "-repo", path.basename(files.transcript)), "utf8"), '{"type":"user"}\n');
  } finally {
    store.close();
  }
});

test("review 3: a Codex rollout is restored into no date folder reached through a link", { skip: skipStore }, async () => {
  const root = realTmp("asw-p2b-root-");
  const home = path.join(realTmp("asw-p2b-codex-"), "home");
  const rollout = path.join(home, "sessions", "2026", "07", "14", "rollout-2026-07-14T10-00-00-0b6c1e2a-1111-4222-8333-944455556666.jsonl");
  fs.mkdirSync(path.dirname(rollout), { recursive: true });
  fs.writeFileSync(rollout, '{"type":"session_meta"}\n');
  const files = { transcript: rollout, sessionDir: path.join(home, ".none", UID), fileHistory: path.join(home, ".none", `${UID}-history`) };
  const key = `codex/work/${UID}`;
  const store = await Store.open(storeFile(root));
  const elsewhere = realTmp("asw-p2b-elsewhere-");
  try {
    vaultCopy(store, root, key, files);
    fs.rmSync(path.join(home, "sessions", "2026"), { recursive: true });
    linkDir(elsewhere, path.join(home, "sessions", "2026"));
    assert.throws(() => vaultRestore(store, key, files), /link/);
    assert.deepEqual(filesBelow(elsewhere), [], "nothing restored behind the link");
    fs.rmSync(path.join(home, "sessions", "2026"));
    vaultRestore(store, key, files);
    assert.equal(fs.readFileSync(rollout, "utf8"), '{"type":"session_meta"}\n');
  } finally {
    store.close();
  }
});

test("review 4: trashing leaves a transcript replaced or appended to after it was copied, and keeps no copy", () => {
  for (const change of ["replace", "append"] as const) {
    const f = claudeFixture();
    assert.throws(
      () =>
        afterCopyOf(f.loc.jsonl, () => {
          if (change === "append") fs.appendFileSync(f.loc.jsonl, '{"type":"assistant"}\n');
          else {
            fs.writeFileSync(`${f.loc.jsonl}.n`, '{"type":"newer"}\n');
            fs.renameSync(`${f.loc.jsonl}.n`, f.loc.jsonl);
          }
        }, () => deleteSession(f.loc, { now: 1000 })),
      /changed/,
    );
    assert.equal(fs.readFileSync(f.loc.jsonl, "utf8"), change === "append" ? '{"type":"user"}\n{"type":"assistant"}\n' : '{"type":"newer"}\n', `the changed transcript stays (${change})`);
    assert.ok(fs.existsSync(path.join(f.proj, UID, "subagents", "a.jsonl")), `the checkpoint stays (${change})`);
    const trashDir = path.join(f.src, ".agent-switch-trash");
    assert.deepEqual(fs.existsSync(trashDir) ? filesBelow(trashDir) : [], [], `no copy left in the trash (${change})`);
  }
});

test("review 4: a transfer leaves a transcript appended to after it was copied, and takes the target copy back", () => {
  const f = claudeFixture();
  assert.throws(() => afterCopyOf(f.loc.jsonl, () => fs.appendFileSync(f.loc.jsonl, "more\n"), () => transferSession(f.loc, f.tgt, false)), /changed/);
  assert.equal(fs.readFileSync(f.loc.jsonl, "utf8"), '{"type":"user"}\nmore\n');
  assert.equal(fs.existsSync(path.join(f.tgt, "projects", "-repo", `${UID}.jsonl`)), false, "no second copy of the session id");
  assert.equal(fs.existsSync(path.join(f.tgt, "projects", "-repo", UID)), false);
  assert.ok(fs.existsSync(path.join(f.proj, UID, "subagents", "a.jsonl")), "the checkpoint stays");
});

test("review 4: a checkpoint folder replaced after it was copied is not removed", () => {
  const f = claudeFixture();
  const cp = path.join(f.proj, UID);
  assert.throws(
    () =>
      afterCopyOf(path.join(cp, "subagents", "a.jsonl"), () => {
        fs.renameSync(cp, `${cp}.old`);
        fs.mkdirSync(cp);
        fs.writeFileSync(path.join(cp, "new"), "newer\n");
      }, () => deleteSession(f.loc, { now: 1000 })),
    /changed/,
  );
  assert.equal(fs.readFileSync(path.join(cp, "new"), "utf8"), "newer\n", "the folder now there stays");
  assert.ok(fs.existsSync(f.loc.jsonl), "the transcript stays");
});

test("review 5: a trash that fails before its manifest is written leaves the live session whole", () => {
  const f = claudeFixture();
  const planted = path.join(f.src, ".agent-switch-trash", `1000-${UID}`, "manifest.json");
  fs.mkdirSync(planted, { recursive: true });
  fs.writeFileSync(path.join(planted, "x"), "in the way\n");
  assert.throws(() => deleteSession(f.loc, { now: 1000 }));
  assert.equal(fs.readFileSync(f.loc.jsonl, "utf8"), '{"type":"user"}\n', "the transcript stays");
  assert.ok(fs.existsSync(path.join(f.proj, UID, "subagents", "a.jsonl")), "the checkpoint stays");
  assert.equal(fs.existsSync(path.join(f.src, ".agent-switch-trash", `1000-${UID}`, "projects")), false, "the partial entry is taken back");
  assert.ok(fs.existsSync(path.join(planted, "x")), "what was there before stays");
  // Once nothing is in the way, the same session trashes and restores.
  fs.rmSync(path.join(f.src, ".agent-switch-trash"), { recursive: true });
  const del = deleteSession(f.loc, { now: 1000 });
  restoreSession(f.src, del.trashId!);
  assert.ok(fs.existsSync(f.loc.jsonl) && fs.existsSync(path.join(f.proj, UID, "subagents", "a.jsonl")));
});

test("review 6: a restore whose file history fails writes no transcript, so a retry is not blocked", { skip: skipStore ? skipStore : WIN || process.getuid?.() === 0 ? "POSIX permissions (and not as root)" : false }, async () => {
  const { root, files, store } = await vaulted();
  const unreadable = path.join(vaultDir(root, VKEY), "file-history", "v1");
  try {
    fs.chmodSync(unreadable, 0);
    assert.throws(() => vaultRestore(store, VKEY, files));
    assert.equal(fs.existsSync(files.transcript), false, "no transcript written");
    assert.equal(fs.existsSync(files.sessionDir), false, "the session folder this call wrote is taken back");
    fs.chmodSync(unreadable, 0o600);
    vaultRestore(store, VKEY, files);
    assert.equal(fs.readFileSync(path.join(files.fileHistory, "v1"), "utf8"), "old content");
    assert.ok(fs.existsSync(path.join(files.sessionDir, "subagents", "agent-a.jsonl")));
  } finally {
    store.close();
  }
});

/** A trash that does not say where items went: the journal keeps a pre-image. */
const opaqueTrash = { opaque: true, unavailable: () => null, target: () => null, put: (abs: string) => fs.rmSync(abs, { recursive: true }) };

test("review 7: a script deleted through a trash that keeps no record comes back executable", { skip: WIN ? "no execute bits" : false }, () => {
  const w = world();
  w.deps.trash = opaqueTrash;
  const script = path.join(w.root, "run.sh");
  fs.writeFileSync(script, "#!/bin/sh\necho hi\n", { mode: 0o755 });
  trash(w.deps, [{ root: w.root, path: "run.sh" }]);
  assert.equal(fs.existsSync(script), false);
  undo(w.deps);
  assert.equal(fs.readFileSync(script, "utf8"), "#!/bin/sh\necho hi\n");
  assert.notEqual(fs.statSync(script).mode & 0o100, 0, "the execute bit is kept");
});

test("review 7: undo puts nothing back from a pre-image folder swapped for a link, even an identical copy", () => {
  const w = world();
  w.deps.trash = opaqueTrash;
  const r = trash(w.deps, [{ root: w.root, path: "a.txt" }]);
  const pre = path.dirname(w.deps.journal.preImagePath(r.entry, "trash-0"));
  const elsewhere = realTmp("asw-p2b-elsewhere-");
  fs.copyFileSync(path.join(pre, "trash-0"), path.join(elsewhere, "trash-0"));
  swapForLink(pre, elsewhere);
  try {
    undo(w.deps);
  } catch {
    /* refusing is fine; restoring through the link is not */
  }
  assert.equal(fs.existsSync(path.join(w.root, "a.txt")), false, "nothing restored from behind the link");
});
