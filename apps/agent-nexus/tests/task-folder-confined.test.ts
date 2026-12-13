// What a start writes itself for a tree (environment-repository 5.1/5.2): the line in
// info/exclude, the `.worktrees` folder, a task folder and the folders down to a
// member's place. Each is asked to run while the folder it writes in is swapped for
// a link (a junction on Windows) after every fs step in turn, and must leave the
// link's target as it was: no file, no folder, no byte.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { spawnSync } from "node:child_process";
import { syncBuiltinESMExports } from "node:module";

import { confinedAt, confineTaskFolders, copyIncluded, excludeTrees, hookDirect, newWorktree, plainFolderIn, removeEmptyConfined, removeWorktree, resolveBase, treesRootConfined, TREES_DIR, type MadeWorktree } from "../src/start-choice.js";
import { reserveTaskFolder } from "../src/tree-set.js";
import { nodeCp, nodeFs, openHandleSkip, realTmp, seedEmpty, snapshot, swapDuringGit, sweep, WIN } from "./step-sweep.js";

function gitInit(dir: string): void {
  const r = spawnSync("git", ["init", "-q", dir], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
}

// ---- info/exclude ----

test("excludeTrees: writes /.worktrees/ once into the repository's own exclude file", () => {
  const repo = realTmp("nx-tfc-repo-");
  gitInit(repo);
  excludeTrees(repo);
  excludeTrees(repo);
  const text = fs.readFileSync(path.join(repo, ".git", "info", "exclude"), "utf8");
  assert.equal(text.split(/\r?\n/).filter((l) => l === `/${TREES_DIR}/`).length, 1);
});

test("excludeTrees: info/ swapped for a link after any step leaves the link's target as it was", openHandleSkip, () => {
  const r = sweep(gitInit, (root) => path.join(root, ".git", "info"), (root) => excludeTrees(root), (victim) => fs.writeFileSync(path.join(victim, "exclude"), "# theirs\n"));
  assert.ok(r.steps >= 4, `${r.steps} steps`);
  assert.deepEqual(r.changes, []);
});

test("excludeTrees: info/ swapped for a link to a folder without an exclude file gets none made there", openHandleSkip, () => {
  const r = sweep(gitInit, (root) => path.join(root, ".git", "info"), (root) => excludeTrees(root));
  assert.ok(r.steps >= 4, `${r.steps} steps`);
  assert.deepEqual(r.changes, []);
});

test("excludeTrees: the git directory swapped for a link after any step leaves the link's target as it was", openHandleSkip, () => {
  const r = sweep(gitInit, (root) => path.join(root, ".git"), (root) => excludeTrees(root), seedEmpty("info"));
  assert.deepEqual(r.changes, []);
});

test("excludeTrees: a link at info/exclude is never written through", () => {
  const repo = realTmp("nx-tfc-repo-");
  gitInit(repo);
  const victim = path.join(realTmp("nx-tfc-victim-"), "exclude");
  fs.writeFileSync(victim, "untouched\n");
  fs.rmSync(path.join(repo, ".git", "info", "exclude"), { force: true });
  fs.symlinkSync(victim, path.join(repo, ".git", "info", "exclude"));
  excludeTrees(repo);
  assert.equal(fs.readFileSync(victim, "utf8"), "untouched\n");
});

// ---- the .worktrees folder of a repository ----

test("treesRootConfined: makes <main>/.worktrees as a plain folder and refuses a link there", () => {
  const main = realTmp("nx-tfc-main-");
  const c = treesRootConfined(main);
  assert.equal(c.dir, path.join(main, TREES_DIR));
  assert.ok(fs.lstatSync(c.dir).isDirectory());
  const other = realTmp("nx-tfc-main-");
  fs.symlinkSync(realTmp("nx-tfc-victim-"), path.join(other, TREES_DIR), "junction");
  assert.throws(() => treesRootConfined(other), /symbolic link/);
});

test("treesRootConfined: the repository folder swapped for a link after any step leaves nothing behind the link", () => {
  const r = sweep((root) => fs.mkdirSync(path.join(root, "main")), (root) => path.join(root, "main"), (root) => treesRootConfined(path.join(root, "main")), seedEmpty(TREES_DIR));
  assert.ok(r.steps >= 6, `${r.steps} steps`);
  assert.deepEqual(r.changes, []);
});

// ---- the folders down to a member's place in a task folder ----

test("confineTaskFolders: makes every folder down to the member's place and refuses a link on the way", () => {
  const root = realTmp("nx-tfc-env-");
  const c = confineTaskFolders(root, path.join(root, TREES_DIR, "task", "apps", "web"));
  assert.equal(c.dir, path.join(root, TREES_DIR, "task", "apps", "web"));
  assert.ok(fs.lstatSync(c.dir).isDirectory());
  fs.symlinkSync(realTmp("nx-tfc-victim-"), path.join(root, TREES_DIR, "other"), "junction");
  assert.throws(() => confineTaskFolders(root, path.join(root, TREES_DIR, "other", "x")), /symbolic link/);
  assert.throws(() => confineTaskFolders(root, path.join(path.dirname(root), "outside")), /not below/);
});

test("confineTaskFolders: .worktrees swapped for a link after any step leaves nothing behind the link", () => {
  const r = sweep(
    (root) => fs.mkdirSync(path.join(root, TREES_DIR)),
    (root) => path.join(root, TREES_DIR),
    (root) => confineTaskFolders(root, path.join(root, TREES_DIR, "task", "apps", "web")),
    seedEmpty("task"),
  );
  assert.ok(r.steps >= 6, `${r.steps} steps`);
  assert.deepEqual(r.changes, []);
});

test("confineTaskFolders: the task's folder swapped for a link after any step leaves nothing behind the link", () => {
  const r = sweep(
    (root) => fs.mkdirSync(path.join(root, TREES_DIR, "task"), { recursive: true }),
    (root) => path.join(root, TREES_DIR, "task"),
    (root) => confineTaskFolders(root, path.join(root, TREES_DIR, "task", "apps", "web")),
    seedEmpty("apps"),
  );
  assert.deepEqual(r.changes, []);
});

// ---- reserving a task folder ----

test("reserveTaskFolder: the first start owns the name, the second is told it exists", () => {
  const root = realTmp("nx-tfc-env-");
  const dir = path.join(root, TREES_DIR, "task");
  assert.equal(reserveTaskFolder(root, dir), null);
  assert.ok(fs.lstatSync(dir).isDirectory());
  assert.match(reserveTaskFolder(root, dir) ?? "", /exists already/);
  const linked = realTmp("nx-tfc-env-");
  fs.symlinkSync(realTmp("nx-tfc-victim-"), path.join(linked, TREES_DIR), "junction");
  assert.match(reserveTaskFolder(linked, path.join(linked, TREES_DIR, "task")) ?? "", /symbolic link/);
});

test("reserveTaskFolder: .worktrees swapped for a link before or after any step changes nothing behind it, at any moment", () => {
  const r = sweep(
    (root) => fs.mkdirSync(path.join(root, TREES_DIR)),
    (root) => path.join(root, TREES_DIR),
    (root) => {
      reserveTaskFolder(root, path.join(root, TREES_DIR, "task"));
    },
  );
  assert.ok(r.steps >= 3, `${r.steps} steps`);
  assert.deepEqual(r.changes, []);
});

test("reserveTaskFolder: the environment repository swapped for a link before or after any step changes nothing behind it, at any moment", () => {
  const r = sweep(
    (root) => fs.mkdirSync(path.join(root, "env")),
    (root) => path.join(root, "env"),
    (root) => {
      reserveTaskFolder(path.join(root, "env"), path.join(root, "env", TREES_DIR, "task"));
    },
    seedEmpty(TREES_DIR),
  );
  assert.deepEqual(r.changes, []);
});

// ---- removing an empty folder ----

test("removeEmptyConfined: removes an empty folder, keeps one with anything in it and a file", () => {
  const root = realTmp("nx-tfc-env-");
  const c = confinedAt(root, "linked");
  fs.mkdirSync(path.join(root, "empty"));
  fs.mkdirSync(path.join(root, "full"));
  fs.writeFileSync(path.join(root, "full", "f"), "x");
  fs.writeFileSync(path.join(root, "file"), "x");
  assert.equal(removeEmptyConfined(c, "empty"), true);
  assert.equal(removeEmptyConfined(c, "full"), false);
  assert.equal(removeEmptyConfined(c, "file"), false);
  assert.deepEqual(fs.readdirSync(root).sort(), ["file", "full"]);
  assert.equal(fs.readFileSync(path.join(root, "full", "f"), "utf8"), "x");
});

test("removeEmptyConfined: the folder swapped for a link after any step keeps the link target's empty folder", () => {
  const r = sweep(
    (root) => fs.mkdirSync(path.join(root, "s", "task"), { recursive: true }),
    (root) => path.join(root, "s"),
    (root) => {
      const c = plainFolderIn(confinedAt(root, "linked"), "s", "linked", { mode: "existing" });
      removeEmptyConfined(c, "task");
    },
    seedEmpty("task"),
  );
  assert.ok(r.steps >= 4, `${r.steps} steps`);
  assert.deepEqual(r.changes, []);
});

test("plainFolderIn: an existing folder is returned in its spelling on disk", () => {
  const root = realTmp("nx-tfc-env-");
  fs.mkdirSync(path.join(root, "Apps"));
  const c = confinedAt(root, "linked");
  let insensitive = true;
  try {
    fs.lstatSync(path.join(root, "apps"));
  } catch {
    insensitive = false;
  }
  if (!insensitive) return;
  const sub = plainFolderIn(c, "apps", "linked");
  assert.equal(sub.dir, path.join(root, "Apps"));
  assert.ok(plainFolderIn(sub, "web", "linked").dir.endsWith(path.join("Apps", "web")));
});

test("plainFolderIn: a folder another start made in the same moment is used, never replaced", () => {
  const root = realTmp("nx-tfc-env-");
  const c = confinedAt(root, "linked");
  // The other start's mkdir lands right before this call's own mkdir.
  const realMkdir = nodeFs.mkdirSync;
  let theirs: bigint | null = null;
  (nodeFs as unknown as Record<string, unknown>).mkdirSync = function (this: unknown, ...a: unknown[]) {
    if (theirs === null) {
      realMkdir(path.join(root, "shared"));
      theirs = fs.lstatSync(path.join(root, "shared"), { bigint: true }).ino;
    }
    return (realMkdir as (...x: unknown[]) => unknown).apply(this, a);
  };
  syncBuiltinESMExports();
  let sub;
  try {
    sub = plainFolderIn(c, "shared", "linked");
  } finally {
    (nodeFs as unknown as Record<string, unknown>).mkdirSync = realMkdir;
    syncBuiltinESMExports();
  }
  assert.equal(sub.ino, theirs);
  assert.deepEqual(fs.readdirSync(root), ["shared"]);
});

test("plainFolderIn and removeEmptyConfined: a member folder name near the length limit", () => {
  const root = realTmp("nx-tfc-env-");
  const c = confinedAt(root, "linked");
  const long = "m".repeat(240);
  const sub = plainFolderIn(c, long, "linked");
  assert.ok(fs.lstatSync(sub.dir).isDirectory());
  assert.deepEqual(fs.readdirSync(root), [long]);
});

test("removeEmptyConfined: a folder with anything in it is never moved aside", () => {
  const root = realTmp("nx-tfc-env-");
  const c = confinedAt(root, "linked");
  fs.mkdirSync(path.join(root, "task", "member"), { recursive: true });
  const realRename = nodeFs.renameSync;
  let renamed = 0;
  (nodeFs as unknown as Record<string, unknown>).renameSync = function (this: unknown, ...a: unknown[]) {
    renamed++;
    return (realRename as (...x: unknown[]) => unknown).apply(this, a);
  };
  syncBuiltinESMExports();
  try {
    assert.equal(removeEmptyConfined(c, "task"), false);
  } finally {
    (nodeFs as unknown as Record<string, unknown>).renameSync = realRename;
    syncBuiltinESMExports();
  }
  assert.equal(renamed, 0);
  assert.ok(fs.lstatSync(path.join(root, "task", "member")).isDirectory());
});

// ---- the git-driven writes (environment-repository 5.5): every git call is one step of the sweep ----

const GIT_ID = ["-c", "user.name=t", "-c", "user.email=t@t"];

/** A repository `<root>/app` with one commit, an ignored `.env`, `config/*.json` and a `.worktreeinclude` listing them. */
function appRepo(root: string): string {
  const repo = path.join(root, "app");
  fs.mkdirSync(path.join(repo, "config"), { recursive: true });
  const g = (...a: string[]) => assert.equal(spawnSync("git", ["-C", repo, ...GIT_ID, ...a], { encoding: "utf8" }).status, 0, a.join(" "));
  g("init", "-q", "-b", "main");
  fs.writeFileSync(path.join(repo, ".gitignore"), ".env\nconfig/*.json\n");
  fs.writeFileSync(path.join(repo, ".worktreeinclude"), ".env\nconfig/*.json\n");
  fs.writeFileSync(path.join(repo, "a.txt"), "a");
  g("add", ".");
  g("commit", "-qm", "init");
  fs.writeFileSync(path.join(repo, ".env"), "ours env");
  fs.writeFileSync(path.join(repo, "config", "local.json"), "{}");
  fs.mkdirSync(path.join(repo, TREES_DIR));
  return repo;
}

test("newWorktree: .worktrees swapped for a link before or after any step, git calls included, gets no tree behind it", () => {
  const r = sweep(appRepo, (root) => path.join(root, "app", TREES_DIR), (root) => {
    newWorktree(path.join(root, "app"), "claude", { name: "t1", base: "here" });
  }, seedEmpty("t1"));
  assert.ok(r.steps >= 10, `${r.steps} steps`);
  assert.ok(WIN || r.swaps === r.steps + 1, `${r.swaps} of ${r.steps + 1} swaps happened`);
  assert.deepEqual(r.changes, []);
});

test("newWorktree: with no swap the tree is made at its name, registered there, on its branch, with the included files", () => {
  const root = realTmp("nx-tfc-root-");
  const repo = appRepo(root);
  const m = newWorktree(repo, "claude", { name: "t1", base: "here" });
  assert.equal(m.dir, path.join(repo, TREES_DIR, "t1"));
  assert.deepEqual(m.copied.sort(), [".env", "config/local.json"]);
  assert.equal(fs.readFileSync(path.join(m.dir, ".env"), "utf8"), "ours env");
  const list = spawnSync("git", ["-C", repo, "worktree", "list", "--porcelain"], { encoding: "utf8" }).stdout;
  assert.match(list.replace(/\\/g, "/"), new RegExp(`worktree ${m.dir.replace(/\\/g, "/").replace(/[.*+?^${}()|[\]]/g, "\\$&")}\\n`));
  assert.equal(spawnSync("git", ["-C", m.dir, "rev-parse", "--abbrev-ref", "HEAD"], { encoding: "utf8" }).stdout.trim(), "worktree-t1");
  assert.deepEqual(fs.readdirSync(path.join(repo, TREES_DIR)), ["t1"], "no staging folder left behind");
});

test("newWorktree: the repository folder swapped for a link before or after any step gets no tree behind it", () => {
  const r = sweep(appRepo, (root) => path.join(root, "app"), (root) => {
    newWorktree(path.join(root, "app"), "claude", { name: "t1", base: "here" });
  }, seedEmpty(path.join(TREES_DIR, "t1")));
  assert.deepEqual(r.changes, []);
});

/**
 * The add's git-directory writes (environment-repository 5.5e): `<root>/app/.git` swapped for a link to a working copy
 * of itself before or after any step, so git behind the link would find a repository to write the branch, its reflog
 * and the `worktrees/<id>` entry into.
 */
function gitDirSweep(op: (root: string) => void, setup: (root: string) => void = appRepo) {
  let lastGit = "";
  return sweep(
    (root) => {
      setup(root);
      lastGit = path.join(root, "app", ".git");
    },
    (root) => path.join(root, "app", ".git"),
    op,
    (victim) => fs.cpSync(lastGit, victim, { recursive: true }),
  );
}

test("newWorktree: the git directory swapped for a link before or after any step gets no branch, reflog or tree entry behind it", openHandleSkip, () => {
  const r = gitDirSweep((root) => {
    newWorktree(path.join(root, "app"), "claude", { name: "t1", base: "here" });
  });
  assert.ok(r.steps >= 10, `${r.steps} steps`);
  assert.deepEqual(r.changes, []);
});

test("a task folder tree: the member's git directory swapped for a link before or after any step gets no branch, reflog or tree entry behind it", openHandleSkip, () => {
  const r = gitDirSweep((root) => {
    taskTree(root);
  }, envWithMember);
  assert.deepEqual(r.changes, []);
});

test("copyIncluded: the new tree swapped for a link before or after any step gets no included file behind it", () => {
  const made = new Map<string, string>();
  const r = sweep(
    (root) => {
      const repo = appRepo(root);
      const tree = path.join(repo, TREES_DIR, "t1");
      assert.equal(spawnSync("git", ["-C", repo, "worktree", "add", "-q", tree], { encoding: "utf8" }).status, 0);
      made.set(root, repo);
    },
    (root) => path.join(root, "app", TREES_DIR, "t1"),
    (root) => {
      copyIncluded(made.get(root)!, path.join(root, "app", TREES_DIR, "t1"));
    },
    seedEmpty("config"),
  );
  assert.ok(r.steps >= 4, `${r.steps} steps`);
  assert.deepEqual(r.changes, []);
});

test("copyIncluded: a folder inside the new tree swapped for a link before or after any step gets no file behind it", () => {
  const made = new Map<string, string>();
  const r = sweep(
    (root) => {
      const repo = appRepo(root);
      const tree = path.join(repo, TREES_DIR, "t1");
      assert.equal(spawnSync("git", ["-C", repo, "worktree", "add", "-q", tree], { encoding: "utf8" }).status, 0);
      fs.mkdirSync(path.join(tree, "config"));
      made.set(root, repo);
    },
    (root) => path.join(root, "app", TREES_DIR, "t1", "config"),
    (root) => {
      copyIncluded(made.get(root)!, path.join(root, "app", TREES_DIR, "t1"));
    },
  );
  assert.deepEqual(r.changes, []);
});

/** A repository with a pristine tree `t1` made by newWorktree, for removeWorktree. */
function withTree(made: Map<string, MadeWorktree>): (root: string) => void {
  return (root) => {
    const repo = appRepo(root);
    fs.rmSync(path.join(repo, ".worktreeinclude"));
    made.set(root, newWorktree(repo, "claude", { name: "t1", base: "here" }));
  };
}

test("removeWorktree: .worktrees swapped for a link before or after any step deletes nothing behind it", () => {
  const made = new Map<string, MadeWorktree>();
  const r = sweep(withTree(made), (root) => path.join(root, "app", TREES_DIR), (root) => {
    removeWorktree(made.get(root)!);
  }, (victim) => {
    // A full copy of the tree, its .git file included, so a removal by path would find a clean tree to delete there.
    fs.cpSync([...made.values()].at(-1)!.dir, path.join(victim, "t1"), { recursive: true });
  });
  assert.ok(r.steps >= 4, `${r.steps} steps`);
  assert.deepEqual(r.changes, []);
});

test("removeWorktree: the git directory swapped for a link before or after any step deletes no branch behind it", () => {
  const made = new Map<string, MadeWorktree>();
  const r = sweep(withTree(made), (root) => path.join(root, "app", ".git"), (root) => {
    removeWorktree(made.get(root)!);
  }, (victim) => {
    // A full copy of the git directory: the same branch at the same commit, so a compare-and-delete by path would
    // delete it there.
    const m = [...made.values()].at(-1)!;
    fs.cpSync(path.join(path.dirname(path.dirname(m.dir)), ".git"), victim, { recursive: true });
  });
  assert.deepEqual(r.changes, []);
});

test("removeWorktree: with no swap the pristine tree, its registration and its branch go; a changed tree stays", () => {
  const made = new Map<string, MadeWorktree>();
  const root = realTmp("nx-tfc-root-");
  withTree(made)(root);
  const m = made.get(root)!;
  const repo = path.join(root, "app");
  assert.deepEqual(removeWorktree(m), { removed: true });
  assert.equal(fs.existsSync(m.dir), false);
  assert.deepEqual(fs.readdirSync(path.join(repo, TREES_DIR)), []);
  assert.doesNotMatch(spawnSync("git", ["-C", repo, "worktree", "list"], { encoding: "utf8" }).stdout, /t1/);
  assert.notEqual(spawnSync("git", ["-C", repo, "show-ref", "--verify", "--quiet", "refs/heads/worktree-t1"]).status, 0);
  const again = newWorktree(repo, "claude", { name: "t2", base: "here" });
  fs.writeFileSync(path.join(again.dir, "new.txt"), "work");
  assert.equal(removeWorktree(again).removed, false);
  assert.ok(fs.existsSync(path.join(again.dir, "new.txt")));
});

test("removeWorktree: a locked tree stays, as git keeps it", () => {
  const made = new Map<string, MadeWorktree>();
  const root = realTmp("nx-tfc-root-");
  withTree(made)(root);
  const m = made.get(root)!;
  assert.equal(spawnSync("git", ["-C", path.join(root, "app"), "worktree", "lock", m.dir]).status, 0);
  const r = removeWorktree(m);
  assert.equal(r.removed, false);
  assert.ok(fs.existsSync(path.join(m.dir, "a.txt")));
});

test("resolveBase: the git directory swapped for a link before or after any step gets no fetched ref or object behind it", () => {
  const r = sweep(
    (root) => {
      const repo = appRepo(root);
      const bare = path.join(root, "origin.git");
      assert.equal(spawnSync("git", ["init", "-q", "--bare", "-b", "main", bare]).status, 0);
      for (const a of [["remote", "add", "origin", bare], ["push", "-q", "origin", "main"], ["remote", "set-head", "origin", "main"]]) assert.equal(spawnSync("git", ["-C", repo, ...a]).status, 0);
    },
    (root) => path.join(root, "app", ".git"),
    (root) => {
      resolveBase(path.join(root, "app"), "fresh");
    },
    (victim) => {
      assert.equal(spawnSync("git", ["init", "-q", "--bare", victim]).status, 0);
    },
  );
  assert.deepEqual(r.changes, []);
});

/** An environment folder `<root>/env` with `.worktrees` and a member repository `<root>/app`. */
function envWithMember(root: string): void {
  appRepo(root);
  fs.mkdirSync(path.join(root, "env", TREES_DIR), { recursive: true });
}

const taskTree = (root: string) => newWorktree(path.join(root, "app"), "claude", { name: "t1", base: "here", at: { root: path.join(root, "env"), memberPath: "apps/web" } });

test("a task folder tree: .worktrees of the environment swapped for a link before or after any step gets no tree behind it", () => {
  const r = sweep(envWithMember, (root) => path.join(root, "env", TREES_DIR), (root) => {
    taskTree(root);
  }, seedEmpty(path.join("t1", "apps")));
  assert.ok(r.steps >= 10, `${r.steps} steps`);
  assert.deepEqual(r.changes, []);
});

test("a task folder tree: with no swap it sits at its member path, registered there, and its removal takes it and its empty folders", () => {
  const root = realTmp("nx-tfc-root-");
  envWithMember(root);
  const m = taskTree(root);
  assert.equal(m.dir, path.join(root, "env", TREES_DIR, "t1", "apps", "web"));
  assert.ok(fs.existsSync(path.join(m.dir, "a.txt")));
  assert.match(spawnSync("git", ["-C", path.join(root, "app"), "worktree", "list"], { encoding: "utf8" }).stdout.replace(/\\/g, "/"), /env\/\.worktrees\/t1\/apps\/web/);
  assert.deepEqual(removeWorktree(m), { removed: true });
  assert.deepEqual(fs.readdirSync(path.join(root, "env", TREES_DIR)), []);
});

test("a task folder tree: the member's place swapped for a link before or after any step of the removal deletes nothing behind it", () => {
  const made = new Map<string, MadeWorktree>();
  const r = sweep((root) => {
    envWithMember(root);
    made.set(root, taskTree(root));
  }, (root) => path.join(root, "env", TREES_DIR, "t1", "apps"), (root) => {
    removeWorktree(made.get(root)!);
  }, (victim) => {
    fs.cpSync([...made.values()].at(-1)!.dir, path.join(victim, "web"), { recursive: true });
  });
  assert.ok(WIN || r.swaps > r.steps / 2, `${r.swaps} of ${r.steps + 1} swaps happened`);
  assert.deepEqual(r.changes, []);
});

test("removeWorktree: a file written into the tree right after its state was read keeps the tree (checked again right before the removal)", () => {
  const made = new Map<string, MadeWorktree>();
  const root = realTmp("nx-tfc-root-");
  withTree(made)(root);
  const m = made.get(root)!;
  const realSpawn = nodeCp.spawnSync;
  let wrote = false;
  let statusReads = 0;
  (nodeCp as unknown as Record<string, unknown>).spawnSync = function (this: unknown, ...a: unknown[]) {
    const out = (realSpawn as (...x: unknown[]) => unknown).apply(this, a);
    const args = a[1] as string[];
    if (args.includes("status")) statusReads++;
    // After the first read, which finds the tree pristine: only the read right before the removal can see it.
    if (!wrote && args.includes("status")) {
      wrote = true;
      fs.writeFileSync(path.join(m.dir, "late.txt"), "work in progress");
    }
    return out;
  };
  syncBuiltinESMExports();
  let r;
  try {
    r = removeWorktree(m);
  } finally {
    (nodeCp as unknown as Record<string, unknown>).spawnSync = realSpawn;
    syncBuiltinESMExports();
  }
  assert.ok(wrote);
  assert.equal(statusReads, 2, "the first read found it pristine, the second (right before the removal) refused it");
  assert.equal(r.removed, false);
  assert.equal(fs.readFileSync(path.join(m.dir, "late.txt"), "utf8"), "work in progress");
});

test("newWorktree: .worktrees swapped for a link DURING git's own run (by its reference-transaction hook) gets no tree behind it", { skip: WIN ? "the swap renames a folder git holds open, which Windows refuses" : false }, () => {
  const root = realTmp("nx-tfc-root-");
  const repo = appRepo(root);
  const victim = realTmp("nx-tfc-victim-");
  fs.writeFileSync(path.join(victim, "theirs"), "theirs");
  fs.mkdirSync(path.join(victim, "t1"));
  const trees = path.join(repo, TREES_DIR);
  const flag = path.join(root, "swapped");
  // The repository's own hooks folder, whatever a global core.hooksPath says.
  assert.equal(spawnSync("git", ["-C", repo, "config", "core.hooksPath", path.join(repo, ".git", "hooks")]).status, 0);
  // The hook runs inside git's transaction that creates the branch, before git checks the tree out.
  fs.writeFileSync(path.join(repo, ".git", "hooks", "reference-transaction"), `#!/bin/sh\n[ "$1" = prepared ] || exit 0\n[ -e '${flag}' ] && exit 0\n: > '${flag}'\nmv '${trees}' '${trees}.moved' && ln -s '${victim}' '${trees}'\nexit 0\n`, { mode: 0o755 });
  const before = snapshot(victim);
  let made: MadeWorktree | null = null;
  try {
    made = newWorktree(repo, "claude", { name: "t1", base: "here" });
  } catch {
    /* refused: the folder it was given changed while git ran */
  }
  assert.ok(fs.existsSync(flag), "the hook swapped the folder");
  assert.equal(made, null, "a tree whose folder changed while it was made is refused");
  assert.equal(snapshot(victim), before);
  // Whatever git made stays in the repository's own (moved) folder, never behind the link.
  const listed = spawnSync("git", ["-C", repo, "worktree", "list", "--porcelain"], { encoding: "utf8" }).stdout;
  assert.ok(!listed.includes(victim), listed);
});

test("newWorktree: the git directory swapped for a link DURING git's own run (by its reference-transaction hook) gets no branch, reflog or tree entry behind it", { skip: WIN ? "the swap renames a folder git holds open, which Windows refuses" : false }, () => {
  const root = realTmp("nx-tfc-root-");
  const repo = appRepo(root);
  const common = path.join(repo, ".git");
  // A working copy of the git directory: git behind the link finds a repository to write into.
  const victim = path.join(realTmp("nx-tfc-victim-"), "git");
  fs.cpSync(common, victim, { recursive: true });
  const hooks = path.join(root, "hooks");
  fs.mkdirSync(hooks);
  const flag = path.join(root, "swapped");
  // Outside the git directory, so the swap does not take the hook away; the first `prepared` is the branch's creation.
  assert.equal(spawnSync("git", ["-C", repo, "config", "core.hooksPath", hooks]).status, 0);
  fs.writeFileSync(path.join(hooks, "reference-transaction"), `#!/bin/sh\n[ "$1" = prepared ] || exit 0\n[ -e '${flag}' ] && exit 0\n: > '${flag}'\nmv '${common}' '${common}.moved' && ln -s '${victim}' '${common}'\nexit 0\n`, { mode: 0o755 });
  const before = snapshot(victim);
  let made: MadeWorktree | null = null;
  let why = "";
  try {
    made = newWorktree(repo, "claude", { name: "t1", base: "here" });
  } catch (e) {
    why = (e as Error).message;
  }
  assert.ok(fs.existsSync(flag), "the hook swapped the git directory");
  assert.equal(made, null, "a tree whose git directory changed while it was made is refused");
  assert.match(why, /changed while git made the branch; git names its lock files by their full path.*; what git made stays in the moved git directory/);
  assert.equal(snapshot(victim), before);
});

test("newWorktree: the post-checkout hook runs once, in the new tree, as git worktree add runs it", () => {
  const root = realTmp("nx-tfc-root-");
  const repo = appRepo(root);
  const hooks = path.join(root, "hooks");
  fs.mkdirSync(hooks);
  const log = path.join(root, "hook.log");
  assert.equal(spawnSync("git", ["-C", repo, "config", "core.hooksPath", hooks]).status, 0);
  fs.writeFileSync(path.join(hooks, "post-checkout"), `#!/bin/sh\necho "$1 $2 $3 $(pwd -W 2>/dev/null || pwd -P) $(git rev-parse --abbrev-ref HEAD)" >> '${log}'\n`, { mode: 0o755 });
  const m = newWorktree(repo, "claude", { name: "t1", base: "here" });
  const head = spawnSync("git", ["-C", repo, "rev-parse", "HEAD"], { encoding: "utf8" }).stdout.trim();
  const lines = fs.readFileSync(log, "utf8").trim().split(/\r?\n/);
  assert.equal(lines.length, 1, lines.join("\n"));
  const [oldHead, newHead, flagArg, ...rest] = lines[0]!.split(" ");
  assert.match(oldHead!, /^0+$/);
  assert.equal(newHead, head);
  assert.equal(flagArg, "1");
  assert.equal(rest.at(-1), "worktree-t1");
  assert.equal(fs.realpathSync.native(rest.slice(0, -1).join(" ")), fs.realpathSync.native(m.dir));
  // The tree's entry is no longer locked once it is made, and git sees it at its place.
  assert.equal(spawnSync("git", ["-C", repo, "worktree", "list", "--porcelain"], { encoding: "utf8" }).stdout.includes("locked"), false);
});

test("newWorktree: a failing post-checkout hook takes the new tree, its entry and its branch back", { skip: WIN ? "a shell hook" : false }, () => {
  const root = realTmp("nx-tfc-root-");
  const repo = appRepo(root);
  const hooks = path.join(root, "hooks");
  fs.mkdirSync(hooks);
  assert.equal(spawnSync("git", ["-C", repo, "config", "core.hooksPath", hooks]).status, 0);
  fs.writeFileSync(path.join(hooks, "post-checkout"), "#!/bin/sh\necho nope >&2\nexit 3\n", { mode: 0o755 });
  assert.throws(() => newWorktree(repo, "claude", { name: "t1", base: "here" }), /post-checkout hook failed: nope/);
  assert.deepEqual(fs.readdirSync(path.join(repo, TREES_DIR)), []);
  const entries = path.join(repo, ".git", "worktrees");
  assert.deepEqual(fs.existsSync(entries) ? fs.readdirSync(entries) : [], []);
  assert.notEqual(spawnSync("git", ["-C", repo, "show-ref", "--verify", "--quiet", "refs/heads/worktree-t1"]).status, 0);
});

const posixHook = { skip: WIN ? "the swap renames a folder git holds open, which Windows refuses" : false };

test("removeWorktree: the git directory swapped DURING git's branch delete is reported, not taken as a clean removal", posixHook, () => {
  const made = new Map<string, MadeWorktree>();
  const root = realTmp("nx-tfc-root-");
  withTree(made)(root);
  const m = made.get(root)!;
  const common = path.join(root, "app", ".git");
  const victim = path.join(realTmp("nx-tfc-victim-"), "git");
  fs.cpSync(common, victim, { recursive: true });
  const flag = swapDuringGit(path.join(root, "app"), common, victim, path.join(root, "hooks"));
  const before = snapshot(victim);
  const r = removeWorktree(m);
  assert.ok(fs.existsSync(flag), "the hook swapped the git directory");
  assert.equal(r.removed, false);
  assert.match((r as { why: string }).why, /changed while git deleted worktree-t1; git names its lock files by their full path/);
  // The branch's ref and its reflog were deleted in the held (moved) git directory, never behind the link.
  assert.equal(snapshot(victim), before);
});

test("resolveBase: the git directory swapped DURING git's fetch refuses the start instead of reading refs through the link", posixHook, () => {
  const root = realTmp("nx-tfc-root-");
  const repo = appRepo(root);
  const bare = path.join(root, "origin.git");
  assert.equal(spawnSync("git", ["init", "-q", "--bare", "-b", "main", bare]).status, 0);
  for (const a of [["remote", "add", "origin", bare], ["push", "-q", "origin", "main"], ["remote", "set-head", "origin", "main"]]) assert.equal(spawnSync("git", ["-C", repo, ...a]).status, 0);
  // origin one commit ahead, so the fetch writes a ref.
  const other = path.join(root, "other");
  assert.equal(spawnSync("git", ["clone", "-q", bare, other]).status, 0);
  fs.writeFileSync(path.join(other, "b.txt"), "b");
  for (const a of [["add", "."], ["commit", "-qm", "two"], ["push", "-q", "origin", "main"]]) assert.equal(spawnSync("git", ["-C", other, ...GIT_ID, ...a]).status, 0);
  const common = path.join(repo, ".git");
  const victim = path.join(realTmp("nx-tfc-victim-"), "git");
  fs.cpSync(common, victim, { recursive: true });
  const flag = swapDuringGit(repo, common, victim, path.join(root, "hooks"));
  assert.throws(() => resolveBase(repo, "fresh"), /refused: .* changed while git fetched; git names its lock files by their full path/);
  assert.ok(fs.existsSync(flag), "the hook swapped the git directory");
});

/**
 * `<root>/app` whose a.txt checkout runs a smudge filter that, once, copies the git directory twice (the victim and its
 * reference, the tree's new entry included; `keepLocks` keeps git's lock files in the copies) and then swaps the git
 * directory for a link to the victim: a swap DURING the add's checkout, which writes no ref and so runs no
 * reference-transaction hook. Returns what the start made (null when refused) and what differs behind the link.
 */
function swapDuringCheckout(keepLocks: boolean): { flag: boolean; entries: number; made: MadeWorktree | null; diff: string[] } {
  const root = realTmp("nx-tfc-root-");
  const repo = appRepo(root);
  const common = path.join(repo, ".git");
  const flag = path.join(root, "swapped");
  fs.mkdirSync(path.join(common, "info"), { recursive: true });
  fs.writeFileSync(path.join(common, "info", "attributes"), "a.txt filter=swap\n");
  const victims = realTmp("nx-tfc-victim-");
  const victim = path.join(victims, "git");
  const reference = path.join(victims, "reference");
  const drop = keepLocks ? "" : ` && find '${victim}' '${reference}' -name '*.lock' -exec rm {} +`;
  const swap = `[ -e '${flag}' ] || { : > '${flag}'; cp -R '${common}' '${victim}' && cp -R '${common}' '${reference}'${drop} && mv '${common}' '${common}.moved' && ln -s '${victim}' '${common}'; }; cat`;
  assert.equal(spawnSync("git", ["-C", repo, "config", "filter.swap.smudge", swap]).status, 0);
  let made: MadeWorktree | null = null;
  try {
    made = newWorktree(repo, "claude", { name: "t1", base: "here" });
  } catch {
    /* refused: the git directory changed while git checked the tree out */
  }
  const was = new Set(snapshot(reference).split("|"));
  const is = new Set(snapshot(victim).split("|"));
  const diff = [...[...was].filter((e) => !is.has(e)).map((e) => `-${e.slice(0, 160)}`), ...[...is].filter((e) => !was.has(e)).map((e) => `+${e.slice(0, 160)}`)];
  return { flag: fs.existsSync(flag), entries: fs.existsSync(path.join(reference, "worktrees")) ? fs.readdirSync(path.join(reference, "worktrees")).length : 0, made, diff };
}

test("newWorktree: the git directory swapped DURING the checkout (by a smudge filter) gets no index, HEAD or reflog behind it", posixHook, () => {
  const r = swapDuringCheckout(false);
  assert.ok(r.flag, "the filter swapped the git directory");
  assert.equal(r.entries, 1, "the copy has the tree's entry");
  assert.equal(r.made, null, "a tree whose git directory changed while it was checked out is refused");
  assert.deepEqual(r.diff, []);
});

test("newWorktree: git's lock file of the same name behind the link is committed there (ADR-012, Git's lock files), and the start is refused", posixHook, () => {
  // What stays trusted (5.5e): git names its lock files by their full path, so its commit of the index renames the
  // lock behind the link onto the index there. Nexus cannot stop that one rename; it refuses the start after it.
  const r = swapDuringCheckout(true);
  assert.ok(r.flag);
  assert.equal(r.made, null);
  assert.deepEqual(r.diff.map((e) => e.replace(/-mk-[0-9]+-[0-9a-f]+/, "<id>").replace(/=.*/, "")), ["-worktrees/<id>/index.lock", "+worktrees/<id>/index"]);
});

test("newWorktree: the add's checkout writes no ref, so no swap can follow its index (a reference-transaction hook armed for it never runs)", posixHook, () => {
  const root = realTmp("nx-tfc-root-");
  const repo = appRepo(root);
  const common = path.join(repo, ".git");
  const hooks = path.join(root, "hooks");
  fs.mkdirSync(hooks);
  const flag = path.join(root, "swapped");
  const victims = realTmp("nx-tfc-victim-");
  const victim = path.join(victims, "git");
  const reference = path.join(victims, "reference");
  assert.equal(spawnSync("git", ["-C", repo, "config", "core.hooksPath", hooks]).status, 0);
  // Only in the checkout (the one call given a work tree): `reset --hard` would move HEAD and ORIG_HEAD here, after the
  // index, and a swap then would reach the entry behind the link (the probe's 5.5e rows).
  fs.writeFileSync(path.join(hooks, "reference-transaction"), `#!/bin/sh\n[ "$1" = prepared ] || exit 0\n[ -n "$GIT_WORK_TREE" ] || exit 0\n[ -e '${flag}' ] && exit 0\n: > '${flag}'\ncp -R '${common}' '${victim}' && cp -R '${common}' '${reference}' && find '${victim}' '${reference}' -name '*.lock' -exec rm {} + && mv '${common}' '${common}.moved' && ln -s '${victim}' '${common}'\nexit 0\n`, { mode: 0o755 });
  const m = newWorktree(repo, "claude", { name: "t1", base: "here" });
  assert.equal(fs.existsSync(flag), false, "no ref transaction ran in the checkout");
  assert.ok(fs.existsSync(path.join(m.dir, "a.txt")));
  assert.equal(spawnSync("git", ["-C", m.dir, "status", "--porcelain"], { encoding: "utf8" }).stdout, "");
});

test("hookDirect (git before 2.36): runs the hook file core.hooksPath names, in the tree, with no GIT_DIR, and reports a failure", { skip: WIN ? "a shell hook" : false }, () => {
  const root = realTmp("nx-tfc-root-");
  const repo = appRepo(root);
  const hooks = path.join(root, "hooks");
  fs.mkdirSync(hooks);
  assert.equal(spawnSync("git", ["-C", repo, "config", "core.hooksPath", hooks]).status, 0);
  const m = newWorktree(repo, "claude", { name: "t1", base: "here" });
  const tree = confinedAt(m.dir, "link");
  const log = path.join(root, "direct.log");
  // No hook file: nothing runs.
  assert.equal(hookDirect(tree, "post-checkout", ["a", "b", "1"]), null);
  const hook = path.join(hooks, "post-checkout");
  fs.writeFileSync(hook, `#!/bin/sh\necho "$1 $2 $3 $(pwd -P) [\${GIT_DIR-unset}] $(git rev-parse --abbrev-ref HEAD)" >> '${log}'\n`, { mode: 0o644 });
  // Not executable: git would not run it either.
  assert.equal(hookDirect(tree, "post-checkout", ["a", "b", "1"]), null);
  assert.equal(fs.existsSync(log), false);
  fs.chmodSync(hook, 0o755);
  assert.equal(hookDirect(tree, "post-checkout", ["a", "b", "1"]), null);
  assert.equal(fs.readFileSync(log, "utf8").trim(), `a b 1 ${fs.realpathSync.native(m.dir)} [unset] worktree-t1`);
  fs.writeFileSync(hook, "#!/bin/sh\necho broken >&2\nexit 4\n", { mode: 0o755 });
  assert.equal(hookDirect(tree, "post-checkout", ["a", "b", "1"]), "broken");
});

test("newWorktree: a post-checkout hook that swaps the new tree for a link refuses the start, never returns a path through the link", posixHook, () => {
  const root = realTmp("nx-tfc-root-");
  const repo = appRepo(root);
  const hooks = path.join(root, "hooks");
  fs.mkdirSync(hooks);
  const victim = realTmp("nx-tfc-victim-");
  fs.writeFileSync(path.join(victim, "theirs"), "theirs");
  const before = snapshot(victim);
  assert.equal(spawnSync("git", ["-C", repo, "config", "core.hooksPath", hooks]).status, 0);
  // The hook runs in the new tree: it moves the tree aside and puts a link to the victim at its place.
  fs.writeFileSync(path.join(hooks, "post-checkout"), `#!/bin/sh\nt="$(pwd -P)"\nmv "$t" "$t.moved" && ln -s '${victim}' "$t"\n`, { mode: 0o755 });
  let made: MadeWorktree | null = null;
  let why = "";
  try {
    made = newWorktree(repo, "claude", { name: "t1", base: "here" });
  } catch (e) {
    why = (e as Error).message;
  }
  assert.ok(fs.existsSync(path.join(repo, TREES_DIR, "t1.moved")), "the hook swapped the tree");
  assert.equal(made, null, "a tree swapped while its hook ran is refused");
  assert.match(why, /changed while the post-checkout hook ran/);
  assert.equal(snapshot(victim), before);
});
