// environment-repository 5.5h: `worktrees remove`'s checks bound to the tree it removes. removeTree decided on the
// listed HEAD (merged) and the ignored files by path before removeLinkedTree took the tree's identity, so another linked
// tree of the same repository moved to the path in between was removed on the first tree's checks. The sweep moves a
// second tree (an unmerged commit, an ignored file that cannot be made again) to the path after every step.
// One sweep per file, so the test runner runs the sweeps side by side.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { spawnSync } from "node:child_process";

import { newWorktree, type MadeWorktree } from "../src/start-choice.js";
import { removeTree } from "../src/worktrees.js";
import { appWithOrigin, ok, removeDeps } from "./held-writes-fixtures.js";
import { realTmp, stepped } from "./step-sweep.js";

interface Pair {
  main: string;
  first: MadeWorktree;
  /** The second linked tree: a local commit on no remote, and `secret.txt` ignored (the shared info/exclude). */
  second: string;
}

function pair(root: string): Pair {
  const main = appWithOrigin(root);
  const first = newWorktree(main, "claude", { name: "t1", base: "here" });
  const second = path.join(root, "second");
  ok(main, "worktree", "add", "-q", "-b", "other", second, "main");
  fs.writeFileSync(path.join(second, "b.txt"), "unmerged");
  ok(second, "add", "b.txt");
  ok(second, "commit", "-qm", "unmerged");
  fs.appendFileSync(path.join(main, ".git", "info", "exclude"), "\nsecret.txt\n");
  fs.writeFileSync(path.join(second, "secret.txt"), "only here");
  return { main, first, second };
}

/** `git worktree move`, as a person (or another tool) would move a tree: its registration follows it. */
const move = (main: string, from: string, to: string) => spawnSync("git", ["-C", main, "worktree", "move", from, to], { encoding: "utf8" }).status === 0;

test("removeTree (5.5h): a second linked tree moved to the path after any step is never removed on the first tree's checks", () => {
  const plain = realTmp("nx-held-");
  const p0 = pair(plain);
  const steps = stepped(() => {}, () => {
    removeTree(p0.first.dir, { yes: true }, removeDeps());
  });
  assert.equal(fs.existsSync(p0.first.dir), false, "unswapped, the first tree is removed");
  const lost: number[] = [];
  let swapped = 0;
  for (let k = 0; k <= steps; k++) {
    const root = realTmp("nx-held-");
    const p = pair(root);
    const at = p.first.dir;
    let did = false;
    const swap = () => {
      if (did || !fs.existsSync(at)) return;
      if (!move(p.main, at, `${at}.moved`)) return;
      assert.ok(move(p.main, p.second, at), `the second tree did not move to ${at}`);
      did = true;
    };
    if (k === 0) swap();
    stepped((i) => {
      if (i === k) swap();
    }, () => {
      try {
        removeTree(at, { yes: true }, removeDeps());
      } catch {
        /* a refusal is a fine outcome */
      }
    });
    if (!did) continue;
    swapped++;
    if (!fs.existsSync(path.join(at, "secret.txt")) || !fs.existsSync(path.join(at, "b.txt"))) lost.push(k);
  }
  assert.ok(swapped > 0, `${steps} steps`);
  assert.deepEqual(lost, [], `the second tree was removed after steps ${lost.join(", ")} of ${steps}`);
});
