// File operations, undo and the journal (roadmap 2.1–2.3, R5–R7, AC3).
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";

import { EMPTY_FILE, treeHash } from "../src/files/hash.js";
import { Journal, KEEP_ENDED } from "../src/files/journal.js";
import { copyName, duplicate, Killed, move, moveWith, newFile, newFolder, type OpResult, type OpsDeps, recover, rename, trash, undo, writeFiles } from "../src/files/ops.js";
import { folderTrash, type Trash } from "../src/files/trash.js";
import { expectRefused, gitRepo, snap, world, type World } from "./files-helpers.js";

const read = (w: World, rel: string) => fs.readFileSync(path.join(w.root, rel), "utf8");

test("new file and folder, duplicate, rename, move, delete — each undoable", () => {
  const w = world();
  const before = snap(w.root);
  const steps: OpResult[] = [
    newFile(w.deps, w.root, "src/new.ts"),
    newFolder(w.deps, w.root, "src/pkg"),
    duplicate(w.deps, w.root, "src/lib"),
    rename(w.deps, w.root, "a.txt", "renamed.txt"),
    move(w.deps, [{ root: w.root, path: "src/b.ts" }, { root: w.root, path: "renamed.txt" }], w.root, "dest"),
    trash(w.deps, [{ root: w.root, path: "src/new.ts" }]),
  ];
  assert.deepEqual(steps[2].items[0], { root: w.root, path: "src/lib", to: "src/lib copy" });
  assert.equal(read(w, "src/lib copy/c.ts"), "export const c = 2;\n");
  assert.equal(read(w, "dest/b.ts"), "export const b = 1;\n");
  assert.equal(read(w, "dest/renamed.txt"), "alpha\n");
  assert.ok(!fs.existsSync(path.join(w.root, "src", "new.ts")));
  assert.deepEqual(fs.readdirSync(w.trashDir), ["new.ts"]);
  for (let i = steps.length - 1; i >= 0; i--) {
    const u = undo(w.deps);
    assert.equal(u.ok, true, JSON.stringify(u.conflicts));
    assert.equal(u.entry, steps[i].entry);
  }
  assert.deepEqual(snap(w.root), before);
  assert.deepEqual(fs.readdirSync(w.trashDir), []);
  expectRefused(() => undo(w.deps), "no-entry");
});

test("copyName: 'name copy.ext', then 'name copy 2.ext'", () => {
  const w = world();
  assert.equal(copyName(w.root, "a.txt"), "a copy.txt");
  fs.writeFileSync(path.join(w.root, "a copy.txt"), "");
  assert.equal(copyName(w.root, "a.txt"), "a copy 2.txt");
  assert.equal(copyName(w.root, ".hidden"), ".hidden copy");
});

test("R6: a case-only rename goes through a unique temporary name and leaves none behind", () => {
  const w = world();
  const r = rename(w.deps, w.root, "a.txt", "A.txt");
  assert.deepEqual(fs.readdirSync(w.root).sort(), ["A.txt", "dest", "src"]);
  assert.equal(read(w, "A.txt"), "alpha\n");
  undo(w.deps, r.entry);
  assert.deepEqual(fs.readdirSync(w.root).sort(), ["a.txt", "dest", "src"]);
});

test("R6: across volumes (simulated: no second volume on this machine) a move copies, verifies, then removes the source", () => {
  // The source tree reports another device than the destination; the code path is the one a real second volume takes.
  const w = world({ devOf: (p) => (p.includes(`${path.sep}src`) ? 2 : 1) });
  const r = move(w.deps, [{ root: w.root, path: "src/lib" }], w.root, "dest");
  assert.equal(r.items[0].crossVolume, true);
  const e = w.deps.journal.load(r.entry);
  assert.deepEqual(e.steps.map((s) => s.op), ["copy", "remove"]);
  assert.equal(read(w, "dest/lib/c.ts"), "export const c = 2;\n");
  assert.ok(!fs.existsSync(path.join(w.root, "src", "lib")));
  undo(w.deps);
  assert.equal(read(w, "src/lib/c.ts"), "export const c = 2;\n");
  assert.ok(!fs.existsSync(path.join(w.root, "dest", "lib")));
});

test("R6: a move into another root copies and verifies, and refuses to move a folder into itself", () => {
  const w = world();
  const other = path.join(w.base, "other");
  fs.mkdirSync(other);
  const r = move(w.deps, [{ root: w.root, path: "a.txt" }], other, "");
  assert.equal(r.items[0].crossVolume, true);
  assert.equal(fs.readFileSync(path.join(other, "a.txt"), "utf8"), "alpha\n");
  undo(w.deps);
  assert.equal(read(w, "a.txt"), "alpha\n");
  assert.deepEqual(fs.readdirSync(other), []);
  expectRefused(() => move(w.deps, [{ root: w.root, path: "src" }], w.root, "src/lib"), "bad-path");
});

