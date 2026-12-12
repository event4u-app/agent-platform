// Roadmap 3.3 and 3.5: the supervisor lives only while an environment runs,
// one per home; warnings reach the operating system only when no surface is open.
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";

import { notifyCommand, osNotifier } from "../src/notify.js";
import { ensureSupervisor, supervise, SUPERVISE_MAX_FAILED_ROUNDS } from "../src/supervisor.js";
import { touchSurface } from "../src/warnings.js";
import { cli, deps, fixture, spawnCli, START, tempDir } from "./helpers.js";

const M = 60_000;

function recorder(): { sent: { title: string; body: string }[]; notify(title: string, body: string): Promise<{ sent: boolean; reason: null }> } {
  const sent: { title: string; body: string }[] = [];
  return { sent, notify: async (title, body) => (sent.push({ title, body }), { sent: true, reason: null }) };
}

test("the supervisor exits at once when nothing runs and leaves no pid file (no permanent service)", async (t) => {
  const f = fixture(t);
  const env = { EVENT4U_ENVIRONMENT_HOME: f.home };
  const r = await supervise(env, deps(f), { notifier: recorder() });
  assert.deepEqual([r.exit, r.rounds], ["nothing-runs", 1]);
  assert.equal(fs.existsSync(path.join(f.home, "supervisor.pid")), false);
});

test("the real supervisor process exits on its own when nothing runs", (t) => {
  const home = path.join(tempDir(t), "home");
  const started = Date.now();
  const r = spawnCli(["__supervise"], { EVENT4U_ENVIRONMENT_HOME: home, EVENT4U_ENVIRONMENT_DOCKER: path.join(home, "no-docker") });
  assert.equal(r.status, 0, r.stderr);
  assert.ok(Date.now() - started < 20_000, "it did not wait for an interval");
  assert.equal(fs.existsSync(path.join(home, "supervisor.pid")), false);
});

test("the supervisor sweeps on its interval, warns once before the lifetime strikes, and exits with the last environment", async (t) => {
  const f = fixture(t);
  const clock = { t: START };
  assert.equal((await cli(f, ["up", "--for", "30m"], { clock })).code, 0);
  const env = { EVENT4U_ENVIRONMENT_HOME: f.home };
  const n = recorder();
  const lines: string[] = [];
  let peak = false;
  const d = deps(f, { clock });
  const sleep = d.sleep;
  d.sleep = async (ms) => {
    peak ||= fs.existsSync(path.join(f.home, "supervisor.pid"));
    await sleep(ms);
  };
  const r = await supervise(env, d, { notifier: n, intervalMs: M, log: (l) => lines.push(l) });
  assert.equal(r.exit, "nothing-runs");
  assert.ok(peak, "it held the pid file while it ran");
  assert.equal(r.rounds, 31, "one round a minute until the lifetime struck");
  assert.deepEqual(r.actions.map((a) => a.action), ["stopped"]);
  assert.equal(n.sent.length, 1, "one notification, not one per round");
  assert.match(n.sent[0]?.body ?? "", /shop\.main stops in 15 min/);
  assert.match(lines.join("\n"), /shop\.main: stopped/);
  assert.equal((await cli(f, ["status", "shop.main", "--json"], { clock })).json().environment.state, "stopped");
  assert.equal(fs.existsSync(path.join(f.home, "supervisor.pid")), false);
});

test("with a surface open the supervisor sends no notification", async (t) => {
  const f = fixture(t);
  const clock = { t: START };
  await cli(f, ["up", "--for", "10m"], { clock });
  const env = { EVENT4U_ENVIRONMENT_HOME: f.home };
  touchSurface(env, "nexus", new Date(clock.t));
  const n = recorder();
  const r = await supervise(env, deps(f, { clock }), { notifier: n, maxRounds: 1 });
  assert.equal(r.exit, "rounds");
  assert.deepEqual(n.sent, []);
  assert.match(r.skipped[0]?.reason ?? "", /a surface is open \(nexus\)/);
});

test("one supervisor per home: a live pid file wins; a dead one is taken over", async (t) => {
  const f = fixture(t);
  await cli(f, ["up"]);
  const env = { EVENT4U_ENVIRONMENT_HOME: f.home };
  const pidFile = path.join(f.home, "supervisor.pid");
  fs.writeFileSync(pidFile, `${process.ppid}\n`);
  assert.equal((await supervise(env, deps(f), { notifier: recorder() })).exit, "another-supervisor");
  assert.equal(fs.readFileSync(pidFile, "utf8").trim(), String(process.ppid), "it left the other's pid file alone");
  assert.equal(ensureSupervisor(env, deps(f)), null, "and up starts no second one");
  fs.writeFileSync(pidFile, "2147483646\n");
  assert.equal((await supervise(env, deps(f), { notifier: recorder(), maxRounds: 1 })).exit, "rounds");
  assert.equal(fs.existsSync(pidFile), false);
});

test("up and start ask for the supervisor; nothing running asks for none", async (t) => {
  const f = fixture(t);
  const spawned: string[][] = [];
  await cli(f, ["up"], { spawned });
  assert.deepEqual(spawned, [["__supervise"]]);
  await cli(f, ["stop"], { spawned });
  const env = { EVENT4U_ENVIRONMENT_HOME: f.home };
  assert.equal(ensureSupervisor(env, deps(f)), null);
  await cli(f, ["start", "--detach"], { spawned });
  assert.deepEqual(spawned.map((a) => a[0]), ["__supervise", "__supervise", "__op"]);
});

test("an engine that stays down ends the supervisor after a few failed rounds", async (t) => {
  const f = fixture(t);
  const clock = { t: START };
  await cli(f, ["up", "--for", "1m"], { clock });
  f.engine.down = true;
  const env = { EVENT4U_ENVIRONMENT_HOME: f.home };
  const r = await supervise(env, deps(f, { clock }), { notifier: recorder(), intervalMs: M });
  assert.deepEqual([r.exit, r.rounds], ["failing", SUPERVISE_MAX_FAILED_ROUNDS]);
});

test("the notification command per platform, behind an injectable runner", async () => {
  const mac = notifyCommand("darwin", 'Title "x"', "body; rm -rf ~");
  assert.ok("bin" in mac && mac.bin === "osascript");
  assert.deepEqual(mac.args.slice(-2), ['Title "x"', "body; rm -rf ~"], "title and body are arguments, never script text");
  const linux = notifyCommand("linux", "t", "b");
  assert.ok("bin" in linux && linux.bin === "notify-send");
  const win = notifyCommand("win32", "t", "b");
  assert.ok("reason" in win && /Windows/.test(win.reason));
  const calls: string[][] = [];
  const ok = osNotifier("linux", async (bin, args) => (calls.push([bin, ...args]), { code: 0, stderr: "" }));
  assert.deepEqual(await ok.notify("t", "b"), { sent: true, reason: null });
  assert.deepEqual(calls, [["notify-send", "--app-name", "Agent Environment", "t", "b"]]);
  const bad = osNotifier("linux", async () => ({ code: 127, stderr: "notify-send was not found" }));
  assert.deepEqual(await bad.notify("t", "b"), { sent: false, reason: "notify-send failed: notify-send was not found" });
  assert.equal((await osNotifier("win32", async () => assert.fail("no command on Windows")).notify("t", "b")).sent, false);
});
