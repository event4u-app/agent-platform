// A git-driven step sweep runs its operation once per step (about 440 times for a tree's start or removal): two to
// three minutes each. A test file runs its tests one after another, so a file with many of them became the last one
// still running in `npm test` (task-folder-confined: nine of them, 19 minutes alone), and the one a run stopped from
// outside reported as cancelled ("Promise resolution is still pending"). Split over files, the runner runs them side
// by side, as the held-writes tests are.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const MAX_PER_FILE = 2;
const SWEEP = /\b(sweep|gitDirSweep)\(/;
const GIT_DRIVEN = /\b(newWorktree|removeWorktree|resolveBase|taskTree)\(/;

/** The `test(...)` blocks of a test file whose body runs a step sweep over a git-driven operation. */
export function gitDrivenSweeps(source: string): string[] {
  const text = source.replace(/\r\n/g, "\n");
  // A block ends at the next line that starts at the margin with a name or a comment (a helper after the last test);
  // a test's own closing `});` does not.
  return text
    .split(/\n(?=[A-Za-z_/])/)
    .filter((block) => block.startsWith("test(") && SWEEP.test(block) && GIT_DRIVEN.test(block))
    .map((block) => /^test\("([^"]*)"/.exec(block)?.[1] ?? block.slice(0, 80));
}

test("gitDrivenSweeps: counts a test that sweeps a git-driven operation, not one that only calls it or sweeps a plain fs write", () => {
  const src = [
    "import x;",
    'test("a", () => { const r = sweep(appRepo, (r) => r, (root) => { newWorktree(root); }); });',
    'test("b", () => { newWorktree(root); });',
    'test("c", () => { const r = sweep(gitInit, (r) => r, (root) => excludeTrees(root)); });',
    'test("d", () => { const r = gitDirSweep((root) => { taskTree(root); }); });',
    'test("e", () => {',
    "  const r = sweep(appRepo, (r) => r, (root) => copyIncluded(root));",
    "});",
    "",
    "/** A helper after the last test. */",
    "function withTree() { return newWorktree(root); }",
  ].join("\r\n");
  assert.deepEqual(gitDrivenSweeps(src), ["a", "d"]);
});

test(`no test file holds more than ${MAX_PER_FILE} git-driven step sweeps`, () => {
  const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "tests");
  const over = fs
    .readdirSync(dir)
    .filter((f) => f.endsWith(".test.ts"))
    .map((f) => ({ f, sweeps: gitDrivenSweeps(fs.readFileSync(path.join(dir, f), "utf8")) }))
    .filter(({ sweeps }) => sweeps.length > MAX_PER_FILE)
    .map(({ f, sweeps }) => `${f}: ${sweeps.length}`);
  assert.deepEqual(over, []);
});
