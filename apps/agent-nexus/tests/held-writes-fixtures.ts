// Fixtures shared by the held-writes tests of environment-repository 5.5c and 5.5d. The step sweeps are split over
// several files so the test runner runs them side by side; each file keeps its cases whole.
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { spawnSync } from "node:child_process";

import { newWorktree, type MadeWorktree } from "../src/start-choice.js";
import { removeTree, type RemoveDeps } from "../src/worktrees.js";
import { realTmp, stepped } from "./step-sweep.js";

export const ok = (cwd: string, ...a: string[]) => {
  const r = spawnSync("git", ["-C", cwd, "-c", "user.name=t", "-c", "user.email=t@t", ...a], { encoding: "utf8" });
  assert.equal(r.status, 0, `git ${a.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
};

/** `<root>/app` with one commit pushed to `<root>/origin.git`. */
export function appWithOrigin(root: string): string {
  const repo = path.join(root, "app");
  fs.mkdirSync(repo);
  ok(repo, "init", "-q", "-b", "main");
  fs.writeFileSync(path.join(repo, "a.txt"), "a");
  ok(repo, "add", ".");
  ok(repo, "commit", "-qm", "init");
  assert.equal(spawnSync("git", ["init", "-q", "--bare", "-b", "main", path.join(root, "origin.git")]).status, 0);
  ok(repo, "remote", "add", "origin", path.join(root, "origin.git"));
  ok(repo, "push", "-q", "origin", "main");
  return repo;
}

// No agent-config, no environment product: Nexus's own removal runs, and nothing of the person's state is read.
export const removeDeps = (): RemoveDeps => ({ ac: null, mergedHead: () => false, environments: () => ({ kind: "absent" as const }) });

/** A repository whose tree `t1` (made by a start, its tip on the remote) `removeTree` removes. */
export function withTree(made: Map<string, MadeWorktree>): (root: string) => void {
  return (root) => made.set(root, newWorktree(appWithOrigin(root), "claude", { name: "t1", base: "here" }));
}

/** The tree's entry in the git directory, as its .git file names it. */
export const adminOf = (m: MadeWorktree): string => /^gitdir: (.+?)\s*$/m.exec(fs.readFileSync(path.join(m.dir, ".git"), "utf8"))![1]!;

/**
 * Runs the removal once per step k with `at(root)` replaced right after step k by a plain folder holding a file
 * `theirs`; returns the steps after which that folder did not survive the removal.
 */
export function replacedSweep(at: (m: MadeWorktree) => string): { steps: number; lost: number[]; replaced: number } {
  const made = new Map<string, MadeWorktree>();
  const plain = realTmp("nx-held-");
  withTree(made)(plain);
  const steps = stepped(() => {}, () => {
    removeTree(made.get(plain)!.dir, { yes: true }, removeDeps());
  });
  const lost: number[] = [];
  let replaced = 0;
  for (let k = 1; k <= steps; k++) {
    const root = realTmp("nx-held-");
    withTree(made)(root);
    const target = at(made.get(root)!);
    let did = false;
    stepped((i) => {
      if (i !== k || did || !fs.existsSync(target)) return;
      try {
        fs.renameSync(target, `${target}.moved`);
      } catch {
        return;
      }
      fs.mkdirSync(target);
      fs.writeFileSync(path.join(target, "theirs"), "theirs");
      did = true;
    }, () => {
      try {
        removeTree(made.get(root)!.dir, { yes: true }, removeDeps());
      } catch {
        /* a refusal is a fine outcome */
      }
    });
    if (!did) continue;
    replaced++;
    if (!fs.existsSync(path.join(target, "theirs"))) lost.push(k);
  }
  return { steps, lost, replaced };
}
