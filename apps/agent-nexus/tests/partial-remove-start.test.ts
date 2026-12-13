// Environment-repository 5.5i: a start's take-back and a tree's removal that stop part-way name the aside entry the
// rest is under (`removeConfined` leaves it as `.<name>.<pid>-<tag>.removing`), never drop it unsaid.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { newWorktree, removeWorktree, TREES_DIR } from "../src/start-choice.js";

const noChmod = process.platform === "win32" || process.getuid?.() === 0;
const posixNotRoot = { skip: noChmod ? "needs a folder the process may not write (POSIX, not root)" : false };

/** A repository `app` with one commit, in a fresh temp root (its long real path: git reports that one). */
function repoFixture(gitignore?: string): { root: string; repo: string } {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "nx-partial-")));
  const repo = path.join(root, "app");
  fs.mkdirSync(repo);
  const g = (...a: string[]) => execFileSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@t", ...a], { encoding: "utf8" });
  g("init", "-q", "-b", "main");
  fs.writeFileSync(path.join(repo, "a.txt"), "a");
  if (gitignore !== undefined) fs.writeFileSync(path.join(repo, ".gitignore"), gitignore);
  g("add", ".");
  g("commit", "-qm", "init");
  return { root, repo };
}

/** Every `.removing` path the error text names. */
const namedAsides = (text: string): string[] => [...text.matchAll(/(\/\S*\.removing)\b/g)].map((m) => m[1] as string);

/** Lifts the mode on every `z` folder below `dir` (under an aside name too), so the temp folder can go. */
function lift(dir: string): void {
  let list: fs.Dirent[];
  try {
    list = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const d of list) {
    if (!d.isDirectory()) continue;
    const p = path.join(dir, d.name);
    if (d.name === "z") {
      try {
        fs.chmodSync(p, 0o700);
      } catch {
        /* gone */
      }
    }
    lift(p);
  }
}

test("5.5i: a start whose take-back stops part-way throws naming the aside entry the rest of the tree is under", posixNotRoot, () => {
  const { root, repo } = repoFixture();
  const hooks = path.join(root, "hooks");
  fs.mkdirSync(hooks);
  execFileSync("git", ["-C", repo, "config", "core.hooksPath", hooks]);
  // Run in the new tree: `a` can go, `z` cannot be emptied, so the take-back removes only part of the tree.
  fs.writeFileSync(path.join(hooks, "post-checkout"), "#!/bin/sh\nmkdir a z\necho x > a/f\necho x > z/f\nchmod 500 z\necho nope >&2\nexit 1\n", { mode: 0o755 });
  try {
    let message = "";
    assert.throws(
      () => newWorktree(repo, "claude", { name: "t1", base: "here" }),
      (e: Error) => {
        message = e.message;
        return true;
      },
    );
    assert.match(message, /post-checkout hook failed: nope/);
    assert.match(message, /removed in part/);
    const asides = namedAsides(message);
    assert.ok(asides.length > 0, message);
    for (const a of asides) assert.ok(fs.existsSync(a), `${a} is named but not there`);
    assert.ok(asides.some((a) => path.dirname(a) === path.join(repo, TREES_DIR)), message);
    assert.equal(fs.existsSync(path.join(repo, TREES_DIR, "t1")), false, "a half-removed tree is back under its name");
  } finally {
    lift(root);
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("5.5i: removeWorktree whose removal stops part-way keeps it unremoved and names the aside entry", posixNotRoot, () => {
  const { root, repo } = repoFixture("junk/\n");
  try {
    const made = newWorktree(repo, "claude", { name: "rm", base: "here" });
    // Ignored, so the tree still counts as unchanged: the removal starts, and stops at `junk/z`.
    for (const d of ["a", "z"]) {
      fs.mkdirSync(path.join(made.dir, "junk", d), { recursive: true });
      fs.writeFileSync(path.join(made.dir, "junk", d, "f"), "x");
    }
    fs.chmodSync(path.join(made.dir, "junk", "z"), 0o500);
    const r = removeWorktree(made);
    assert.equal(r.removed, false, JSON.stringify(r));
    const why = r.removed ? "" : r.why;
    const asides = namedAsides(why);
    assert.ok(asides.length > 0, why);
    for (const a of asides) assert.ok(fs.existsSync(a), `${a} is named but not there`);
    assert.equal(fs.existsSync(made.dir), false, "a half-removed tree is back under its name");
  } finally {
    lift(root);
    fs.rmSync(root, { recursive: true, force: true });
  }
});
