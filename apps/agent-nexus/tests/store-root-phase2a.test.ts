// road-to-every-store-kept-inside-its-root Phase 2 (2.1-2.4): the quarantine
// of guarded writes, the Review page's undo slot, the Shelf and a swarm bundle
// under the state root keep their files below their root when a folder on the
// way is a link (a junction on Windows): nothing lands, is read or is removed
// behind it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { cleanForStore, onRearm, quarantineState, readGuardHits, rearmGuard, setGuardForTests } from "../src/store-guard.js";
import { guardWrite } from "../src/vendor/secret-guard/index.js";
import { act, review, ReviewRefused, undo, type DiffTarget } from "../src/commands/diff.js";
import { dropEntry, listShelf, localChanges, restoreEntry, shelve, snapshot, type ShelfManifest } from "../src/commands/shelf.js";
import { HOME_BUNDLES, readBundle, removeBundle, writeBundle } from "../src/swarm-bundle.js";
import { ROOT } from "../src/profiles.js";

const WIN = process.platform === "win32";
const realTmp = (prefix: string) => fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
/** A folder link: a junction on Windows (no privilege needed), a symlink elsewhere. */
const linkDir = (target: string, link: string) => fs.symlinkSync(target, link, "junction");
/** CRLF-safe: Windows runners may check out or write with CRLF. */
const text = (f: string) => fs.readFileSync(f, "utf8").replace(/\r\n/g, "\n");

function filesBelow(dir: string): string[] {
  const out: string[] = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...filesBelow(p));
    else out.push(p);
  }
  return out;
}

const broken = () => {
  throw new Error("boom");
};

/** Runs `fn` with the store guard's state root at a fresh folder, then puts both back. */
function withGuardRoot(fn: (root: string) => void): void {
  const before = process.env.AGENT_SWITCH_HOME;
  const root = realTmp("asw-p2-guard-");
  process.env.AGENT_SWITCH_HOME = root;
  try {
    fn(root);
  } finally {
    process.env.AGENT_SWITCH_HOME = before;
    setGuardForTests(guardWrite);
  }
}

// ---- 2.1 the quarantine of guarded writes ----

test("2.1 a held write does not land behind guard/ that is a link, and the write is still not stored unguarded", () => {
  withGuardRoot((root) => {
    const elsewhere = realTmp("asw-p2-elsewhere-");
    linkDir(elsewhere, path.join(root, "guard"));
    setGuardForTests(broken);
    assert.equal(cleanForStore("activity", "switched to work"), null, "nowhere to hold it: dropped, never stored");
    assert.deepEqual(filesBelow(elsewhere), [], "nothing landed behind the link");
  });
});

test("2.1 a held write does not land behind the product's quarantine folder that is a link", () => {
  withGuardRoot((root) => {
    const elsewhere = realTmp("asw-p2-elsewhere-");
    fs.mkdirSync(path.join(root, "guard", "quarantine"), { recursive: true });
    linkDir(elsewhere, path.join(root, "guard", "quarantine", "agent-nexus"));
    setGuardForTests(broken);
    assert.equal(cleanForStore("activity", "switched to work"), null);
    assert.deepEqual(filesBelow(elsewhere), []);
  });
});

test("2.1 entries planted behind a linked quarantine folder are neither counted, replayed, renamed nor removed", () => {
  withGuardRoot((root) => {
    const elsewhere = realTmp("asw-p2-elsewhere-");
    const planted = path.join(elsewhere, "activity.jsonl");
    fs.writeFileSync(planted, JSON.stringify({ at: "x", store: "activity", text: "planted" }) + "\n");
    fs.mkdirSync(path.join(root, "guard", "quarantine"), { recursive: true });
    linkDir(elsewhere, path.join(root, "guard", "quarantine", "agent-nexus"));
    const replayed: string[] = [];
    onRearm("activity", (t) => replayed.push(t));
    assert.deepEqual(quarantineState(), { stores: {}, total: 0 });
    const r = rearmGuard();
    assert.equal(r.working, true);
    assert.deepEqual(replayed, []);
    assert.deepEqual(fs.readdirSync(elsewhere), ["activity.jsonl"], "not renamed, not removed");
    assert.match(text(planted), /planted/);
  });
});

