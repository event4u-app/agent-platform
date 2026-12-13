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
import { newWorktree, removeWorktree, TREES_DIR, type MadeWorktree } from "../src/start-choice.js";
import { removeTree, type RemoveDeps } from "../src/worktrees.js";
import { realTmp, stepped, swapDuringGit, sweep, WIN } from "./step-sweep.js";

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

// environment-repository 5.5d (5): the removal acts on the tree and the registration it checked, never on a plain
// folder or another registration put at either name since; (2) a registration that could not be removed is reported.

/** The tree's entry in the git directory, as its .git file names it. */
const adminOf = (m: MadeWorktree): string => /^gitdir: (.+?)\s*$/m.exec(fs.readFileSync(path.join(m.dir, ".git"), "utf8"))![1]!;

/**
 * Runs the removal once per step k with `at(root)` replaced right after step k by a plain folder holding a file
 * `theirs`; returns the steps after which that folder did not survive the removal.
 */
function replacedSweep(at: (m: MadeWorktree) => string): { steps: number; lost: number[]; replaced: number } {
  const made = new Map<string, MadeWorktree>();
  const plain = realTmp("nx-held-");
  withTree(made)(plain);
  const steps = stepped(() => {}, () => {
    removeTree(made.get(plain)!.dir, { yes: true }, removeDeps());
  });
  const lost: number[] = [];
  let replaced = 0;
  for (let k = 1; k <= steps; k++) {
    const root = realTmp("nx-held-");
    withTree(made)(root);
    const target = at(made.get(root)!);
    let did = false;
    stepped((i) => {
      if (i !== k || did || !fs.existsSync(target)) return;
      try {
        fs.renameSync(target, `${target}.moved`);
      } catch {
        return;
      }
      fs.mkdirSync(target);
      fs.writeFileSync(path.join(target, "theirs"), "theirs");
      did = true;
    }, () => {
      try {
        removeTree(made.get(root)!.dir, { yes: true }, removeDeps());
      } catch {
        /* a refusal is a fine outcome */
      }
    });
    if (!did) continue;
    replaced++;
    if (!fs.existsSync(path.join(target, "theirs"))) lost.push(k);
  }
  return { steps, lost, replaced };
}

test("removeTree (5.5d 5): a plain folder put at the tree's name after any step is never removed", () => {
  const r = replacedSweep((m) => m.dir);
  assert.ok(r.replaced > 0, `${r.steps} steps`);
  assert.deepEqual(r.lost, [], `removed after steps ${r.lost.join(", ")} of ${r.steps}`);
});

test("removeTree (5.5d 5): another folder put at the tree's registration (worktrees/<id>) after any step is never removed", () => {
  const r = replacedSweep(adminOf);
  assert.ok(r.replaced > 0, `${r.steps} steps`);
  assert.deepEqual(r.lost, [], `removed after steps ${r.lost.join(", ")} of ${r.steps}`);
});

const cannotChmod = process.platform === "win32" || process.getuid?.() === 0;

test("removeTree (5.5d 2): a registration that cannot be removed is reported with the removal, not hidden", { skip: cannotChmod ? "needs a folder the process may not write (POSIX, not root)" : false }, () => {
  const made = new Map<string, MadeWorktree>();
  const root = realTmp("nx-held-");
  withTree(made)(root);
  const m = made.get(root)!;
  const admin = adminOf(m);
  const worktrees = path.dirname(admin);
  fs.chmodSync(worktrees, 0o500);
  try {
    const r = removeTree(m.dir, { yes: true }, removeDeps());
    assert.equal(r.removed, true, r.refused ?? "");
    assert.equal(fs.existsSync(m.dir), false);
    assert.ok(fs.existsSync(admin), "the registration stayed, as the test arranged");
    assert.match(r.registrationLeft ?? "", /registration/);
  } finally {
    fs.chmodSync(worktrees, 0o700);
  }
});

