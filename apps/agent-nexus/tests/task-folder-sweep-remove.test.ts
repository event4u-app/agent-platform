// A tree's removal (removeWorktree) with `.worktrees` or the git directory swapped for a link, after every step in turn
// (environment-repository 5.5): moved from task-folder-confined.test.ts unchanged, see task-folder-fixtures.ts.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";

import { removeWorktree, TREES_DIR, type MadeWorktree } from "../src/start-choice.js";
import { sweep } from "./step-sweep.js";
import { withTree } from "./task-folder-fixtures.js";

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
