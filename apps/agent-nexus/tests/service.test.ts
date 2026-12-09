import { spawn } from "node:child_process";
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

process.env.AGENT_SWITCH_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "asw-svc-"));
const S = await import("../src/service.js");

const EXEC = "/usr/bin/node";
const ARGS = ["/opt/agent-switch/dist/index.js", "service", "run"];

test("launchd plist carries the program args, RunAtLoad, and log paths", () => {
  const plist = S.launchdPlist(EXEC, ARGS, "/tmp/x.log", "com.example.test");
  assert.match(plist, /<key>Label<\/key><string>com\.example\.test<\/string>/);
  assert.match(plist, /<key>RunAtLoad<\/key><true\/>/);
  assert.ok(plist.includes(`<string>${EXEC}</string>`));
  assert.ok(plist.includes("<string>service</string>") && plist.includes("<string>run</string>"));
  assert.ok(plist.includes("<string>/tmp/x.log</string>"));
});

test("systemd unit runs the exec+args, restarts on failure, installs to default.target", () => {
  const unit = S.systemdUnit(EXEC, ARGS);
  assert.match(unit, /ExecStart=\/usr\/bin\/node \/opt\/agent-switch\/dist\/index\.js service run/);
  assert.match(unit, /Restart=on-failure/);
  assert.match(unit, /WantedBy=default\.target/);
});

test("schtasks create args register a logon-triggered task with the quoted command", () => {
  const args = S.schtasksCreateArgs(EXEC, ARGS, "TestTask");
  assert.deepEqual(args.slice(0, 4), ["/create", "/tn", "TestTask", "/tr"]);
  assert.ok(args.includes("/onlogon".replace("/", "")) || args.includes("onlogon"));
  const tr = args[args.indexOf("/tr") + 1];
  assert.ok(tr.includes(`"${EXEC}"`) && tr.includes("service") && tr.includes("run"));
});

test("rotateLog moves an oversized log to .1 and leaves a small one alone", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "asw-log-"));
  const log = path.join(dir, "daemon.log");

  fs.writeFileSync(log, "x".repeat(50));
  S.rotateLog(log, 1000); // under cap → untouched
  assert.equal(fs.existsSync(log), true);
  assert.equal(fs.existsSync(log + ".1"), false);

  fs.writeFileSync(log, "x".repeat(2000));
  S.rotateLog(log, 1000); // over cap → rotated
  assert.equal(fs.existsSync(log + ".1"), true);
  assert.equal(fs.existsSync(log), false);
});

test("after an update: re-install our own service, ask (terminal) or hint (no terminal) when there is none, leave a foreign one", () => {
  assert.equal(S.serviceAfterUpdate("this-cli", true), "reinstall");
  assert.equal(S.serviceAfterUpdate("this-cli", false), "reinstall");
  assert.equal(S.serviceAfterUpdate("not-installed", true), "ask");
  assert.equal(S.serviceAfterUpdate("not-installed", false), "hint");
  assert.equal(S.serviceAfterUpdate("other-cli", true), "leave");
  assert.equal(S.serviceAfterUpdate("other-cli", false), "leave");
});

test("launchctlSteps: launchd owns the daemon, so start, stop and restart go through it", () => {
  const p = "/u/Library/LaunchAgents/com.example.test.plist";
  assert.deepEqual(S.launchctlSteps("start", p, 501, "com.example.test"), [["load", p], ["kickstart", "gui/501/com.example.test"]]);
  assert.deepEqual(S.launchctlSteps("restart", p, 501, "com.example.test"), [["load", p], ["kickstart", "-k", "gui/501/com.example.test"]]);
  // KeepAlive restarts a killed daemon: stopping means unloading.
  assert.deepEqual(S.launchctlSteps("stop", p, 501, "com.example.test"), [["unload", p]]);
});

const HOME_ROOT = process.env.AGENT_SWITCH_HOME!;
const MANIFEST = path.join(HOME_ROOT, "service-manifest.json");

test("the shared manifest names whose service it is; a manifest from before the label counts by its files", () => {
  assert.equal(S.manifestOwner({ label: "com.event4u.agent-nexus", files: ["/x"] }), "own");
  assert.equal(S.manifestOwner({ label: "com.event4u.agent-switch", files: ["/x"] }), "Agent Switch");
  assert.equal(S.manifestOwner({ label: "com.example.else", files: ["/x"] }), "com.example.else");
  assert.equal(S.manifestOwner({ files: [] }), "none");
  for (const own of ["/h/Library/LaunchAgents/com.event4u.agent-nexus.plist", "/h/.config/systemd/user/agent-nexus.service", "schtasks:com.event4u.agent-nexus"]) {
    assert.equal(S.manifestOwner({ files: [own] }), "own", own);
  }
  assert.equal(S.manifestOwner({ files: ["/h/Library/LaunchAgents/com.event4u.agent-switch.plist"] }), "Agent Switch");
});

function captureStderr(fn: () => void): string {
  const original = console.error;
  let out = "";
  console.error = (...a: unknown[]) => void (out += a.join(" ") + "\n");
  try {
    fn();
  } finally {
    console.error = original;
  }
  return out;
}

