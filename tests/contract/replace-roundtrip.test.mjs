// Replace Agent Switch with Agent Nexus and back, with both built CLIs, on the
// system the test runs on (CI: macOS, Linux, Windows). Real files in a throw-away
// home; launchctl, systemctl, schtasks and npm are stand-ins the CLIs reach only
// under the isolated runner's marker, and `npm install -g` links the built app.
// Profiles, credentials, usage history and routing must survive both
// directions, also with data only Nexus writes and with a change made in Switch
// between the two.
//
// Run through the isolated runner.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APPS = path.join(HERE, "..", "..", "apps");
const SWITCH = { npm: "@event4u/agent-switch", app: path.join(APPS, "agent-switch"), label: "com.event4u.agent-switch", unit: "agent-switch.service" };
const NEXUS = { npm: "@event4u/agent-nexus", app: path.join(APPS, "agent-nexus"), label: "com.event4u.agent-nexus", unit: "agent-nexus.service" };
const TOOLS = ["launchctl", "systemctl", "schtasks", "reg", "npm", "pgrep", "tasklist", "tmux"];
const win = process.platform === "win32";

function world() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "rt-home-"));
  const probe = fs.mkdtempSync(path.join(os.tmpdir(), "rt-probe-"));
  fs.writeFileSync(path.join(probe, ".agent-platform-test-isolated"), "");
  fs.mkdirSync(path.join(probe, "bin"));
  for (const t of TOOLS) fs.copyFileSync(path.join(HERE, "fixtures", "tool-standin.mjs"), path.join(probe, "bin", `${t}.mjs`));
  const prefix = path.join(home, ".npm-global");
  const npmRoot = win ? path.join(prefix, "node_modules") : path.join(prefix, "lib", "node_modules");
  fs.writeFileSync(path.join(probe, "machine.json"), JSON.stringify({ npmRoot, prefix, apps: { [SWITCH.npm]: SWITCH.app, [NEXUS.npm]: NEXUS.app } }));
  const state = path.join(home, ".agent-switch");
  const env = { ...process.env, HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: path.join(home, ".config"), AGENT_SWITCH_HOME: state, AGENT_PLATFORM_PROBE_ROOT: probe, AGENT_SWITCH_HOST_SOCKET: "as-roundtrip" };
  const installed = (p) => path.join(npmRoot, ...p.npm.split("/"), "dist", "index.js");
  const os_ = () => JSON.parse(fs.readFileSync(path.join(probe, "os.json"), "utf8"));
  return { home, probe, prefix, npmRoot, state, env, installed, os: os_ };
}

function cli(w, script, args) {
  const r = spawnSync(process.execPath, [script, ...args], { env: w.env, encoding: "utf8", timeout: 60_000 });
  return r;
}

/** Agent Switch installed the usual way, from before the owner record existed. */
function installSwitch(w) {
  fs.mkdirSync(path.join(w.npmRoot, "@event4u"), { recursive: true });
  fs.symlinkSync(SWITCH.app, path.join(w.npmRoot, "@event4u", "agent-switch"), "junction");
  const command = win ? path.join(w.prefix, "agent-switch.cmd") : path.join(w.prefix, "bin", "agent-switch");
  fs.mkdirSync(path.dirname(command), { recursive: true });
  fs.writeFileSync(command, "# @event4u/agent-switch\n");
  const index = w.installed(SWITCH);
  const args = [index, "service", "run"];
  const osState = { loaded: [], tasks: {}, calls: [] };
  let files;
  if (process.platform === "darwin") {
    const plist = path.join(w.home, "Library", "LaunchAgents", `${SWITCH.label}.plist`);
    fs.mkdirSync(path.dirname(plist), { recursive: true });
    fs.writeFileSync(plist, `<?xml version="1.0"?><plist><dict><key>Label</key><string>${SWITCH.label}</string><key>ProgramArguments</key><array>${[process.execPath, ...args].map((a) => `<string>${a}</string>`).join("")}</array></dict></plist>`);
    osState.loaded.push(SWITCH.label);
    files = [plist];
  } else if (process.platform === "linux") {
    const unit = path.join(w.home, ".config", "systemd", "user", SWITCH.unit);
    fs.mkdirSync(path.dirname(unit), { recursive: true });
    fs.writeFileSync(unit, `[Service]\nExecStart=${process.execPath} ${args.join(" ")}\n`);
    osState.loaded.push(SWITCH.unit);
    files = [unit];
  } else {
    osState.tasks[SWITCH.label] = `<Task><Actions><Exec><Command>"${process.execPath}"</Command><Arguments>${args.map((a) => `"${a}"`).join(" ")}</Arguments></Exec></Actions></Task>`;
    files = [`schtasks:${SWITCH.label}`];
  }
  fs.writeFileSync(path.join(w.probe, "os.json"), JSON.stringify(osState));
  fs.mkdirSync(w.state, { recursive: true });
  fs.writeFileSync(path.join(w.state, "service-manifest.json"), JSON.stringify({ label: SWITCH.label, files, invocation: { exec: process.execPath, args } }));
  fs.writeFileSync(path.join(w.state, "active-cli"), `${index}\n`);
  fs.writeFileSync(path.join(w.state, "daemon.pid"), "2147483646\n");
  for (const name of ["work", "home"]) {
    const config = path.join(w.state, "claude", name, "config");
    fs.mkdirSync(config, { recursive: true });
    fs.writeFileSync(path.join(config, ".credentials.json"), JSON.stringify({ claudeAiOauth: { accessToken: `fake-${name}` } }));
    fs.writeFileSync(path.join(config, "settings.json"), JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: "command", command: "agent-switch __hook-event", async: true, asw_managed: true }, { type: "command", command: "say done" }] }] } }));
    fs.writeFileSync(path.join(w.state, "claude", name, "usage-history.json"), JSON.stringify({ schema: 1, samples: [{ at: "2026-11-01T00:00:00Z", fiveHour: 12 }] }));
  }
  fs.writeFileSync(path.join(w.state, "mappings.json"), JSON.stringify({ schema: 2, mappings: { [path.join(w.home, "code", "a")]: { claude: "work" } } }));
  // Nexus's hook relay, left from an earlier try of Nexus: Nexus routes hooks through it, Switch must not.
  fs.mkdirSync(path.join(w.state, "bin"), { recursive: true });
  fs.writeFileSync(path.join(w.state, "bin", win ? "as-hook.exe" : "as-hook"), "relay");
}

