// Fixtures shared by the task-folder confinement tests (environment-repository 5.1/5.2/5.5). The git-driven step
// sweeps run their operation once per step, two to three minutes each, so they are split over several files and the
// test runner runs them side by side (sweep-budget.test.ts holds every file to two); each file keeps its cases whole.
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { spawnSync } from "node:child_process";

import { newWorktree, TREES_DIR, type MadeWorktree } from "../src/start-choice.js";
import { sweep } from "./step-sweep.js";

export const GIT_ID = ["-c", "user.name=t", "-c", "user.email=t@t"];

/** A repository `<root>/app` with one commit, an ignored `.env`, `config/*.json` and a `.worktreeinclude` listing them. */
export function appRepo(root: string): string {
  const repo = path.join(root, "app");
  fs.mkdirSync(path.join(repo, "config"), { recursive: true });
  const g = (...a: string[]) => assert.equal(spawnSync("git", ["-C", repo, ...GIT_ID, ...a], { encoding: "utf8" }).status, 0, a.join(" "));
  g("init", "-q", "-b", "main");
  fs.writeFileSync(path.join(repo, ".gitignore"), ".env\nconfig/*.json\n");
  fs.writeFileSync(path.join(repo, ".worktreeinclude"), ".env\nconfig/*.json\n");
  fs.writeFileSync(path.join(repo, "a.txt"), "a");
  g("add", ".");
  g("commit", "-qm", "init");
  fs.writeFileSync(path.join(repo, ".env"), "ours env");
  fs.writeFileSync(path.join(repo, "config", "local.json"), "{}");
  fs.mkdirSync(path.join(repo, TREES_DIR));
  return repo;
}

/**
 * The add's git-directory writes (environment-repository 5.5e): `<root>/app/.git` swapped for a link to a working copy
 * of itself before or after any step, so git behind the link would find a repository to write the branch, its reflog
 * and the `worktrees/<id>` entry into.
 */
export function gitDirSweep(op: (root: string) => void, setup: (root: string) => void = appRepo) {
  let lastGit = "";
  return sweep(
    (root) => {
      setup(root);
      lastGit = path.join(root, "app", ".git");
    },
    (root) => path.join(root, "app", ".git"),
    op,
    (victim) => fs.cpSync(lastGit, victim, { recursive: true }),
  );
}

/** A repository with a pristine tree `t1` made by newWorktree, for removeWorktree. */
export function withTree(made: Map<string, MadeWorktree>): (root: string) => void {
  return (root) => {
    const repo = appRepo(root);
    fs.rmSync(path.join(repo, ".worktreeinclude"));
    made.set(root, newWorktree(repo, "claude", { name: "t1", base: "here" }));
  };
}

/** An environment folder `<root>/env` with `.worktrees` and a member repository `<root>/app`. */
export function envWithMember(root: string): void {
  appRepo(root);
  fs.mkdirSync(path.join(root, "env", TREES_DIR), { recursive: true });
}

export const taskTree = (root: string) => newWorktree(path.join(root, "app"), "claude", { name: "t1", base: "here", at: { root: path.join(root, "env"), memberPath: "apps/web" } });
