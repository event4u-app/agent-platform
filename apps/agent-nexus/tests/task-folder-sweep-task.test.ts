// A task folder tree's start and removal with a folder of the environment swapped for a link, after every step in turn
// (environment-repository 5.5): moved from task-folder-confined.test.ts unchanged, see task-folder-fixtures.ts.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";

import { removeWorktree, TREES_DIR, type MadeWorktree } from "../src/start-choice.js";
import { seedEmpty, sweep, WIN } from "./step-sweep.js";
import { envWithMember, taskTree } from "./task-folder-fixtures.js";

test("a task folder tree: .worktrees of the environment swapped for a link before or after any step gets no tree behind it", () => {
  const r = sweep(envWithMember, (root) => path.join(root, "env", TREES_DIR), (root) => {
    taskTree(root);
  }, seedEmpty(path.join("t1", "apps")));
  assert.ok(r.steps >= 10, `${r.steps} steps`);
  assert.deepEqual(r.changes, []);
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
