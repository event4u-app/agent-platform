// A test run started from a git hook (or any shell with these set) must not let `git -C <temp>`
// in a fixture reach the developer's own repository: isolate-state.ts clears them for every test.
import { test } from "node:test";
import assert from "node:assert/strict";

const REPO_VARS = ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR", "GIT_OBJECT_DIRECTORY", "GIT_ALTERNATE_OBJECT_DIRECTORIES", "GIT_NAMESPACE", "GIT_PREFIX"];

test("no variable that points git at a repository survives into a test", () => {
  assert.deepEqual(REPO_VARS.filter((k) => process.env[k] !== undefined), []);
});
