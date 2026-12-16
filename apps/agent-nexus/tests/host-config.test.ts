// road-to-one-session-behind-every-door 9.1, 9.3 (printing): `agent-nexus mcp config
// --host <h>` prints the entry a host takes and writes nothing.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

import { configJson, configText, hostConfig, parseConfigFlags, serveArgs, shellWord, tomlString } from "../src/link/host-config.js";

const cfg = (host: string, over: Record<string, string | boolean> = {}) => {
  const { host: h, switches } = parseConfigFlags({ host, ...over });
  return configText(hostConfig(h, switches));
};

test("defaults: tier 1 (a private setup offers 0 and 1) and the link group", () => {
  const { switches } = parseConfigFlags({ host: "claude" });
  assert.deepEqual(switches, { tier: 1, groups: ["link"], readOnly: false, scope: null });
  assert.deepEqual(serveArgs(switches), ["mcp", "serve", "--tier", "1", "--groups", "link"]);
});

test("claude: the `claude mcp add` line and the mcpServers entry, both starting `mcp serve` with the switches", () => {
  const out = cfg("claude", { tier: "0", groups: "sessions,link", "read-only": true });
  assert.match(out, /^command \(run in a terminal\):\nclaude mcp add agent-nexus -- agent-nexus mcp serve --tier 0 --groups link,sessions --read-only\n/);
  const json = JSON.parse(/\{\n {2}"mcpServers"[\s\S]*?\n\}/.exec(out)![0]);
  assert.deepEqual(json, { mcpServers: { "agent-nexus": { command: "agent-nexus", args: ["mcp", "serve", "--tier", "0", "--groups", "link,sessions", "--read-only"] } } });
  assert.match(out, /Tier 0, groups link, sessions, read-only\. Agent Nexus wrote nothing to any host config/);
});

test("codex: the [mcp_servers.agent-nexus] table", () => {
  assert.match(cfg("codex"), /^table \(~\/\.codex\/config\.toml\):\n\[mcp_servers\.agent-nexus\]\ncommand = "agent-nexus"\nargs = \["mcp", "serve", "--tier", "1", "--groups", "link"\]\n/);
});

test("cursor: the .cursor/mcp.json mcpServers entry", () => {
  const out = cfg("cursor", { tier: "2", groups: "catalog" });
  assert.match(out, /^mcpServers entry \(\.cursor\/mcp\.json in a project/);
  assert.deepEqual(JSON.parse(/\{\n {2}"mcpServers"[\s\S]*?\n\}/.exec(out)![0]).mcpServers["agent-nexus"].args, ["mcp", "serve", "--tier", "2", "--groups", "catalog"]);
});

test("antigravity: the `agy mcp add` line, and a workspace plugin's mcp_config.json beside its plugin.json (host matrix 2026-12-16)", () => {
  const out = cfg("antigravity", { tier: "0", groups: "sessions" });
  assert.match(out, /^command \(run in a terminal; [^)]*agy mcp remove agent-nexus takes it out\):\nagy mcp add agent-nexus -- agent-nexus mcp serve --tier 0 --groups sessions\n/);
  assert.match(out, /mcpServers entry \(\.agents\/plugins\/agent-nexus\/mcp_config\.json in a project/);
  const json = JSON.parse(/\{\n {2}"mcpServers"[\s\S]*?\n\}/.exec(out)![0]);
  assert.deepEqual(json, { mcpServers: { "agent-nexus": { command: "agent-nexus", args: ["mcp", "serve", "--tier", "0", "--groups", "sessions"] } } });
  const plugin = /plugin\.json \([^)]*\):\n(\{.*\})/.exec(out);
  assert.ok(plugin, out);
  assert.deepEqual(JSON.parse(plugin![1]), { name: "agent-nexus" });
  assert.match(out, /mcp\(agent-nexus_agent-nexus\/<tool>\)/, "names the allow rule Antigravity reads for a plugin's server");
  assert.match(out, /Agent Nexus wrote nothing to any host config/);
});

test("ssh: the forced-command authorized_keys line with a key placeholder, and the client entry without a remote command", () => {
  const out = cfg("ssh", { tier: "0", groups: "link,sessions" });
  const line = out.split("\n").find((l) => l.startsWith("command="))!;
  assert.equal(line, 'command="agent-nexus mcp serve --tier 0 --groups link,sessions",no-pty,no-port-forwarding,no-X11-forwarding,no-agent-forwarding,restrict ssh-ed25519 <PUBLIC-KEY> agent-nexus-mcp');
  assert.match(out, /ssh-keygen -t ed25519/);
  assert.match(out, /dedicated key/);
  const client = JSON.parse(/\{\n {2}"mcpServers"[\s\S]*?\n\}/.exec(out)![0]).mcpServers["agent-nexus"];
  assert.deepEqual(client, { command: "ssh", args: ["-i", "<path-to-private-key>", "-T", "<user@host>"] });
});

