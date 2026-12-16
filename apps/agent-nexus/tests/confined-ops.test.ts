// The rest of the confined-store helper (src/plain-dir.ts): exclusive create,
// a copied file, a confined append, rename and remove inside one checked
// folder, sub-folders below it and a copied tree. Each one is asked to leave
// the root while a folder is swapped for a link (a junction on Windows) and
// must leave nothing behind it.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawnSync } from "node:child_process";
import { createRequire, syncBuiltinESMExports } from "node:module";

import {
  appendConfined,
  confineBelow,
  confineDir,
  copyTreeConfined,
  recoverAsides,
  removeConfined,
  renameConfined,
  stillConfined,
  writeConfined,
} from "../src/plain-dir.js";
import { removeConfined as removeRead } from "../src/plain-read.js";

const nodeFs = createRequire(import.meta.url)("node:fs") as typeof fs;
const realTmp = (prefix: string) => fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
const msg = (d: string) => `${d} is a symlink`;

function filesBelow(dir: string): string[] {
  const out: string[] = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...filesBelow(p));
    else out.push(p);
  }
  return out;
}

function swapForLink(folder: string, elsewhere: string): void {
  nodeFs.renameSync(folder, `${folder}.moved`);
  nodeFs.symlinkSync(elsewhere, folder, "junction");
}

/** Runs `fn` with `swap()` done right before the first `fs.<name>` call that `when` accepts. */
function swappedAt<K extends "fstatSync" | "writeSync" | "renameSync" | "rmSync">(name: K, when: (args: unknown[]) => boolean, swap: () => void, fn: () => void): boolean {
  const real = nodeFs[name] as (...a: unknown[]) => unknown;
  let done = false;
  (nodeFs as unknown as Record<string, unknown>)[name] = function (this: unknown, ...a: unknown[]) {
    if (!done && when(a)) {
      done = true;
      swap();
    }
    return real.apply(this, a);
  };
  syncBuiltinESMExports();
  try {
    fn();
  } finally {
    (nodeFs as unknown as Record<string, unknown>)[name] = real;
    syncBuiltinESMExports();
  }
  return done;
}

const openHandleSkip = { skip: process.platform === "win32" ? "Windows refuses to rename a folder while a file in it is open, so this swap cannot happen there" : false };

// ---- exclusive create ----

test("exclusive: writes a new 0600 file in place, no temp name", () => {
  const c = confineDir(realTmp("asw-ops-root-"), ["s"], msg);
  const out = writeConfined(c, "a.bin", "bytes", { exclusive: true });
  assert.equal(out, path.join(c.dir, "a.bin"));
  assert.equal(fs.readFileSync(out, "utf8"), "bytes");
  assert.deepEqual(fs.readdirSync(c.dir), ["a.bin"]);
  if (process.platform !== "win32") assert.equal(fs.statSync(out).mode & 0o777, 0o600);
});

test("exclusive: an existing file or a planted link at the name fails with EEXIST and is left alone", () => {
  const c = confineDir(realTmp("asw-ops-root-"), ["s"], msg);
  fs.writeFileSync(path.join(c.dir, "taken"), "theirs");
  assert.throws(() => writeConfined(c, "taken", "mine", { exclusive: true }), (e: NodeJS.ErrnoException) => e.code === "EEXIST");
  assert.equal(fs.readFileSync(path.join(c.dir, "taken"), "utf8"), "theirs");
  const victim = path.join(realTmp("asw-ops-victim-"), "victim");
  fs.writeFileSync(victim, "untouched");
  fs.symlinkSync(victim, path.join(c.dir, "linked"));
  assert.throws(() => writeConfined(c, "linked", "mine", { exclusive: true }), (e: NodeJS.ErrnoException) => e.code === "EEXIST");
  assert.equal(fs.readFileSync(victim, "utf8"), "untouched");
});

test("exclusive: a swap between the open and the write leaves no bytes behind the link", openHandleSkip, () => {
  const root = realTmp("asw-ops-root-");
  const elsewhere = realTmp("asw-ops-elsewhere-");
  fs.mkdirSync(path.join(elsewhere, "b"));
  const c = confineDir(root, ["a", "b"], msg);
  const swapped = swappedAt("fstatSync", () => true, () => swapForLink(path.join(root, "a"), elsewhere), () =>
    assert.throws(() => writeConfined(c, "out.bin", "private", { exclusive: true }), /changed/),
  );
  assert.ok(swapped);
  assert.deepEqual(filesBelow(elsewhere), []);
  for (const f of filesBelow(path.join(root, "a.moved"))) assert.equal(fs.readFileSync(f, "utf8"), "", `no bytes in ${f}`);
});

// ---- copied file ----

test("copyOf: copies a regular file's bytes; a link at the source is refused", () => {
  const base = realTmp("asw-ops-src-");
  const src = path.join(base, "src.jsonl");
  fs.writeFileSync(src, "line\n".repeat(300_000));
  const c = confineDir(realTmp("asw-ops-root-"), ["t"], msg);
  const out = writeConfined(c, "copy.jsonl", { copyOf: src });
  assert.ok(fs.readFileSync(out).equals(fs.readFileSync(src)));
  const link = path.join(base, "link.jsonl");
  fs.symlinkSync(src, link);
  assert.throws(() => writeConfined(c, "via-link.jsonl", { copyOf: link }), /is a link/);
  assert.equal(fs.existsSync(path.join(c.dir, "via-link.jsonl")), false);
  assert.deepEqual(fs.readdirSync(c.dir), ["copy.jsonl"], "no temp file left");
});

