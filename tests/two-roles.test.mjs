// Two roles, one tree (road-to-agent-config-in-the-platform 4.6): agent-config
// develops itself with its own projection (.claude/agents, .augment, AGENTS.md
// for its own sessions) and git hooks, but only below apps/agent-config. The
// platform root carries none of that projection.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const tracked = (...paths) => spawnSync("git", ["ls-files", "--", ...paths], { cwd: ROOT, encoding: "utf8" }).stdout.split("\n").filter(Boolean);

test("the platform root tracks no agent projection of agent-config", () => {
  assert.deepEqual(tracked(".claude/agents", ".augment"), []);
});
