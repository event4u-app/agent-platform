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

import { confinedAt, confineTaskFolders, excludeTrees, plainFolderIn, removeEmptyConfined, treesRootConfined, TREES_DIR } from "../src/start-choice.js";
import { reserveTaskFolder } from "../src/tree-set.js";

const nodeFs = createRequire(import.meta.url)("node:fs") as typeof fs;
const realTmp = (prefix: string) => fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));

const WATCHED = ["lstatSync", "statSync", "mkdirSync", "rmdirSync", "readdirSync", "readFileSync", "openSync", "fstatSync", "writeSync", "ftruncateSync", "closeSync", "appendFileSync", "rmSync", "renameSync"] as const;

/** Runs `fn`, calling `after(i)` right after the i-th call to a watched fs function returns or throws. Returns how many there were. */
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

function swapForLink(folder: string, elsewhere: string): void {
  nodeFs.renameSync(folder, `${folder}.moved`);
  nodeFs.symlinkSync(elsewhere, folder, "junction");
}

/**
 * Runs `op` once plainly to count its steps, then once per step k with `swapped(root)` replaced by a link to a
 * victim folder right after step k. Returns the steps after which the victim was left changed, with what changed.
 * Every swap must really have happened: a swap that failed would pass as a refusal.
 */
function sweep(setup: (root: string) => void, swapped: (root: string) => string, op: (root: string) => void, victimSeed: (victim: string) => void = () => {}): { steps: number; acted: number[]; changes: string[] } {
  const plainRoot = realTmp("nx-tfc-root-");
  setup(plainRoot);
  const steps = stepped(() => {}, () => op(plainRoot));
  const acted: number[] = [];
  const changes: string[] = [];
  for (let k = 1; k <= steps; k++) {
    const root = realTmp("nx-tfc-root-");
    const victim = realTmp("nx-tfc-victim-");
    setup(root);
    fs.writeFileSync(path.join(victim, "theirs"), "theirs");
    victimSeed(victim);
    const before = snapshot(victim);
    let swappedAt = 0;
    let swapFailed: unknown = null;
    stepped((i) => {
      if (i === k) {
        try {
          swapForLink(swapped(root), victim);
        } catch (e) {
          // Recorded, not thrown: thrown here it would reach the operation, which may catch it as a refusal.
          swapFailed = e;
          return;
        }
        swappedAt = i;
      }
    }, () => {
      try {
        op(root);
      } catch {
        /* a refusal is a fine outcome; the victim folder decides */
      }
    });
    assert.equal(swapFailed, null, `the swap after step ${k} failed: ${String(swapFailed)}`);
    if (swappedAt !== k) continue; // this run took fewer steps (it refused earlier): nothing was swapped, nothing to judge
    const after = snapshot(victim);
    if (after !== before) {
      acted.push(k);
      changes.push(`${k}: ${before} -> ${after}`);
    }
  }
  return { steps, acted, changes };
}

/** Empty folders named like what the operations make, so a take-back that removes by name would show. */
function seedEmpty(...names: string[]): (victim: string) => void {
  return (victim) => {
    for (const n of names) fs.mkdirSync(path.join(victim, n), { recursive: true });
  };
}

const openHandleSkip = { skip: process.platform === "win32" ? "Windows refuses to rename a folder while a file in it is open, so this swap cannot happen there" : false };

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

/**
 * The exclusive mkdir is one call Node cannot confine (no mkdirat): a swap between its last check and the mkdir gets
 * one empty folder behind the link, never anything else and never a removal (environment-repository 5.5). Each
 * changed step must be exactly that.
 */
function onlyTheMkdirWindow(r: { changes: string[] }, name: string): void {
  assert.ok(r.changes.length <= 1, r.changes.join("\n"));
  for (const c of r.changes) {
    const [, before, after] = /^\d+: (.*) -> (.*)$/.exec(c)!;
    assert.deepEqual(after!.split("|").sort(), [...before!.split("|"), `${name}/`].sort(), c);
  }
}

test("reserveTaskFolder: .worktrees swapped for a link after any step changes nothing behind it but the one mkdir window", () => {
  const r = sweep(
    (root) => fs.mkdirSync(path.join(root, TREES_DIR)),
    (root) => path.join(root, TREES_DIR),
    (root) => {
      reserveTaskFolder(root, path.join(root, TREES_DIR, "task"));
    },
  );
  assert.ok(r.steps >= 3, `${r.steps} steps`);
  onlyTheMkdirWindow(r, "task");
});

test("reserveTaskFolder: the environment repository swapped for a link after any step changes nothing behind it but the one mkdir window", () => {
  const r = sweep(
    (root) => fs.mkdirSync(path.join(root, "env")),
    (root) => path.join(root, "env"),
    (root) => {
      reserveTaskFolder(path.join(root, "env"), path.join(root, "env", TREES_DIR, "task"));
    },
    seedEmpty(TREES_DIR),
  );
  onlyTheMkdirWindow(r, path.join(TREES_DIR, "task"));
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
  // The other start's mkdir lands right after this call's temp folder is made.
  const realMkdir = nodeFs.mkdirSync;
  let theirs: bigint | null = null;
  (nodeFs as unknown as Record<string, unknown>).mkdirSync = function (this: unknown, ...a: unknown[]) {
    const out = (realMkdir as (...x: unknown[]) => unknown).apply(this, a);
    if (theirs === null) {
      realMkdir(path.join(root, "shared"));
      theirs = fs.lstatSync(path.join(root, "shared"), { bigint: true }).ino;
    }
    return out;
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