test("copyOf: a swap during the copy leaves no bytes behind the link", openHandleSkip, () => {
  const src = path.join(realTmp("asw-ops-src-"), "src");
  fs.writeFileSync(src, "secret");
  const root = realTmp("asw-ops-root-");
  const elsewhere = realTmp("asw-ops-elsewhere-");
  const c = confineDir(root, ["a"], msg);
  // The first write into the new file: the folder moves while the copy runs.
  const swapped = swappedAt("writeSync", () => true, () => swapForLink(path.join(root, "a"), elsewhere), () =>
    assert.throws(() => writeConfined(c, "copy", { copyOf: src }, { exclusive: true }), /changed/),
  );
  assert.ok(swapped);
  assert.deepEqual(filesBelow(elsewhere), []);
  for (const f of filesBelow(path.join(root, "a.moved"))) assert.equal(fs.readFileSync(f, "utf8"), "", `no bytes in ${f}`);
});

// ---- append ----

test("append: creates 0600, then appends", () => {
  const c = confineDir(realTmp("asw-ops-root-"), ["q"], msg);
  appendConfined(c, "log.jsonl", "a\n");
  appendConfined(c, "log.jsonl", "b\n");
  assert.equal(fs.readFileSync(path.join(c.dir, "log.jsonl"), "utf8"), "a\nb\n");
  if (process.platform !== "win32") assert.equal(fs.statSync(path.join(c.dir, "log.jsonl")).mode & 0o777, 0o600);
});

test("append: a symlink or a second hard link at the name is refused and its target untouched", () => {
  const c = confineDir(realTmp("asw-ops-root-"), ["q"], msg);
  const victim = path.join(realTmp("asw-ops-victim-"), "victim");
  fs.writeFileSync(victim, "untouched");
  fs.symlinkSync(victim, path.join(c.dir, "sym.jsonl"));
  assert.throws(() => appendConfined(c, "sym.jsonl", "x"), /link/);
  try {
    fs.linkSync(victim, path.join(c.dir, "hard.jsonl"));
  } catch {
    return; // A temp folder on another volume than the victim's: no hard link to test.
  }
  assert.throws(() => appendConfined(c, "hard.jsonl", "x"), /link/);
  assert.equal(fs.readFileSync(victim, "utf8"), "untouched");
});

test("append: a folder swapped for a link before the append writes nothing there", () => {
  const root = realTmp("asw-ops-root-");
  const elsewhere = realTmp("asw-ops-elsewhere-");
  const c = confineDir(root, ["a"], msg);
  swapForLink(path.join(root, "a"), elsewhere);
  assert.throws(() => appendConfined(c, "log.jsonl", "x"), /changed/);
  assert.deepEqual(filesBelow(elsewhere), []);
});

test("append: a swap between the open and the write takes the appended bytes back out", openHandleSkip, () => {
  const root = realTmp("asw-ops-root-");
  const elsewhere = realTmp("asw-ops-elsewhere-");
  const c = confineDir(root, ["a"], msg);
  appendConfined(c, "log.jsonl", "kept\n");
  const swapped = swappedAt("writeSync", () => true, () => swapForLink(path.join(root, "a"), elsewhere), () =>
    assert.throws(() => appendConfined(c, "log.jsonl", "secret\n"), /changed/),
  );
  assert.ok(swapped);
  assert.deepEqual(filesBelow(elsewhere), []);
  assert.equal(fs.readFileSync(path.join(root, "a.moved", "log.jsonl"), "utf8"), "kept\n", "only the bytes of this call were taken back");
});

/** Runs `fn` with `move()` done right after the first `fs.writeSync` returns: between an append's write and its check. */
function movedAfterWrite(move: () => void, fn: () => void): boolean {
  const real = nodeFs.writeSync;
  let done = false;
  (nodeFs as { writeSync: unknown }).writeSync = function (this: unknown, ...a: unknown[]) {
    const r = (real as (...x: unknown[]) => number).apply(this, a);
    if (!done) {
      done = true;
      move();
    }
    return r;
  };
  syncBuiltinESMExports();
  try {
    fn();
  } finally {
    nodeFs.writeSync = real;
    syncBuiltinESMExports();
  }
  return done;
}

test("append: the name renamed inside the checked folder after the write keeps the bytes and counts as stored", () => {
  const c = confineDir(realTmp("asw-ops-root-"), ["a"], msg);
  appendConfined(c, "log.jsonl", "one\n");
  const claimed = path.join(c.dir, "log.jsonl.draining-1");
  assert.ok(movedAfterWrite(() => nodeFs.renameSync(path.join(c.dir, "log.jsonl"), claimed), () => appendConfined(c, "log.jsonl", "two\n")));
  assert.equal(fs.readFileSync(claimed, "utf8"), "one\ntwo\n");
  assert.deepEqual(fs.readdirSync(c.dir), ["log.jsonl.draining-1"]);
});

