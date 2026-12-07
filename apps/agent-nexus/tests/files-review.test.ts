// Findings of the independent security review of the file service (2026-12-07), one test each:
// each was written to reproduce the finding against the first implementation, then the code was fixed.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { Journal } from "../src/files/journal.js";
import { duplicate, Killed, move, newFile, recover, rename, trash, undo } from "../src/files/ops.js";
import { isInside, segments } from "../src/files/paths.js";
import { list, looksText, read } from "../src/files/read.js";
import { previewOf, search } from "../src/files/search.js";
import { folderTrash, type Trash } from "../src/files/trash.js";
import { expectRefused, gitRepo, snap, tmp, world } from "./files-helpers.js";

const posix = { skip: process.platform === "win32" ? "symlinks and modes are POSIX here" : false };
const env = [".", "env"].join("");
const killAt = (w: ReturnType<typeof world>, p: string) => {
  w.deps.at = (q) => {
    if (q === p) throw new Killed(q);
  };
};

// ---------------------------------------------------------------- HIGH

test("R1: rollback never removes an empty file another process made at the target", () => {
  const w = world();
  const target = path.join(w.root, "src", "n.ts");
  w.deps.at = (p) => {
    if (p === "step0:saved") fs.writeFileSync(target, "");
  };
  expectRefused(() => newFile(w.deps, w.root, "src/n.ts"), "exists");
  assert.ok(fs.existsSync(target), "the other process's file stays");
});

test("R1: rollback never removes a folder another process made at a copy's target", () => {
  const w = world();
  const target = path.join(w.root, "src", "lib copy");
  w.deps.at = (p) => {
    if (p === "step0:acting") {
      fs.mkdirSync(target);
      fs.writeFileSync(path.join(target, "theirs.txt"), "theirs\n");
    }
  };
  expectRefused(() => duplicate(w.deps, w.root, "src/lib"), "exists");
  assert.equal(fs.readFileSync(path.join(target, "theirs.txt"), "utf8"), "theirs\n");
});

test("R1: an empty entry this operation never made (a crash before its create) is left in place", () => {
  const w = world();
  killAt(w, "step0:saved");
  assert.throws(() => newFile(w.deps, w.root, "src/n.ts"), /killed/);
  fs.writeFileSync(path.join(w.root, "src", "n.ts"), ""); // made by someone else in the crash window
  w.deps.at = undefined;
  const r = recover(w.deps);
  assert.ok(fs.existsSync(path.join(w.root, "src", "n.ts")), "not provably ours: kept");
  assert.equal(r[0].state, "rolled-back");
});

test("R2: undo of a duplicate never deletes an identical file through a parent swapped for a link", posix, () => {
  const w = world();
  duplicate(w.deps, w.root, "a.txt", { to: "dest/a.txt" });
  const outside = tmp("asw-r2-");
  fs.writeFileSync(path.join(outside, "a.txt"), "alpha\n");
  fs.renameSync(path.join(w.root, "dest"), path.join(w.base, "dest-was"));
  fs.symlinkSync(outside, path.join(w.root, "dest"));
  const u = undo(w.deps);
  assert.equal(u.ok, false);
  assert.equal(fs.readFileSync(path.join(outside, "a.txt"), "utf8"), "alpha\n");
});

test("R3: a source parent swapped after planning: trash refuses and leaves the substitute alone", posix, () => {
  const w = world();
  const outside = tmp("asw-r3-");
  fs.writeFileSync(path.join(outside, "b.ts"), "outside\n");
  w.deps.at = (p) => {
    if (p === "step0:saved") {
      fs.renameSync(path.join(w.root, "src"), path.join(w.base, "src-was"));
      fs.symlinkSync(outside, path.join(w.root, "src"));
    }
  };
  expectRefused(() => trash(w.deps, [{ root: w.root, path: "src/b.ts" }]), "outside");
  assert.equal(fs.readFileSync(path.join(outside, "b.ts"), "utf8"), "outside\n");
  assert.deepEqual(fs.readdirSync(w.trashDir).filter((n) => n !== ".nexus"), []);
});

test("R3: a source parent swapped after planning: rename refuses", posix, () => {
  const w = world();
  const outside = tmp("asw-r3b-");
  fs.writeFileSync(path.join(outside, "b.ts"), "outside\n");
  w.deps.at = (p) => {
    if (p === "step0:saved") {
      fs.renameSync(path.join(w.root, "src"), path.join(w.base, "src-was"));
      fs.symlinkSync(outside, path.join(w.root, "src"));
    }
  };
  expectRefused(() => rename(w.deps, w.root, "src/b.ts", "c.ts"), "outside");
  assert.deepEqual(fs.readdirSync(outside), ["b.ts"]);
});