/** What must survive: credentials, usage history, routing, Nexus-only data. */
function accountData(w) {
  const out = {};
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.credentials\.json$|usage-history\.json$|agent-switch\.db$/.test(e.name)) out[path.relative(w.state, p)] = fs.readFileSync(p, "utf8");
    }
  };
  walk(w.state);
  return out;
}

const owner = (w) => JSON.parse(fs.readFileSync(path.join(w.state, "owner.json"), "utf8"));
const mappings = (w) => JSON.parse(fs.readFileSync(path.join(w.state, "mappings.json"), "utf8"));
const registered = (w, p) => (process.platform === "darwin" ? w.os().loaded.includes(p.label) : process.platform === "linux" ? w.os().loaded.includes(p.unit) : p.label in w.os().tasks);

function assertOwnedBy(w, to, from, generation) {
  assert.deepEqual([owner(w).product, owner(w).generation, owner(w).command], [to.npm, generation, w.installed(to)]);
  assert.equal(fs.readFileSync(path.join(w.state, "active-cli"), "utf8").trim(), w.installed(to));
  assert.equal(fs.existsSync(path.join(w.npmRoot, ...from.npm.split("/"))), false, `${from.npm} was uninstalled`);
  assert.ok(fs.existsSync(w.installed(to)), `${to.npm} was installed`);
  const command = win ? path.join(w.prefix, "agent-switch.cmd") : path.join(w.prefix, "bin", "agent-switch");
  assert.equal(fs.readFileSync(command, "utf8"), `# ${to.npm}\n`, "the agent-switch command is the new product's");
  assert.equal(registered(w, to), true, "the service runs the new product");
  assert.equal(registered(w, from), false, "the old service is gone");
  assert.equal(JSON.parse(fs.readFileSync(path.join(w.state, "service-manifest.json"), "utf8")).label, to.label);
  assert.equal(fs.existsSync(path.join(w.state, "replace.json")), false);
  assert.equal(fs.existsSync(path.join(w.state, "replace-copies")) && fs.readdirSync(path.join(w.state, "replace-copies")).length > 0, false);
  for (const name of ["work", "home"]) {
    const hooks = JSON.parse(fs.readFileSync(path.join(w.state, "claude", name, "config", "settings.json"), "utf8")).hooks.Stop[0].hooks;
    const relay = path.join(w.state, "bin", win ? "as-hook.exe" : "as-hook");
    const managed = to === NEXUS ? `'${relay}' agent-switch __hook-event` : "agent-switch __hook-event";
    assert.deepEqual(hooks.map((h) => h.command), [managed, "say done"], "managed hooks run the new product; the user's own hook is untouched");
  }
}