test("append: the name renamed out of the checked folder, or a second name made for it, takes this call's bytes back", () => {
  const root = realTmp("asw-ops-root-");
  const c = confineDir(root, ["a"], msg);
  appendConfined(c, "log.jsonl", "one\n");
  const out = path.join(root, "elsewhere.jsonl");
  assert.ok(movedAfterWrite(() => nodeFs.renameSync(path.join(c.dir, "log.jsonl"), out), () => assert.throws(() => appendConfined(c, "log.jsonl", "two\n"), /changed/)));
  assert.equal(fs.readFileSync(out, "utf8"), "one\n");
  const c2 = confineDir(root, ["b"], msg);
  appendConfined(c2, "log.jsonl", "one\n");
  const second = path.join(root, "second-name");
  assert.ok(
    movedAfterWrite(() => {
      nodeFs.linkSync(path.join(c2.dir, "log.jsonl"), second);
      nodeFs.renameSync(path.join(c2.dir, "log.jsonl"), path.join(c2.dir, "log.jsonl.draining-1"));
    }, () => assert.throws(() => appendConfined(c2, "log.jsonl", "two\n"), /changed/)),
  );
  assert.equal(fs.readFileSync(second, "utf8"), "one\n");
});

// ---- rename and remove ----

test("rename: renames inside the folder; refuses plain-name escapes; a swapped folder renames nothing", () => {
  const root = realTmp("asw-ops-root-");
  const c = confineDir(root, ["r"], msg);
  fs.writeFileSync(path.join(c.dir, "from"), "x");
  renameConfined(c, "from", "to");
  assert.deepEqual(fs.readdirSync(c.dir), ["to"]);
  assert.throws(() => renameConfined(c, "to", "../out"), /plain name/);
  const elsewhere = realTmp("asw-ops-elsewhere-");
  fs.writeFileSync(path.join(elsewhere, "to"), "theirs");
  swapForLink(path.join(root, "r"), elsewhere);
  assert.throws(() => renameConfined(c, "to", "gone"), /changed/);
  assert.deepEqual(fs.readdirSync(elsewhere), ["to"]);
});

test("remove: removes inside the folder; a swapped folder removes nothing", () => {
  const root = realTmp("asw-ops-root-");
  const c = confineDir(root, ["r"], msg);
  fs.mkdirSync(path.join(c.dir, "tree", "deep"), { recursive: true });
  fs.writeFileSync(path.join(c.dir, "tree", "deep", "f"), "x");
  assert.equal(removeConfined(c, "tree", { recursive: true }), true);
  assert.deepEqual(fs.readdirSync(c.dir), []);
  const elsewhere = realTmp("asw-ops-elsewhere-");
  fs.writeFileSync(path.join(elsewhere, "keep"), "theirs");
  swapForLink(path.join(root, "r"), elsewhere);
  assert.equal(removeConfined(c, "keep"), false);
  assert.deepEqual(fs.readdirSync(elsewhere), ["keep"]);
});

// ---- a swap after each step of a rename or remove (road-to-a-confined-store-that-loses-no-line 2.1) ----

const WATCHED = ["lstatSync", "renameSync", "rmSync", "readdirSync", "openSync", "fstatSync", "closeSync"] as const;

/**
 * Runs `fn`, calling `after(i)` right after the i-th call (from 1) to one of the watched fs functions or
 * `realpathSync.native` returns. Returns how many such calls `fn` made.
 */
function stepped(after: (i: number) => void, fn: () => void): number {
  const saved = new Map<string, unknown>(WATCHED.map((k) => [k, nodeFs[k]]));
  const savedNative = nodeFs.realpathSync.native;
  let i = 0;
  let inside = false;
  const wrap = <F extends (...a: never[]) => unknown>(real: F): F =>
    function (this: unknown, ...a: Parameters<F>) {
      try {
        return real.apply(this, a);
      } finally {
        // The swap itself goes through the same functions and is not a step of `fn`.
        if (!inside) {
          inside = true;
          try {
            after(++i);
          } finally {
            inside = false;
          }
        }
      }
    } as F;
  for (const k of WATCHED) (nodeFs as unknown as Record<string, unknown>)[k] = wrap(saved.get(k) as (...a: never[]) => unknown);
  nodeFs.realpathSync.native = wrap(savedNative);
  syncBuiltinESMExports();
  try {
    fn();
  } finally {
    for (const k of WATCHED) (nodeFs as unknown as Record<string, unknown>)[k] = saved.get(k);
    nodeFs.realpathSync.native = savedNative;
    syncBuiltinESMExports();
  }
  return i;
}

/** The names and bytes of every file below `dir`, to compare a victim folder before and after. */
function snapshot(dir: string): string {
  return filesBelow(dir)
    .map((f) => `${path.relative(dir, f)}=${fs.readFileSync(f, "utf8")}`)
    .sort()
    .join("|");
}

/**
 * Swaps the checked folder for a link to a victim folder after each step of `op` in turn, and returns the steps
 * after which the victim folder was left changed. A victim the call touched and put back counts as unchanged.
 */