test("removeWorktree (5.5d 2): a registration that cannot be removed is reported", { skip: cannotChmod ? "needs a folder the process may not write (POSIX, not root)" : false }, () => {
  const root = realTmp("nx-held-");
  const m = newWorktree(appWithOrigin(root), "claude", { name: "t1", base: "here" });
  const worktrees = path.dirname(adminOf(m));
  fs.chmodSync(worktrees, 0o500);
  try {
    const r = removeWorktree(m);
    assert.equal(r.removed, true, r.removed ? "" : r.why);
    assert.equal(fs.existsSync(m.dir), false);
    assert.match(r.removed ? r.left ?? "" : "", /registration/);
  } finally {
    fs.chmodSync(worktrees, 0o700);
  }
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

// environment-repository 5.5d (4): a held git directory's own folders (objects, refs/…) swapped for a link before git
// starts would take git's writes behind the link, as git opens them by name. A git directory holding a link is refused
// before git runs; what git does while it runs is 5.5b's.

/** Swaps `<gitDir>/<sub>` for a link to a copy of itself; returns the copy, to compare after. */
function swapInGitDir(gitDir: string, sub: string): string {
  const at = path.join(gitDir, ...sub.split("/"));
  const copy = realTmp("nx-held-victim-");
  fs.cpSync(at, copy, { recursive: true, force: true });
  fs.renameSync(at, `${at}.moved`);
  fs.symlinkSync(copy, at, "junction");
  return copy;
}

const shot = (d: string): string => {
  const out: string[] = [];
  const walk = (p: string) => {
    for (const e of fs.readdirSync(p, { withFileTypes: true })) {
      const q = path.join(p, e.name);
      if (e.isDirectory()) walk(q);
      out.push(`${path.relative(d, q)}${e.isDirectory() ? "/" : `=${fs.readFileSync(q).toString("base64")}`}`);
    }
  };
  walk(d);
  return out.sort().join("|");
};

for (const sub of ["objects", "refs/remotes"]) {
  test(`fetchMember (5.5d 4): the member's ${sub} swapped for a link before git starts gets nothing fetched behind it`, () => {
    const root = realTmp("nx-held-");
    memberBehind(root);
    const copy = swapInGitDir(path.join(root, "member", ".git"), sub);
    const before = shot(copy);
    const r = fetchMember(member(root));
    assert.equal(shot(copy), before, "the link's target changed");
    assert.equal(r.ok, false);
    assert.match(r.error ?? "", /link/);
  });
}

test("fetchMember (5.5d 4): a linked tree's common git directory holding a link is refused too", () => {
  const root = realTmp("nx-held-");
  memberBehind(root);
  const tree = path.join(root, "member-tree");
  ok(path.join(root, "member"), "worktree", "add", "-q", tree, "-b", "side");
  const copy = swapInGitDir(path.join(root, "member", ".git"), "refs/remotes");
  const before = shot(copy);
  const r = fetchMember({ kind: "repo", path: tree, remote: null, main: false });
  assert.equal(shot(copy), before, "the link's target changed");
  assert.equal(r.ok, false);
});

test("newWorktree fresh (5.5d 4): the repository's refs/remotes swapped for a link gets no fetched ref behind it, and no tree is made", () => {
  const root = realTmp("nx-held-");
  const repo = appWithOrigin(root);
  const copy = swapInGitDir(path.join(repo, ".git"), "refs/remotes");
  const before = shot(copy);
  assert.throws(() => newWorktree(repo, "claude", { name: "t1", base: "fresh" }), /link/);
  assert.equal(shot(copy), before);
  assert.equal(fs.existsSync(path.join(repo, TREES_DIR, "t1")), false);
});

test("newWorktree (5.5d 4): the repository's refs/heads swapped for a link gets no new branch behind it", () => {
  const root = realTmp("nx-held-");
  const repo = appWithOrigin(root);
  const copy = swapInGitDir(path.join(repo, ".git"), "refs/heads");
  const before = shot(copy);
  assert.throws(() => newWorktree(repo, "claude", { name: "t1", base: "here" }), /link/);
  assert.equal(shot(copy), before);
});

test("removeWorktree (5.5d 4): refs/heads swapped for a link after the tree was made keeps the branch behind it, and says the branch stayed", () => {
  const root = realTmp("nx-held-");
  const m = newWorktree(appWithOrigin(root), "claude", { name: "t1", base: "here" });
  const copy = swapInGitDir(path.join(root, "app", ".git"), "refs/heads");
  const before = shot(copy);
  const r = removeWorktree(m);
  assert.equal(shot(copy), before, "the branch behind the link was deleted");
  assert.equal(r.removed, true, r.removed ? "" : r.why);
  assert.match(r.removed ? r.left ?? "" : "", /branch/);
});

// 5.5d review: git takes the common directory from a `commondir` file, and a reftable repository keeps its refs below
// `reftable/`; a failed branch delete is said, never dropped.

test("fetchMember (5.5d review 3): a member's .git with a commondir file naming another repository is refused, and that repository gets nothing", () => {
  const root = realTmp("nx-held-");
  memberBehind(root);
  const other = path.join(root, "other");
  ok(root, "clone", "-q", path.join(root, "origin.git"), other);
  ok(other, "reset", "-q", "--hard", "HEAD~1");
  ok(other, "update-ref", "refs/remotes/origin/main", "HEAD");
  const before = shot(path.join(other, ".git", "refs"));
  fs.writeFileSync(path.join(root, "member", ".git", "commondir"), path.join(other, ".git"));
  const r = fetchMember(member(root));
  assert.equal(r.ok, false);
  assert.match(r.error ?? "", /commondir/);
  assert.equal(shot(path.join(other, ".git", "refs")), before);
});

test("fetchMember (5.5d review 3): a linked tree whose commondir names another repository is refused", () => {
  const root = realTmp("nx-held-");
  memberBehind(root);
  const tree = path.join(root, "member-tree");
  ok(path.join(root, "member"), "worktree", "add", "-q", tree, "-b", "side");
  const other = path.join(root, "other");
  ok(root, "clone", "-q", path.join(root, "origin.git"), other);
  const admin = /^gitdir: (.+?)\s*$/m.exec(fs.readFileSync(path.join(tree, ".git"), "utf8"))![1]!;
  fs.writeFileSync(path.join(admin, "commondir"), path.join(other, ".git"));
  const r = fetchMember({ kind: "repo", path: tree, remote: null, main: false });
  assert.equal(r.ok, false);
  assert.match(r.error ?? "", /commondir/);
});

test("fetchMember: a linked tree's own entry still fetches (its commondir names its repository)", () => {
  const root = realTmp("nx-held-");
  memberBehind(root);
  const tree = path.join(root, "member-tree");
  ok(path.join(root, "member"), "worktree", "add", "-q", tree, "-b", "side");
  const r = fetchMember({ kind: "repo", path: tree, remote: null, main: false });
  assert.equal(r.ok, true, r.error);
});

const reftable = spawnSync("git", ["init", "-q", "--ref-format=reftable", realTmp("nx-held-rt-")]).status === 0;

test("fetchMember (5.5d review 4): a reftable repository's tables.list as a link is refused", { skip: reftable ? false : "this git has no reftable" }, () => {
  const root = realTmp("nx-held-");
  appWithOrigin(root);
  ok(root, "clone", "-q", "--ref-format=reftable", path.join(root, "origin.git"), path.join(root, "member"));
  const list = path.join(root, "member", ".git", "reftable", "tables.list");
  const copy = path.join(realTmp("nx-held-victim-"), "tables.list");
  fs.copyFileSync(list, copy);
  fs.rmSync(list);
  fs.symlinkSync(copy, list, "file");
  const before = fs.readFileSync(copy, "utf8");
  const r = fetchMember(member(root));
  assert.equal(r.ok, false);
  assert.match(r.error ?? "", /link/);
  assert.equal(fs.readFileSync(copy, "utf8"), before);
});

test("removeWorktree (5.5d review 8): a branch delete git refuses (a lock on the branch) is said, not dropped", () => {
  const root = realTmp("nx-held-");
  const m = newWorktree(appWithOrigin(root), "claude", { name: "t1", base: "here" });
  fs.writeFileSync(path.join(root, "app", ".git", "refs", "heads", `${m.branch}.lock`), "");
  const r = removeWorktree(m);
  assert.equal(r.removed, true, r.removed ? "" : r.why);
  assert.match(r.removed ? r.left ?? "" : "", new RegExp(`branch ${m.branch} stayed`));
});

// 5.5d second review: the repository git names, the commondir git reads, the repair's own tree, a registration
// checked as missing.

test("newWorktree (5.5d review H1): a checkout whose .git holds a commondir naming another repository makes no tree there", () => {
  const root = realTmp("nx-held-");
  const repo = appWithOrigin(root);
  const other = path.join(root, "other");
  ok(root, "clone", "-q", path.join(root, "origin.git"), other);
  const before = shot(path.join(other, ".git"));
  fs.writeFileSync(path.join(repo, ".git", "commondir"), path.join(other, ".git"));
  assert.throws(() => newWorktree(repo, "claude", { name: "t1", base: "here" }));
  assert.equal(shot(path.join(other, ".git")), before, "the other repository changed");
});

test("fetchMember (5.5d review H2): a linked tree's commondir with a trailing space names a different folder, and is refused", { skip: process.platform === "win32" ? "Windows names cannot end in a space" : false }, () => {
  const root = realTmp("nx-held-");
  memberBehind(root);
  const tree = path.join(root, "member-tree");
  ok(path.join(root, "member"), "worktree", "add", "-q", tree, "-b", "side");
  const common = path.join(root, "member", ".git");
  // The folder git would use: the name with its space, a copy of the common directory.
  fs.cpSync(common, `${common} `, { recursive: true });
  const before = shot(`${common} `);
  const admin = /^gitdir: (.+?)\s*$/m.exec(fs.readFileSync(path.join(tree, ".git"), "utf8"))![1]!;
  fs.writeFileSync(path.join(admin, "commondir"), `${common} \n`);
  const r = fetchMember({ kind: "repo", path: tree, remote: null, main: false });
  assert.equal(r.ok, false);
  assert.match(r.error ?? "", /commondir/);
  assert.equal(shot(`${common} `), before);
});

test("newWorktree (5.5d review H3): the new tree's .git swapped for a link before git records it is refused, and the link's target is not rewritten", () => {
  const root = realTmp("nx-held-");
  const repo = appWithOrigin(root);
  const decoy = path.join(realTmp("nx-held-victim-"), "gitfile");
  fs.writeFileSync(decoy, "gitdir: /nowhere\n");
  const at = path.join(repo, TREES_DIR, "t1", ".git");
  let did = false;
  stepped(() => {
    if (did) return;
    try {
      if (!fs.lstatSync(at).isFile()) return;
    } catch {
      return;
    }
    fs.rmSync(at);
    fs.symlinkSync(decoy, at, "file");
    did = true;
  }, () => {
    try {
      newWorktree(repo, "claude", { name: "t1", base: "here" });
    } catch {
      /* a refusal is the outcome asked for */
    }
  });
  assert.ok(did, "the tree's .git never appeared");
  assert.equal(fs.readFileSync(decoy, "utf8"), "gitdir: /nowhere\n");
});

test("removeWorktree (5.5d review H5): another folder put at the registration after removeWorktree checked it is never removed", () => {
  const root = realTmp("nx-held-");
  const m = newWorktree(appWithOrigin(root), "claude", { name: "t1", base: "here" });
  const admin = adminOf(m);
  let did = false;
  stepped(() => {
    if (did || !new Error().stack?.includes("dropTree")) return;
    fs.renameSync(admin, `${admin}.moved`);
    fs.mkdirSync(admin);
    fs.writeFileSync(path.join(admin, "theirs"), "theirs");
    did = true;
  }, () => {
    removeWorktree(m);
  });
  assert.ok(did);
  assert.equal(fs.readFileSync(path.join(admin, "theirs"), "utf8"), "theirs");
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