test("2.1 the hits counter is neither read nor written behind guard/ that is a link", () => {
  withGuardRoot((root) => {
    const elsewhere = realTmp("asw-p2-elsewhere-");
    fs.writeFileSync(path.join(elsewhere, "hits.json"), JSON.stringify({ planted: { count: 9, categories: {}, last: "" } }));
    linkDir(elsewhere, path.join(root, "guard"));
    assert.deepEqual(readGuardHits(), {}, "a read through a link returns nothing");
    setGuardForTests((store) => ({ ok: false, reason: "secret-found", store, findings: [{ kind: "token", start: 0, end: 4 }] }) as never);
    cleanForStore("events", "abcd and more");
    assert.deepEqual(JSON.parse(text(path.join(elsewhere, "hits.json"))), { planted: { count: 9, categories: {}, last: "" } }, "the planted counter is untouched");
    assert.deepEqual(fs.readdirSync(elsewhere), ["hits.json"]);
  });
});

test("2.1 the quarantine still holds and replays in a plain folder", () => {
  withGuardRoot((root) => {
    const replayed: string[] = [];
    onRearm("activity", (t) => replayed.push(t));
    setGuardForTests(broken);
    assert.equal(cleanForStore("activity", "switched to work"), null);
    assert.deepEqual(quarantineState(), { stores: { activity: 1 }, total: 1 });
    if (!WIN) assert.equal(fs.statSync(path.join(root, "guard", "quarantine", "agent-nexus", "activity.jsonl")).mode & 0o777, 0o600);
    setGuardForTests(guardWrite);
    assert.deepEqual(rearmGuard(), { working: true, replayed: 1, refused: 0, superseded: 0, kept: 0 });
    assert.deepEqual(replayed, ["switched to work"]);
    assert.equal(quarantineState().total, 0);
    assert.deepEqual(fs.readdirSync(path.join(root, "guard", "quarantine", "agent-nexus")), [], "the drained file is gone");
  });
});

// ---- 2.2 the undo slot of the Review page ----

function repo() {
  const r = realTmp("asw-p2-rev-");
  const g = (...a: string[]) => execFileSync("git", ["-C", r, ...a], { encoding: "utf8" });
  g("init", "-q", "-b", "main");
  g("config", "user.name", "t");
  g("config", "user.email", "t@example.com");
  g("config", "core.autocrlf", "false");
  fs.writeFileSync(path.join(r, "a.txt"), "one\ntwo\n");
  fs.writeFileSync(path.join(r, "run.sh"), "#!/bin/sh\necho one\n", { mode: 0o755 });
  g("add", ".");
  g("commit", "-qm", "base");
  fs.writeFileSync(path.join(r, "a.txt"), "one\ntwo\nthree\n");
  fs.writeFileSync(path.join(r, "new.txt"), "fresh\n");
  return r;
}

let n = 0;
const target = (cwd: string): DiffTarget => ({ key: `claude/p2/s${++n}`, provider: "claude", account: "p2", sessionId: `s${n}`, cwd, transcript: null });
const slotOf = (t: DiffTarget) => crypto.createHash("sha256").update(t.key).digest("hex").slice(0, 32);
const undoRoot = path.join(ROOT, "undo");

function refused(f: () => unknown): string {
  try {
    f();
  } catch (e) {
    assert.ok(e instanceof ReviewRefused, String(e));
    return e.message;
  }
  assert.fail("not refused");
}

