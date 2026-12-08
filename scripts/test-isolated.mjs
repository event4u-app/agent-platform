#!/usr/bin/env node
// Runs a command so that it cannot touch the installed products:
// temporary home and state root, own tmux socket, no variables that point at
// real profiles, and service, keychain and GUI tools replaced by failing stubs.
//
//   node scripts/test-isolated.mjs [--cwd DIR] -- <command> [args…]
//
// This covers automated tests. Starting a service or the desktop app by hand
// still needs a separate OS user or a virtual machine.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { PRODUCTS } from "./products.mjs";

const BLOCKED = ["launchctl", "systemctl", "schtasks", "security", "osascript", "open"];
// The agents' own profiles, plus what each product declares in its registry entry.
const isolations = Object.values(PRODUCTS).map((p) => p.isolation);
const STRIP = ["CLAUDE", "CODEX", "ANTIGRAVITY", ...isolations.flatMap((i) => i.stripEnv)];
const REAL_PROFILE_VARS = new RegExp(`^(${STRIP.join("|")})`);
const realHome = os.userInfo().homedir;
const SERVICE_ENTRIES = [
  ...isolations.flatMap((i) => i.services.launchd.map((label) => path.join(realHome, "Library", "LaunchAgents", `${label}.plist`))),
  ...isolations.flatMap((i) => i.services.systemd.map((unit) => path.join(realHome, ".config", "systemd", "user", unit))),
];

/** Stop every tmux server whose socket lives under `dir` (a test that failed or
 *  timed out before its own teardown leaves its server and panes running). */
function stopTmuxServers(dir, env) {
  if (process.platform === "win32") return [];
  const kind = (file) => {
    try {
      return fs.lstatSync(file);
    } catch {
      return null;
    }
  };
  const failed = [];
  let folders = [];
  try {
    folders = fs.readdirSync(dir).filter((f) => f.startsWith("tmux-") && kind(path.join(dir, f))?.isDirectory());
  } catch {
    return failed;
  }
  for (const folder of folders) {
    let entries = [];
    try {
      entries = fs.readdirSync(path.join(dir, folder));
    } catch {
      continue;
    }
    // Only real sockets (never a link that could lead to a person's own server), with no config read.
    for (const file of entries.map((name) => path.join(dir, folder, name)).filter((f) => kind(f)?.isSocket())) {
      const r = spawnSync("tmux", ["-S", file, "-f", "/dev/null", "kill-server"], { stdio: "ignore", timeout: 10_000, env });
      if (r.error) failed.push(`${file}: ${r.error.message}`);
    }
  }
  return failed;
}

const fingerprint = (file) => {
  try {
    return createHash("sha256").update(fs.readFileSync(file)).digest("hex");
  } catch {
    return "absent";
  }
};

const argv = process.argv.slice(2);
const split = argv.indexOf("--");
if (split < 0 || split === argv.length - 1) {
  console.error("usage: test-isolated.mjs [--cwd DIR] -- <command> [args…]");
  process.exit(2);
}
const options = argv.slice(0, split);
const [command, ...args] = argv.slice(split + 1);
const cwd = options[0] === "--cwd" ? options[1] : process.cwd();

// A short base: tmux and the engine create unix sockets below it.
const base = fs.mkdtempSync(path.join(process.platform === "win32" ? os.tmpdir() : "/tmp", "asi-"));
const home = path.join(base, "h");
const stubs = path.join(base, "bin");
const calls = path.join(base, "blocked.log");
fs.mkdirSync(home, { recursive: true });
fs.mkdirSync(stubs, { recursive: true });
for (const tool of BLOCKED) {
  fs.writeFileSync(path.join(stubs, tool), `#!/bin/sh\necho ${tool} >> '${calls}'\necho 'test-isolated: ${tool} is blocked' >&2\nexit 97\n`, { mode: 0o755 });
}
// The CLI re-roots its other-product check only beside this marker, so the
// variable below cannot switch the check off for a user who merely sets it.
fs.mkdirSync(path.join(base, "system"), { recursive: true });
fs.writeFileSync(path.join(base, "system", ".agent-platform-test-isolated"), "");
const gitconfig = path.join(base, "gitconfig");
fs.writeFileSync(gitconfig, "[user]\n\tname = test\n\temail = test@example.com\n[init]\n\tdefaultBranch = main\n");

// TMUX / TMUX_PANE: a bare `tmux` inside a pane talks to that pane's server, before TMUX_TMPDIR counts.
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !REAL_PROFILE_VARS.test(k) && k !== "TMUX" && k !== "TMUX_PANE"));
const socket = `as-test-${process.pid}`;
Object.assign(env, {
  HOME: home,
  USERPROFILE: home,
  XDG_CONFIG_HOME: path.join(home, ".config"),
  XDG_DATA_HOME: path.join(home, ".local", "share"),
  ...Object.fromEntries(isolations.flatMap((i) => Object.entries(i.stateEnv).map(([name, folder]) => [name, path.join(home, folder)]))),
  ...Object.fromEntries(isolations.flatMap((i) => i.socketEnv.map((name) => [name, socket]))),
  // The other-product check reads machine-wide paths (/Applications, Program
  // Files) and asks launchctl, systemctl, schtasks and reg; here it sees none.
  AGENT_PLATFORM_PROBE_ROOT: path.join(base, "system"),
  GIT_CONFIG_GLOBAL: gitconfig,
  // Every tmux server a test starts puts its socket here, whatever its name, so
  // the end of the run finds and stops each one and removes the sockets with it.
  TMUX_TMPDIR: base,
  // Download caches only; they hold nothing of an installed product.
  npm_config_cache: env.npm_config_cache ?? path.join(realHome, ".npm"),
  CARGO_HOME: env.CARGO_HOME ?? path.join(realHome, ".cargo"),
  RUSTUP_HOME: env.RUSTUP_HOME ?? path.join(realHome, ".rustup"),
});

// The stand-ins go first on the search path, under the name it already has:
// Windows spells it `Path`, and a second `PATH` beside it hides every real entry.
const pathKey = Object.keys(env).find((k) => k.toUpperCase() === "PATH") ?? "PATH";
env[pathKey] = `${stubs}${path.delimiter}${env[pathKey] ?? ""}`;

const before = SERVICE_ENTRIES.map(fingerprint);
const result = spawnSync(command, args, { cwd, env, stdio: "inherit", shell: process.platform === "win32" });
spawnSync("tmux", ["-L", socket, "kill-server"], { stdio: "ignore", env });
const unstopped = stopTmuxServers(base, env);
if (unstopped.length) console.error(`test-isolated: could not stop a test's tmux server: ${unstopped.join("; ")}`);

if (fs.existsSync(calls)) {
  const counts = {};
  for (const line of fs.readFileSync(calls, "utf8").split("\n").filter(Boolean)) counts[line] = (counts[line] ?? 0) + 1;
  console.log(`blocked tool calls: ${Object.entries(counts).map(([k, v]) => `${k} ${v}`).join(", ")}`);
}
const changed = SERVICE_ENTRIES.filter((file, i) => fingerprint(file) !== before[i]);
fs.rmSync(base, { recursive: true, force: true });
if (changed.length) {
  console.error(`test-isolated: the real service entry changed: ${changed.join(", ")}`);
  process.exit(1);
}
process.exit(result.status ?? 1);
