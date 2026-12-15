// A tree's start with the git directory swapped for a link: a plain tree's and a task folder tree's, after every step in turn
// (environment-repository 5.5): moved from task-folder-confined.test.ts unchanged, see task-folder-fixtures.ts.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as path from "node:path";

import { newWorktree } from "../src/start-choice.js";
import { openHandleSkip } from "./step-sweep.js";
import { envWithMember, gitDirSweep, taskTree } from "./task-folder-fixtures.js";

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