/** Moves `undo/` aside for one test and puts it back (the state root is the run's throw-away one). */
function withUndoLinked(fn: (elsewhere: string) => void, slot?: string): void {
  const aside = fs.existsSync(undoRoot) ? `${undoRoot}.aside-${process.pid}` : null;
  if (aside) fs.renameSync(undoRoot, aside);
  const elsewhere = realTmp("asw-p2-elsewhere-");
  try {
    if (slot) {
      fs.mkdirSync(undoRoot, { recursive: true });
      linkDir(elsewhere, path.join(undoRoot, slot));
    } else {
      fs.mkdirSync(ROOT, { recursive: true });
      linkDir(elsewhere, undoRoot);
    }
    fn(elsewhere);
  } finally {
    if (slot) fs.rmSync(undoRoot, { recursive: true, force: true });
    else fs.unlinkSync(undoRoot);
    if (aside) fs.renameSync(aside, undoRoot);
  }
}

test("2.2 a discard is refused, naming the folder, when undo/ is a link; nothing lands behind it and the file keeps its change", () => {
  const r = repo();
  const t = target(r);
  withUndoLinked((elsewhere) => {
    assert.match(refused(() => act(t, "discard", "a.txt", null)), /undo.*(link|symlink)/);
    assert.match(refused(() => act(t, "discard", "new.txt", null)), /undo.*(link|symlink)/);
    assert.deepEqual(filesBelow(elsewhere), [], "nothing landed behind the link");
    assert.equal(text(path.join(r, "a.txt")), "one\ntwo\nthree\n", "not discarded without an undo");
    assert.equal(fs.existsSync(path.join(r, "new.txt")), true);
  });
});

test("2.2 a discard is refused when the session's undo slot is a link", () => {
  const r = repo();
  const t = target(r);
  withUndoLinked((elsewhere) => {
    assert.match(refused(() => act(t, "discard", "a.txt", null)), /link|symlink/);
    assert.deepEqual(filesBelow(elsewhere), []);
    assert.equal(text(path.join(r, "a.txt")), "one\ntwo\nthree\n");
  }, slotOf(t));
});

test("2.2 undo reads nothing through a linked slot: a planted discard is not put back and not removed", () => {
  const r = repo();
  const t = target(r);
  withUndoLinked((elsewhere) => {
    fs.writeFileSync(path.join(elsewhere, "1.json"), JSON.stringify({ kind: "file", file: "planted.txt" }));
    fs.writeFileSync(path.join(elsewhere, "1.file"), "planted");
    assert.match(refused(() => undo(t)), /nothing to undo/);
    assert.equal(fs.existsSync(path.join(r, "planted.txt")), false);
    assert.deepEqual(fs.readdirSync(elsewhere).sort(), ["1.file", "1.json"]);
  }, slotOf(t));
});

test("2.2 the undo slot still works: a discarded file comes back with its mode, a hunk discard too, and the slot is emptied", () => {
  const r = repo();
  const t = target(r);
  fs.writeFileSync(path.join(r, "run.sh"), "#!/bin/sh\necho two\n");
  assert.equal(act(t, "discard", "run.sh", null).undo, true);
  assert.equal(text(path.join(r, "run.sh")), "#!/bin/sh\necho one\n");
  undo(t);
  assert.equal(text(path.join(r, "run.sh")), "#!/bin/sh\necho two\n");
  if (!WIN) assert.equal(fs.statSync(path.join(r, "run.sh")).mode & 0o777, 0o755, "the executable bit came back");
  const hunk = review(t, "uncommitted").files.find((f) => f.path === "a.txt")!.hunks.find((h) => h.layer === "unstaged")!.hash;
  act(t, "discard", "a.txt", hunk);
  assert.equal(text(path.join(r, "a.txt")), "one\ntwo\n");
  undo(t);
  assert.equal(text(path.join(r, "a.txt")), "one\ntwo\nthree\n", "the hunk is back");
  act(t, "discard", "new.txt", null);
  assert.equal(fs.existsSync(path.join(r, "new.txt")), false);
  undo(t);
  assert.equal(text(path.join(r, "new.txt")), "fresh\n");
  assert.deepEqual(fs.readdirSync(path.join(undoRoot, slotOf(t))), [], "nothing left in the slot");
  assert.match(refused(() => undo(t)), /nothing to undo/);
});

