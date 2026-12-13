// environment-repository 5.5c: the writes outside start-choice that acted by path as 5.5's sites did — the removal
// of `worktrees remove` and the project's member fetch. Each runs with a folder it writes in (or the git directory)
// swapped for a link before its first step and after every later one, git calls included, and must leave the link's
// target as it was: no file, no folder, no byte, not even for a moment.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { spawnSync } from "node:child_process";

import { fetchMember } from "../src/project-git.js";
import type { Member } from "../src/projects.js";
import { newWorktree, TREES_DIR, type MadeWorktree } from "../src/start-choice.js";
import { removeTree, type RemoveDeps } from "../src/worktrees.js";
import { realTmp, swapDuringGit, sweep, WIN } from "./step-sweep.js";

const ok = (cwd: string, ...a: string[]) => {
  const r = spawnSync("git", ["-C", cwd, "-c", "user.name=t", "-c", "user.email=t@t", ...a], { encoding: "utf8" });
  assert.equal(r.status, 0, `git ${a.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
};

/** `<root>/app` with one commit pushed to `<root>/origin.git`. */
function appWithOrigin(root: string): string {
  const repo = path.join(root, "app");
  fs.mkdirSync(repo);
  ok(repo, "init", "-q", "-b", "main");
  fs.writeFileSync(path.join(repo, "a.txt"), "a");
  ok(repo, "add", ".");
  ok(repo, "commit", "-qm", "init");
  assert.equal(spawnSync("git", ["init", "-q", "--bare", "-b", "main", path.join(root, "origin.git")]).status, 0);
  ok(repo, "remote", "add", "origin", path.join(root, "origin.git"));
  ok(repo, "push", "-q", "origin", "main");
  return repo;
}

// No agent-config, no environment product: Nexus's own removal runs, and nothing of the person's state is read.
const removeDeps = (): RemoveDeps => ({ ac: null, mergedHead: () => false, environments: () => ({ kind: "absent" as const }) });

/** A repository whose tree `t1` (made by a start, its tip on the remote) `removeTree` removes. */
function withTree(made: Map<string, MadeWorktree>): (root: string) => void {
  return (root) => made.set(root, newWorktree(appWithOrigin(root), "claude", { name: "t1", base: "here" }));
}

test("removeTree: with no swap the clean tree and its registration go, its branch stays, and git worktree remove is never run", () => {
  const made = new Map<string, MadeWorktree>();
  const root = realTmp("nx-held-");
  withTree(made)(root);
  const m = made.get(root)!;
  const calls: string[] = [];
  const spy: RemoveDeps = {
    ...removeDeps(),
    git: (cwd, args) => {
      calls.push(args.join(" "));
      const g = spawnSync("git", ["-C", cwd, ...args], { encoding: "utf8" });
      return { status: g.status ?? 1, stdout: g.stdout ?? "", stderr: g.stderr ?? "" };
    },
  };
  const r = removeTree(m.dir, { yes: true }, spy);
  assert.equal(r.removed, true, r.refused ?? "");
  assert.equal(fs.existsSync(m.dir), false);
  const repo = path.join(root, "app");
  assert.doesNotMatch(ok(repo, "worktree", "list"), /t1/);
  assert.equal(fs.existsSync(path.join(repo, ".git", "worktrees")), false, "the empty worktrees/ goes, as git removes it");
  assert.equal(ok(repo, "branch", "--list", m.branch).replace(/^[*+ ]+/, ""), m.branch, "the branch is never deleted");
  assert.equal(calls.some((a) => a.startsWith("worktree remove")), false, calls.join("\n"));
});

test("removeTree: a tree with a submodule's git folder in its entry stays, as git keeps it", () => {
  const made = new Map<string, MadeWorktree>();
  const root = realTmp("nx-held-");
  withTree(made)(root);
  const m = made.get(root)!;
  // The tree's entry in the git directory, by what its .git file names (a start makes it under a random name).
  const admin = /^gitdir: (.+?)\s*$/m.exec(fs.readFileSync(path.join(m.dir, ".git"), "utf8"))![1]!;
  fs.mkdirSync(path.join(admin, "modules"));
  const r = removeTree(m.dir, { yes: true }, removeDeps());
  assert.equal(r.removed, false);
  assert.match(r.refused ?? "", /submodule/);
  assert.ok(fs.existsSync(path.join(m.dir, "a.txt")));
});

test("removeTree: a tree whose .git file names another tree's registration stays, and that registration too", () => {
  const made = new Map<string, MadeWorktree>();
  const root = realTmp("nx-held-");
  withTree(made)(root);
  const a = made.get(root)!;
  const b = newWorktree(path.join(root, "app"), "claude", { name: "t2", base: "here" });
  // Removed first: git marks the .git file hidden on Windows, which refuses to open a hidden file for overwriting.
  fs.rmSync(path.join(a.dir, ".git"));
  fs.writeFileSync(path.join(a.dir, ".git"), fs.readFileSync(path.join(b.dir, ".git"), "utf8"));
  const r = removeTree(a.dir, { yes: true }, removeDeps());
  assert.equal(r.removed, false);
  assert.match(r.refused ?? "", /names another tree/);
  assert.ok(fs.existsSync(path.join(a.dir, "a.txt")));
  assert.match(ok(path.join(root, "app"), "worktree", "list"), /t2/);
});

test("removeTree: core.worktree set for the tree cannot point the cleanliness check at a clean copy", () => {
  const made = new Map<string, MadeWorktree>();
  const root = realTmp("nx-held-");
  withTree(made)(root);
  const m = made.get(root)!;
  const clean = path.join(root, "clean");
  fs.cpSync(m.dir, clean, { recursive: true });
  ok(path.join(root, "app"), "config", "extensions.worktreeConfig", "true");
  ok(m.dir, "config", "--worktree", "core.worktree", clean);
  // A file only in the tree: the earlier checks read the clean copy core.worktree names, so the tree must be kept.
  fs.writeFileSync(path.join(m.dir, ".git-local-only"), "mine");
  const r = removeTree(m.dir, { yes: true }, removeDeps());
  assert.equal(r.removed, false, "the tree stays");
  assert.match(r.refused ?? "", /core\.worktree/);
  assert.equal(fs.readFileSync(path.join(m.dir, ".git-local-only"), "utf8"), "mine");
});

test("removeTree: the tree's folder (.worktrees) swapped for a link before or after any step deletes nothing behind it", () => {
  const made = new Map<string, MadeWorktree>();
  const r = sweep(withTree(made), (root) => path.join(root, "app", TREES_DIR), (root) => {
    removeTree(made.get(root)!.dir, { yes: true }, removeDeps());
  }, (victim) => {
    // A full copy of the tree, its .git file included, so a removal by the registered path finds a clean tree there.
    fs.cpSync([...made.values()].at(-1)!.dir, path.join(victim, "t1"), { recursive: true });
  });
  assert.ok(r.swaps > 0 && r.steps >= 6, `${r.steps} steps, ${r.swaps} swaps`);
  assert.deepEqual(r.changes, []);
});

test("removeTree: the tree itself swapped for a link before or after any step deletes nothing behind it", () => {
  const made = new Map<string, MadeWorktree>();
  const r = sweep(withTree(made), (root) => made.get(root)!.dir, (root) => {
    removeTree(made.get(root)!.dir, { yes: true }, removeDeps());
  }, (victim) => {
    fs.cpSync([...made.values()].at(-1)!.dir, victim, { recursive: true, force: true });
    // Only the copy: an untracked marker would give a removal by path a reason to refuse.
    fs.rmSync(path.join(victim, "theirs"));
  });
  assert.ok(r.swaps > 0, `${r.steps} steps`);
  assert.deepEqual(r.changes, []);
});

test("removeTree: the git directory swapped for a link before or after any step deletes no tree entry behind it", () => {
  const made = new Map<string, MadeWorktree>();
  const r = sweep(withTree(made), (root) => path.join(root, "app", ".git"), (root) => {
    removeTree(made.get(root)!.dir, { yes: true }, removeDeps());
  }, (victim) => {
    // A full copy of the git directory, the tree's entry in worktrees/ included.
    const m = [...made.values()].at(-1)!;
    fs.cpSync(path.join(path.dirname(path.dirname(m.dir)), ".git"), victim, { recursive: true });
  });
  assert.ok(r.swaps > 0, `${r.steps} steps`);
  assert.deepEqual(r.changes, []);
});

// ---- the project's member fetch ----

let lastRoot = "";

/** `<root>/member` cloned from `<root>/origin.git`, which then got a commit the clone has not fetched. */
function memberBehind(root: string): void {
  lastRoot = root;
  const src = appWithOrigin(root);
  ok(root, "clone", "-q", path.join(root, "origin.git"), path.join(root, "member"));
  fs.writeFileSync(path.join(src, "b.txt"), "b");
  ok(src, "add", ".");
  ok(src, "commit", "-qm", "newer");
  ok(src, "push", "-q", "origin", "main");
}

const member = (root: string): Member => ({ kind: "repo", path: path.join(root, "member"), remote: null, main: true });

test("fetchMember: with no swap the member's remote-tracking ref gets the new commit; its tree and HEAD stay", () => {
  const root = realTmp("nx-held-");
  memberBehind(root);
  const dir = path.join(root, "member");
  const head = ok(dir, "rev-parse", "HEAD");
  assert.deepEqual(fetchMember(member(root)), { member: dir, ok: true });
  assert.equal(ok(dir, "rev-parse", "origin/main"), ok(path.join(root, "app"), "rev-parse", "HEAD"));
  assert.equal(ok(dir, "rev-parse", "HEAD"), head);
  assert.equal(fs.existsSync(path.join(dir, "b.txt")), false);
});

test("fetchMember: a member that is a linked tree is fetched in its own entry of the repository's git directory", () => {
  const root = realTmp("nx-held-");
  memberBehind(root);
  const linked = path.join(root, "linked");
  ok(path.join(root, "member"), "worktree", "add", "-q", "-b", "side", linked);
  const m: Member = { kind: "repo", path: linked, remote: null, main: true };
  assert.deepEqual(fetchMember(m), { member: linked, ok: true });
  assert.equal(ok(linked, "rev-parse", "origin/main"), ok(path.join(root, "app"), "rev-parse", "HEAD"));
  // The entry swapped for a link: refused, nothing fetched there.
  const entry = ok(linked, "rev-parse", "--git-dir");
  fs.renameSync(entry, `${entry}.moved`);
  fs.symlinkSync(`${entry}.moved`, entry, "junction");
  const r = fetchMember(m);
  assert.equal(r.ok, false);
  assert.match(r.error ?? "", /symbolic link/);
});

test("fetchMember: a remote given as a relative folder is refused, not resolved from the git directory", () => {
  const root = realTmp("nx-held-");
  memberBehind(root);
  const dir = path.join(root, "member");
  ok(dir, "remote", "set-url", "origin", "../origin.git");
  const before = ok(dir, "rev-parse", "origin/main");
  const r = fetchMember(member(root));
  assert.equal(r.ok, false);
  assert.match(r.error ?? "", /relative folder/);
  assert.equal(ok(dir, "rev-parse", "origin/main"), before);
});

test("fetchMember: the member's git directory swapped for a link before or after any step gets no ref or object behind it", () => {
  const r = sweep(memberBehind, (root) => path.join(root, "member", ".git"), (root) => {
    fetchMember(member(root));
  }, (victim) => {
    // A full copy of the git directory, its remote included, so a fetch run by path there brings the commit.
    fs.cpSync(path.join(lastRoot, "member", ".git"), victim, { recursive: true, force: true });
  });
  assert.ok(r.swaps > 0, `${r.steps} steps`);
  assert.deepEqual(r.changes, []);
});

test("fetchMember: the member's folder swapped for a link before or after any step gets no ref or object behind it", () => {
  const r = sweep(memberBehind, (root) => path.join(root, "member"), (root) => {
    fetchMember(member(root));
  }, (victim) => {
    fs.cpSync(path.join(lastRoot, "member"), victim, { recursive: true, force: true });
  });
  assert.ok(r.swaps > 0, `${r.steps} steps`);
  assert.deepEqual(r.changes, []);
});

test("fetchMember: a remote rewritten by url.<base>.insteadOf into a relative folder is refused", () => {
  const root = realTmp("nx-held-");
  memberBehind(root);
  const dir = path.join(root, "member");
  ok(dir, "remote", "set-url", "origin", "https://example.invalid/app.git");
  ok(dir, "config", "url.../origin.git.insteadOf", "https://example.invalid/app.git");
  const r = fetchMember(member(root));
  assert.equal(r.ok, false);
  assert.match(r.error ?? "", /relative folder/);
});

test("fetchMember: the member's git directory swapped DURING git's fetch is reported with what it may have cost", { skip: WIN ? "the swap renames a folder git holds open, which Windows refuses" : false }, () => {
  const root = realTmp("nx-held-");
  memberBehind(root);
  const dir = path.join(root, "member");
  const common = path.join(dir, ".git");
  const victim = path.join(realTmp("nx-held-victim-"), "git");
  fs.cpSync(common, victim, { recursive: true });
  const flag = swapDuringGit(dir, common, victim, path.join(root, "hooks"));
  const r = fetchMember(member(root));
  assert.ok(fs.existsSync(flag), "the hook swapped the git directory");
  assert.equal(r.ok, false);
  assert.match(r.error ?? "", /changed while git fetched; git names its lock files by their full path/);
});
