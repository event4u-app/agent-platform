// environment-repository 5.5c/5.5d: removeTree with the tree itself swapped for a link before or after any step.
// One sweep per file, so the test runner runs the sweeps side by side.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";

import { type MadeWorktree } from "../src/start-choice.js";
import { removeTree } from "../src/worktrees.js";
import { removeDeps, withTree } from "./held-writes-fixtures.js";
import { sweep } from "./step-sweep.js";

test("removeTree: the tree itself swapped for a link before or after any step deletes nothing behind it", () => {
  const made = new Map<string, MadeWorktree>();
  const r = sweep(withTree(made), (root) => made.get(root)!.dir, (root) => {
    removeTree(made.get(root)!.dir, { yes: true }, removeDeps());
  }, (victim) => {
    fs.cpSync([...made.values()].at(-1)!.dir, victim, { recursive: true, force: true });
    // Only the copy: an untracked marker would give a removal by path a reason to refuse.
    fs.rmSync(path.join(victim, "theirs"));
  });
  assert.ok(r.swaps > 0, `${r.steps} steps`);
  assert.deepEqual(r.changes, []);
});