test("R5: a running session in the checkout is named and the write refused unless --anyway", () => {
  const w = world({ writers: ["claude/work/abc"] });
  try {
    rename(w.deps, w.root, "a.txt", "b.txt");
    assert.fail("ran");
  } catch (e) {
    assert.equal((e as { code: string }).code, "busy");
    assert.deepEqual((e as { detail: { sessions: string[] } }).detail.sessions, ["claude/work/abc"]);
    assert.match((e as Error).message, /claude\/work\/abc is working in this checkout/);
  }
  assert.ok(fs.existsSync(path.join(w.root, "a.txt")));
  rename(w.deps, w.root, "a.txt", "b.txt", { anyway: true });
  expectRefused(() => undo(w.deps), "busy");
  assert.equal(undo(w.deps, undefined, { anyway: true }).ok, true);
});

test("delete never deletes permanently: no trash → refused, the file stays", () => {
  const w = world();
  w.deps.trash = folderTrash(w.trashDir, undefined, (p) => (p.startsWith(w.trashDir) ? 9 : 1));
  expectRefused(() => trash(w.deps, [{ root: w.root, path: "a.txt" }]), "trash-unavailable");
  assert.equal(read(w, "a.txt"), "alpha\n");
});

test("delete on a system that does not say where the trash put it (Windows, simulated): a pre-image restores it", () => {
  const w = world();
  const bin: string[] = [];
  const opaque: Trash = {
    opaque: true,
    unavailable: () => null,
    target: () => null,
    put: (abs) => {
      bin.push(abs);
      fs.rmSync(abs, { recursive: true });
    },
  };
  w.deps.trash = opaque;
  trash(w.deps, [{ root: w.root, path: "src/lib" }, { root: w.root, path: "a.txt" }]);
  assert.equal(bin.length, 2);
  assert.ok(!fs.existsSync(path.join(w.root, "src", "lib")));
  const u = undo(w.deps);
  assert.equal(u.ok, true);
  assert.equal(read(w, "src/lib/c.ts"), "export const c = 2;\n");
  assert.equal(read(w, "a.txt"), "alpha\n");
});

test("2.2: staged and unstaged splits and unrelated dirty files are byte-identical after move and undo; the index is never touched", () => {
  const w = world();
  const g = gitRepo(w.root);
  fs.writeFileSync(path.join(w.root, "src", "b.ts"), "l1\nl2\nl3\nl4\nl5\nl6\nl7\nl8\nl9\nl10\n");
  g("add", ".");
  g("commit", "-qm", "init");
  // A staged change at the top, an unstaged one at the bottom of the same file; an unrelated dirty file.
  fs.writeFileSync(path.join(w.root, "src", "b.ts"), "L1 staged\nl2\nl3\nl4\nl5\nl6\nl7\nl8\nl9\nl10\n");
  g("add", "src/b.ts");
  fs.writeFileSync(path.join(w.root, "src", "b.ts"), "L1 staged\nl2\nl3\nl4\nl5\nl6\nl7\nl8\nl9\nL10 unstaged\n");
  fs.writeFileSync(path.join(w.root, "a.txt"), "dirty\n");
  const index = () => fs.readFileSync(path.join(w.root, ".git", "index"));
  const state = () => ({ index: index(), cached: g("diff", "--cached"), work: g("diff"), files: snap(w.root).filter((l) => !l.startsWith(".git")) });
  const before = state();
  move(w.deps, [{ root: w.root, path: "src" }], w.root, "dest");
  assert.deepEqual(index(), before.index, "the move left the index alone");
  undo(w.deps);
  assert.deepEqual(state(), before);
});

