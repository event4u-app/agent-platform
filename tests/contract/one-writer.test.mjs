// Both products keep their data in one state folder. Only one background service
// may write it at a time, whichever product it belongs to, also when both start
// at the same moment. Agent Switch steps aside beside a running Agent Nexus;
// Agent Nexus, beside a running Agent Switch, waits without writing for it to step
// down (R20 in road-to-one-platform-repo.md), so a waiting Nexus is no writer.
//
// Run through the isolated runner, which blocks service and keychain tools.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const APPS = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "apps");
const cli = (module) => path.join(APPS, module, "dist", "index.js");
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function start(t, module, env) {
  // A product that is not built exits at once, which would look like stepping aside.
  assert.ok(fs.existsSync(cli(module)), `${module} is not built: ${cli(module)}`);
  const child = spawn(process.execPath, [cli(module), "service", "run"], { env, stdio: ["ignore", "pipe", "pipe"] });
  const run = { child, module, output: "", exited: false };
  child.stdout.on("data", (d) => (run.output += d));
  child.stderr.on("data", (d) => (run.output += d));
  child.on("exit", () => (run.exited = true));
  t.after(() => child.kill("SIGKILL"));
  return run;
}

function emptyState() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "writer-"));
  const state = path.join(home, ".agent-switch");
  fs.mkdirSync(state);
  return { state, env: { ...process.env, HOME: home, USERPROFILE: home, AGENT_SWITCH_HOME: state } };
}

async function until(condition, ms = 20_000) {
  for (let waited = 0; waited < ms && !condition(); waited += 100) await sleep(100);
  return condition();
}

const owner = (state) => Number(fs.readFileSync(path.join(state, "daemon.pid"), "utf8").trim());
const WAITING = /waiting for it to step down/;
const stepsAside = (r) => r.exited || (r.module === "agent-nexus" && WAITING.test(r.output));

for (const [first, second] of [
  ["agent-switch", "agent-nexus"],
  ["agent-nexus", "agent-switch"],
]) {
  test(`while ${first} serves the state, ${second} steps aside`, { timeout: 60_000 }, async (t) => {
    const { state, env } = emptyState();
    const a = start(t, first, env);
    assert.ok(await until(() => fs.existsSync(path.join(state, "daemon.pid")) && owner(state) === a.child.pid), a.output);

    const b = start(t, second, env);
    assert.ok(await until(() => stepsAside(b)), `${second} kept running:\n${b.output}`);
    // On Windows Nexus cannot tell which product holds the lock, so it exits as
    // before instead of waiting (F8 in road-to-nexus-beside-switch.md).
    assert.match(b.output, second === "agent-nexus" && process.platform !== "win32" ? WAITING : /already running/);
    await sleep(500);
    assert.equal(a.exited, false, a.output);
    assert.equal(owner(state), a.child.pid);
  });
}

test("started at the same moment, exactly one service stays", { timeout: 180_000 }, async (t) => {
  for (let round = 0; round < 15; round++) {
    const { state, env } = emptyState();
    const both = [start(t, "agent-switch", env), start(t, "agent-nexus", env)];
    await until(() => both.some(stepsAside), 10_000);
    // Give the loser time to appear, then count.
    await sleep(500);
    const alive = both.filter((r) => !stepsAside(r));
    assert.equal(alive.length, 1, `round ${round}: ${alive.length} writers\n${both.map((r) => `${r.module}: ${r.output}`).join("\n")}`);
    assert.equal(owner(state), alive[0].child.pid);
    both.forEach((r) => r.child.kill("SIGKILL"));
  }
});
