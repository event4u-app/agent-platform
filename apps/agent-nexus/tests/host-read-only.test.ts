// Swarm roadmap 4.5, through the real CLI and a private tmux server: `host start --read-only`
// starts a judge that cannot write (docs/evidence/swarm-spikes-2026-12-16.md (b)). Stand-in
// programs record their argv; no real agent starts, and the state root and HOME are throw-away.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

import { TmuxHost } from "../src/host/tmux-host.js";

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

const recordingStub = (out: string) =>
  `#!/bin/sh\nnode -e 'const fs = require("fs"); fs.writeFileSync(process.argv[1], JSON.stringify(process.argv.slice(3))); fs.renameSync(process.argv[1], process.argv[2])' "${out}.$$.part" "${out}/$$.json" "$@"\nwhile IFS= read -r line; do :; done\n`;

function fixture() {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "asw-ro-")));
  const home = path.join(root, "home");
  const work = path.join(root, "work");
  const out = path.join(root, "out");
  for (const d of [home, work, out]) fs.mkdirSync(d);
  const bins: Record<string, string> = {};
  for (const tool of ["claude", "codex", "antigravity"]) {
    bins[tool] = path.join(root, `fake-${tool}`);
    fs.writeFileSync(bins[tool]!, recordingStub("$AS_STUB_OUT"), { mode: 0o755 });
    fs.mkdirSync(path.join(root, tool, "work", "config"), { recursive: true });
  }
  fs.writeFileSync(path.join(root, "state.json"), JSON.stringify({ binaryPaths: bins }));
  const socket = `as-test-ro-${process.pid}-${Math.random().toString(36).slice(2, 8)}`;
  const env = { ...process.env, HOME: home, AGENT_SWITCH_HOME: root, AGENT_SWITCH_HOST_SOCKET: socket, AS_STUB_OUT: out };
  for (const k of Object.keys(env)) if (/^(AGENT_SWITCH_(HOST_PANE|PARENT|SWARM)|CLAUDECODE|CLAUDE_CODE|CODEX_)/.test(k)) delete (env as Record<string, string | undefined>)[k];
  const cli = (...args: string[]) => spawnSync(process.execPath, [CLI, ...args], { env, encoding: "utf8" });
  const host = new TmuxHost(root, { socket });
  const argvOnce = (): string[] => {
    assert.ok(waitFor(() => fs.readdirSync(out).length === 1), "the stand-in started");
    const file = path.join(out, fs.readdirSync(out)[0]!);
    const argv = JSON.parse(fs.readFileSync(file, "utf8")) as string[];
    fs.rmSync(file);
    return argv;
  };
  return { root, work, cli, host, argvOnce, done: () => { host.killServer(); fs.rmSync(root, { recursive: true, force: true }); } };
}

test("host start --read-only: Claude runs on its own settings file, --strict-mcp-config and plan, no browser tool; host end removes the file", gate, () => {
  const f = fixture();
  try {
    // The public leg's browser tool is on: a judge still gets no MCP file.
    assert.equal(f.cli("browser", "tool-entry", "--public-leg", "playwright-mcp").status, 0);
    const r = f.cli("host", "start", "work", "--provider", "claude", "--cwd", f.work, "--no-worktree", "--read-only", "--json");
    assert.equal(r.status, 0, r.stderr);
    const s = JSON.parse(r.stdout);
    const argv = f.argvOnce();
    const file = path.join(f.root, "host", "read-only", `${s.sessionId}.json`);
    assert.equal(argv.filter((a) => a === "--settings").length, 1);
    assert.equal(argv[argv.indexOf("--settings") + 1], file);
    assert.ok(argv.includes("--strict-mcp-config"), argv.join(" "));
    // H4: no account, project or local settings; the empty value reaches the program through tmux as one argument.
    assert.equal(argv.filter((a) => a === "--setting-sources").length, 1);
    assert.equal(argv[argv.indexOf("--setting-sources") + 1], "");
    assert.equal(argv[argv.indexOf("--permission-mode") + 1], "plan");
    assert.ok(!argv.some((a) => a.startsWith("--mcp-config")), argv.join(" "));
    assert.equal(s.readOnly, true);
    const body = JSON.parse(fs.readFileSync(file, "utf8"));
    assert.ok(body.permissions.deny.includes("Write"));
    assert.ok(body.sandbox.filesystem.denyWrite.includes(f.work));
    assert.equal(f.cli("host", "end", s.key, "--yes").status, 0);
    assert.equal(fs.existsSync(file), false);
  } finally {
    f.done();
  }
});

test("host start --read-only: Codex runs in its read-only sandbox with approval never; Antigravity and another mode are refused", gate, () => {
  const f = fixture();
  try {
    const r = f.cli("host", "start", "work", "--provider", "codex", "--cwd", f.work, "--no-worktree", "--read-only", "--json");
    assert.equal(r.status, 0, r.stderr);
    const argv = f.argvOnce();
    assert.equal(argv[argv.indexOf("--sandbox") + 1], "read-only");
    assert.equal(argv[argv.indexOf("--ask-for-approval") + 1], "never");
    // No settings file: a marker a rebuilt registry reads (review H6).
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(f.root, "host", "read-only", `${JSON.parse(r.stdout).sessionId}.json`), "utf8")), { readOnly: true, provider: "codex" });

    const agy = f.cli("host", "start", "work", "--provider", "antigravity", "--cwd", f.work, "--no-worktree", "--read-only", "--json");
    assert.notEqual(agy.status, 0);
    assert.match(agy.stderr, /read-only/);
    const loose = f.cli("host", "start", "work", "--provider", "claude", "--cwd", f.work, "--no-worktree", "--read-only", "--permission-mode", "bypassPermissions", "--json");
    assert.notEqual(loose.status, 0);
    assert.match(loose.stderr, /read-only/);
    assert.equal(f.host.list().length, 1, "neither refused start made a window");
  } finally {
    f.done();
  }
});

test("the next host start sweeps an old read-only file no session owns and keeps a live one's", gate, () => {
  const f = fixture();
  try {
    const r = f.cli("host", "start", "work", "--provider", "claude", "--cwd", f.work, "--no-worktree", "--read-only", "--json");
    assert.equal(r.status, 0, r.stderr);
    const s = JSON.parse(r.stdout);
    f.argvOnce();
    const dir = path.join(f.root, "host", "read-only");
    const orphan = path.join(dir, "0000aaaa-0000-0000-0000-000000000000.json");
    fs.writeFileSync(orphan, "{}");
    const old = new Date(Date.now() - 3_600_000);
    fs.utimesSync(orphan, old, old);
    fs.utimesSync(path.join(dir, `${s.sessionId}.json`), old, old);
    assert.equal(f.cli("host", "start", "work", "--provider", "codex", "--cwd", f.work, "--no-worktree", "--json").status, 0);
    f.argvOnce();
    assert.equal(fs.existsSync(orphan), false);
    assert.equal(fs.existsSync(path.join(dir, `${s.sessionId}.json`)), true);
  } finally {
    f.done();
  }
});