test("R3: a parent swapped after the verified copy never redirects the source removal", posix, () => {
  const w = world();
  const other = path.join(w.base, "other");
  fs.mkdirSync(other);
  const outside = tmp("asw-r3c-");
  fs.mkdirSync(path.join(outside, "lib"));
  fs.writeFileSync(path.join(outside, "lib", "c.ts"), "export const c = 2;\n");
  w.deps.at = (p) => {
    if (p === "step1:saved") {
      fs.renameSync(path.join(w.root, "src"), path.join(w.base, "src-was"));
      fs.symlinkSync(outside, path.join(w.root, "src"));
    }
  };
  assert.throws(() => move(w.deps, [{ root: w.root, path: "src/lib" }], other, ""));
  assert.equal(fs.readFileSync(path.join(outside, "lib", "c.ts"), "utf8"), "export const c = 2;\n");
});

test("R4: an edit to the source during a cross-root move is kept, the move refused", () => {
  const w = world();
  const other = path.join(w.base, "other");
  fs.mkdirSync(other);
  w.deps.at = (p) => {
    if (p === "step1:saved") fs.writeFileSync(path.join(w.root, "a.txt"), "edited mid-move\n");
  };
  expectRefused(() => move(w.deps, [{ root: w.root, path: "a.txt" }], other, ""), "conflict");
  assert.equal(fs.readFileSync(path.join(w.root, "a.txt"), "utf8"), "edited mid-move\n");
  assert.deepEqual(fs.readdirSync(other), [], "the copy is gone");
});

test("R5: recovery of a cut-short undo never deletes a new entry another writer made at the old place", () => {
  const w = world();
  const other = path.join(w.base, "other");
  fs.mkdirSync(other);
  move(w.deps, [{ root: w.root, path: "a.txt" }], other, "");
  killAt(w, "step1:undo:saved");
  assert.throws(() => undo(w.deps), /killed/);
  fs.writeFileSync(path.join(w.root, "a.txt"), "someone else's\n");
  w.deps.at = undefined;
  recover(w.deps);
  assert.equal(fs.readFileSync(path.join(w.root, "a.txt"), "utf8"), "someone else's\n");
  assert.equal(fs.readFileSync(path.join(other, "a.txt"), "utf8"), "alpha\n");
});

test("R6: a folder holding another checkout below it is not moved, duplicated, renamed or trashed", () => {
  const w = world();
  fs.mkdirSync(path.join(w.root, "src", "sub"));
  fs.writeFileSync(path.join(w.root, "src", "sub", ".git"), "gitdir: ../../.git/modules/sub\n");
  expectRefused(() => move(w.deps, [{ root: w.root, path: "src" }], w.root, "dest"), "other-checkout");
  expectRefused(() => duplicate(w.deps, w.root, "src"), "other-checkout");
  expectRefused(() => rename(w.deps, w.root, "src", "source"), "other-checkout");
  expectRefused(() => trash(w.deps, [{ root: w.root, path: "src" }]), "other-checkout");
  assert.ok(fs.existsSync(path.join(w.root, "src", "sub", ".git")));
});

test("R7: search refuses a start link into another checkout", posix, () => {
  const w = world();
  const t1 = path.join(w.root, ".worktrees", "t1");
  fs.mkdirSync(t1, { recursive: true });
  fs.writeFileSync(path.join(t1, ".git"), "gitdir: x\n");
  fs.writeFileSync(path.join(t1, "x.ts"), "needle\n");
  fs.symlinkSync(t1, path.join(w.root, "l"));
  expectRefused(() => search([w.root], "needle", { path: "l", includeIgnored: true }), "other-checkout");
});

test("R7: a tracked folder replaced by a link out of the root is never read by search", posix, () => {
  const w = world();
  const g = gitRepo(w.root);
  fs.mkdirSync(path.join(w.root, "d"));
  fs.writeFileSync(path.join(w.root, "d", "f.txt"), "plain\n");
  g("add", ".");
  g("commit", "-qm", "init");
  const outside = tmp("asw-r7-");
  fs.writeFileSync(path.join(outside, "f.txt"), "needle outside\n");
  fs.rmSync(path.join(w.root, "d"), { recursive: true });
  fs.symlinkSync(outside, path.join(w.root, "d"));
  assert.deepEqual(search([w.root], "needle").hits, []);
});