test("AC3: undo after a later edit to one touched file restores the others and shows that file as a conflict; nothing is overwritten", () => {
  const w = world();
  const g = gitRepo(w.root);
  g("add", ".");
  g("commit", "-qm", "init");
  const index = fs.readFileSync(path.join(w.root, ".git", "index"));
  fs.writeFileSync(path.join(w.root, "z.txt"), "zed\n");
  const r = move(w.deps, ["a.txt", "src/b.ts", "z.txt"].map((p) => ({ root: w.root, path: p })), w.root, "dest");
  fs.writeFileSync(path.join(w.root, "dest", "b.ts"), "edited after the move\n");
  const u = undo(w.deps, r.entry);
  assert.equal(u.ok, false);
  assert.deepEqual(u.restored.map((x) => x.path), ["a.txt", "z.txt"]);
  assert.deepEqual(u.conflicts.map((c) => [c.path, c.reason]), [["dest/b.ts", "it changed since"]]);
  assert.equal(read(w, "a.txt"), "alpha\n");
  assert.equal(read(w, "z.txt"), "zed\n");
  assert.equal(read(w, "dest/b.ts"), "edited after the move\n", "the edit is kept, not overwritten");
  assert.ok(!fs.existsSync(path.join(w.root, "src", "b.ts")));
  assert.deepEqual(fs.readFileSync(path.join(w.root, ".git", "index")), index, "the index is untouched");
  assert.equal(w.deps.journal.load(r.entry).state, "conflict");
  // Once the person puts the file back the way it was, the same entry finishes.
  fs.writeFileSync(path.join(w.root, "dest", "b.ts"), "export const b = 1;\n");
  const again = undo(w.deps, r.entry);
  assert.equal(again.ok, true);
  assert.deepEqual(again.restored.map((x) => x.path), ["src/b.ts"]);
});

test("AC3 inside a folder: the conflict names the file that changed below the moved folder", () => {
  const w = world();
  const r = move(w.deps, [{ root: w.root, path: "src" }], w.root, "dest");
  fs.writeFileSync(path.join(w.root, "dest", "src", "lib", "c.ts"), "edited\n");
  const u = undo(w.deps, r.entry);
  assert.deepEqual(u.conflicts[0].changed, ["lib/c.ts"]);
  assert.equal(read(w, "dest/src/lib/c.ts"), "edited\n");
});

test("undo refuses to put something back over a new file at its old place", () => {
  const w = world();
  rename(w.deps, w.root, "a.txt", "b.txt");
  fs.writeFileSync(path.join(w.root, "a.txt"), "new one\n");
  const u = undo(w.deps);
  assert.equal(u.ok, false);
  assert.equal(u.conflicts[0].reason, "something is at its old place again");
  assert.equal(read(w, "a.txt"), "new one\n");
  assert.equal(read(w, "b.txt"), "alpha\n");
});

test("writeFiles: pre-images first, bound to the shown content (stale refused), undone by hash", () => {
  const w = world();
  const shown = treeHash(path.join(w.root, "a.txt"))!;
  const r = writeFiles(w.deps, [{ root: w.root, path: "a.txt", content: Buffer.from("beta\n"), expect: shown }]);
  assert.equal(read(w, "a.txt"), "beta\n");
  assert.equal(fs.readFileSync(w.deps.journal.preImagePath(r.entry, "write-0"), "utf8"), "alpha\n");
  expectRefused(() => writeFiles(w.deps, [{ root: w.root, path: "a.txt", content: Buffer.from("x"), expect: shown }]), "stale");
  undo(w.deps);
  assert.equal(read(w, "a.txt"), "alpha\n");
  assert.deepEqual(fs.readdirSync(w.root).sort(), ["a.txt", "dest", "src"], "no temp file stays");
});

test("journal: list, drop, clear, retention of ended entries; the lock refuses a second writer", () => {
  const w = world();
  const a = newFile(w.deps, w.root, "one.txt");
  newFile(w.deps, w.root, "two.txt");
  const j = w.deps.journal;
  assert.equal(j.list().length, 2);
  j.drop(a.entry);
  assert.equal(j.list().length, 1);
  assert.equal(j.clear(), 1);
  assert.equal(j.list().length, 0);
  for (let i = 0; i < KEEP_ENDED + 3; i++) newFile(w.deps, w.root, `f${i}.txt`);
  assert.equal(j.list().length, KEEP_ENDED + 1, "pruned to the newest on each new entry (plus the one just made)");
  const e = j.list()[0];
  e.createdAt = new Date(Date.now() - 40 * 86_400_000).toISOString();
  j.save(e);
  j.prune();
  assert.ok(!j.list().some((x) => x.id === e.id), "an ended entry older than 30 days goes");
  const unlock = j.lock();
  fs.writeFileSync(path.join(j.dir, ".lock", "pid"), String(process.ppid));
  expectRefused(() => j.lock(100), "busy");
  unlock();
  assert.equal(new Journal(path.join(w.base, "nojournal")).list().length, 0);
  assert.equal(EMPTY_FILE.startsWith("f:"), true);
});

const noChmod = process.platform === "win32" || process.getuid?.() === 0 ? "needs a folder the process may not write (POSIX, not root)" : false;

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

