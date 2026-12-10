// makePlainDir: a folder made by two processes at once is made, not an error,
// and a symlink or file planted in that window is still refused.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { createRequire, syncBuiltinESMExports } from "node:module";

import { makePlainDir } from "../src/plain-dir.js";

const nodeFs = createRequire(import.meta.url)("node:fs") as typeof fs;
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "asw-plain-dir-"));

/** Runs `fn` with `plant(dir)` done by "another process" right before the helper's own mkdir of `dir`. */
function racing<T>(dir: string, plant: (dir: string, mkdir: typeof fs.mkdirSync) => void, fn: () => T): T {
  const real = nodeFs.mkdirSync;
  let planted = false;
  nodeFs.mkdirSync = function (this: unknown, p: fs.PathLike, ...rest: unknown[]) {
    if (String(p) === dir && !planted) {
      planted = true;
      plant(dir, real);
    }
    return (real as (...a: unknown[]) => unknown).call(this, p, ...rest);
  } as typeof fs.mkdirSync;
  syncBuiltinESMExports();
  try {
    return fn();
  } finally {
    nodeFs.mkdirSync = real;
    syncBuiltinESMExports();
  }
}

test("a missing folder is made, owner-only", () => {
  const dir = path.join(tmp(), "voice");
  makePlainDir(dir, "no links");
  const st = fs.lstatSync(dir);
  assert.ok(st.isDirectory());
  // Nothing for group or other; the owner bits depend on the runner's umask.
  if (process.platform !== "win32") assert.equal(st.mode & 0o077, 0);
});

test("an existing folder is kept", () => {
  const dir = path.join(tmp(), "voice");
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, "x"), "1");
  makePlainDir(dir, "no links");
  assert.equal(fs.readFileSync(path.join(dir, "x"), "utf8"), "1");
});

// A junction on Windows needs no privilege and redirects a folder the same way a symlink does.
const linkDir = (target: string, link: string) => fs.symlinkSync(target, link, process.platform === "win32" ? "junction" : "dir");

test("a symlink (a junction on Windows) to a folder elsewhere is refused", () => {
  const link = path.join(tmp(), "voice");
  linkDir(fs.mkdtempSync(path.join(os.tmpdir(), "asw-plain-dir-elsewhere-")), link);
  assert.throws(() => makePlainDir(link, "no links here"), /no links here/);
});

test("a file is refused", () => {
  const file = path.join(tmp(), "voice");
  fs.writeFileSync(file, "");
  assert.throws(() => makePlainDir(file, "no links here"), /is not a folder/);
});

test("race: another process makes the folder between the look and the mkdir; this one goes on", () => {
  const dir = path.join(tmp(), "voice");
  racing(dir, (d, mkdir) => mkdir(d, { mode: 0o700 }), () => makePlainDir(dir, "no links"));
  assert.ok(fs.lstatSync(dir).isDirectory());
});

test("race: a symlink (a junction on Windows) planted between the look and the mkdir is still refused", () => {
  const dir = path.join(tmp(), "voice");
  const elsewhere = fs.mkdtempSync(path.join(os.tmpdir(), "asw-plain-dir-elsewhere-"));
  assert.throws(() => racing(dir, (d) => linkDir(elsewhere, d), () => makePlainDir(dir, "no links here")), /no links here/);
});
