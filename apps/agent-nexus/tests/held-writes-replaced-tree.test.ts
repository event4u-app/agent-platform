// environment-repository 5.5c/5.5d: removeTree with a plain folder put at the tree's name after any step (5.5d 5).
// One sweep per file, so the test runner runs the sweeps side by side.
import { test } from "node:test";
import assert from "node:assert/strict";

import { removeTree } from "../src/worktrees.js";
import { replacedSweep } from "./held-writes-fixtures.js";

test("removeTree (5.5d 5): a plain folder put at the tree's name after any step is never removed", () => {
  const r = replacedSweep((m) => m.dir);
  assert.ok(r.replaced > 0, `${r.steps} steps`);
  assert.deepEqual(r.lost, [], `removed after steps ${r.lost.join(", ")} of ${r.steps}`);
});
