// What a start writes itself for a tree (environment-repository 5.1/5.2): the line in
// info/exclude, the `.worktrees` folder, a task folder and the folders down to a
// member's place. Each is asked to run while the folder it writes in is swapped for
// a link (a junction on Windows) after every fs step in turn, and must leave the
// link's target as it was: no file, no folder, no byte.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawnSync } from "node:child_process";
import { createRequire, syncBuiltinESMExports } from "node:module";

import { confinedAt, confineTaskFolders, copyIncluded, excludeTrees, newWorktree, plainFolderIn, removeEmptyConfined, removeWorktree, resolveBase, treesRootConfined, TREES_DIR, type MadeWorktree } from "../src/start-choice.js";
import { reserveTaskFolder } from "../src/tree-set.js";

const nodeFs = createRequire(import.meta.url)("node:fs") as typeof fs;
const nodeCp = createRequire(import.meta.url)("node:child_process") as typeof import("node:child_process");
const realTmp = (prefix: string) => fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
const WIN = process.platform === "win32";

const WATCHED = ["lstatSync", "statSync", "mkdirSync", "rmdirSync", "readdirSync", "readFileSync", "openSync", "fstatSync", "writeSync", "ftruncateSync", "closeSync", "appendFileSync", "rmSync", "renameSync", "unlinkSync", "copyFileSync", "chmodSync", "writeFileSync"] as const;

/**
 * Runs `fn`, calling `after(i)` right after the i-th call to a watched fs function, or to `spawnSync` (each git call
 * is one step), returns or throws. Returns how many there were.
 */
function stepped(after: (i: number) => void, fn: () => void): number {
  const saved = new Map<string, unknown>(WATCHED.map((k) => [k, nodeFs[k]]));
  const savedNative = nodeFs.realpathSync.native;
  const savedSpawn = nodeCp.spawnSync;
  let i = 0;
  let inside = false;
  const wrap = <F extends (...a: never[]) => unknown>(real: F): F =>
    function (this: unknown, ...a: Parameters<F>) {
      try {
        return real.apply(this, a);
      } finally {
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
  (nodeCp as unknown as Record<string, unknown>).spawnSync = wrap(savedSpawn as (...a: never[]) => unknown);
  syncBuiltinESMExports();
  try {
    fn();
  } finally {
    for (const k of WATCHED) (nodeFs as unknown as Record<string, unknown>)[k] = saved.get(k);
    nodeFs.realpathSync.native = savedNative;
    (nodeCp as unknown as Record<string, unknown>).spawnSync = savedSpawn;
    syncBuiltinESMExports();
  }
  return i;
}

/** Every file with its bytes and every folder below `dir`: an empty folder made there counts as a change. */
function snapshot(dir: string): string {
  const out: string[] = [];
  const walk = (d: string) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      const rel = path.relative(dir, p);
      if (e.isDirectory()) {
        out.push(`${rel}/`);
        walk(p);
      } else out.push(`${rel}=${fs.readFileSync(p, "utf8")}`);
    }
  };
  walk(dir);
  return out.sort().join("|");
}

/** On Windows a folder held as a working directory, or a folder above it, cannot be renamed: the protection there. */
const refusedOnWindows = (e: unknown) => WIN && ["EPERM", "EBUSY", "EACCES"].includes((e as NodeJS.ErrnoException).code ?? "");

/** Swaps `folder` for a link to `elsewhere`; false when Windows refused (the folder is held) or the operation already removed it. */
function swapForLink(folder: string, elsewhere: string): boolean {
  try {
    nodeFs.renameSync(folder, `${folder}.moved`);
  } catch (e) {
    if (refusedOnWindows(e) || (e as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw e;
  }
  nodeFs.symlinkSync(elsewhere, folder, "junction");
  return true;
}

/**
 * Runs `op` once plainly to count its steps, then once before step 1 (k = 0) and once per step k with `swapped(root)`
 * replaced by a link to a victim folder right after step k, and looks at the victim right after the swap and after
 * every later step, not only at the end: a file or folder that was there for a moment and taken back counts. Returns
 * every observation in which the victim differed from what it was before.
 */
function sweep(setup: (root: string) => void, swapped: (root: string) => string, op: (root: string) => void, victimSeed: (victim: string) => void = () => {}): { steps: number; acted: number[]; changes: string[]; swaps: number } {
  const plainRoot = realTmp("nx-tfc-root-");
  setup(plainRoot);
  const steps = stepped(() => {}, () => op(plainRoot));
  const acted: number[] = [];
  const changes: string[] = [];
  let swaps = 0;
  for (let k = 0; k <= steps; k++) {
    const root = realTmp("nx-tfc-root-");
    const victim = realTmp("nx-tfc-victim-");
    setup(root);
    fs.writeFileSync(path.join(victim, "theirs"), "theirs");
    victimSeed(victim);
    const before = snapshot(victim);
    let did = false;
    let swapFailed: unknown = null;
    const look = (when: string) => {
      const now = snapshot(victim);
      if (now !== before) {
        if (!acted.includes(k)) acted.push(k);
        // Only what differs: `-` an entry gone or changed, `+` an entry new or changed.
        const was = new Set(before.split("|"));
        const is = new Set(now.split("|"));
        const diff = [...[...was].filter((e) => !is.has(e)).map((e) => `-${e.slice(0, 120)}`), ...[...is].filter((e) => !was.has(e)).map((e) => `+${e.slice(0, 120)}`)];
        changes.push(`${k} (${when}): ${diff.join(" ")}`);
      }
    };
    const swap = () => {
      try {
        did = swapForLink(swapped(root), victim);
      } catch (e) {
        // Recorded, not thrown: thrown here it would reach the operation, which may catch it as a refusal.
        swapFailed = e;
      }
    };
    if (k === 0) swap();
    stepped((i) => {
      if (i === k) swap();
      if (did) look(`step ${i}`);
    }, () => {
      try {
        op(root);
      } catch {
        /* a refusal is a fine outcome; the victim folder decides */
      }
    });
    assert.equal(swapFailed, null, `the swap after step ${k} failed: ${String(swapFailed)}`);
    if (did) {
      swaps++;
      look("the end");
    }
  }
  return { steps, acted, changes, swaps };
}

/** Empty folders named like what the operations make, so a take-back that removes by name would show. */
function seedEmpty(...names: string[]): (victim: string) => void {
  return (victim) => {
    for (const n of names) fs.mkdirSync(path.join(victim, n), { recursive: true });
  };
}

const openHandleSkip = { skip: WIN ? "Windows refuses to rename a folder while a file in it is open, so this swap cannot happen there" : false };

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
