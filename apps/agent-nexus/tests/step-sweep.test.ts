// The step sweep counts an operation's steps in one plain run and swaps once per step in later runs, so every run of
// the same operation has to see the same steps. Node before 24 removes a folder tree in JavaScript (internal rimraf),
// which takes the fs functions when it first loads: loaded inside a sweep, it kept that run's wrappers, so the first
// run counted its calls and every later run did not (442 of 447 swaps on the node 22.17 rows of CI).
// Its own file: the first recursive remove of the process has to happen in the test.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";

import { realTmp, stepped, sweep } from "./step-sweep.js";

function removeTree(): number {
  const dir = path.join(realTmp("nx-step-"), "tree");
  fs.mkdirSync(path.join(dir, "a", "b"), { recursive: true });
  fs.writeFileSync(path.join(dir, "a", "b", "f"), "x");
  return stepped(() => {}, () => fs.rmSync(dir, { recursive: true }));
}

test("stepped: a recursive remove counts the same steps in the first run of the process and in a later one", () => {
  const first = removeTree();
  const later = [removeTree(), removeTree()];
  assert.deepEqual(later, [first, first]);
});

test("sweep: an operation that does more in its first run of the process still gets a swap before and after every step", () => {
  // Once per process, as the first write of the state folder is: two more steps in the first run only.
  let once = true;
  const r = sweep(
    (root) => fs.mkdirSync(path.join(root, "work")),
    (root) => path.join(root, "work"),
    (root) => {
      if (once) {
        once = false;
        fs.writeFileSync(path.join(root, "state"), "made");
        fs.readFileSync(path.join(root, "state"));
      }
      fs.writeFileSync(path.join(root, "work", "a"), "a");
      fs.writeFileSync(path.join(root, "work", "b"), "b");
    },
  );
  assert.equal(r.steps, 2);
  assert.equal(r.swaps, r.steps + 1, `${r.swaps} of ${r.steps + 1} swaps happened`);
});
