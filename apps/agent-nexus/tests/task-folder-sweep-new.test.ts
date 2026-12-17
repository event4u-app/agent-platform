// A tree's start (newWorktree) with `.worktrees` or the repository folder swapped for a link, after every step in turn
// (environment-repository 5.5): moved from task-folder-confined.test.ts unchanged, see task-folder-fixtures.ts.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as path from "node:path";

import { newWorktree, TREES_DIR } from "../src/start-choice.js";
import { seedEmpty, sweep, WIN } from "./step-sweep.js";
import { appRepo } from "./task-folder-fixtures.js";

test("newWorktree: .worktrees swapped for a link before or after any step, git calls included, gets no tree behind it", () => {
  const r = sweep(appRepo, (root) => path.join(root, "app", TREES_DIR), (root) => {
    newWorktree(path.join(root, "app"), "claude", { name: "t1", base: "here" });
  }, seedEmpty("t1"));
  assert.ok(r.steps >= 10, `${r.steps} steps`);
  assert.ok(WIN || r.swaps === r.steps + 1, `${r.swaps} of ${r.steps + 1} swaps happened; ended early: ${r.missed.join("; ")}`);
  assert.deepEqual(r.changes, []);
});

test("newWorktree: the repository folder swapped for a link before or after any step gets no tree behind it", () => {
  const r = sweep(appRepo, (root) => path.join(root, "app"), (root) => {
    newWorktree(path.join(root, "app"), "claude", { name: "t1", base: "here" });
  }, seedEmpty(path.join(TREES_DIR, "t1")));
  assert.deepEqual(r.changes, []);
});
