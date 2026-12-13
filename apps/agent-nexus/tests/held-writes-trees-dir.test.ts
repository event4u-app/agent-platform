// environment-repository 5.5c/5.5d: removeTree with .worktrees swapped for a link before or after any step.
// One sweep per file, so the test runner runs the sweeps side by side.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";

import { TREES_DIR, type MadeWorktree } from "../src/start-choice.js";
import { removeTree } from "../src/worktrees.js";
import { removeDeps, withTree } from "./held-writes-fixtures.js";
import { sweep } from "./step-sweep.js";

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