function sweep(op: (c: ReturnType<typeof confineDir>) => void): { steps: number; acted: number[] } {
  const ours = (root: string) => {
    const c = confineDir(root, ["s"], msg);
    fs.writeFileSync(path.join(c.dir, "from"), "ours");
    fs.mkdirSync(path.join(c.dir, "dir"));
    fs.writeFileSync(path.join(c.dir, "dir", "f"), "ours deep");
    return c;
  };
  const plain = ours(realTmp("asw-sweep-root-"));
  const steps = stepped(() => {}, () => op(plain));
  const acted: number[] = [];
  for (let k = 1; k <= steps; k++) {
    const root = realTmp("asw-sweep-root-");
    const victim = realTmp("asw-sweep-victim-");
    const c = ours(root);
    fs.writeFileSync(path.join(victim, "from"), "theirs");
    fs.writeFileSync(path.join(victim, "to"), "theirs too");
    fs.mkdirSync(path.join(victim, "dir"));
    fs.writeFileSync(path.join(victim, "dir", "f"), "deep");
    const before = snapshot(victim);
    stepped((i) => {
      if (i === k) swapForLink(path.join(root, "s"), victim);
    }, () => {
      try {
        op(c);
      } catch {
        /* a refusal is a fine outcome; the victim folder decides */
      }
    });
    if (snapshot(victim) !== before) acted.push(k);
  }
  return { steps, acted };
}

test("rename: a folder swapped for a link after any step of the call leaves the link's target as it was", () => {
  const r = sweep((c) => renameConfined(c, "from", "to"));
  assert.ok(r.steps >= 4, `${r.steps} steps`);
  assert.deepEqual(r.acted, [], `steps that changed the victim folder: ${r.acted.join(", ")} of ${r.steps}`);
});

test("remove (plain-dir): a folder swapped for a link after any step of the call leaves the link's target as it was", () => {
  const r = sweep((c) => removeConfined(c, "from"));
  assert.deepEqual(r.acted, [], `steps that changed the victim folder: ${r.acted.join(", ")} of ${r.steps}`);
  const d = sweep((c) => removeConfined(c, "dir", { recursive: true }));
  assert.deepEqual(d.acted, [], `recursive: steps that changed the victim folder: ${d.acted.join(", ")} of ${d.steps}`);
});

test("remove (plain-read): a folder swapped for a link after any step of the call leaves the link's target as it was", () => {
  const r = sweep((c) => removeRead(c, "from"));
  assert.deepEqual(r.acted, [], `steps that changed the victim folder: ${r.acted.join(", ")} of ${r.steps}`);
});

test("rename and remove still do their work in a plain folder, and leave no name of their own behind", () => {
  const c = confineDir(realTmp("asw-ops-root-"), ["p"], msg);
  fs.writeFileSync(path.join(c.dir, "from"), "x");
  fs.writeFileSync(path.join(c.dir, "to"), "replaced");
  assert.equal(renameConfined(c, "from", "to"), path.join(c.dir, "to"));
  assert.deepEqual(fs.readdirSync(c.dir), ["to"]);
  assert.equal(fs.readFileSync(path.join(c.dir, "to"), "utf8"), "x");
  assert.equal(removeRead(c, "to"), true);
  assert.deepEqual(fs.readdirSync(c.dir), []);
  assert.throws(() => renameConfined(c, "missing", "to"), (e: NodeJS.ErrnoException) => e.code === "ENOENT");
  assert.deepEqual(fs.readdirSync(c.dir), []);
  assert.equal(removeConfined(c, "missing"), true, "force: a missing name is not an error, as before");
  fs.mkdirSync(path.join(c.dir, "d"));
  assert.equal(removeRead(c, "d"), false, "plain-read leaves a folder alone");
  assert.deepEqual(fs.readdirSync(c.dir), ["d"]);
});

test("rename: a last rename that fails (a folder with content at the new name) puts the entry back under its old name", () => {
  const c = confineDir(realTmp("asw-ops-root-"), ["f"], msg);
  fs.writeFileSync(path.join(c.dir, "from"), "x");
  fs.mkdirSync(path.join(c.dir, "to"));
  fs.writeFileSync(path.join(c.dir, "to", "inside"), "y");
  assert.throws(() => renameConfined(c, "from", "to"));
  assert.deepEqual(fs.readdirSync(c.dir).sort(), ["from", "to"]);
  assert.equal(fs.readFileSync(path.join(c.dir, "from"), "utf8"), "x");
  assert.deepEqual(fs.readdirSync(path.join(c.dir, "to")), ["inside"]);
});

test("rename with expect (5.5r): only the entry checked is moved; another put at the name since stays, and nothing moves", () => {
  const c = confineDir(realTmp("asw-ops-root-"), ["e"], msg);
  fs.mkdirSync(path.join(c.dir, "from"));
  const checked = fs.lstatSync(path.join(c.dir, "from"), { bigint: true });
  // Another folder put at the name after it was checked.
  fs.renameSync(path.join(c.dir, "from"), path.join(c.dir, "gone"));
  fs.mkdirSync(path.join(c.dir, "from"));
  fs.writeFileSync(path.join(c.dir, "from", "mine"), "other");
  assert.throws(() => renameConfined(c, "from", "to", { expect: { dev: checked.dev, ino: checked.ino } }), /not the entry that was checked; nothing was renamed/);
  assert.deepEqual(fs.readdirSync(c.dir).sort(), ["from", "gone"]);
  assert.equal(fs.readFileSync(path.join(c.dir, "from", "mine"), "utf8"), "other");
  // The entry checked is moved.
  const now = fs.lstatSync(path.join(c.dir, "gone"), { bigint: true });
  assert.equal(renameConfined(c, "gone", "to", { expect: { dev: now.dev, ino: now.ino } }), path.join(c.dir, "to"));
  assert.equal(fs.lstatSync(path.join(c.dir, "to"), { bigint: true }).ino, checked.ino);
});

