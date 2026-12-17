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

// A loaded CI runner once ended two of 563 runs of a sweep early (560 of 562 swaps, newWorktree on ubuntu, node 24): a
// run that stops before its step k without any swap never tested k, so it is run again (bounded), and one that keeps
// stopping is named with its error.
test("sweep: a run that ends before its step for a passing reason, with nothing swapped yet, is run again", () => {
  let calls = 0;
  const r = sweep(
    (root) => fs.mkdirSync(path.join(root, "work")),
    (root) => path.join(root, "work"),
    (root) => {
      calls++;
      // The warm run, the counting run, then k = 0, 1, 2: the run for k = 2 fails once before any step.
      if (calls === 5) throw new Error("a git call timed out");
      fs.writeFileSync(path.join(root, "work", "a"), "a");
      fs.writeFileSync(path.join(root, "work", "b"), "b");
    },
  );
  assert.equal(r.steps, 2);
  assert.equal(r.swaps, r.steps + 1, `${r.swaps} of ${r.steps + 1} swaps happened`);
  assert.deepEqual(r.missed, []);
});

test("sweep: a run that keeps ending before its step is named with its error, and its swap is missing", () => {
  let calls = 0;
  const r = sweep(
    (root) => fs.mkdirSync(path.join(root, "work")),
    (root) => path.join(root, "work"),
    (root) => {
      calls++;
      // Every attempt of k = 2 (the fifth call and the two retries after it) ends after one step.
      fs.writeFileSync(path.join(root, "work", "a"), "a");
      if (calls >= 5) throw new Error("always stops here");
      fs.writeFileSync(path.join(root, "work", "b"), "b");
    },
  );
  assert.equal(r.swaps, r.steps);
  assert.equal(r.missed.length, 1);
  assert.match(r.missed[0]!, /^2: ended after 1 of 2 steps \(always stops here\)/);
});