// ---- 2.3 the Shelf ----

const shelfHash = (root: string) => crypto.createHash("sha1").update(path.resolve(root)).digest("hex").slice(0, 16);

function work(): string {
  const dir = realTmp("asw-p2-work-");
  fs.mkdirSync(path.join(dir, "src"));
  fs.writeFileSync(path.join(dir, "a.ts"), "mine\n");
  fs.writeFileSync(path.join(dir, "src", "b.ts"), "two\n");
  return dir;
}

test("2.3 shelving refuses, naming the folder, when the folder's shelf is a link; nothing lands behind it", () => {
  const dir = work();
  const shelf = realTmp("asw-p2-shelf-");
  const elsewhere = realTmp("asw-p2-elsewhere-");
  linkDir(elsewhere, path.join(shelf, shelfHash(dir)));
  assert.throws(() => shelve(shelf, dir, ["a.ts", "src/b.ts"], "wip", false), (e: Error) => /link/.test(e.message) && e.message.includes(shelfHash(dir)));
  assert.deepEqual(filesBelow(elsewhere), []);
});

test("2.3 shelving refuses when the shelf root itself is a link", () => {
  const dir = work();
  const parent = realTmp("asw-p2-state-");
  const elsewhere = realTmp("asw-p2-elsewhere-");
  linkDir(elsewhere, path.join(parent, "shelf"));
  assert.throws(() => shelve(path.join(parent, "shelf"), dir, ["a.ts"], "wip", false), /link/);
  assert.deepEqual(filesBelow(elsewhere), []);
});

test("2.3 a shelf behind a link is not listed, not restored from and not dropped", () => {
  const dir = work();
  const shelf = realTmp("asw-p2-shelf-");
  const elsewhere = realTmp("asw-p2-elsewhere-");
  const m: ShelfManifest = { id: "planted-1", root: dir, message: "planted", created: 1, kind: "local", files: [{ path: "a.ts" }] };
  fs.mkdirSync(path.join(elsewhere, m.id, "files"), { recursive: true });
  fs.writeFileSync(path.join(elsewhere, m.id, "manifest.json"), JSON.stringify(m));
  fs.writeFileSync(path.join(elsewhere, m.id, "files", "a.ts"), "planted\n");
  linkDir(elsewhere, path.join(shelf, shelfHash(dir)));
  assert.deepEqual(listShelf(shelf, dir), []);
  assert.throws(() => restoreEntry(shelf, dir, m));
  assert.equal(text(path.join(dir, "a.ts")), "mine\n", "the planted copy did not reach the folder");
  dropEntry(shelf, dir, m.id);
  assert.ok(fs.existsSync(path.join(elsewhere, m.id, "manifest.json")), "nothing removed behind the link");
});

test("2.3 restoring from a shelf entry swapped for a link removes no working file (a file the entry says did not exist stays)", () => {
  const dir = work();
  const shelf = realTmp("asw-p2-shelf-");
  const elsewhere = realTmp("asw-p2-elsewhere-");
  const e = shelve(shelf, dir, ["new.ts", "a.ts"], "wip", false);
  fs.writeFileSync(path.join(dir, "new.ts"), "made after\n");
  const entryDir = path.join(shelf, shelfHash(dir), e.id);
  fs.cpSync(entryDir, path.join(elsewhere, e.id), { recursive: true });
  fs.rmSync(entryDir, { recursive: true });
  linkDir(path.join(elsewhere, e.id), entryDir);
  assert.throws(() => restoreEntry(shelf, dir, e), /link|could not be read/);
  assert.equal(text(path.join(dir, "new.ts")), "made after\n", "no deletion applied from a swapped shelf");
  assert.equal(text(path.join(dir, "a.ts")), "mine\n");
});