test("R8: read and list refuse a final link into another checkout", posix, () => {
  const w = world();
  const t1 = path.join(w.root, ".worktrees", "t1");
  fs.mkdirSync(t1, { recursive: true });
  fs.writeFileSync(path.join(t1, ".git"), "gitdir: x\n");
  fs.writeFileSync(path.join(t1, "x.ts"), "x\n");
  fs.symlinkSync(path.join(t1, "x.ts"), path.join(w.root, "l.ts"));
  fs.symlinkSync(t1, path.join(w.root, "ld"));
  expectRefused(() => read(w.root, "l.ts"), "other-checkout");
  expectRefused(() => list(w.root, "ld"), "other-checkout");
});

test("R9: containment compares real paths exactly (a case-sensitive volume's Repo is not repo)", () => {
  // Built with this platform's separator; on Windows realpathSync.native also spells each component as stored.
  const vol = path.resolve(path.sep, "vol");
  const repo = path.join(vol, "repo");
  assert.equal(isInside(repo, path.join(vol, "Repo", "secret")), false);
  assert.equal(isInside(repo, path.join(repo, "x")), true);
  assert.equal(isInside(repo, repo), true);
  assert.equal(isInside(repo, path.join(vol, "repository")), false);
});

// ---------------------------------------------------------------- MEDIUM

test("R10: a dangling link in the trash is an earlier item: never overwritten", posix, () => {
  const w = world();
  fs.mkdirSync(w.trashDir, { recursive: true });
  fs.symlinkSync("/nonexistent/target", path.join(w.trashDir, "a.txt"));
  trash(w.deps, [{ root: w.root, path: "a.txt" }]);
  assert.equal(fs.readlinkSync(path.join(w.trashDir, "a.txt")), "/nonexistent/target");
  assert.ok(fs.existsSync(path.join(w.trashDir, "a 2.txt")));
});

test("R10: a .trashinfo whose payload is gone is never deleted by a rollback", () => {
  const w = world();
  const files = path.join(w.base, "T", "files");
  const info = path.join(w.base, "T", "info");
  fs.mkdirSync(files, { recursive: true });
  fs.mkdirSync(info, { recursive: true });
  fs.writeFileSync(path.join(info, "a.txt.trashinfo"), "[Trash Info]\nPath=/earlier/a.txt\n");
  w.deps.trash = folderTrash(files, info);
  trash(w.deps, [{ root: w.root, path: "a.txt" }]);
  assert.equal(fs.readFileSync(path.join(info, "a.txt.trashinfo"), "utf8"), "[Trash Info]\nPath=/earlier/a.txt\n");
  undo(w.deps);
  assert.equal(fs.readFileSync(path.join(info, "a.txt.trashinfo"), "utf8"), "[Trash Info]\nPath=/earlier/a.txt\n");
});

test("R11: list --git neither writes the index nor follows an inherited GIT_DIR/GIT_INDEX_FILE", () => {
  const w = world();
  const g = gitRepo(w.root);
  g("add", ".");
  g("commit", "-qm", "init");
  const t = new Date(Date.now() + 60_000);
  fs.utimesSync(path.join(w.root, "a.txt"), t, t); // stat changed, content not: git would refresh the index
  const index = fs.readFileSync(path.join(w.root, ".git", "index"));
  const decoy = tmp("asw-r11-");
  const saved = { ...process.env };
  process.env.GIT_DIR = path.join(decoy, "nope");
  process.env.GIT_INDEX_FILE = path.join(decoy, "index");
  try {
    const r = list(w.root, "", { git: true });
    assert.equal(r.git, true);
    assert.equal(r.entries.find((e) => e.name === "a.txt")?.git, undefined, "unchanged content is not modified");
  } finally {
    process.env = saved;
  }
  assert.deepEqual(fs.readFileSync(path.join(w.root, ".git", "index")), index);
  assert.deepEqual(fs.readdirSync(decoy), []);
});

test("R12: on Windows, trailing dots or spaces and ':' streams in any segment are refused", () => {
  for (const p of ["src./b.ts", "src /b.ts", "a.txt::$DATA", "a.txt:x", ".git./config", "GIT~1/config"]) expectRefused(() => segments(p, "win32"), "bad-path");
  assert.deepEqual(segments("src/b.ts", "win32"), ["src", "b.ts"]);
  assert.deepEqual(segments("ab:c", "darwin"), ["ab:c"], "a colon is a plain name character elsewhere (a drive-like 'x:' start is refused everywhere)");
});

