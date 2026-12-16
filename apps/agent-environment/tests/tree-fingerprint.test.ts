// The fingerprint helper notices every kind of change it claims to see (its
// sensitivity), on a tree with a local config, an ignored file, an untracked
// file, a local change and a symlink, and in a linked worktree's shared git
// directory; and it reports nothing for a tree nobody touched.
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";

import { tempDir } from "./helpers.js";
import { addTree, git } from "./pair.js";
import { describe, differences, fingerprint } from "./tree-fingerprint.js";

// Symlinks and file modes are what the helper is for on the engine's platforms; Windows has neither as git keeps them.
const SKIP_WIN = process.platform === "win32" && "symlinks and modes are not what a Windows checkout keeps";

function repo(t: { after: (fn: () => void) => void }): string {
  const dir = path.join(tempDir(t, "aefp-"), "repo");
  fs.mkdirSync(path.join(dir, "config"), { recursive: true });
  fs.writeFileSync(path.join(dir, ".gitignore"), "config/local.ini\n*.log\n");
  fs.writeFileSync(path.join(dir, "config", "local.ini.example"), "a = 1\n");
  fs.writeFileSync(path.join(dir, "app.txt"), "app\n");
  git(dir, "init", "-q", "-b", "main");
  // A commit may start git's automatic maintenance in the background; its lock file in
  // .git/objects comes and goes while the fingerprint walks .git (ENOENT on CI, main@ca145b0f01).
  git(dir, "config", "gc.auto", "0");
  git(dir, "config", "maintenance.auto", "false");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "start");
  fs.writeFileSync(path.join(dir, "config", "local.ini"), "a = 2\n"); // local config, ignored
  fs.writeFileSync(path.join(dir, "debug.log"), "x\n"); // ignored
  fs.writeFileSync(path.join(dir, "notes.md"), "untracked\n"); // untracked
  fs.appendFileSync(path.join(dir, "app.txt"), "local change\n"); // local change
  fs.symlinkSync("app.txt", path.join(dir, "link"));
  return fs.realpathSync.native(dir);
}

test("an untouched tree has no difference, a second reading equals the first", { skip: SKIP_WIN }, (t) => {
  const dir = repo(t);
  assert.equal(describe(differences(fingerprint(dir), fingerprint(dir))), "");
});

test("each change is seen: content, mode, a new file, a removed file, a symlink's target, an ignored file", { skip: SKIP_WIN }, (t) => {
  const changes: [string, (dir: string) => void, RegExp][] = [
    ["content of a tracked file", (d) => fs.appendFileSync(path.join(d, "app.txt"), "more\n"), /changed tree:app\.txt/],
    ["mode", (d) => fs.chmodSync(path.join(d, "app.txt"), 0o755), /changed tree:app\.txt/],
    ["a new untracked file", (d) => fs.writeFileSync(path.join(d, "new.txt"), "n\n"), /added tree:new\.txt/],
    ["a removed file", (d) => fs.rmSync(path.join(d, "notes.md")), /removed tree:notes\.md/],
    ["a symlink's target", (d) => (fs.rmSync(path.join(d, "link")), fs.symlinkSync("notes.md", path.join(d, "link"))), /changed tree:link/],
    ["an ignored file", (d) => fs.writeFileSync(path.join(d, "config", "local.ini"), "a = 3\n"), /changed tree:config\/local\.ini/],
    ["an empty folder", (d) => fs.mkdirSync(path.join(d, "stub")), /added tree:stub \(dir\)/],
    ["the git config", (d) => git(d, "config", "core.fixturetest", "1"), /changed tree:\.git\/config/],
  ];
  for (const [what, change, expected] of changes) {
    const dir = repo(t);
    const before = fingerprint(dir);
    change(dir);
    assert.match(describe(differences(before, fingerprint(dir))), expected, what);
  }
});

test("a linked worktree outside its checkout: hooks, config, index and info/exclude of the shared git directory count", { skip: SKIP_WIN }, (t) => {
  const main = repo(t);
  const tree = addTree(main, "a");
  const outside = path.join(path.dirname(main), "elsewhere");
  git(main, "worktree", "add", "-q", "-b", "b", outside);
  const before = fingerprint(outside);
  fs.writeFileSync(path.join(main, ".git", "hooks", "pre-commit"), "#!/bin/sh\n");
  fs.appendFileSync(path.join(main, ".git", "info", "exclude"), "extra\n");
  git(main, "config", "core.fixturetest", "1");
  git(main, "add", "notes.md");
  fs.writeFileSync(path.join(main, ".git", "worktrees", "elsewhere", "fixture-note"), "x\n");
  const d = describe(differences(before, fingerprint(outside)));
  assert.match(d, /added common\/hooks:pre-commit/);
  assert.match(d, /changed common\/info\/exclude/);
  assert.match(d, /changed common\/config/);
  assert.match(d, /changed common\/index/);
  assert.match(d, /added gitdir:fixture-note/);
  // A tree nested in the checkout (.worktrees/a) is left out when asked, so it can be read on its own.
  const withoutNested = fingerprint(main, [tree]);
  assert.ok(![...withoutNested.keys()].some((k) => k.startsWith("tree:.worktrees/a/")));
});
