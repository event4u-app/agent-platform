// environment-repository 5.5c/5.5d: removeTree with the git directory swapped for a link before or after any step.
// One sweep per file, so the test runner runs the sweeps side by side.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";

import { type MadeWorktree } from "../src/start-choice.js";
import { removeTree } from "../src/worktrees.js";
import { removeDeps, withTree } from "./held-writes-fixtures.js";
import { sweep } from "./step-sweep.js";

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