test("2.3 restoring applies nothing when one needed copy cannot be read", () => {
  const dir = work();
  const shelf = realTmp("asw-p2-shelf-");
  const e = shelve(shelf, dir, ["new.ts", "a.ts", "src/b.ts"], "wip", false);
  fs.writeFileSync(path.join(dir, "new.ts"), "made after\n");
  fs.writeFileSync(path.join(dir, "a.ts"), "changed\n");
  fs.rmSync(path.join(shelf, shelfHash(dir), e.id, "files", "src", "b.ts"));
  assert.throws(() => restoreEntry(shelf, dir, e), /src\/b\.ts/);
  assert.equal(text(path.join(dir, "new.ts")), "made after\n", "the deletion waits for every copy to be read");
  assert.equal(text(path.join(dir, "a.ts")), "changed\n", "no file put back either");
});

test("2.3 the Changes list never hands git a path in the shelf", { skip: WIN ? "the git shim is a POSIX shell script" : false }, () => {
  const dir = work();
  const shelf = realTmp("asw-p2-shelf-");
  snapshot(shelf, dir, "base");
  fs.writeFileSync(path.join(dir, "a.ts"), "mine\nmore\n");
  const shim = realTmp("asw-p2-gitshim-");
  const log = path.join(shim, "argv.log");
  const realGit = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
  fs.writeFileSync(path.join(shim, "git"), `#!/bin/sh\nprintf '%s\\n' "$@" >> '${log}'\nexec '${realGit}' "$@"\n`, { mode: 0o755 });
  const before = process.env.PATH;
  process.env.PATH = `${shim}${path.delimiter}${before}`;
  let changes;
  try {
    changes = localChanges(shelf, dir);
  } finally {
    process.env.PATH = before;
  }
  assert.deepEqual(changes, [{ status: "M", path: "a.ts", added: 1, removed: 0 }]);
  const argv = fs.existsSync(log) ? fs.readFileSync(log, "utf8").split("\n") : [];
  assert.ok(argv.includes("--numstat"), "git compared the file");
  assert.deepEqual(argv.filter((a) => a.startsWith(shelf)), [], "git read no path below the shelf");
});

test("2.3 the shelf still keeps files, nested ones and their mode, lists them and puts them back", () => {
  const dir = work();
  const shelf = realTmp("asw-p2-shelf-");
  fs.writeFileSync(path.join(dir, "run.sh"), "#!/bin/sh\n", { mode: 0o755 });
  const e = shelve(shelf, dir, ["a.ts", "src/b.ts", "run.sh", "gone.ts"], "wip", false);
  assert.deepEqual(listShelf(shelf, dir).map((x) => [x.id, x.message]), [[e.id, "wip"]]);
  if (!WIN) assert.equal(fs.statSync(path.join(shelf, shelfHash(dir), e.id, "manifest.json")).mode & 0o777, 0o600);
  fs.writeFileSync(path.join(dir, "a.ts"), "changed\n");
  fs.rmSync(path.join(dir, "src", "b.ts"));
  fs.rmSync(path.join(dir, "run.sh"));
  fs.writeFileSync(path.join(dir, "gone.ts"), "x");
  restoreEntry(shelf, dir, e);
  assert.equal(text(path.join(dir, "a.ts")), "mine\n");
  assert.equal(text(path.join(dir, "src", "b.ts")), "two\n");
  assert.equal(fs.existsSync(path.join(dir, "gone.ts")), false);
  if (!WIN) assert.equal(fs.statSync(path.join(dir, "run.sh")).mode & 0o777, 0o755);
  dropEntry(shelf, dir, e.id);
  assert.deepEqual(listShelf(shelf, dir), []);
});

// ---- 2.4 a swarm bundle under the state root ----