test("rename (5.5r review): a refused last rename never puts the entry back over one that arrived at the old name", () => {
  const c = confineDir(realTmp("asw-ops-root-"), ["r"], msg);
  fs.writeFileSync(path.join(c.dir, "from"), "x");
  fs.mkdirSync(path.join(c.dir, "to"));
  fs.writeFileSync(path.join(c.dir, "to", "inside"), "y");
  const real = nodeFs.renameSync;
  let calls = 0;
  nodeFs.renameSync = function (a: fs.PathLike, b: fs.PathLike) {
    // Right before the last rename, another process makes a file at the old name.
    if (++calls === 2) {
      fs.writeFileSync(path.join(c.dir, "new"), "new");
      real(path.join(c.dir, "new"), path.join(c.dir, "from"));
    }
    return real(a, b);
  } as typeof fs.renameSync;
  syncBuiltinESMExports();
  try {
    assert.throws(() => renameConfined(c, "from", "to"));
  } finally {
    nodeFs.renameSync = real;
    syncBuiltinESMExports();
  }
  assert.equal(fs.readFileSync(path.join(c.dir, "from"), "utf8"), "new", "the file that arrived at the old name stays");
  const asides = fs.readdirSync(c.dir).filter((n) => n.startsWith(".from."));
  assert.equal(asides.length, 1, "the moved entry stays under its aside name, for recoverAsides");
  assert.equal(fs.readFileSync(path.join(c.dir, asides[0]!), "utf8"), "x");
});

/** Runs `fn` with every `fs.renameSync` after the first one failing, as a process stopped right after its first rename. */
function stoppedAfterFirstRename(fn: () => void): void {
  const real = nodeFs.renameSync;
  let calls = 0;
  (nodeFs as { renameSync: unknown }).renameSync = function (this: unknown, ...a: unknown[]) {
    if (++calls > 1) throw Object.assign(new Error("stopped"), { code: "ESTOPPED" });
    return (real as (...x: unknown[]) => void).apply(this, a);
  };
  syncBuiltinESMExports();
  try {
    fn();
  } catch {
    /* the stop */
  } finally {
    nodeFs.renameSync = real;
    syncBuiltinESMExports();
  }
}

test("recoverAsides: a rename stopped between its two steps is put back under its name", () => {
  const c = confineDir(realTmp("asw-ops-root-"), ["r"], msg);
  fs.writeFileSync(path.join(c.dir, "from"), "x");
  fs.mkdirSync(path.join(c.dir, "tree"));
  fs.writeFileSync(path.join(c.dir, "tree", "inside"), "y");
  stoppedAfterFirstRename(() => renameConfined(c, "from", "to"));
  stoppedAfterFirstRename(() => renameConfined(c, "tree", "moved"));
  assert.deepEqual(fs.readdirSync(c.dir).filter((n) => !n.endsWith(".aside")), [], "both entries were left under an aside name");
  const r = recoverAsides(c);
  assert.deepEqual({ ...r, restored: r.restored.sort() }, { restored: ["from", "tree"], kept: [], removed: [], failed: [] });
  assert.deepEqual(fs.readdirSync(c.dir).sort(), ["from", "tree"]);
  assert.equal(fs.readFileSync(path.join(c.dir, "from"), "utf8"), "x");
  assert.equal(fs.readFileSync(path.join(c.dir, "tree", "inside"), "utf8"), "y");
  assert.deepEqual(recoverAsides(c), { restored: [], kept: [], removed: [], failed: [] }, "nothing left to do");
});

test("recoverAsides: when the name was taken meanwhile both stay, nothing is overwritten, and the aside is reported", () => {
  const c = confineDir(realTmp("asw-ops-root-"), ["k"], msg);
  fs.writeFileSync(path.join(c.dir, "held"), "old line\n");
  stoppedAfterFirstRename(() => renameConfined(c, "held", "claimed"));
  fs.writeFileSync(path.join(c.dir, "held"), "new line\n");
  const aside = fs.readdirSync(c.dir).find((n) => n.endsWith(".aside"))!;
  assert.ok(aside, "left aside");
  assert.deepEqual(recoverAsides(c), { restored: [], kept: [aside], removed: [], failed: [] });
  assert.deepEqual(fs.readdirSync(c.dir).sort(), [aside, "held"].sort());
  assert.equal(fs.readFileSync(path.join(c.dir, "held"), "utf8"), "new line\n");
  assert.equal(fs.readFileSync(path.join(c.dir, aside), "utf8"), "old line\n");
});