test("R13: a credentials file keeps a credentials name: rename/duplicate to an ordinary name are refused", () => {
  const w = world();
  fs.writeFileSync(path.join(w.root, env), "API_KEY=abc\n");
  expectRefused(() => rename(w.deps, w.root, env, "notes.txt"), "secret");
  expectRefused(() => duplicate(w.deps, w.root, env, { to: "notes.txt" }), "secret");
  duplicate(w.deps, w.root, env); // ".env copy" keeps it classified? no: refused or still secret-named
  for (const n of fs.readdirSync(w.root)) if (n.startsWith(env) && n !== env) assert.equal(read(w.root, n).content, null, n);
});

test("R13: a hard link to a credentials file gives no content", posix, () => {
  const w = world();
  const token = ["gh", "p_", "a".repeat(4), "B1c2D3e4F5g6H7i8J9k0L1m2N3o4P5q6R7s8"].join("");
  fs.writeFileSync(path.join(w.root, env), `TOKEN=${token}\n`);
  fs.linkSync(path.join(w.root, env), path.join(w.root, "innocent.txt"));
  const r = read(w.root, "innocent.txt");
  assert.equal(r.secret, true);
  assert.equal(r.content, null);
});

test("R13: a credential crossing the preview cut leaks no prefix", () => {
  const token = ["gh", "p_", "a".repeat(4), "B1c2D3e4F5g6H7i8J9k0L1m2N3o4P5q6R7s8"].join("");
  const line = `${"x".repeat(383)} token=${token}`; // the cut at 400 keeps the first 10 characters of the token
  const p = previewOf(line, "x.ts");
  assert.ok(!p.includes("ghp_"), p.slice(380));
});

test("R14: the trash folders are made 0700, a .trashinfo 0600", posix, () => {
  const w = world();
  const files = path.join(w.base, "T2", "files");
  const info = path.join(w.base, "T2", "info");
  w.deps.trash = folderTrash(files, info);
  trash(w.deps, [{ root: w.root, path: "a.txt" }]);
  assert.equal(fs.statSync(files).mode & 0o777, 0o700);
  assert.equal(fs.statSync(info).mode & 0o777, 0o700);
  assert.equal(fs.statSync(path.join(info, "a.txt.trashinfo")).mode & 0o777, 0o600);
});

test("R15: journal drop and clear take the lock; a live lock is never taken over", () => {
  const w = world();
  const r = newFile(w.deps, w.root, "n.txt");
  const j = w.deps.journal;
  fs.mkdirSync(path.join(j.dir, ".lock"));
  fs.writeFileSync(path.join(j.dir, ".lock", "pid"), String(process.ppid));
  expectRefused(() => j.drop(r.entry, 100), "busy");
  expectRefused(() => j.clear(100), "busy");
  fs.rmSync(path.join(j.dir, ".lock"), { recursive: true });
  // A dead holder's lock is taken over.
  fs.mkdirSync(path.join(j.dir, ".lock"));
  fs.writeFileSync(path.join(j.dir, ".lock", "pid"), "999999");
  j.drop(r.entry);
  assert.equal(j.list().length, 0);
});

test("R16: an unfinished entry of a busy checkout is not recovered under another checkout's write", () => {
  const w = world();
  killAt(w, "step0:acted");
  assert.throws(() => rename(w.deps, w.root, "a.txt", "z.txt"), /killed/);
  w.deps.at = undefined;
  const other = path.join(w.base, "other");
  fs.mkdirSync(other);
  w.deps.writers = (root) => (root === w.root ? ["claude/work/live"] : []);
  const r = newFile(w.deps, fs.realpathSync.native(other), "n.txt");
  assert.deepEqual(r.recovered, []);
  assert.ok(fs.existsSync(path.join(w.root, "z.txt")), "left for when the session ends");
  assert.equal(w.deps.journal.list().find((e) => e.op === "rename")?.state, "applying");
});

test("R17: pre-images have one budget across a multi-item delete; old conflict and malformed entries are pruned", () => {
  const w = world();
  const opaque: Trash = { opaque: true, unavailable: () => null, target: () => null, put: (abs) => fs.rmSync(abs, { recursive: true }) };
  w.deps.trash = opaque;
  w.deps.preImageMax = 30;
  fs.writeFileSync(path.join(w.root, "one.txt"), "x".repeat(20));
  fs.writeFileSync(path.join(w.root, "two.txt"), "x".repeat(20));
  expectRefused(() => trash(w.deps, [{ root: w.root, path: "one.txt" }, { root: w.root, path: "two.txt" }]), "too-large");
  assert.ok(fs.existsSync(path.join(w.root, "one.txt")));
  const j = w.deps.journal;
  const id = `${Date.now() - 40 * 86_400_000}-0000beef`;
  fs.mkdirSync(path.join(j.dir, id), { recursive: true });
  fs.writeFileSync(path.join(j.dir, id, "entry.json"), "{ not json");
  const e = newFile({ ...w.deps, trash: folderTrash(w.trashDir) }, w.root, "c.txt");
  const c = j.load(e.entry);
  c.state = "conflict";
  c.createdAt = new Date(Date.now() - 40 * 86_400_000).toISOString();
  j.save(c);
  j.prune();
  assert.ok(!fs.existsSync(path.join(j.dir, id)));
  assert.ok(!j.ids().includes(e.entry));
});