test("journal (5.5i): drop and clear of an entry whose folder stops part-way do not throw; the next begin finishes it", { skip: noChmod }, () => {
  const j = new Journal(path.join(world().base, "j"));
  const ended = () => {
    const e = j.begin("t", [], []);
    e.state = "applied";
    j.save(e);
    return e.id;
  };
  const a = ended();
  const b = ended();
  stuck(path.join(j.dir, a));
  stuck(path.join(j.dir, b));
  try {
    j.drop(a);
    assert.ok(!j.list().some((x) => x.id === a));
    assert.equal(j.clear(), 1);
    assert.deepEqual(j.list(), []);
    assert.equal(asides(j.dir).length, 2, fs.readdirSync(j.dir).join(", "));
    lift(j.dir);
    j.begin("t", [], []);
    assert.deepEqual(asides(j.dir), []);
  } finally {
    lift(j.dir);
  }
});

test("journal (5.5i): a torn entry that is removed only in part does not stop begin", { skip: noChmod }, () => {
  const j = new Journal(path.join(world().base, "j"));
  const torn = path.join(j.dir, `${Date.now() - 120_000}-0badf00d`);
  stuck(torn);
  try {
    const e = j.begin("t", [], []);
    assert.ok(j.list().some((x) => x.id === e.id));
    assert.equal(fs.existsSync(torn), false);
    assert.equal(asides(j.dir).length, 1, fs.readdirSync(j.dir).join(", "));
  } finally {
    lift(j.dir);
  }
});

// ---------------------------------------------------------------------------
// 2.1: a process killed at every write point leaves a known state or an explicit conflict.

type Op = { name: string; fresh?: (w: World) => void; run: (d: OpsDeps, w: World) => unknown; deps?: Parameters<typeof world>[0] };

const OPS: Op[] = [
  { name: "new-file", run: (d, w) => newFile(d, w.root, "src/n.ts") },
  { name: "new-folder", run: (d, w) => newFolder(d, w.root, "src/n") },
  { name: "duplicate a folder", run: (d, w) => duplicate(d, w.root, "src/lib") },
  { name: "rename a folder", run: (d, w) => rename(d, w.root, "src", "source") },
  { name: "case-only rename", run: (d, w) => rename(d, w.root, "a.txt", "A.txt") },
  { name: "move two items", run: (d, w) => move(d, [{ root: w.root, path: "a.txt" }, { root: w.root, path: "src/lib" }], w.root, "dest") },
  { name: "cross-volume move", deps: { devOf: (p) => (p.includes(`${path.sep}src`) ? 2 : 1) }, run: (d, w) => move(d, [{ root: w.root, path: "src/lib" }], w.root, "dest") },
  { name: "delete to a folder trash", run: (d, w) => trash(d, [{ root: w.root, path: "src" }, { root: w.root, path: "a.txt" }]) },
  { name: "write", run: (d, w) => writeFiles(d, [{ root: w.root, path: "a.txt", content: Buffer.from("beta\n"), expect: treeHash(path.join(w.root, "a.txt"))! }]) },
  { name: "move with edits (4.2)", run: (d, w) => moveWith(d, { fromRoot: w.root, from: "src/b.ts", toRoot: w.root, to: "dest/b.ts", writes: movedEdits(w) }) },
  { name: "cross-volume move with edits (4.2)", deps: { devOf: (p) => (p.includes(`${path.sep}src`) ? 2 : 1) }, run: (d, w) => moveWith(d, { fromRoot: w.root, from: "src/b.ts", toRoot: w.root, to: "dest/b.ts", writes: movedEdits(w) }) },
];

/** The moved file's own edit (written at its new place after the move) and one in another file. */
function movedEdits(w: World) {
  const at = (rel: string) => treeHash(path.join(w.root, ...rel.split("/")))!;
  return [
    { root: w.root, path: "src/b.ts", content: Buffer.from("export const b = 2;\n"), expect: at("src/b.ts") },
    { root: w.root, path: "a.txt", content: Buffer.from("beta\n"), expect: at("a.txt") },
  ];
}

/** The kill points one run of `op` passes, from a run that is not killed. */
function pointsOf(op: Op, alsoUndo: boolean): { apply: string[]; undo: string[] } {
  const w = world(op.deps);
  op.run(w.deps, w);
  const apply = [...w.points];
  w.points.length = 0;
  if (alsoUndo) undo(w.deps);
  return { apply, undo: [...w.points] };
}

const whole = (w: World) => ({ root: snap(w.root), trash: snap(w.trashDir) });

