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
// A waiter that started its loop after all (logs "started (pid …)") is a writer.
const stepsAside = (r) => r.exited || (r.module === "agent-nexus" && WAITING.test(r.output) && !/started \(pid/.test(r.output));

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
    // On Windows Nexus cannot read which product holds the lock; it waits only
    // beside an installed bridged Switch, and this Switch is a build, not an
    // install, so it exits (F8 in road-to-nexus-beside-switch.md).
    assert.match(b.output, second === "agent-nexus" && process.platform !== "win32" ? WAITING : /already running/);
    await sleep(500);
    assert.equal(a.exited, false, a.output);
    assert.equal(owner(state), a.child.pid);
  });
}

// A record of Agent Nexus fences Agent Switch. A record of Agent Switch fences
// nothing: beside it, Agent Nexus does the switching (O7).
for (const [ownerModule, otherModule] of [
  ["agent-nexus", "agent-switch"],
]) {
  test(`with the state folder owned by ${ownerModule}, ${otherModule}'s service never writes, also when it starts first`, { timeout: 60_000 }, async (t) => {
    const { state, env } = emptyState();
    fs.writeFileSync(path.join(state, "owner.json"), JSON.stringify({ v: 1, product: `@event4u/${ownerModule}`, generation: 1, command: null, service: "x", autostart: "x", since: "x" }));
    const loser = start(t, otherModule, env);
    assert.ok(await until(() => loser.exited), `${otherModule} kept running:\n${loser.output}`);
    assert.match(loser.output, /not the owner of this state folder/);
    assert.equal(fs.existsSync(path.join(state, "daemon.pid")), false, "it took no lock");
    const winner = start(t, ownerModule, env);
    assert.ok(await until(() => fs.existsSync(path.join(state, "daemon.pid")) && owner(state) === winner.child.pid), winner.output);
  });
}

test("with the state folder owned by agent-switch, agent-nexus's service writes: beside Switch it does the switching", { timeout: 60_000 }, async (t) => {
  const { state, env } = emptyState();
  fs.writeFileSync(path.join(state, "owner.json"), JSON.stringify({ v: 1, product: "@event4u/agent-switch", generation: 1, command: null, service: "x", autostart: "x", since: "x" }));
  const nexus = start(t, "agent-nexus", env);
  assert.ok(await until(() => fs.existsSync(path.join(state, "daemon.pid")) && owner(state) === nexus.child.pid), nexus.output);
});

test("a running agent-nexus service stays when the record names agent-switch", { timeout: 60_000 }, async (t) => {
  const { state, env } = emptyState();
  const run = start(t, "agent-nexus", env);
  assert.ok(await until(() => fs.existsSync(path.join(state, "daemon.pid")) && owner(state) === run.child.pid), run.output);
  fs.writeFileSync(path.join(state, "owner.json"), JSON.stringify({ v: 1, product: "@event4u/agent-switch", generation: 2, command: null, service: "x", autostart: "x", since: "x" }));
  await sleep(5_000);
  assert.equal(run.exited, false, run.output);
  assert.equal(owner(state), run.child.pid);
});

for (const [module, other] of [
  ["agent-switch", "agent-nexus"],
]) {
  test(`a running ${module} service leaves within seconds once the folder belongs to ${other}`, { timeout: 60_000 }, async (t) => {
    const { state, env } = emptyState();
    const run = start(t, module, env);
    assert.ok(await until(() => fs.existsSync(path.join(state, "daemon.pid")) && owner(state) === run.child.pid), run.output);
    fs.writeFileSync(path.join(state, "owner.json"), JSON.stringify({ v: 1, product: `@event4u/${other}`, generation: 2, command: null, service: "x", autostart: "x", since: "x" }));
    assert.ok(await until(() => run.exited, 15_000), `${module} kept running:\n${run.output}`);
    assert.match(run.output, /not the owner of this state folder any more/);
  });
}

test("while a replace is pending, neither service writes", { timeout: 60_000 }, async (t) => {
  const { state, env } = emptyState();
  fs.writeFileSync(path.join(state, "replace.json"), JSON.stringify({ v: 1, id: "r", from: "@event4u/agent-switch", to: "@event4u/agent-nexus", done: [] }));
  const both = [start(t, "agent-switch", env), start(t, "agent-nexus", env)];
  assert.ok(await until(() => both.every((r) => r.exited)), both.map((r) => r.output).join("\n"));
  assert.equal(fs.existsSync(path.join(state, "daemon.pid")), false);
});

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

// The machine-capacity verdict file (road-to-a-spawn-the-machine-can-carry 3.1, D1):
// one writer, the service that owns daemon.pid. A service that steps aside, or
// waits beside Agent Switch, never writes it; the file names its writer's pid.
const verdictWriter = (state) => {
  try {
    return JSON.parse(fs.readFileSync(path.join(state, "capacity", "verdict.json"), "utf8")).writer?.pid ?? null;
  } catch {
    return null;
  }
};

for (const second of ["agent-nexus", "agent-switch"]) {
  test(`only the agent-nexus service that owns daemon.pid writes the verdict file; ${second} beside it never does`, { timeout: 60_000 }, async (t) => {
    const { state, env } = emptyState();
    const a = start(t, "agent-nexus", env);
    assert.ok(await until(() => fs.existsSync(path.join(state, "daemon.pid")) && owner(state) === a.child.pid && verdictWriter(state) === a.child.pid), a.output);
    const b = start(t, second, env);
    assert.ok(await until(() => stepsAside(b)), `${second} kept running:\n${b.output}`);
    // Over several of its 2 s ticks the file is written by the owner alone.
    const seen = new Set();
    for (let i = 0; i < 25; i++) {
      const w = verdictWriter(state);
      if (w !== null) seen.add(w);
      await sleep(200);
    }
    assert.deepEqual([...seen], [a.child.pid]);
  });
}

test("an agent-nexus service waiting beside agent-switch writes no verdict file", { timeout: 60_000, skip: process.platform === "win32" ? "on Windows Nexus does not wait beside a build of Switch" : false }, async (t) => {
  const { state, env } = emptyState();
  const sw = start(t, "agent-switch", env);
  assert.ok(await until(() => fs.existsSync(path.join(state, "daemon.pid")) && owner(state) === sw.child.pid), sw.output);
  const nexus = start(t, "agent-nexus", env);
  assert.ok(await until(() => WAITING.test(nexus.output)), nexus.output);
  await sleep(5_000);
  assert.ok(stepsAside(nexus), nexus.output);
  assert.equal(fs.existsSync(path.join(state, "capacity", "verdict.json")), false, "the waiting service wrote the verdict file");
});
