import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { diffSince, parseGitDiff, startState } from "../src/order/start-state.js";

function git(cwd: string, ...args: string[]): string {
  const r = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args], { cwd, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout;
}

function repo(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "order-start-"));
  git(dir, "init", "-q");
  fs.writeFileSync(path.join(dir, "a.ts"), "export const a = 1;\n");
  fs.writeFileSync(path.join(dir, "b.ts"), "export const b = 2;\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", "init");
  return dir;
}

test("5.1 verify: dirt present before the session is not charged to it", () => {
  const dir = repo();
  // Before the session: a modified tracked file and an untracked one.
  fs.writeFileSync(path.join(dir, "a.ts"), "export const a = 10;\n");
  fs.writeFileSync(path.join(dir, "notes.txt"), "mine\n");
  const indexBefore = git(dir, "status", "--porcelain=v1");
  const start = startState(dir);
  assert.ok(start, "a start state in a git folder");
  assert.equal(git(dir, "status", "--porcelain=v1"), indexBefore, "taking the start state leaves the real index alone");

  // The session: changes b.ts, adds c.ts, leaves the earlier dirt alone.
  fs.writeFileSync(path.join(dir, "b.ts"), "export const b = 3;\n");
  fs.writeFileSync(path.join(dir, "c.test.ts"), "test('c', () => {});\n");
  const diff = diffSince(dir, start!.tree);
  assert.ok(diff);
  assert.deepEqual(diff!.map((f) => [f.path, f.status]).sort(), [
    ["b.ts", "modified"],
    ["c.test.ts", "added"],
  ]);
  const b = diff!.find((f) => f.path === "b.ts")!;
  assert.deepEqual(b.removed, ["export const b = 2;"]);
  assert.deepEqual(b.added, ["export const b = 3;"]);
});

test("5.1: a change the session makes on top of earlier dirt counts only its own lines", () => {
  const dir = repo();
  fs.writeFileSync(path.join(dir, "a.ts"), "export const a = 10;\n");
  const start = startState(dir)!;
  fs.writeFileSync(path.join(dir, "a.ts"), "export const a = 10;\nexport const z = 0;\n");
  const diff = diffSince(dir, start.tree)!;
  assert.deepEqual(diff, [{ path: "a.ts", status: "modified", added: ["export const z = 0;"], removed: [] }]);
});

test("5.1: outside a git folder there is no start state (and nothing is guessed)", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "order-nogit-"));
  assert.equal(startState(dir), null);
});

test("parseGitDiff reads renames, removals and binaries", () => {
  const text = [
    "diff --git a/old.ts b/new.ts",
    "similarity index 90%",
    "rename from old.ts",
    "rename to new.ts",
    "--- a/old.ts",
    "+++ b/new.ts",
    "@@ -1 +1 @@",
    "-const x = 1;",
    "+const x = 2;",
    "diff --git a/gone.ts b/gone.ts",
    "deleted file mode 100644",
    "--- a/gone.ts",
    "+++ /dev/null",
    "@@ -1 +0,0 @@",
    "-bye",
    "diff --git a/img.png b/img.png",
    "new file mode 100644",
    "Binary files /dev/null and b/img.png differ",
    "",
  ].join("\n");
  assert.deepEqual(parseGitDiff(text), [
    { path: "new.ts", status: "renamed", from: "old.ts", added: ["const x = 2;"], removed: ["const x = 1;"] },
    { path: "gone.ts", status: "removed", added: [], removed: ["bye"] },
    { path: "img.png", status: "added", added: [], removed: [] },
  ]);
});