const ID = "sw-20261212-abcdef";
const entry = { label: "A", facts: { state: "done" }, claims: "did it\n", patch: "diff --git a/x b/x\n" };

test("2.4 a bundle is refused, naming the folder, when swarm-bundles/ under the state root is a link; nothing lands behind it", () => {
  const home = realTmp("asw-p2-home-");
  const elsewhere = realTmp("asw-p2-elsewhere-");
  linkDir(elsewhere, path.join(home, HOME_BUNDLES));
  assert.throws(() => writeBundle(path.join(home, HOME_BUNDLES, ID), "task\n", [entry]), (e: Error) => /link/.test(e.message) && e.message.includes(HOME_BUNDLES));
  assert.deepEqual(filesBelow(elsewhere), []);
});

test("2.4 a bundle behind a linked swarm-bundles/ (or a linked bundle folder) is neither read nor removed", () => {
  const home = realTmp("asw-p2-home-");
  const elsewhere = realTmp("asw-p2-elsewhere-");
  fs.mkdirSync(path.join(elsewhere, ID, "A"), { recursive: true });
  fs.writeFileSync(path.join(elsewhere, ID, "task.md"), "planted\n");
  fs.writeFileSync(path.join(elsewhere, ID, "A", "claims.md"), "planted\n");
  linkDir(elsewhere, path.join(home, HOME_BUNDLES));
  const dir = path.join(home, HOME_BUNDLES, ID);
  assert.equal(readBundle(dir), null);
  assert.equal(removeBundle(dir), false);
  assert.ok(fs.existsSync(path.join(elsewhere, ID, "task.md")), "nothing removed behind the link");

  const home2 = realTmp("asw-p2-home-");
  fs.mkdirSync(path.join(home2, HOME_BUNDLES));
  linkDir(path.join(elsewhere, ID), path.join(home2, HOME_BUNDLES, ID));
  assert.equal(readBundle(path.join(home2, HOME_BUNDLES, ID)), null);
  assert.throws(() => writeBundle(path.join(home2, HOME_BUNDLES, ID), "task\n", [entry]));
  assert.ok(fs.existsSync(path.join(elsewhere, ID, "A", "claims.md")), "the planted bundle is not replaced");
  assert.equal(removeBundle(path.join(home2, HOME_BUNDLES, ID)), false, "a linked bundle folder is not removed");
  assert.ok(fs.existsSync(path.join(elsewhere, ID, "A", "claims.md")), "nothing removed behind the linked bundle folder");
  assert.ok(fs.existsSync(path.join(elsewhere, ID, "task.md")));
  assert.ok(fs.lstatSync(path.join(home2, HOME_BUNDLES, ID)).isSymbolicLink(), "the link is left as it was");
});

test("2.4 a bundle under the state root is still written whole, read back, replaced and removed", () => {
  const home = realTmp("asw-p2-home-");
  const dir = path.join(home, HOME_BUNDLES, ID);
  writeBundle(dir, "task\n", [entry, { label: "B", facts: {}, claims: null, patch: null }]);
  assert.deepEqual(readBundle(dir), {
    task: "task\n",
    labels: [
      { label: "A", facts: { state: "done" }, claims: "did it\n", patch: "diff --git a/x b/x\n" },
      { label: "B", facts: {}, claims: "(No message.)\n", patch: null },
    ],
  });
  if (!WIN) assert.equal(fs.statSync(path.join(dir, "A", "claims.md")).mode & 0o777, 0o600);
  writeBundle(dir, "again\n", [entry]);
  assert.deepEqual(fs.readdirSync(path.join(home, HOME_BUNDLES)), [ID], "no temp folder left");
  assert.deepEqual(readBundle(dir)?.labels.map((l) => l.label), ["A"], "replaced whole");
  assert.equal(removeBundle(dir), true);
  assert.equal(fs.existsSync(dir), false);
});
