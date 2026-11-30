import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { ROOT } from "../src/profiles.js";

/** The opt-in runs against a real keychain, on purpose. */
const realKeychain = !!(process.env.AGENT_SWITCH_SWITCH_TESTS || process.env.AGENT_SWITCH_CONTRACT_TESTS);

test("a test run cannot reach the user's keychain by accident", { skip: process.platform !== "darwin" || realKeychain }, () => {
  const first = (process.env.PATH ?? "").split(path.delimiter).find((dir) => fs.existsSync(path.join(dir, "security")));
  assert.ok(first?.startsWith(os.tmpdir()), `security resolves in ${first}`);
  // The answer the real tool gives for an entry that is not there.
  assert.equal(spawnSync("security", ["find-generic-password", "-s", "gemini", "-wa", "antigravity"]).status, 44);
});

test("a test run works on a throw-away state folder, never the user's own", () => {
  assert.notEqual(path.resolve(ROOT), path.join(os.userInfo().homedir, ".agent-switch"));
  assert.ok(path.resolve(ROOT).startsWith(path.join(os.tmpdir(), "asw-state-")), ROOT);
});