for (const op of OPS) {
  test(`2.1 kill points: ${op.name}`, () => {
    const { apply, undo: undoPoints } = pointsOf(op, true);
    assert.ok(apply.length >= 4, `points: ${apply.join(", ")}`);
    let after: ReturnType<typeof whole> | null = null;
    {
      const w = world(op.deps);
      op.run(w.deps, w);
      after = whole(w);
    }
    for (const p of apply) {
      const w = world({ ...op.deps, killAt: p });
      const before = whole(w);
      assert.throws(() => op.run(w.deps, w), /killed at/, p);
      w.deps.at = undefined;
      const rec = recover(w.deps);
      const now = whole(w);
      const entries = w.deps.journal.list();
      if (rec.length === 0) {
        // Killed before the entry existed, or after it was marked applied.
        const st = entries[0]?.state;
        assert.ok(st === undefined || st === "applied", `${p}: ${st}`);
        assert.deepEqual(now, st === "applied" ? after : before, p);
      } else {
        assert.equal(rec.length, 1);
        assert.deepEqual(rec[0].conflicts, [], `${p}: ${JSON.stringify(rec[0].conflicts)}`);
        assert.equal(rec[0].state, "rolled-back", p);
        assert.deepEqual(now, before, `${p} left the files as they were`);
      }
    }
    for (const p of undoPoints) {
      const w = world({ ...op.deps });
      const before = whole(w);
      op.run(w.deps, w);
      w.deps.at = (q) => {
        if (q === p) throw new Killed(q);
      };
      assert.throws(() => undo(w.deps), /killed at/, p);
      w.deps.at = undefined;
      recover(w.deps);
      const st = w.deps.journal.list()[0].state;
      if (st === "applied") assert.deepEqual(whole(w), after, p);
      else {
        assert.equal(st, "undone", p);
        assert.deepEqual(whole(w), before, `${p}: undo finished on recovery`);
      }
    }
  });
}

// ---- review findings (codex-review-1, 2026-12-11) ----

test("review 4: an item undo found changed stays blocked after a kill mid-undo; recovery never moves the edited file back", () => {
  const w = world();
  const at = (rel: string) => treeHash(path.join(w.root, ...rel.split("/")))!;
  moveWith(w.deps, { fromRoot: w.root, from: "src/b.ts", toRoot: w.root, to: "dest/b.ts", writes: [{ root: w.root, path: "a.txt", content: Buffer.from("beta\n"), expect: at("a.txt") }] });
  // Edited in place: the same inode, other content. Undo's item check blocks item 0 (the move).
  fs.appendFileSync(path.join(w.root, "dest", "b.ts"), "// edited\n");
  w.deps.at = (q) => {
    if (q === "step1:undo:done") throw new Killed(q);
  };
  assert.throws(() => undo(w.deps), /killed at/);
  w.deps.at = undefined;
  const rec = recover(w.deps);
  assert.equal(rec.length, 1);
  assert.deepEqual(rec[0].conflicts.map((c) => [c.item, c.path]), [[0, "dest/b.ts"]], JSON.stringify(rec[0].conflicts));
  assert.equal(read(w, "dest/b.ts"), "export const b = 1;\n// edited\n", "the edited file stays where it was left");
  assert.ok(!fs.existsSync(path.join(w.root, "src", "b.ts")));
  assert.equal(read(w, "a.txt"), "alpha\n", "the other item was restored");
  assert.equal(w.deps.journal.list()[0].state, "conflict");
});

test("review 6: a failed undo of the move puts the moved file's own write forward again; a retry restores everything", () => {
  const w = world();
  const at = (rel: string) => treeHash(path.join(w.root, ...rel.split("/")))!;
  const before = snap(w.root);
  const applied = moveWith(w.deps, {
    fromRoot: w.root,
    from: "src/b.ts",
    toRoot: w.root,
    to: "dest/b.ts",
    writes: [
      { root: w.root, path: "src/b.ts", content: Buffer.from("export const b = 2;\n"), expect: at("src/b.ts") },
      { root: w.root, path: "a.txt", content: Buffer.from("beta\n"), expect: at("a.txt") },
    ],
  });
  // An ordinary error (not a kill) when the move itself is reversed.
  w.deps.at = (q) => {
    if (q === "step0:undo:saved") throw new Error("disk said no");
  };
  const u = undo(w.deps);
  w.deps.at = undefined;
  assert.equal(u.ok, false);
  assert.deepEqual(u.conflicts.map((c) => c.item), [0]);
  assert.equal(read(w, "dest/b.ts"), "export const b = 2;\n", "the moved file keeps its new content where it was left");
  assert.ok(!fs.existsSync(path.join(w.root, "src", "b.ts")));
  const again = undo(w.deps, applied.entry);
  assert.equal(again.ok, true, JSON.stringify(again.conflicts));
  assert.deepEqual(snap(w.root), before);
});
