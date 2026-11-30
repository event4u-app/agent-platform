import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

// A program left over after its session moved to another account runs nothing on its old one:
// the switch candidates call such an account free, as the app's account list does.
const home = fs.mkdtempSync(path.join(os.tmpdir(), "asw-live-here-"));
process.env.AGENT_SWITCH_HOME = home;
const { accountBusy } = await import("../src/link/ops.js");

function seed(name: string): string {
  const dir = path.join(home, "claude", name, "config");
  fs.mkdirSync(path.join(dir, "sessions"), { recursive: true });
  fs.writeFileSync(path.join(dir, ".claude.json"), "{}");
  return dir;
}
function transcript(name: string, id: string): void {
  const dir = path.join(home, "claude", name, "config", "projects", "-tmp-proj");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `${id}.jsonl`), `${JSON.stringify({ cwd: "/tmp/proj" })}\n`);
}

test("accountBusy: a session of the account is busy; a leftover program of a moved session is not", () => {
  const work = seed("work");
  seed("side");
  // This test's own process stands in for the program.
  const pidFile = path.join(work, "sessions", `${process.pid}.json`);
  fs.writeFileSync(pidFile, JSON.stringify({ pid: process.pid, sessionId: "0000-here", status: "idle" }));
  transcript("work", "0000-here");
  assert.equal(accountBusy("claude/work"), true);
  transcript("side", "0000-moved");
  fs.writeFileSync(pidFile, JSON.stringify({ pid: process.pid, sessionId: "0000-moved", status: "idle" }));
  assert.equal(accountBusy("claude/work"), false);
});
