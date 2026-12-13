// environment-repository 5.5c/5.5d: removeTree with another folder put at the tree's registration after any step (5.5d 5).
// One sweep per file, so the test runner runs the sweeps side by side.
import { test } from "node:test";
import assert from "node:assert/strict";

import { removeTree } from "../src/worktrees.js";
import { adminOf, replacedSweep } from "./held-writes-fixtures.js";

test("removeTree (5.5d 5): another folder put at the tree's registration (worktrees/<id>) after any step is never removed", () => {
  const r = replacedSweep(adminOf);
  assert.ok(r.replaced > 0, `${r.steps} steps`);
  assert.deepEqual(r.lost, [], `removed after steps ${r.lost.join(", ")} of ${r.steps}`);
});
