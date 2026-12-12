import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

import { bridgeTarget, bridgedEnv, findNexus, forwardedArgv, forwards, VIA_BRIDGE_VAR, type BridgeEnv } from "../src/nexus-bridge.js";
import { runDaemon } from "../src/daemon.js";
import { ownRegistration, removeOwnManifest } from "../src/service.js";

const CLI = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../dist/index.js");

/** A machine made of a file table (with links); nothing real is read. */
function machine(platform: NodeJS.Platform, selfFile: string, files: Record<string, string>, links: Record<string, string> = {}, vars: Record<string, string> = {}): BridgeEnv {
  const P = platform === "win32" ? path.win32 : path.posix;
  const dirs = new Set<string>();
  for (const f of [...Object.keys(files), ...Object.keys(links)]) for (let d = P.dirname(f); d !== P.dirname(d); d = P.dirname(d)) dirs.add(d);
  return {
    platform,
    vars,
    selfFile,
    exists: (p) => p in files || p in links || dirs.has(p),
    realpath: (p) => (p in links ? links[p] : p in files || dirs.has(p) ? p : null),
    readJson: (p) => (p in files ? JSON.parse(files[p]) : null),
  };
}

const NM = "/opt/homebrew/lib/node_modules/@event4u";
const SELF = `${NM}/agent-switch/dist/nexus-bridge.js`;
const NEXUS = `${NM}/agent-nexus/dist/index.js`;
const nexusPkg = { [`${NM}/agent-nexus/package.json`]: JSON.stringify({ name: "@event4u/agent-nexus" }), [NEXUS]: "" };

test("Nexus beside this package in the same node_modules is found without any PATH", () => {
  assert.equal(findNexus(machine("darwin", SELF, nexusPkg)), NEXUS);
});

test("a folder named agent-nexus that holds another package is not Nexus", () => {
  const files = { [`${NM}/agent-nexus/package.json`]: JSON.stringify({ name: "agent-nexus" }), [NEXUS]: "" };
  assert.equal(findNexus(machine("darwin", SELF, files)), null);
});

test("a checkout never hands over, so a workspace link on PATH cannot take a test's commands", () => {
  const self = "/code/agent-platform/apps/agent-switch/dist/nexus-bridge.js";
  const linked = machine("darwin", self, nexusPkg, { "/code/agent-platform/node_modules/.bin/agent-nexus": NEXUS }, { PATH: "/code/agent-platform/node_modules/.bin:/usr/bin" });
  assert.equal(findNexus(linked), null);
  const asked = machine("darwin", self, nexusPkg, { "/code/agent-platform/node_modules/.bin/agent-nexus": NEXUS }, { PATH: "/code/agent-platform/node_modules/.bin", AGENT_SWITCH_BRIDGE: "on" });
  assert.equal(findNexus(asked), NEXUS, "AGENT_SWITCH_BRIDGE=on lets a checkout hand over");
});

test("an installed Switch finds a Nexus under another prefix through PATH", () => {
  const self = "/Users/u/.nvm/versions/node/v22/lib/node_modules/@event4u/agent-switch/dist/nexus-bridge.js";
  assert.equal(findNexus(machine("darwin", self, nexusPkg, { "/opt/homebrew/bin/agent-nexus": NEXUS }, { PATH: "/usr/bin:/opt/homebrew/bin" })), NEXUS);
});

test("a PATH entry that leads back to this package is never taken", () => {
  const files = { [`${NM}/agent-switch/package.json`]: JSON.stringify({ name: "@event4u/agent-nexus" }), [`${NM}/agent-switch/dist/index.js`]: "" };
  assert.equal(findNexus(machine("darwin", SELF, files, { "/usr/local/bin/agent-nexus": `${NM}/agent-switch/dist/index.js` }, { PATH: "/usr/local/bin" })), null);
});

test("Windows: the npm shim on PATH points at node_modules beside it", () => {
  const prefix = "C:\\Users\\u\\AppData\\Roaming\\npm";
  const entry = `${prefix}\\node_modules\\@event4u\\agent-nexus\\dist\\index.js`;
  const files = { [`${prefix}\\agent-nexus.cmd`]: "", [`${prefix}\\node_modules\\@event4u\\agent-nexus\\package.json`]: JSON.stringify({ name: "@event4u/agent-nexus" }), [entry]: "" };
  const self = "C:\\Users\\u\\AppData\\Roaming\\nvm\\v22\\node_modules\\@event4u\\agent-switch\\dist\\nexus-bridge.js";
  assert.equal(findNexus(machine("win32", self, files, {}, { Path: `C:\\Windows;${prefix}` })), entry);
});

