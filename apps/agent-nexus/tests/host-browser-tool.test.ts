// Roadmap road-to-a-browser-the-agent-enters-by-its-own-door, 3.2, through the real CLI and a
// private tmux server: a stand-in `claude` records its argv. No real agent starts, and the state
// root and HOME are throw-away folders.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

import { TmuxHost } from "../src/host/tmux-host.js";
import { sessionBrowserArgs } from "../src/agent-seat-session.js";

const CLI = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../dist/index.js");
const gate = { skip: !TmuxHost.available() ? "tmux is not installed here" : !fs.existsSync(CLI) ? "the CLI is not built" : false };

const waitFor = (pred: () => boolean, ms = 4000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (pred()) return true;
    spawnSync("sleep", ["0.05"]);
  }
  return pred();
};

/** A stand-in program that records its argv as `<out>/<pid>.json`. The file is written beside
 *  `out` and renamed in, so a reader that sees it in `out` never reads it half written. */
const recordingStub = (out: string) =>
  `#!/bin/sh\nnode -e 'const fs = require("fs"); fs.writeFileSync(process.argv[1], JSON.stringify(process.argv.slice(3))); fs.renameSync(process.argv[1], process.argv[2])' "${out}.$$.part" "${out}/$$.json" "$@"\nwhile IFS= read -r line; do :; done\n`;