test("service uninstall and stop leave the other product's registered service alone and say whose it is", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "asn-svc-other-"));
  const plist = path.join(dir, "com.event4u.agent-switch.plist");
  fs.writeFileSync(plist, "<plist/>");
  fs.writeFileSync(MANIFEST, JSON.stringify({ label: "com.event4u.agent-switch", files: [plist] }));
  try {
    for (const run of [() => S.serviceUninstall(), () => S.serviceStop()]) {
      const err = captureStderr(run);
      assert.match(err, /belongs to Agent Switch/);
      assert.equal(process.exitCode, 1);
      process.exitCode = 0;
    }
    assert.equal(fs.existsSync(plist), true, "the other product's registration is untouched");
    assert.equal(fs.existsSync(MANIFEST), true);
  } finally {
    process.exitCode = 0;
    fs.rmSync(MANIFEST, { force: true });
  }
});

test("service uninstall still removes this product's service from a manifest that predates the label", { skip: process.platform === "win32" ? "schtasks is not stubbed on Windows" : false }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "asn-svc-own-"));
  const file = path.join(dir, process.platform === "darwin" ? "com.event4u.agent-nexus.plist" : "agent-nexus.service");
  fs.writeFileSync(file, "x");
  fs.writeFileSync(MANIFEST, JSON.stringify({ files: [file] }));
  const log = console.log;
  console.log = () => {};
  try {
    S.serviceUninstall();
  } finally {
    console.log = log;
  }
  assert.equal(fs.existsSync(file), false);
  assert.equal(fs.existsSync(MANIFEST), false);
});

/** A sleeping process whose command line is `node <pkg>/dist/index.js`, its package named `name`. */
async function fakeDaemon(name: string): Promise<{ pid: number; stop: () => void }> {
  const pkg = fs.mkdtempSync(path.join(os.tmpdir(), "asn-daemon-"));
  fs.mkdirSync(path.join(pkg, "dist"));
  fs.writeFileSync(path.join(pkg, "package.json"), JSON.stringify({ name }));
  fs.writeFileSync(path.join(pkg, "dist", "index.js"), "setInterval(() => {}, 1000);\n");
  const child = spawn(process.execPath, [path.join(pkg, "dist", "index.js")], { stdio: "ignore" });
  // Its command line is readable once the program was started, not after a set time.
  await new Promise<void>((res, rej) => (child.once("spawn", () => res()), child.once("error", rej)));
  return { pid: child.pid!, stop: () => child.kill("SIGKILL") };
}

const gone = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return false;
  } catch {
    return true;
  }
};

test("service stop does not stop the other product's daemon; it stops this product's", { skip: process.platform === "win32" ? "no command line to read on Windows" : false }, async () => {
  const pidfile = path.join(HOME_ROOT, "daemon.pid");
  let other: { pid: number; stop: () => void } | undefined;
  let own: { pid: number; stop: () => void } | undefined;
  const log = console.log;
  console.log = () => {};
  try {
    other = await fakeDaemon("@event4u/agent-switch");
    own = await fakeDaemon("@event4u/agent-nexus");
    const otherPid = other.pid;
    fs.writeFileSync(pidfile, `${otherPid}\n`);
    const err = captureStderr(() => S.serviceStop());
    assert.match(err, /belongs to Agent Switch/);
    assert.equal(process.exitCode, 1);
    process.exitCode = 0;
    // A window in which the other daemon must NOT be stopped; the wait is the measurement.
    await new Promise((r) => setTimeout(r, 200));
    assert.doesNotThrow(() => process.kill(otherPid, 0), "the other product's daemon still runs");

    fs.writeFileSync(pidfile, `${own.pid}\n`);
    S.serviceStop();
    for (const end = Date.now() + 10_000; !gone(own.pid) && Date.now() < end; ) await new Promise((r) => setTimeout(r, 25));
    assert.ok(gone(own.pid), "this product's daemon was stopped");
  } finally {
    console.log = log;
    process.exitCode = 0;
    other?.stop();
    own?.stop();
    fs.rmSync(pidfile, { force: true });
  }
});

test("the CLI script of a daemon is read from its command line, also from a path with spaces", async () => {
  const { scriptInArgs } = await import("../src/service.js");
  const real = new Set(["/opt/node/lib/node_modules/@event4u/agent-switch/dist/index.js", "/Users/A B/My Apps/agent-switch/dist/index.js"]);
  const exists = (p: string) => real.has(p);
  assert.equal(scriptInArgs("/opt/node/bin/node /opt/node/lib/node_modules/@event4u/agent-switch/dist/index.js service run\n", exists), "/opt/node/lib/node_modules/@event4u/agent-switch/dist/index.js");
  assert.equal(scriptInArgs("/Users/A B/.nvm/node /Users/A B/My Apps/agent-switch/dist/index.js service run", exists), "/Users/A B/My Apps/agent-switch/dist/index.js");
  assert.equal(scriptInArgs("node /gone/dist/index.js service run", exists), null, "a script that is not there is no answer");
  assert.equal(scriptInArgs("node server.js", exists), null);
});

test("Nexus waits for a lock holder it knows is Switch, or cannot read while a bridged Switch is installed", async () => {
  const { holderIsSwitch } = await import("../src/service.js");
  assert.equal(holderIsSwitch("@event4u/agent-switch", () => false), true);
  assert.equal(holderIsSwitch("@event4u/agent-nexus", () => true), false, "another Nexus daemon: no wait");
  assert.equal(holderIsSwitch(null, () => true), true, "unreadable holder (Windows) beside a bridged Switch");
  assert.equal(holderIsSwitch(null, () => false), false, "unreadable holder, no Switch: no wait");
});