test("R18: a relative link whose meaning would change is reported; one that would point out of the root is refused", posix, () => {
  const w = world();
  fs.symlinkSync("lib/c.ts", path.join(w.root, "src", "rel.ts"));
  const r = move(w.deps, [{ root: w.root, path: "src/rel.ts" }], w.root, "dest");
  assert.deepEqual(r.items[0].relinked, ["rel.ts"]);
  undo(w.deps);
  fs.symlinkSync("../../a.txt", path.join(w.root, "src", "lib", "up.txt"));
  expectRefused(() => move(w.deps, [{ root: w.root, path: "src/lib/up.txt" }], w.root, ""), "outside");
});

test("R19: a case-only rename whose undo cannot finish is left under its new name, never the temporary one", () => {
  const w = world();
  rename(w.deps, w.root, "a.txt", "A.txt");
  w.deps.at = (p) => {
    if (p === "step0:undo:saved") throw Object.assign(new Error("in the way"), { code: "EEXIST" });
  };
  const u = undo(w.deps);
  assert.equal(u.ok, false);
  assert.deepEqual(fs.readdirSync(w.root).sort(), ["A.txt", "dest", "src"]);
});

test("R20: a catastrophic regex stops at the deadline", () => {
  // In a child process: if the fix regresses, the child is killed, never the suite.
  const here = path.dirname(fileURLToPath(import.meta.url));
  const base = tmp("asw-r20-");
  fs.writeFileSync(path.join(base, "x.txt"), `${"a".repeat(40)}!\n`);
  // A file URL: on Windows a bare "D:/…" is read as a URL scheme by import().
  const code = `import(${JSON.stringify(pathToFileURL(path.join(here, "..", "src", "files", "search.js")).href)}).then(m => { const t = Date.now(); const r = m.search([${JSON.stringify(base)}], "(a+)+$", { mode: "regex", deadlineMs: 300, includeIgnored: true }); console.log(JSON.stringify({ ms: Date.now() - t, timedOut: r.timedOut })); })`;
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", code], { encoding: "utf8", timeout: 20_000 });
  assert.equal(r.signal, null, "the search ran past the deadline and was killed");
  const out = JSON.parse(r.stdout);
  assert.equal(out.timedOut, true);
  assert.ok(out.ms < 5000, `${out.ms} ms`);
});

// ---------------------------------------------------------------- LOW

test("R21: two items whose names differ only by Unicode normalisation cannot land on one name", () => {
  const w = world();
  const nfc = "é.txt";
  const nfd = "é.txt";
  fs.writeFileSync(path.join(w.root, "src", nfc), "1");
  fs.writeFileSync(path.join(w.root, "src", "lib", nfd), "2");
  expectRefused(() => move(w.deps, [{ root: w.root, path: `src/${nfc}` }, { root: w.root, path: `src/lib/${nfd}` }], w.root, "dest"), "exists");
});

test("R22: a file named '..notes.txt' is searched (inside a repository, where git lists the files)", () => {
  const w = world();
  gitRepo(w.root);
  fs.writeFileSync(path.join(w.root, "..notes.txt"), "needle\n");
  assert.deepEqual(search([w.root], "needle").hits.map((h) => h.path), ["..notes.txt"]);
});

test("R23: invalid UTF-8 at the end of a whole file is binary, not text", () => {
  const w = world();
  fs.writeFileSync(path.join(w.root, "bad.bin"), Buffer.from([0x61, 0xff]));
  const r = read(w.root, "bad.bin");
  assert.equal(r.encoding, "base64");
  assert.equal(looksText(Buffer.from([0x61, 0xff])), false);
  assert.equal(looksText(Buffer.from("aü", "utf8").subarray(0, 2), true), true, "a cut character in a truncated read is fine");
});

test("snapshot helper sanity", () => {
  assert.deepEqual(snap(tmp("asw-empty-")), []);
  assert.ok(new Journal(tmp("asw-j-")));
});