test("recoverAsides: a put-back stopped halfway (both names one file) is finished; another live process's aside is left to it", () => {
  const c = confineDir(realTmp("asw-ops-root-"), ["h"], msg);
  fs.writeFileSync(path.join(c.dir, "f"), "x");
  stoppedAfterFirstRename(() => renameConfined(c, "f", "g"));
  const aside = fs.readdirSync(c.dir).find((n) => n.endsWith(".aside"))!;
  fs.linkSync(path.join(c.dir, aside), path.join(c.dir, "f"));
  const theirs = aside.replace(`.${process.pid}-`, `.${process.ppid}-`);
  fs.writeFileSync(path.join(c.dir, theirs), "in flight");
  assert.deepEqual(recoverAsides(c), { restored: ["f"], kept: [], removed: [], failed: [] });
  assert.deepEqual(fs.readdirSync(c.dir).sort(), ["f", theirs].sort());
  assert.equal(fs.statSync(path.join(c.dir, "f")).nlink, 1);
});

test("recoverAsides: a remove stopped between its two steps is finished, never put back", () => {
  const c = confineDir(realTmp("asw-ops-root-"), ["rm"], msg);
  fs.writeFileSync(path.join(c.dir, "f"), "x");
  fs.mkdirSync(path.join(c.dir, "d"));
  fs.writeFileSync(path.join(c.dir, "d", "inside"), "y");
  fs.writeFileSync(path.join(c.dir, "g"), "z");
  // The process stops right after the first rename: neither the remove nor any rename after it happens. A file's
  // remove is one rmSync; a folder's is a held walk (5.5d), stopped at its first listing.
  const stopRm = (fn: () => void) => {
    const real = nodeFs.rmSync;
    const realList = nodeFs.readdirSync;
    let stops = 0;
    const stop = () => {
      stops++;
      throw Object.assign(new Error("stopped"), { code: "ESTOPPED" });
    };
    (nodeFs as { rmSync: unknown }).rmSync = stop;
    (nodeFs as { readdirSync: unknown }).readdirSync = stop;
    try {
      stoppedAfterFirstRename(fn);
    } finally {
      nodeFs.rmSync = real;
      nodeFs.readdirSync = realList;
      syncBuiltinESMExports();
    }
    assert.ok(stops > 0, "the remove was never reached");
  };
  stopRm(() => removeConfined(c, "f"));
  stopRm(() => removeConfined(c, "d", { recursive: true }));
  stopRm(() => removeRead(c, "g"));
  assert.equal(fs.readdirSync(c.dir).length, 3, "three entries left aside");
  const r = recoverAsides(c);
  assert.deepEqual({ ...r, removed: r.removed.sort() }, { restored: [], kept: [], removed: ["d", "f", "g"], failed: [] });
  assert.deepEqual(fs.readdirSync(c.dir), []);
});

test("recoverAsides: a gone process's aside goes back, an aside of an aside unwinds, a put-back racing another sweep is finished", () => {
  const c = confineDir(realTmp("asw-ops-root-"), ["g"], msg);
  const gone = spawnSync(process.execPath, ["-e", ""]).pid!;
  fs.writeFileSync(path.join(c.dir, `.held.${gone}-0123456789abcdef.aside`), "theirs");
  const inner = `.nested.${gone}-0123456789abcdef.aside`;
  fs.writeFileSync(path.join(c.dir, `.${inner}.${gone}-fedcba9876543210.aside`), "twice");
  fs.writeFileSync(path.join(c.dir, `.raced.${gone}-0123456789abcdef.aside`), "raced");
  // Another sweep links `raced` back right before this one does: this link fails with EEXIST on the same file.
  const real = nodeFs.linkSync;
  (nodeFs as { linkSync: unknown }).linkSync = function (this: unknown, from: string, to: string) {
    if (path.basename(to) === "raced") real(from, to);
    return real(from, to);
  };
  syncBuiltinESMExports();
  let r;
  try {
    r = recoverAsides(c);
  } finally {
    nodeFs.linkSync = real;
    syncBuiltinESMExports();
  }
  assert.deepEqual({ ...r, restored: r.restored.sort() }, { restored: [inner, "held", "nested", "raced"].sort(), kept: [], removed: [], failed: [] });
  assert.deepEqual(fs.readdirSync(c.dir).sort(), ["held", "nested", "raced"]);
  assert.equal(fs.readFileSync(path.join(c.dir, "nested"), "utf8"), "twice");
  assert.equal(fs.statSync(path.join(c.dir, "raced")).nlink, 1);
});

test("recoverAsides: an outer aside kept in one pass goes back once a later pass frees its name", () => {
  const c = confineDir(realTmp("asw-ops-root-"), ["n"], msg);
  const inner = `.x.${process.pid}-0123456789abcdef.aside`;
  fs.writeFileSync(path.join(c.dir, inner), "inner");
  fs.writeFileSync(path.join(c.dir, `.${inner}.${process.pid}-fedcba9876543210.aside`), "outer");
  const r = recoverAsides(c);
  // `x` takes the inner one; the outer one reaches the inner one's name and then meets `x` taken: one stays, reported.
  assert.ok(r.restored.includes("x") && r.restored.includes(inner), JSON.stringify(r));
  assert.deepEqual(r.kept, [inner]);
  assert.deepEqual(fs.readdirSync(c.dir).sort(), [inner, "x"].sort());
  assert.equal(fs.readFileSync(path.join(c.dir, "x"), "utf8"), "inner");
  assert.equal(fs.readFileSync(path.join(c.dir, inner), "utf8"), "outer");
});

