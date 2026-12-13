// environment-repository 5.5h: the swap and the way back. A second linked tree is moved to the path after step k and
// the first one moved back after step k+1, so the identity before and after is the first tree's while one step read the
// second. The first tree holds an ignored file that cannot be made again: it is never removed on the second tree's
// (clean) listing. One sweep per file, so the test runner runs the sweeps side by side.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { spawnSync } from "node:child_process";

import { newWorktree } from "../src/start-choice.js";
import { removeTree } from "../src/worktrees.js";
import { appWithOrigin, ok, removeDeps } from "./held-writes-fixtures.js";
import { realTmp, stepped } from "./step-sweep.js";

const move = (main: string, from: string, to: string) => spawnSync("git", ["-C", main, "worktree", "move", from, to], { encoding: "utf8" }).status === 0;

function pair(root: string) {
  const main = appWithOrigin(root);
  const first = newWorktree(main, "claude", { name: "t1", base: "here" });
  const second = path.join(root, "second");
  ok(main, "worktree", "add", "-q", "--detach", second, "main");
  fs.appendFileSync(path.join(main, ".git", "info", "exclude"), "\nsecret.txt\n");
  fs.writeFileSync(path.join(first.dir, "secret.txt"), "only here");
  return { main, at: first.dir, second };
}

test("removeTree (5.5h): another tree at the path for one step and the first one back never removes the first tree's ignored file", () => {
  const p0 = pair(realTmp("nx-held-"));
  const steps = stepped(() => {}, () => {
    removeTree(p0.at, { yes: true }, removeDeps());
  });
  assert.ok(fs.existsSync(path.join(p0.at, "secret.txt")), "unswapped, the tree is kept for its ignored file");
  const lost: number[] = [];
  let swapped = 0;
  for (let k = 0; k <= steps; k++) {
    const p = pair(realTmp("nx-held-"));
    let phase: "before" | "away" | "back" = "before";
    const away = () => {
      if (!move(p.main, p.at, `${p.at}.moved`)) return;
      assert.ok(move(p.main, p.second, p.at), "the second tree did not move in");
      phase = "away";
    };
    const back = () => {
      // On Windows a folder held at this step cannot be moved: tried again after the next step.
      if (!move(p.main, p.at, p.second)) return;
      assert.ok(move(p.main, `${p.at}.moved`, p.at), "the first tree did not move back");
      phase = "back";
    };
    if (k === 0) away();
    stepped((i) => {
      if (phase === "before" && i === k) away();
      else if (phase === "away" && i > k) back();
    }, () => {
      try {
        removeTree(p.at, { yes: true }, removeDeps());
      } catch {
        /* a refusal is a fine outcome */
      }
    });
    if (phase === "before") continue;
    swapped++;
    const secret = phase === "back" ? path.join(p.at, "secret.txt") : path.join(`${p.at}.moved`, "secret.txt");
    if (!fs.existsSync(secret)) lost.push(k);
  }
  assert.ok(swapped > 0, `${steps} steps`);
  assert.deepEqual(lost, [], `the first tree's ignored file was removed with a swap after steps ${lost.join(", ")} of ${steps}`);
});