test("Agent Switch → Agent Nexus → Agent Switch → Agent Nexus keeps every account, the usage history and the routing", { timeout: 300_000 }, (t) => {
  for (const p of [SWITCH, NEXUS]) assert.ok(fs.existsSync(path.join(p.app, "dist", "index.js")), `${p.npm} is not built`);
  const w = world();
  t.after(() => {
    fs.rmSync(w.home, { recursive: true, force: true });
    fs.rmSync(w.probe, { recursive: true, force: true });
  });
  installSwitch(w);
  const start = accountData(w);
  assert.equal(cli(w, w.installed(SWITCH), ["list", "--json"]).status, 0);

  // A second install of Nexus is refused by npm's preinstall and by the CLI.
  const pre = spawnSync(process.execPath, [path.join(NEXUS.app, "scripts", "preinstall.mjs")], { env: { ...w.env, npm_config_global: "true", npm_config_prefix: w.prefix }, encoding: "utf8" });
  assert.equal(pre.status, 1, "a raw global install of Nexus is refused");
  assert.match(pre.stderr, /Agent Switch is installed for this user[\s\S]*npx @event4u\/agent-nexus replace/);

  // 1. Switch → Nexus, run from Nexus as `npx` would.
  const toNexus = cli(w, path.join(NEXUS.app, "dist", "index.js"), ["replace", "--yes", "--json"]);
  assert.equal(toNexus.status, 0, toNexus.stderr + toNexus.stdout);
  assert.equal(JSON.parse(toNexus.stdout.trim().split("\n").pop()).ok, true);
  assertOwnedBy(w, NEXUS, SWITCH, 1);
  assert.deepEqual(accountData(w), start);
  assert.ok(w.os().calls.some((c) => c.startsWith(`npm install -g ${NEXUS.npm}@`)));

  // Switch is fenced now, even run from elsewhere; Nexus works.
  const fenced = cli(w, path.join(SWITCH.app, "dist", "index.js"), ["activate", "--json"]);
  assert.notEqual(fenced.status, 0);
  assert.match(fenced.stderr, /Agent Nexus is installed for this user/);
  const listed = cli(w, w.installed(NEXUS), ["list", "--json"]);
  assert.equal(listed.status, 0, listed.stderr);
  assert.match(listed.stdout, /work/);

  // Nexus writes data Switch does not know: a routing rule through the CLI,
  // members of newer formats, its own session store.
  const mapped = cli(w, w.installed(NEXUS), ["map", "--provider", "claude", "home", path.join(w.home, "code", "b")]);
  assert.equal(mapped.status, 0, mapped.stderr);
  const m = mappings(w);
  m.nexusOnly = { kept: true };
  fs.writeFileSync(path.join(w.state, "mappings.json"), JSON.stringify(m));
  const hist = path.join(w.state, "claude", "work", "usage-history.json");
  fs.writeFileSync(hist, JSON.stringify({ ...JSON.parse(fs.readFileSync(hist, "utf8")), statusline: { schema: 1 } }));
  fs.mkdirSync(path.join(w.state, "store"), { recursive: true });
  fs.writeFileSync(path.join(w.state, "store", "agent-switch.db"), "SQLite format 3\0 nexus sessions");
  const nexusData = accountData(w);

  // 2. Nexus → Switch.
  const toSwitch = cli(w, path.join(SWITCH.app, "dist", "index.js"), ["replace", "--yes", "--json"]);
  assert.equal(toSwitch.status, 0, toSwitch.stderr + toSwitch.stdout);
  assertOwnedBy(w, SWITCH, NEXUS, 2);
  assert.deepEqual(accountData(w), nexusData, "credentials, history and Nexus's store survive the way back");
  assert.deepEqual(mappings(w).nexusOnly, { kept: true });

  // Switch changes the routing; its writer keeps what it does not know.
  const switchMap = cli(w, w.installed(SWITCH), ["map", "--provider", "claude", "work", path.join(w.home, "code", "c")]);
  assert.equal(switchMap.status, 0, switchMap.stderr);
  const afterSwitch = mappings(w);
  assert.deepEqual(afterSwitch.nexusOnly, { kept: true });
  for (const dir of ["a", "b", "c"]) assert.ok(path.join(w.home, "code", dir) in afterSwitch.mappings, `rule for ${dir}`);

  // 3. Switch → Nexus again: Nexus sees the change made in Switch.
  const again = cli(w, path.join(NEXUS.app, "dist", "index.js"), ["replace", "--yes", "--json"]);
  assert.equal(again.status, 0, again.stderr + again.stdout);
  assertOwnedBy(w, NEXUS, SWITCH, 3);
  const shown = cli(w, w.installed(NEXUS), ["mappings", "--json"]);
  assert.equal(shown.status, 0, shown.stderr);
  for (const dir of ["a", "b", "c"]) assert.ok(shown.stdout.includes(JSON.stringify(path.join(w.home, "code", dir)).slice(1, -1)), `Nexus routes ${dir}: ${shown.stdout}`);
  assert.deepEqual(accountData(w), nexusData);
});

test("a replace back to Switch refuses, with the list, while Nexus-only routing is in use", { timeout: 120_000 }, (t) => {
  const w = world();
  t.after(() => {
    fs.rmSync(w.home, { recursive: true, force: true });
    fs.rmSync(w.probe, { recursive: true, force: true });
  });
  installSwitch(w);
  assert.equal(cli(w, path.join(NEXUS.app, "dist", "index.js"), ["replace", "--yes", "--json"]).status, 0);
  const m = mappings(w);
  m.remotes = { "github.com/acme": { claude: "work" } };
  fs.writeFileSync(path.join(w.state, "mappings.json"), JSON.stringify(m));
  const before = fs.readFileSync(path.join(w.state, "owner.json"), "utf8");
  const r = cli(w, path.join(SWITCH.app, "dist", "index.js"), ["replace", "--yes"]);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /remote routing rules \(github\.com\/acme\)/);
  assert.equal(fs.readFileSync(path.join(w.state, "owner.json"), "utf8"), before, "nothing changed");
  assert.equal(fs.existsSync(path.join(w.state, "replace.json")), false);
});