test("quoting: a Windows path with spaces and backslashes, in each format", () => {
  const scope = "C:\\Users\\Ann Lee\\repo";
  assert.equal(shellWord(scope), '"C:\\Users\\Ann Lee\\repo"');
  assert.equal(shellWord("/home/ann lee/it's"), "'/home/ann lee/it'\\''s'");
  assert.equal(shellWord("/home/ann/repo"), "/home/ann/repo");
  assert.equal(tomlString(scope), '"C:\\\\Users\\\\Ann Lee\\\\repo"');
  assert.equal(tomlString('a"b\nc'), '"a\\"b\\nc"');
  const claude = cfg("claude", { scope });
  assert.ok(claude.includes(`--scope "C:\\Users\\Ann Lee\\repo"`));
  assert.ok(claude.includes(`"C:\\\\Users\\\\Ann Lee\\\\repo"`), "JSON escapes the backslashes");
  assert.ok(cfg("codex", { scope }).includes(`"--scope", "C:\\\\Users\\\\Ann Lee\\\\repo"`));
  // authorized_keys: shell-quote first, then escape `\` and `"` for the option value.
  const ssh = cfg("ssh", { scope }).split("\n").find((l) => l.startsWith("command="))!;
  assert.ok(ssh.startsWith('command="agent-nexus mcp serve --tier 1 --groups link --scope \\"C:\\\\Users\\\\Ann Lee\\\\repo\\"",no-pty'), ssh);
});

test("quoting: POSIX paths are always single-quoted, a literal backslash or $ included", () => {
  assert.equal(shellWord("/home/ann/a\\b $HOME"), "'/home/ann/a\\b $HOME'");
  assert.equal(shellWord("/home/a b/$x`y`"), "'/home/a b/$x`y`'");
  assert.equal(shellWord("/home/100%/x"), "'/home/100%/x'");
  const claude = cfg("claude", { scope: "/srv/a\\b$HOME" });
  assert.ok(claude.includes("--scope '/srv/a\\b$HOME'"), claude);
});

test("quoting: a Windows path ending in a backslash keeps its closing quote", () => {
  assert.equal(shellWord("C:\\Users\\Ann Lee\\"), '"C:\\Users\\Ann Lee\\\\"');
  assert.equal(shellWord("C:\\a b\\\\"), '"C:\\a b\\\\\\\\"');
  assert.equal(shellWord("\\\\server\\share name\\"), '"\\\\server\\share name\\\\"');
});

test("quoting: a Windows path with %, ! or \" is refused for the shell-command form with a sentence; the no-shell forms stay exact", () => {
  // `!` too: cmd with delayed expansion (/V:ON) expands !NAME! inside double quotes.
  for (const scope of ["C:\\Users\\%TEMP%\\x", 'C:\\a"b', "C:\\work\\!DATA!"]) {
    assert.throws(() => shellWord(scope), /cannot be written into a shell command/);
    // ssh has no form without a shell (the authorized_keys line): refused.
    assert.throws(() => cfg("ssh", { scope }), /cannot be written into a shell command/);
    // claude and antigravity drop only the terminal command and still print their entry, exact.
    for (const host of ["claude", "antigravity"]) {
      const out = cfg(host, { scope });
      assert.doesNotMatch(out, /^command \(/m, host);
      assert.deepEqual(JSON.parse(/\{\n {2}"mcpServers"[\s\S]*?\n\}/.exec(out)![0]).mcpServers["agent-nexus"].args.at(-1), scope, host);
      assert.match(out, /cannot be written into a shell command faithfully; use the entry above/, host);
    }
    assert.ok(cfg("codex", { scope }).includes(tomlString(scope)));
    assert.deepEqual(JSON.parse(/\{\n {2}"mcpServers"[\s\S]*?\n\}/.exec(cfg("cursor", { scope }))![0]).mcpServers["agent-nexus"].args.at(-1), scope);
  }
});

test("malformed flags are refused with a sentence or the usage line", () => {
  for (const bad of [{}, { host: "vim" }, { host: true }, { host: "claude", tier: "4" }, { host: "claude", tier: "x" }, { host: "claude", tier: true }, { host: "claude", groups: "link,mail" }, { host: "claude", groups: "" }, { host: "claude", scope: true }, { host: "claude", scope: "  " }]) {
    assert.throws(() => parseConfigFlags(bad as Record<string, string | boolean>), /usage: agent-nexus mcp config|--tier|--groups|--scope/, JSON.stringify(bad));
  }
});

test("--json carries the same entries and says nothing was written", () => {
  const { host, switches } = parseConfigFlags({ host: "codex", tier: "1" });
  const j = JSON.parse(configJson(hostConfig(host, switches)));
  assert.equal(j.host, "codex");
  assert.deepEqual(j.wrote, []);
  assert.equal(j.snippets.length, 1);
});

// ---- the built CLI ------------------------------------------------------------------------

const CLI = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../dist/index.js");
const built = { skip: fs.existsSync(CLI) ? false : "run `npm run build` first (dist/index.js missing)" };

function files(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(path.join(dir, e.name)) : [path.join(dir, e.name)]));
}