test("what concerns this package stays here; everything else goes to Nexus; off keeps all here", () => {
  const e = machine("darwin", SELF, nexusPkg);
  for (const argv of [["version"], ["--version"], ["update"], ["check-update", "--json"], ["uninstall"], ["nexus-bridge", "--json"], ["service", "run"]]) {
    assert.equal(bridgeTarget(argv, e), null, argv.join(" "));
  }
  for (const argv of [[], ["list", "--json"], ["service", "install"], ["__hook-event"], ["dir", "--provider", "claude", "--guard"], ["gui"]]) {
    assert.equal(bridgeTarget(argv, e), NEXUS, argv.join(" ") || "(bare)");
  }
  assert.equal(bridgeTarget(["list"], machine("darwin", SELF, nexusPkg, {}, { AGENT_SWITCH_BRIDGE: "off" })), null);
  assert.equal(bridgeTarget(["list"], machine("darwin", SELF, {})), null, "no Nexus: everything runs here");
});

test("e2e: an installed Switch passes a command on to the Nexus beside it, with its exit code", () => {
  // Switch has no runtime dependencies, so its built dist is the installed package.
  const nm = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "asw-bridge-")), "lib", "node_modules", "@event4u");
  const sw = path.join(nm, "agent-switch");
  fs.cpSync(path.dirname(CLI), path.join(sw, "dist"), { recursive: true });
  fs.copyFileSync(path.join(path.dirname(CLI), "..", "package.json"), path.join(sw, "package.json"));
  const nx = path.join(nm, "agent-nexus");
  fs.mkdirSync(path.join(nx, "dist"), { recursive: true });
  fs.writeFileSync(path.join(nx, "package.json"), JSON.stringify({ name: "@event4u/agent-nexus" }));
  fs.writeFileSync(path.join(nx, "dist", "index.js"), `console.log("nexus:" + JSON.stringify(process.argv.slice(2))); process.exit(7);\n`);
  const cli = path.join(sw, "dist", "index.js");
  // No PATH entry at all: a background service finds Nexus the same way.
  const env: NodeJS.ProcessEnv = { ...process.env, PATH: "" };
  delete env.AGENT_SWITCH_BRIDGE;
  try {
    const r = spawnSync(process.execPath, [cli, "list", "--json"], { env, encoding: "utf8" });
    assert.equal(r.stdout.trim(), `nexus:["list","--json"]`);
    assert.equal(r.status, 7);

    assert.equal(JSON.parse(spawnSync(process.execPath, [cli, "nexus-bridge", "--json"], { env, encoding: "utf8" }).stdout).active, true);

    const un = spawnSync(process.execPath, [cli, "uninstall", "--force"], { env, encoding: "utf8" });
    assert.notEqual(un.status, 0);
    assert.match(un.stderr, /would delete its accounts too/);
    assert.ok(fs.existsSync(process.env.AGENT_SWITCH_HOME!), "the shared state folder is still there");

    const off = spawnSync(process.execPath, [cli, "nexus-bridge", "--json"], { env: { ...env, AGENT_SWITCH_BRIDGE: "off" }, encoding: "utf8" });
    assert.equal(JSON.parse(off.stdout).active, false);
    const unOff = spawnSync(process.execPath, [cli, "uninstall", "--force"], { env: { ...env, AGENT_SWITCH_BRIDGE: "off" }, encoding: "utf8" });
    assert.notEqual(unOff.status, 0, "the bridge being off does not make the shared folder Switch's alone");
    assert.match(unOff.stderr, /would delete its accounts too/);
  } finally {
    fs.rmSync(path.dirname(path.dirname(path.dirname(nm))), { recursive: true, force: true });
  }
});

test("the daemon steps down at start beside Nexus, before it takes the single-instance lock", async () => {
  const lines: string[] = [];
  let removed = 0;
  await runDaemon({ log: (l) => lines.push(l), stepDown: { when: () => true, then: () => removed++ } });
  assert.equal(removed, 1);
  assert.match(lines.join("\n"), /steps down/);
  assert.doesNotMatch(lines.join("\n"), /started/);
});

test("a running daemon steps down within one check once Nexus appears", async () => {
  const lines: string[] = [];
  let present = false;
  let removed = 0;
  let exited = 0;
  setTimeout(() => (present = true), 30);
  await runDaemon({ log: (l) => lines.push(l), stepDown: { when: () => present, then: () => removed++, everyMs: 10, exit: () => exited++ } });
  assert.equal(removed, 1);
  assert.equal(exited, 1);
  assert.match(lines.join("\n"), /started/);
  assert.match(lines.join("\n"), /steps down/);
});

