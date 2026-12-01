// The isolated test runner: nothing a test does may reach the
// owner's installation.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "scripts", "test-isolated.mjs");

const run = (code, extraEnv = {}) =>
  spawnSync(process.execPath, [SCRIPT, "--", process.execPath, "-e", code], {
    encoding: "utf8",
    env: { ...process.env, ...extraEnv },
  });

test("home and state root are temporary", () => {
  const r = run(
    "const os=require('node:os');console.log(JSON.stringify({home:os.homedir(),state:process.env.AGENT_SWITCH_HOME,socket:process.env.AGENT_SWITCH_HOST_SOCKET}))",
  );
  assert.equal(r.status, 0, r.stderr);
  const seen = JSON.parse(r.stdout.trim().split("\n")[0]);
  assert.notEqual(seen.home, os.userInfo().homedir);
  assert.ok(!seen.home.startsWith(os.userInfo().homedir + path.sep));
  assert.ok(seen.state.startsWith(seen.home + path.sep));
  assert.match(seen.socket, /^as-test-/);
});

test("the other-product check sees a temporary machine", () => {
  const r = run(
    "const p=process.env.AGENT_PLATFORM_PROBE_ROOT;console.log(JSON.stringify({home:require('node:os').homedir(),probe:p,marker:require('node:fs').existsSync(require('node:path').join(p,'.agent-platform-test-isolated'))}))",
    { AGENT_PLATFORM_PROBE_ROOT: "/" },
  );
  assert.equal(r.status, 0, r.stderr);
  const seen = JSON.parse(r.stdout.trim().split("\n")[0]);
  assert.equal(path.dirname(seen.probe), path.dirname(seen.home));
  assert.equal(seen.marker, true, "the CLI honours the probe root only beside this marker");
});

test("variables that point at real profiles are removed", () => {
  const r = run("console.log(Object.keys(process.env).filter(k=>/^(CLAUDE|CODEX|ANTIGRAVITY|EVENT4U|AGENT_SWITCH)_?/.test(k)).sort().join(','))", {
    CLAUDE_CONFIG_DIR: "/real/profile",
    CODEX_HOME: "/real/codex",
    AGENT_SWITCH_ORIGIN: "pty",
    EVENT4U_CONFIG_HOME: "/real/ac",
  });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim().split("\n")[0], "AGENT_SWITCH_HOME,AGENT_SWITCH_HOST_SOCKET");
});

test("service and keychain tools are blocked and reported", () => {
  const r = run(
    "const {spawnSync}=require('node:child_process');for(const t of ['launchctl','systemctl','schtasks','security','osascript','open'])console.log(t,spawnSync(t,['x']).status)",
  );
  assert.equal(r.status, 0, r.stderr);
  for (const tool of ["launchctl", "systemctl", "schtasks", "security", "osascript", "open"]) {
    assert.match(r.stdout, new RegExp(`${tool} 97`));
  }
  assert.match(r.stdout, /blocked tool calls: .*launchctl 1/);
});

test("the command's exit code is passed on", () => {
  assert.equal(run("process.exit(3)").status, 3);
});

test("the search path keeps its own name and its entries, so `node` stays found (Windows spells it Path)", () => {
  const original = process.env.PATH ?? process.env.Path ?? "";
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => k.toUpperCase() !== "PATH"));
  const r = spawnSync(process.execPath, [SCRIPT, "--", process.execPath, "-e", "console.log(JSON.stringify(Object.entries(process.env).filter(([k])=>k.toUpperCase()==='PATH')))"], {
    encoding: "utf8",
    env: { ...env, Path: original },
  });
  assert.equal(r.status, 0, r.stderr);
  const seen = JSON.parse(r.stdout.trim().split("\n")[0]);
  assert.equal(seen.length, 1, `one search path, not two: ${JSON.stringify(seen.map(([k]) => k))}`);
  const [key, value] = seen[0];
  assert.equal(key, "Path");
  const parts = value.split(path.delimiter);
  assert.ok(parts.length > 1, "the stand-ins come first, then the original entries");
  assert.equal(parts.slice(1).join(path.delimiter), original);
});