test("remove (plain-dir): a folder removed without recursive is refused and stays under its name", () => {
  const c = confineDir(realTmp("asw-ops-root-"), ["nr"], msg);
  fs.mkdirSync(path.join(c.dir, "d"));
  fs.writeFileSync(path.join(c.dir, "d", "inside"), "y");
  assert.throws(() => removeConfined(c, "d"));
  assert.deepEqual(fs.readdirSync(c.dir), ["d"]);
  assert.deepEqual(recoverAsides(c), { restored: [], kept: [], removed: [], failed: [] });
  assert.equal(fs.readFileSync(path.join(c.dir, "d", "inside"), "utf8"), "y");
});

test("recoverAsides: a folder swapped for a link puts nothing back behind it", () => {
  const root = realTmp("asw-ops-root-");
  const c = confineDir(root, ["s"], msg);
  fs.writeFileSync(path.join(c.dir, "f"), "x");
  stoppedAfterFirstRename(() => renameConfined(c, "f", "g"));
  const victim = realTmp("asw-ops-victim-");
  const aside = fs.readdirSync(c.dir).find((n) => n.endsWith(".aside"))!;
  fs.writeFileSync(path.join(victim, aside), "victim's");
  swapForLink(c.dir, victim);
  assert.deepEqual(recoverAsides(c), { restored: [], kept: [], removed: [], failed: [] });
  assert.deepEqual(fs.readdirSync(victim), [aside]);
});

// ---- sub-folders and trees ----

test("confineBelow: makes plain sub-folders; a link among them, or a moved parent, is refused", () => {
  const root = realTmp("asw-ops-root-");
  const elsewhere = realTmp("asw-ops-elsewhere-");
  const c = confineDir(root, ["v"], msg);
  const sub = confineBelow(c, ["x", "y"], msg);
  assert.equal(sub.dir, path.join(c.dir, "x", "y"));
  assert.equal(stillConfined(sub), true);
  fs.symlinkSync(elsewhere, path.join(c.dir, "linked"), "junction");
  assert.throws(() => confineBelow(c, ["linked", "z"], msg), /linked is a symlink/);
  swapForLink(path.join(root, "v"), elsewhere);
  assert.throws(() => confineBelow(c, ["w"], msg), /changed/);
  assert.deepEqual(fs.readdirSync(elsewhere).filter((n) => n !== "linked"), []);
});

/** `fn` with `after` called once, right after the first `mkdirSync` of `name` (a plain name, as the held make uses). */
function afterMkdir(name: string, after: () => void, fn: () => void): void {
  const saved = nodeFs.mkdirSync;
  let done = false;
  (nodeFs as { mkdirSync: unknown }).mkdirSync = function (this: unknown, ...a: unknown[]) {
    const r = (saved as (...x: unknown[]) => unknown).apply(this, a);
    if (!done && String(a[0]) === name) {
      done = true;
      after();
    }
    return r;
  };
  syncBuiltinESMExports();
  try {
    fn();
  } finally {
    (nodeFs as { mkdirSync: unknown }).mkdirSync = saved;
    syncBuiltinESMExports();
  }
  assert.ok(done, `${name} was made`);
}

test("confineBelow (5.5s): a folder put at the name right after it was made is refused when it is not empty, and nothing is written into it", () => {
  const root = realTmp("asw-ops-root-");
  const c = confineDir(root, ["v"], msg);
  const other = realTmp("asw-ops-other-");
  fs.writeFileSync(path.join(other, "theirs"), "theirs");
  afterMkdir("x", () => {
    fs.rmdirSync(path.join(c.dir, "x"));
    fs.renameSync(other, path.join(c.dir, "x"));
  }, () => assert.throws(() => confineBelow(c, ["x", "y"], msg), /replaced right after it was made/));
  assert.deepEqual(fs.readdirSync(path.join(c.dir, "x")), ["theirs"]);
});

test("confineBelow (5.5s): a parent swapped for another folder between its check and the make gets nothing made in it", { skip: process.platform === "win32" ? "Windows refuses to rename a folder held as the working directory" : false }, () => {
  const root = realTmp("asw-ops-root-");
  const c = confineDir(root, ["v"], msg);
  const sub = confineBelow(c, ["x"], msg);
  const foreign = realTmp("asw-ops-foreign-");
  fs.writeFileSync(path.join(foreign, "theirs"), "theirs");
  let swapped = false;
  const saved = nodeFs.lstatSync;
  // The parent `x` is checked (stillConfined: realpath, then lstat by path); right after that check it is swapped.
  (nodeFs as { lstatSync: unknown }).lstatSync = function (this: unknown, ...a: unknown[]) {
    const r = (saved as (...x: unknown[]) => unknown).apply(this, a);
    if (!swapped && String(a[0]) === sub.dir) {
      swapped = true;
      fs.renameSync(sub.dir, path.join(root, "x-moved"));
      fs.renameSync(foreign, sub.dir);
    }
    return r;
  };
  syncBuiltinESMExports();
  try {
    assert.throws(() => confineBelow(sub, ["y"], msg), /changed/);
  } finally {
    (nodeFs as { lstatSync: unknown }).lstatSync = saved;
    syncBuiltinESMExports();
  }
  assert.ok(swapped);
  assert.deepEqual(fs.readdirSync(sub.dir), ["theirs"], "nothing was made in the folder swapped in");
});

