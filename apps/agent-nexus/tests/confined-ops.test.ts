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
import { createRequire, syncBuiltinESMExports } from "node:module";

import {
  appendConfined,
  confineBelow,
  confineDir,
  copyTreeConfined,
  removeConfined,
  renameConfined,
  stillConfined,
  writeConfined,
} from "../src/plain-dir.js";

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