test("stepping down removes the shared manifest only while it is Switch's", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "asw-manifest-"));
  const file = path.join(dir, "service-manifest.json");
  try {
    fs.writeFileSync(file, JSON.stringify({ label: "com.event4u.agent-nexus", files: ["/x/com.event4u.agent-nexus.plist"] }));
    removeOwnManifest(file);
    assert.ok(fs.existsSync(file), "Nexus's manifest stays");
    fs.writeFileSync(file, JSON.stringify({ label: "com.event4u.agent-switch", files: ["/x/com.event4u.agent-switch.plist"] }));
    removeOwnManifest(file);
    assert.ok(!fs.existsSync(file), "Switch's own manifest goes");
    assert.deepEqual(fs.readdirSync(dir), [], "nothing is left aside");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("the own registration is named by label and path, never read from the shared manifest", () => {
  // Joined with this host's separator: the platform argument only picks the layout.
  assert.equal(ownRegistration("darwin", "/Users/u"), path.join("/Users/u", "Library", "LaunchAgents", "com.event4u.agent-switch.plist"));
  assert.equal(ownRegistration("linux", "/home/u"), path.join("/home/u", ".config", "systemd", "user", "agent-switch.service"));
  assert.equal(ownRegistration("win32", "C:\\Users\\u"), "schtasks:com.event4u.agent-switch");
});

test("forwards: flags between service and run keep the step-down local; replace and nexus-bridge stay; off keeps all", () => {
  const on = {};
  for (const argv of [["service", "run"], ["service", "--json", "run"], ["replace", "--yes"], ["nexus-bridge", "--json"], ["update"], ["uninstall"]]) {
    assert.equal(forwards(argv, on), false, argv.join(" "));
  }
  for (const argv of [["list"], ["service", "status"], ["service", "--json", "status"], ["dir", "--guard"], []]) {
    assert.equal(forwards(argv, on), true, argv.join(" ") || "(no command)");
  }
  assert.equal(forwards(["list"], { AGENT_SWITCH_BRIDGE: "off" }), false);
});

// road-to-environments-started-from-nexus 6.4: Switch has no environment command of its own;
// every `environment …` form, the deleting ones included, goes on to Nexus whole.
test("environment commands pass on to Nexus whole; Switch keeps none of them", () => {
  for (const argv of [["environment", "status", "--json"], ["environment", "up", "--tree", "t1"], ["environment", "remove", "--data"], ["environment", "share"]]) {
    assert.equal(forwards(argv, {}), true, argv.join(" "));
    assert.deepEqual(forwardedArgv(argv), argv);
  }
});

// Agent Nexus reads every `--flag` as its own, also after `--`: a wrapped `codex exec --json`
// would make its `dir` print JSON where the wrapper expects a path. The start's arguments stay here.
test("a forwarded dir drops the start's arguments after --; other commands pass on whole", () => {
  assert.deepEqual(forwardedArgv(["dir", "--provider", "codex", "--guard", "--", "exec", "--json", "--launch"]), ["dir", "--provider", "codex", "--guard"]);
  assert.deepEqual(forwardedArgv(["dir", "--provider", "claude", "--guard"]), ["dir", "--provider", "claude", "--guard"]);
  assert.deepEqual(forwardedArgv(["exec", "--provider", "codex", "--", "exec", "--json"]), ["exec", "--provider", "codex", "--", "exec", "--json"]);
  assert.deepEqual(forwardedArgv([]), []);
});

test("a forwarded command tells Nexus it came through the bridge; the caller's environment is otherwise kept", () => {
  assert.equal(VIA_BRIDGE_VAR, "AGENT_NEXUS_VIA_BRIDGE");
  const vars = { PATH: "/usr/bin", HOME: "/h" };
  const out = bridgedEnv(vars);
  assert.deepEqual(out, { PATH: "/usr/bin", HOME: "/h", AGENT_NEXUS_VIA_BRIDGE: "agent-switch" });
  assert.equal("AGENT_NEXUS_VIA_BRIDGE" in vars, false, "the caller's own table is not changed");
});

test("e2e: the Nexus a command is passed on to sees AGENT_NEXUS_VIA_BRIDGE=agent-switch", () => {
  const nm = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "asw-marker-")), "lib", "node_modules", "@event4u");
  const sw = path.join(nm, "agent-switch");
  fs.cpSync(path.dirname(CLI), path.join(sw, "dist"), { recursive: true });
  fs.copyFileSync(path.join(path.dirname(CLI), "..", "package.json"), path.join(sw, "package.json"));
  const nx = path.join(nm, "agent-nexus");
  fs.mkdirSync(path.join(nx, "dist"), { recursive: true });
  fs.writeFileSync(path.join(nx, "package.json"), JSON.stringify({ name: "@event4u/agent-nexus" }));
  fs.writeFileSync(path.join(nx, "dist", "index.js"), `console.log("via:" + process.env.AGENT_NEXUS_VIA_BRIDGE); process.exit(3);\n`);
  const env: NodeJS.ProcessEnv = { ...process.env, PATH: "" };
  delete env.AGENT_SWITCH_BRIDGE;
  delete env.AGENT_NEXUS_VIA_BRIDGE;
  try {
    const r = spawnSync(process.execPath, [path.join(sw, "dist", "index.js"), "list"], { env, encoding: "utf8" });
    assert.equal(r.stdout.trim(), "via:agent-switch");
    assert.equal(r.status, 3, "the exit code is still Nexus's own");
  } finally {
    fs.rmSync(path.dirname(path.dirname(path.dirname(nm))), { recursive: true, force: true });
  }
});