test("confineBelow (5.5s): fresh refuses a folder already at the last name", () => {
  const root = realTmp("asw-ops-root-");
  const c = confineDir(root, ["v"], msg);
  fs.mkdirSync(path.join(c.dir, "x"));
  assert.throws(() => confineBelow(c, ["x"], msg, { fresh: true }), /is taken/);
  assert.equal(confineBelow(c, ["x"], msg).dir, path.join(c.dir, "x"));
  assert.equal(confineBelow(c, ["y"], msg, { fresh: true }).dir, path.join(c.dir, "y"));
});

function sourceTree(): string {
  const src = path.join(realTmp("asw-ops-src-"), "session");
  fs.mkdirSync(path.join(src, "sub", "deeper"), { recursive: true });
  fs.writeFileSync(path.join(src, "a.jsonl"), "A");
  fs.writeFileSync(path.join(src, "sub", "b.txt"), "BB");
  fs.writeFileSync(path.join(src, "sub", "deeper", "c"), "CCC");
  return src;
}

test("copyTree: copies a tree and counts its bytes; links in the source are skipped or refused", () => {
  const src = sourceTree();
  const outside = path.join(realTmp("asw-ops-outside-"), "o");
  fs.writeFileSync(outside, "outside bytes");
  fs.symlinkSync(outside, path.join(src, "sub", "link"));
  const c = confineDir(realTmp("asw-ops-root-"), ["vault"], msg);
  assert.equal(copyTreeConfined(c, "copy", src, { links: "skip" }), 6);
  assert.deepEqual(filesBelow(path.join(c.dir, "copy")).map((f) => path.relative(c.dir, f)).sort(), [path.join("copy", "a.jsonl"), path.join("copy", "sub", "b.txt"), path.join("copy", "sub", "deeper", "c")].sort());
  assert.throws(() => copyTreeConfined(c, "again", src), /is a link/);
  // A single file is copied as a file.
  assert.equal(copyTreeConfined(c, "one.jsonl", path.join(src, "a.jsonl")), 1);
  assert.equal(fs.readFileSync(path.join(c.dir, "one.jsonl"), "utf8"), "A");
});

test("copyTree: a destination sub-folder that is a link is refused and nothing lands behind it", () => {
  const src = sourceTree();
  const root = realTmp("asw-ops-root-");
  const elsewhere = realTmp("asw-ops-elsewhere-");
  const c = confineDir(root, ["vault"], msg);
  fs.mkdirSync(path.join(c.dir, "copy"));
  fs.symlinkSync(elsewhere, path.join(c.dir, "copy", "sub"), "junction");
  assert.throws(() => copyTreeConfined(c, "copy", src), /symlink/);
  assert.deepEqual(filesBelow(elsewhere), []);
});

test("copyTree: the destination swapped for a link mid-copy gets nothing more", openHandleSkip, () => {
  const src = sourceTree();
  const root = realTmp("asw-ops-root-");
  const elsewhere = realTmp("asw-ops-elsewhere-");
  const c = confineDir(root, ["vault"], msg);
  // Right after the first file is published, the vault folder is swapped.
  const real = nodeFs.renameSync;
  let n = 0;
  nodeFs.renameSync = function (this: unknown, from: fs.PathLike, to: fs.PathLike) {
    const r = real.call(this, from, to);
    if (++n === 1) {
      real(path.join(root, "vault"), path.join(root, "vault.moved"));
      nodeFs.symlinkSync(elsewhere, path.join(root, "vault"), "junction");
    }
    return r;
  } as typeof fs.renameSync;
  syncBuiltinESMExports();
  try {
    assert.throws(() => copyTreeConfined(c, "copy", src), /changed|symlink/);
  } finally {
    nodeFs.renameSync = real;
    syncBuiltinESMExports();
  }
  assert.deepEqual(filesBelow(elsewhere), []);
});

const modeSkip = { skip: process.platform === "win32" ? "Windows keeps no execute bit, so there is no mode to keep" : false };

test("copyTree: keepExecutable gives a copied executable 0700 and every other file 0600", modeSkip, () => {
  const root = realTmp("asw-ops-root-");
  const src = realTmp("asw-ops-src-");
  fs.mkdirSync(path.join(src, "hooks"));
  fs.writeFileSync(path.join(src, "hooks", "run.sh"), "#!/bin/sh\n", { mode: 0o755 });
  fs.writeFileSync(path.join(src, "notes.txt"), "x", { mode: 0o644 });
  const c = confineDir(root, ["store"], msg);
  copyTreeConfined(c, "hooks", path.join(src, "hooks"), { keepExecutable: true });
  copyTreeConfined(c, "notes.txt", path.join(src, "notes.txt"), { keepExecutable: true });
  assert.equal(fs.statSync(path.join(c.dir, "hooks", "run.sh")).mode & 0o777, 0o700);
  assert.equal(fs.statSync(path.join(c.dir, "notes.txt")).mode & 0o777, 0o600);
  copyTreeConfined(c, "plain", path.join(src, "hooks"));
  assert.equal(fs.statSync(path.join(c.dir, "plain", "run.sh")).mode & 0o777, 0o600, "without the option every copy is 0600");
});