test("built: every host prints and creates no file anywhere under HOME or the state root", built, async () => {
  const { spawnSync } = await import("node:child_process");
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "nx-hostcfg-"));
  const state = path.join(home, "state");
  fs.mkdirSync(state);
  const env = { ...process.env, HOME: home, USERPROFILE: home, AGENT_SWITCH_HOME: state, CLAUDE_CONFIG_DIR: "", CODEX_HOME: "" };
  // Any command lays down the state folder's own layout marker; the baseline is that, so only what `mcp config` adds shows.
  spawnSync(process.execPath, [CLI, "mcp", "--json"], { env, encoding: "utf8" });
  const before = files(home);
  for (const host of ["claude", "codex", "cursor", "antigravity", "ssh"]) {
    const r = spawnSync(process.execPath, [CLI, "mcp", "config", "--host", host, "--groups", "link,sessions", "--tier", "0"], { env, encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /agent-nexus mcp serve --tier 0 --groups link,sessions|--tier",\s*"0"|"--tier", "0"/, host);
    assert.match(r.stdout, /Agent Nexus wrote nothing/);
  }
  assert.deepEqual(files(home), before, "no file was created or removed");
});

test("built: a bad host or flag exits non-zero with the usage line and writes nothing", built, async () => {
  const { spawnSync } = await import("node:child_process");
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "nx-hostcfg-"));
  const env = { ...process.env, HOME: home, USERPROFILE: home, AGENT_SWITCH_HOME: path.join(home, "state"), CLAUDE_CONFIG_DIR: "", CODEX_HOME: "" };
  for (const args of [["--host", "vim"], [], ["--host", "claude", "--tier", "9"], ["--host", "claude", "--groups", "mail"]]) {
    const r = spawnSync(process.execPath, [CLI, "mcp", "config", ...args], { env, encoding: "utf8" });
    assert.notEqual(r.status, 0, args.join(" "));
    assert.match(r.stderr, /usage: agent-nexus mcp config|--tier|--groups/);
    assert.equal(r.stdout, "");
  }
  assert.deepEqual(files(home), []);
});

test("built: mcp config on a fresh legacy-looking state creates, changes and removes nothing", built, async () => {
  const { spawnSync } = await import("node:child_process");
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "nx-hostcfg-legacy-"));
  const state = path.join(home, "state");
  // A legacy profile directory (flat, pre-.layout-v2) that a migration would move.
  const legacy = path.join(state, "work");
  fs.mkdirSync(path.join(legacy, "config"), { recursive: true });
  fs.writeFileSync(path.join(legacy, "config", ".credentials.json"), '{"token":"x"}\n');
  const snap = () => files(home).sort().map((f) => `${path.relative(home, f)}:${fs.readFileSync(f, "utf8")}`);
  const before = snap();
  const env = { ...process.env, HOME: home, USERPROFILE: home, AGENT_SWITCH_HOME: state, CLAUDE_CONFIG_DIR: "", CODEX_HOME: "" };
  const r = spawnSync(process.execPath, [CLI, "mcp", "config", "--host", "claude"], { env, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(snap(), before, "nothing created, changed or removed");
  assert.ok(!fs.existsSync(path.join(state, ".layout-v2")));
  assert.equal(r.stderr, "");
});

test("built: a Windows scope with % prints claude's JSON entry without the command; ssh exits 1; nothing is written", built, async () => {
  const { spawnSync } = await import("node:child_process");
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "nx-hostcfg-"));
  const env = { ...process.env, HOME: home, USERPROFILE: home, AGENT_SWITCH_HOME: path.join(home, "state"), CLAUDE_CONFIG_DIR: "", CODEX_HOME: "" };
  const r = spawnSync(process.execPath, [CLI, "mcp", "config", "--host", "claude", "--scope", "C:\\x\\%TEMP%"], { env, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /"C:\\\\x\\\\%TEMP%"/);
  assert.match(r.stdout, /cannot be written into a shell command faithfully; use the entry above/);
  const s = spawnSync(process.execPath, [CLI, "mcp", "config", "--host", "ssh", "--scope", "C:\\x\\%TEMP%"], { env, encoding: "utf8" });
  assert.equal(s.status, 1);
  assert.match(s.stderr, /cannot be written into a shell command/);
  assert.deepEqual(files(home), []);
});
