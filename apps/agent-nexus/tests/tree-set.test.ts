// road-to-projects-that-know-their-repositories 4.5 (J8): one tree per reached
// repository, one name and branch everywhere, each from its own base; a failure
// keeps the trees already made and names what is missing.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { newTreeSet, startTrees, treeSetLines } from "../src/tree-set.js";
import { removeWorktree } from "../src/start-choice.js";

const git = (cwd: string, ...a: string[]) => execFileSync("git", ["-C", cwd, ...a], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
function repo(label: string, files = 1): string {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), `asw-tset-${label}-`)));
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.email", "t@example.com");
  git(dir, "config", "user.name", "t");
  for (let i = 0; i < files; i++) fs.writeFileSync(path.join(dir, `f${i}.txt`), `${label}${i}\n`);
  git(dir, "add", ".");
  git(dir, "commit", "-qm", `init ${label}`);
  return dir;
}
const OPTS = { name: "set-one", base: "here" as const };

test("4.5: a set makes one tree per repository with the same name and branch, each from its own base", () => {
  const a = repo("a", 1);
  const b = repo("b", 2);
  const set = newTreeSet([a, b], "claude", OPTS);
  assert.deepEqual(set.missing, []);
  assert.equal(set.name, "set-one");
  assert.deepEqual(set.made.map((m) => [m.name, m.branch]), [["set-one", "worktree-set-one"], ["set-one", "worktree-set-one"]]);
  assert.deepEqual(set.made.map((m) => m.dir), [path.join(a, ".worktrees", "set-one"), path.join(b, ".worktrees", "set-one")]);
  assert.equal(set.made[0]!.base.commit, git(a, "rev-parse", "HEAD"));
  assert.equal(set.made[1]!.base.commit, git(b, "rev-parse", "HEAD"));
  assert.notEqual(set.made[0]!.base.commit, set.made[1]!.base.commit);
  assert.ok(fs.existsSync(path.join(set.made[1]!.dir, "f1.txt")));
});

test("4.5: a failure in the second repository keeps the first tree and names the missing one", () => {
  const a = repo("a");
  const b = repo("b");
  fs.mkdirSync(path.join(b, ".worktrees"));
  fs.writeFileSync(path.join(b, ".worktrees", "set-one"), "in the way");
  const set = newTreeSet([a, b], "claude", OPTS);
  assert.equal(set.made.length, 1);
  assert.ok(fs.existsSync(path.join(a, ".worktrees", "set-one", "f0.txt")), "the first tree stays");
  assert.equal(set.missing.length, 1);
  assert.equal(set.missing[0]!.repo, b);
  assert.match(set.missing[0]!.why, /exists already/);
  assert.match(treeSetLines(set).join("\n"), new RegExp(`No tree in ${b.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&")}`));
  // A taken branch fails the same way, and a tree made earlier is still removable by the existing removal.
  git(b, "branch", "worktree-other");
  assert.match(newTreeSet([b], "claude", { name: "other", base: "here" }).missing[0]!.why, /branch worktree-other exists/);
  assert.deepEqual(removeWorktree(set.made[0]!), { removed: true });
});

test("4.5: the first repository failing does not stop the second; duplicates get one tree; only the given checkouts", () => {
  const a = repo("a");
  const b = repo("b");
  git(a, "branch", "worktree-set-one");
  const set = newTreeSet([a, b, b], "claude", OPTS);
  assert.deepEqual(set.missing.map((m) => m.repo), [a]);
  assert.deepEqual(set.made.map((m) => m.dir), [path.join(b, ".worktrees", "set-one")]);
  assert.equal(fs.existsSync(path.join(a, ".worktrees", "set-one")), false);
});

test("4.5: without a name one is made for the set; with a bad name nothing is made", () => {
  const a = repo("a");
  const b = repo("b");
  const set = newTreeSet([a, b], "claude", { task: "Fix the login", base: "here", rand: () => "wxyz" });
  assert.equal(set.name, "fix-the-login-wxyz");
  assert.deepEqual(set.made.map((m) => m.name), ["fix-the-login-wxyz", "fix-the-login-wxyz"]);
  assert.throws(() => newTreeSet([a], "claude", { name: "bad name" }));
});

test("4.5: a start with a reach of one checkout is one tree as before; with two it is a set, start tree first", () => {
  const a = repo("a");
  const b = repo("b");
  const one = startTrees(a, "claude", { name: "solo", base: "here" }, [a]);
  assert.deepEqual([one.made.length, one.start.dir], [1, path.join(a, ".worktrees", "solo")]);
  const two = startTrees(a, "claude", { name: "pair", base: "here" }, [a, b]);
  assert.deepEqual(two.made.map((m) => m.dir), [path.join(a, ".worktrees", "pair"), path.join(b, ".worktrees", "pair")]);
  assert.equal(two.start, two.made[0]);
  assert.equal(two.lines.length, 2);
});

test("4.5: when the start tree cannot be made the start fails, naming the trees made", () => {
  const a = repo("a");
  const b = repo("b");
  git(a, "branch", "worktree-pair");
  assert.throws(() => startTrees(a, "claude", { name: "pair", base: "here" }, [a, b]), (e: Error) => /start tree/.test(e.message) && e.message.includes(path.join(b, ".worktrees", "pair")));
  assert.ok(fs.existsSync(path.join(b, ".worktrees", "pair")));
});
