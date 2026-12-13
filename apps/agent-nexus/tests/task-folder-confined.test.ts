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

import { confineTaskFolders, excludeTrees, treesRootConfined, TREES_DIR } from "../src/start-choice.js";
import { reserveTaskFolder } from "../src/tree-set.js";

const nodeFs = createRequire(import.meta.url)("node:fs") as typeof fs;
const realTmp = (prefix: string) => fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));

const WATCHED = ["lstatSync", "statSync", "mkdirSync", "rmdirSync", "readdirSync", "readFileSync", "openSync", "fstatSync", "writeSync", "ftruncateSync", "closeSync", "appendFileSync", "rmSync"] as const;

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
 * victim folder right after step k. Returns the steps after which the victim was left changed.
 */
function sweep(setup: (root: string) => void, swapped: (root: string) => string, op: (root: string) => void, victimSeed: (victim: string) => void = () => {}): { steps: number; acted: number[] } {
  const plainRoot = realTmp("nx-tfc-root-");
  setup(plainRoot);
  const steps = stepped(() => {}, () => op(plainRoot));
  const acted: number[] = [];
  for (let k = 1; k <= steps; k++) {
    const root = realTmp("nx-tfc-root-");
    const victim = realTmp("nx-tfc-victim-");
    setup(root);
    fs.writeFileSync(path.join(victim, "theirs"), "theirs");
    victimSeed(victim);
    const before = snapshot(victim);
    stepped((i) => {
      if (i === k) swapForLink(swapped(root), victim);
    }, () => {
      try {
        op(root);
      } catch {
        /* a refusal is a fine outcome; the victim folder decides */
      }
    });
    if (snapshot(victim) !== before) acted.push(k);
  }
  return { steps, acted };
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
  assert.deepEqual(r.acted, [], `steps that changed the victim folder: ${r.acted.join(", ")} of ${r.steps}`);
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
  const r = sweep((root) => fs.mkdirSync(path.join(root, "main")), (root) => path.join(root, "main"), (root) => treesRootConfined(path.join(root, "main")));
  assert.deepEqual(r.acted, [], `steps that changed the victim folder: ${r.acted.join(", ")} of ${r.steps}`);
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
  );
  assert.ok(r.steps >= 6, `${r.steps} steps`);
  assert.deepEqual(r.acted, [], `steps that changed the victim folder: ${r.acted.join(", ")} of ${r.steps}`);
});

test("confineTaskFolders: the task's folder swapped for a link after any step leaves nothing behind the link", () => {
  const r = sweep(
    (root) => fs.mkdirSync(path.join(root, TREES_DIR, "task"), { recursive: true }),
    (root) => path.join(root, TREES_DIR, "task"),
    (root) => confineTaskFolders(root, path.join(root, TREES_DIR, "task", "apps", "web")),
  );
  assert.deepEqual(r.acted, [], `steps that changed the victim folder: ${r.acted.join(", ")} of ${r.steps}`);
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

test("reserveTaskFolder: .worktrees swapped for a link after any step leaves nothing behind the link", () => {
  const r = sweep(
    (root) => fs.mkdirSync(path.join(root, TREES_DIR)),
    (root) => path.join(root, TREES_DIR),
    (root) => {
      reserveTaskFolder(root, path.join(root, TREES_DIR, "task"));
    },
  );
  assert.ok(r.steps >= 3, `${r.steps} steps`);
  assert.deepEqual(r.acted, [], `steps that changed the victim folder: ${r.acted.join(", ")} of ${r.steps}`);
});

test("reserveTaskFolder: the environment repository swapped for a link after any step leaves nothing behind the link", () => {
  const r = sweep(
    (root) => fs.mkdirSync(path.join(root, "env")),
    (root) => path.join(root, "env"),
    (root) => {
      reserveTaskFolder(path.join(root, "env"), path.join(root, "env", TREES_DIR, "task"));
    },
  );
  assert.deepEqual(r.acted, [], `steps that changed the victim folder: ${r.acted.join(", ")} of ${r.steps}`);
});
