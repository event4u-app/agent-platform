import { test } from "node:test";
import assert from "node:assert/strict";
import * as os from "node:os";
import * as path from "node:path";

import { ROOT } from "../src/profiles.js";

test("a test run works on a throw-away state folder, never the user's own", () => {
  assert.notEqual(path.resolve(ROOT), path.join(os.userInfo().homedir, ".agent-switch"));
  assert.ok(path.resolve(ROOT).startsWith(path.join(os.tmpdir(), "asw-state-")), ROOT);
});