test("host start: setting off leaves the argv alone; setting on adds a 0600 per-session --mcp-config; host end removes it", gate, () => {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "asw-hb-")));
  const home = path.join(root, "home");
  const work = path.join(root, "work");
  const out = path.join(root, "out");
  for (const d of [home, work, out]) fs.mkdirSync(d);
  const bin = path.join(root, "fake-claude");
  fs.writeFileSync(bin, recordingStub("$AS_STUB_OUT"), { mode: 0o755 });
  fs.writeFileSync(path.join(root, "state.json"), JSON.stringify({ binaryPaths: { claude: bin } }));
  fs.mkdirSync(path.join(root, "claude", "work", "config"), { recursive: true });
  const socket = `as-test-hb-${process.pid}`;
  const env = { ...process.env, HOME: home, AGENT_SWITCH_HOME: root, AGENT_SWITCH_HOST_SOCKET: socket, AS_STUB_OUT: out };
  const cli = (...args: string[]) => spawnSync(process.execPath, [CLI, ...args], { env, encoding: "utf8" });
  const host = new TmuxHost(root, { socket });
  const startOnce = (): { key: string; sessionId: string; argv: string[] } => {
    fs.rmSync(out, { recursive: true, force: true });
    fs.mkdirSync(out);
    const r = cli("host", "start", "work", "--cwd", work, "--no-worktree", "--json");
    assert.equal(r.status, 0, r.stderr);
    const s = JSON.parse(r.stdout);
    assert.ok(waitFor(() => fs.readdirSync(out).length === 1), "the stand-in started");
    return { key: s.key, sessionId: s.sessionId, argv: JSON.parse(fs.readFileSync(path.join(out, fs.readdirSync(out)[0]), "utf8")) };
  };
  try {
    const off = startOnce();
    assert.ok(!off.argv.some((a) => a.startsWith("--mcp-config")), off.argv.join(" "));
    assert.equal(fs.existsSync(path.join(root, "host", "browser")), false);

    assert.equal(cli("browser", "tool-entry", "--public-leg", "playwright-mcp").status, 0);
    const on = startOnce();
    const file = path.join(root, "host", "browser", on.sessionId, "mcp.json");
    assert.ok(on.argv.includes(`--mcp-config=${file}`), on.argv.join(" "));
    assert.equal(fs.statSync(file).mode & 0o777, 0o600);
    assert.ok(JSON.parse(fs.readFileSync(file, "utf8")).mcpServers.playwright);
    for (const g of [path.join(home, ".claude.json"), path.join(home, ".mcp.json"), path.join(work, ".mcp.json"), path.join(home, ".claude", "settings.json")]) {
      assert.equal(fs.existsSync(g), false, `no global host file: ${g}`);
    }

    assert.equal(cli("host", "end", on.key, "--yes").status, 0);
    assert.equal(fs.existsSync(path.dirname(file)), false, "the end removes the file and the temporary browser folder");

    assert.equal(cli("browser", "tool-entry", "--public-leg", "off").status, 0);
    assert.equal(cli("host", "end", off.key, "--yes").status, 0);
  } finally {
    host.killServer();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("host start: a start that fails before the session registers (no worktree possible) leaves no browser folder behind", gate, () => {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "asw-hbf-")));
  const home = path.join(root, "home");
  const work = path.join(root, "work");
  for (const d of [home, work]) fs.mkdirSync(d);
  const bin = path.join(root, "fake-claude");
  fs.writeFileSync(bin, "#!/bin/sh\nwhile IFS= read -r line; do :; done\n", { mode: 0o755 });
  fs.writeFileSync(path.join(root, "state.json"), JSON.stringify({ binaryPaths: { claude: bin } }));
  fs.mkdirSync(path.join(root, "claude", "work", "config"), { recursive: true });
  const socket = `as-test-hbf-${process.pid}`;
  const env = { ...process.env, HOME: home, AGENT_SWITCH_HOME: root, AGENT_SWITCH_HOST_SOCKET: socket };
  const cli = (...args: string[]) => spawnSync(process.execPath, [CLI, ...args], { env, encoding: "utf8" });
  const host = new TmuxHost(root, { socket });
  try {
    assert.equal(cli("browser", "tool-entry", "--public-leg", "playwright-mcp").status, 0);
    // `work` is no git repository: the worktree asked for cannot be made.
    const r = cli("host", "start", "work", "--cwd", work, "--worktree", "--json");
    assert.notEqual(r.status, 0, r.stdout);
    const base = path.join(root, "host", "browser");
    assert.deepEqual(fs.existsSync(base) ? fs.readdirSync(base) : [], [], "the per-session file and browser folder are taken back");
  } finally {
    host.killServer();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("respawn (chat back to terminal, a model change): the session's own browser tool file comes back with the program", gate, () => {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "asw-hbr-")));
  const work = path.join(root, "work");
  const out = path.join(root, "out");
  for (const d of [work, out]) fs.mkdirSync(d);
  const bin = path.join(root, "fake-claude");
  fs.writeFileSync(bin, recordingStub(out), { mode: 0o755 });
  const host = new TmuxHost(root, { socket: `as-test-hbr-${process.pid}` });
  try {
    const id = "eeeeeeee-1111-2222-3333-444444444444";
    const { args } = sessionBrowserArgs({ provider: "claude", root, sessionId: id, tool: "playwright-mcp", account: "work" });
    const s = host.start({ provider: "claude", account: "work", configDir: path.join(root, "cfg"), cwd: work, bin, args, sessionId: id }, "true");
    assert.ok(waitFor(() => fs.readdirSync(out).length === 1));
    fs.rmSync(out, { recursive: true, force: true });
    fs.mkdirSync(out);
    // What the switch back from a chat passes: the resume, nothing about the browser.
    host.respawn(s.key, { provider: "claude", account: "work", configDir: path.join(root, "cfg"), cwd: work, bin, args: ["--resume", id] }, "true");
    assert.ok(waitFor(() => fs.readdirSync(out).length === 1), "the program came back");
    const argv = JSON.parse(fs.readFileSync(path.join(out, fs.readdirSync(out)[0]!), "utf8")) as string[];
    const file = path.join(root, "host", "browser", id, "mcp.json");
    assert.equal(argv.filter((a) => a.startsWith("--mcp-config")).length, 1, argv.join(" "));
    assert.ok(argv.includes(`--mcp-config=${file}`), argv.join(" "));
  } finally {
    host.killServer();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("browser tool-entry: the public entry for an account, the signed-in leg refused (BQ2), an unknown tool refused", { skip: fs.existsSync(CLI) ? false : "the CLI is not built" }, () => {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "asw-te-")));
  fs.mkdirSync(path.join(root, "claude", "work", "config"), { recursive: true });
  const env = { ...process.env, AGENT_SWITCH_HOME: root };
  const cli = (...args: string[]) => spawnSync(process.execPath, [CLI, "browser", "tool-entry", ...args], { env, encoding: "utf8" });
  try {
    const pub = cli("work", "--json");
    assert.equal(pub.status, 0, pub.stderr);
    const j = JSON.parse(pub.stdout);
    assert.equal(j.leg, "public");
    assert.ok(j.entries.length >= 2 && j.entries.every((e: { ok: boolean; entry: { verified: boolean } }) => e.ok && e.entry.verified === false));
    const signed = cli("work", "--leg", "signed-in");
    assert.notEqual(signed.status, 0);
    assert.match(signed.stderr, /owner decision BQ2 is open/);
    const unknown = cli("work", "--tool", "browser-use", "--json");
    assert.notEqual(unknown.status, 0);
    assert.equal(JSON.parse(unknown.stdout).entries[0].refusal.code, "unknown-tool");
    assert.equal(fs.existsSync(path.join(root, "host")), false, "printing writes nothing");
    assert.equal(JSON.parse(cli("--public-leg", "status", "--json").stdout).publicLeg, null, "default off");
    assert.notEqual(cli("--public-leg", "browser-use").status, 0);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
