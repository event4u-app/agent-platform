// Swarm 4.5 review (H3–H8, M5): a judge stays unable to write — whatever its account, its project,
// a rebuilt registry, a takeover or the chat view would give it. No real agent starts: stand-in
// programs, a recording tmux, or a private tmux server, in throw-away folders.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

import type { HostedSession } from "../src/host/tmux-host.js";
import type { ViewDeps } from "../src/commands/view.js";

// State root for this file, set before the modules that read it at import.
const HOME = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "asw-judge-home-")));
process.env.AGENT_SWITCH_HOME = HOME;
const { TmuxHost, rebuildRegistry } = await import("../src/host/tmux-host.js");
const { codexMcpServers, codexMcpOffArgs } = await import("../src/host/codex-mcp.js");
const { JUDGE_STAYS, judgeOf, judgeTakeoverRefusal } = await import("../src/host/judge.js");
const { toChat, ViewRefused } = await import("../src/commands/view.js");

const CLI = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../dist/index.js");
const tmp = () => fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "asw-judge-")));
const posixOnly = { skip: process.platform === "win32" ? "the recording tmux stand-in is a shell script" : false };

function recordingTmux(dir: string): { bin: string; calls: () => string[][] } {
  const log = path.join(dir, "tmux-calls.jsonl");
  const bin = path.join(dir, "fake-tmux");
  fs.writeFileSync(bin, `#!/bin/sh\nnode -e 'require("fs").appendFileSync(process.argv[1], JSON.stringify(process.argv.slice(2)) + "\\n")' "${log}" "$@"\necho @7\n`, { mode: 0o755 });
  return { bin, calls: () => (fs.existsSync(log) ? fs.readFileSync(log, "utf8").split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l)) : []) };
}
const startCall = (calls: string[][]) => calls.find((c) => c.includes("new-session") || c.includes("new-window"));

// H3
test("H3: a read-only Claude judge refuses to start without a working sandbox (failIfUnavailable)", () => {
  const host = new TmuxHost(tmp());
  const ro = TmuxHost.readOnlySettings(host.hookSettings("agent-nexus"), "/w", "/w");
  assert.equal(ro.sandbox.failIfUnavailable, true);
  assert.equal(ro.sandbox.allowUnsandboxedCommands, false);
});

// H4
test("H4: a read-only Claude start loads no account, project or local settings: exactly one --setting-sources, empty", () => {
  const o = { provider: "claude", account: "work", configDir: "/c", cwd: "/w", bin: "claude" };
  for (const args of [[], ["--setting-sources", "user,project,local"], ["--setting-sources=user"], ["--model", "opus", "--", "--setting-sources user"]]) {
    const argv = TmuxHost.programArgv({ ...o, readOnly: true, args }, "u-1", "/ro/u-1.json");
    const end = argv.indexOf("--");
    const flags = end < 0 ? argv : argv.slice(0, end);
    assert.equal(flags.filter((a) => a === "--setting-sources" || a.startsWith("--setting-sources=")).length, 1, argv.join(" "));
    assert.equal(flags[flags.indexOf("--setting-sources") + 1], "", argv.join(" "));
    assert.equal(argv.filter((a) => a === "--settings").length, 1, "its own file still carries Nexus's hooks");
  }
  assert.ok(!TmuxHost.programArgv(o, "u-1", "/h.json").includes("--setting-sources"), "a normal start is unchanged");
});

// H5
test("H5 parser: server names from [mcp_servers.<name>] and its sub-tables, deduped; no table, no name", () => {
  const toml = [
    "model = \"x\"",
    "[mcp_servers.docs]",
    "command = \"npx\"",
    "[mcp_servers.docs.env]",
    "TOKEN = \"t\"",
    "  [ mcp_servers.write_files ]  # a comment",
    "url = \"http://localhost\"",
    "[mcp_servers.a-b_9.tools.x]",
    "[profiles.mcp_servers]",
    "[other]",
    "mcp_servers_note = 1",
  ].join("\r\n");
  assert.deepEqual(codexMcpServers(toml), ["docs", "write_files", "a-b_9"]);
  assert.deepEqual(codexMcpServers(""), []);
  assert.deepEqual(codexMcpServers("[tui]\nx = 1\n"), []);
});

test("H5 parser fails closed: a quoted, dotted-in-quotes, inline or otherwise unreadable server entry is refused", () => {
  for (const bad of [
    '[mcp_servers."my server"]',
    "[mcp_servers.'x.y']",
    '[mcp_servers."a.b".env]',
    "[mcp_servers]\ndocs = { command = \"x\" }",
    "mcp_servers.docs.command = \"x\"",
    "mcp_servers = { docs = { command = \"x\" } }",
    "[[mcp_servers.docs]]",
    "[mcp_servers.]",
    '["mcp_servers".docs]',
  ]) assert.throws(() => codexMcpServers(bad), /MCP server/, bad);
});

test("H5: the account's and the project's servers each get mcp_servers.<name>.enabled=false; no file, no flag; an unreadable file refuses", () => {
  const root = tmp();
  const cfg = path.join(root, "cfg");
  const cwd = path.join(root, "work");
  fs.mkdirSync(cfg);
  fs.mkdirSync(path.join(cwd, ".codex"), { recursive: true });
  assert.deepEqual(codexMcpOffArgs(cfg, cwd), []);
  fs.writeFileSync(path.join(cfg, "config.toml"), "[mcp_servers.docs]\ncommand = \"x\"\n[mcp_servers.docs.env]\n");
  fs.writeFileSync(path.join(cwd, ".codex", "config.toml"), "[mcp_servers.docs]\n[mcp_servers.local_fs]\n");
  assert.deepEqual(codexMcpOffArgs(cfg, cwd), ["-c", "mcp_servers.docs.enabled=false", "-c", "mcp_servers.local_fs.enabled=false"]);
  fs.rmSync(path.join(cfg, "config.toml"));
  fs.mkdirSync(path.join(cfg, "config.toml"));
  assert.throws(() => codexMcpOffArgs(cfg, cwd), /cannot be read/);
});

test("H5: a read-only Codex start disables every configured MCP server; an unparseable one stops it before any window", posixOnly, () => {
  const root = tmp();
  const t = recordingTmux(root);
  const host = new TmuxHost(root, { socket: "rec", tmux: t.bin });
  const cfg = path.join(root, "cfg");
  fs.mkdirSync(cfg);
  fs.writeFileSync(path.join(cfg, "config.toml"), "[mcp_servers.writer]\ncommand = \"w\"\n");
  const pair = ["--sandbox", "read-only", "--ask-for-approval", "never"];
  const x = host.start({ provider: "codex", account: "work", configDir: cfg, cwd: root, bin: "codex", readOnly: true, args: [...pair, "--", "judge this"] }, "agent-nexus");
  const argv = startCall(t.calls())!;
  const at = argv.indexOf("mcp_servers.writer.enabled=false");
  assert.ok(at > 0 && argv[at - 1] === "-c", argv.join(" "));
  assert.ok(at < argv.indexOf("--", argv.indexOf("codex")), "before the prompt");
  // A respawn keeps them.
  host.respawn(x.key, { provider: "codex", account: "work", configDir: cfg, cwd: root, bin: "codex", args: ["resume", "t1", ...pair] }, "agent-nexus");
  assert.ok(t.calls().find((c) => c.includes("respawn-pane"))!.includes("mcp_servers.writer.enabled=false"));
  // A normal Codex start gets none of it.
  host.start({ provider: "codex", account: "work", configDir: cfg, cwd: root, bin: "codex" }, "agent-nexus");
  assert.ok(!t.calls().filter((c) => c.includes("new-window") || c.includes("new-session")).at(-1)!.includes("mcp_servers.writer.enabled=false"));

  const before = t.calls().length;
  fs.writeFileSync(path.join(cfg, "config.toml"), '[mcp_servers."odd name"]\n');
  assert.throws(() => host.start({ provider: "codex", account: "work", configDir: cfg, cwd: root, bin: "codex", readOnly: true, args: pair }, "agent-nexus"), /MCP server/);
  assert.equal(startCall(t.calls().slice(before)), undefined, "no window");
});

// Second review: tools a Codex plugin or app brings are not in either config file.
test("a read-only Codex start turns off plugins and apps, before the prompt, and keeps it on respawn; a normal start does not", posixOnly, () => {
  const root = tmp();
  const t = recordingTmux(root);
  const host = new TmuxHost(root, { socket: "rec", tmux: t.bin });
  const cfg = path.join(root, "cfg");
  fs.mkdirSync(cfg);
  const pair = ["--sandbox", "read-only", "--ask-for-approval", "never"];
  const has = (argv: string[], feature: string) => argv.some((a, i) => a === "--disable" && argv[i + 1] === feature);
  const x = host.start({ provider: "codex", account: "work", configDir: cfg, cwd: root, bin: "codex", readOnly: true, args: [...pair, "--", "judge this"] }, "agent-nexus");
  const argv = startCall(t.calls())!;
  for (const f of ["plugins", "apps"]) assert.ok(has(argv, f), `--disable ${f}: ${argv.join(" ")}`);
  assert.ok(argv.lastIndexOf("--disable") < argv.indexOf("--", argv.indexOf("codex")), "before the prompt");
  host.respawn(x.key, { provider: "codex", account: "work", configDir: cfg, cwd: root, bin: "codex", args: ["resume", "t1", ...pair] }, "agent-nexus");
  const re = t.calls().find((c) => c.includes("respawn-pane"))!;
  for (const f of ["plugins", "apps"]) assert.ok(has(re, f), `respawn --disable ${f}`);
  host.start({ provider: "codex", account: "work", configDir: cfg, cwd: root, bin: "codex" }, "agent-nexus");
  const plain = t.calls().filter((c) => c.includes("new-window") || c.includes("new-session")).at(-1)!;
  assert.ok(!plain.includes("--disable"));
});

// H6
test("H6 rebuild: a marker keeps a rebuilt Claude judge read-only in plan, and rebuilds a Codex judge read-only in plan", () => {
  const id = "0b6f1c2e-1111-4222-8333-944455556601";
  const cx = "7a7a7a7a-1111-4222-8333-944455556602";
  const at = new Date("2026-12-01T00:00:00Z");
  const windows = [
    { window: "@1", name: "work:0b6f1c2e", cwd: "/w", command: `/bin/claude --session-id ${id} --settings /ro.json` },
    { window: "@2", name: "work:7a7a7a7a", cwd: "/w", command: "codex -c mcp_servers.x.enabled=false --sandbox read-only --ask-for-approval never" },
    { window: "@3", name: "work:deadbeef", cwd: "/w", command: "codex" },
  ];
  const reg = rebuildRegistry(windows, at, new Map([[id, "claude"], [cx, "codex"]]));
  assert.deepEqual(reg[`claude/work/${id}`], { key: `claude/work/${id}`, provider: "claude", account: "work", sessionId: id, window: "@1", cwd: "/w", startedAt: at.toISOString(), readOnly: true, startMode: "plan" });
  assert.deepEqual(reg[`codex/work/${cx}`], { key: `codex/work/${cx}`, provider: "codex", account: "work", sessionId: cx, window: "@2", cwd: "/w", startedAt: at.toISOString(), readOnly: true, startMode: "plan" });
  assert.equal(Object.keys(reg).length, 2, "a Codex window with no marker stays unregistered");
  assert.equal(rebuildRegistry(windows, at)[`claude/work/${id}`]!.readOnly, undefined, "no marker, no read-only");
});

test("H6: a read-only Codex start leaves a marker the rebuild reads; host end and the sweep take it", posixOnly, () => {
  const root = tmp();
  const t = recordingTmux(root);
  const host = new TmuxHost(root, { socket: "rec", tmux: t.bin });
  const x = host.start({ provider: "codex", account: "work", configDir: "/cfg", cwd: root, bin: "codex", readOnly: true, args: ["--sandbox", "read-only", "--ask-for-approval", "never"] }, "agent-nexus");
  const file = path.join(root, "host", "read-only", `${x.sessionId}.json`);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), { readOnly: true, provider: "codex" });
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  host.end(x.key);
  assert.equal(fs.existsSync(file), false);
});

test("H6 live: corrupt sessions.json while a Claude and a Codex judge run; both are rebuilt read-only and restart read-only", { skip: !TmuxHost.available() ? "tmux is not installed here" : false }, () => {
  const root = tmp();
  const bin = path.join(root, "waiter");
  fs.writeFileSync(bin, '#!/bin/sh\nwhile printf "> "; IFS= read -r l; do echo "got: $l"; done\n', { mode: 0o755 });
  const host = new TmuxHost(root, { socket: `as-test-judge-${process.pid}`, notice: () => {} });
  const pair = ["--sandbox", "read-only", "--ask-for-approval", "never"];
  try {
    const c = host.start({ provider: "claude", account: "work", configDir: path.join(root, "cfgc"), cwd: root, bin, readOnly: true });
    const x = host.start({ provider: "codex", account: "work", configDir: path.join(root, "cfgx"), cwd: root, bin, readOnly: true, args: pair });
    fs.writeFileSync(path.join(root, "host", "sessions.json"), "{ half a registry", { mode: 0o600 });
    assert.equal(host.record(c.key)?.readOnly, true);
    assert.equal(host.record(c.key)?.startMode, "plan");
    assert.equal(host.record(x.key)?.readOnly, true);
    assert.equal(host.record(x.key)?.startMode, "plan");
    const started = (w: string) => host.run(["display-message", "-p", "-t", w, "#{pane_start_command}"]).out;
    // A model change or takeover passes ordinary args: the judge comes back on its own file, strict MCP, plan.
    host.respawn(c.key, { provider: "claude", account: "work", configDir: path.join(root, "cfgc"), cwd: root, bin, args: ["--permission-mode", "default", "--resume", c.sessionId] });
    const cs = started(c.window);
    for (const part of ["--strict-mcp-config", "--setting-sources", path.join(root, "host", "read-only", `${c.sessionId}.json`)]) assert.ok(cs.includes(part), `${part} in ${cs}`);
    assert.match(cs, /--permission-mode plan/);
    assert.ok(!/--permission-mode default/.test(cs), cs);
    // Codex: ordinary args are refused; its read-only pair restarts it read-only.
    assert.throws(() => host.respawn(x.key, { provider: "codex", account: "work", configDir: path.join(root, "cfgx"), cwd: root, bin, args: ["resume", "t1"] }), /read-only/);
    host.respawn(x.key, { provider: "codex", account: "work", configDir: path.join(root, "cfgx"), cwd: root, bin, args: ["resume", "t1", ...pair] });
    assert.equal(host.record(x.key)?.readOnly, true);
  } finally {
    host.killServer();
  }
});

// H7
const judgeRow = (over: Partial<HostedSession> = {}): HostedSession => ({ key: "claude/work/1111aaaa-0000-0000-0000-000000000001", provider: "claude", account: "work", sessionId: "1111aaaa-0000-0000-0000-000000000001", window: "@1", cwd: "/w", startedAt: "2026-12-16T10:00:00Z", readOnly: true, ...over });

test("H7: a takeover of a read-only hosted session is refused by its id, by --hosted, and from inside its window; others pass", () => {
  const judge = judgeRow();
  const plain = judgeRow({ key: "claude/work/2222bbbb-0000-0000-0000-000000000002", sessionId: "2222bbbb-0000-0000-0000-000000000002", window: "@2", readOnly: undefined });
  const rows = [judge, plain];
  const r = judgeTakeoverRefusal("claude", judge.sessionId, rows, {});
  assert.ok(r?.includes(JUDGE_STAYS), String(r));
  assert.equal(judgeTakeoverRefusal("claude", plain.sessionId, rows, {}), null);
  assert.ok(judgeTakeoverRefusal("claude", plain.sessionId, rows, { hosted: judge.key })?.includes(JUDGE_STAYS));
  assert.ok(judgeTakeoverRefusal("claude", plain.sessionId, rows, { pane: judge.key })?.includes(JUDGE_STAYS));
  // A Codex judge is named by its thread id: the window it runs in is found by the sessions list's join.
  const cx = judgeRow({ key: "codex/work/3333cccc-0000-0000-0000-000000000003", provider: "codex", sessionId: "3333cccc-0000-0000-0000-000000000003", window: "@3", startedAt: "2026-12-16T10:00:00Z", cwd: "/w" });
  const rollouts = () => [{ sessionId: "thread-9", cwd: "/w", birthtimeMs: Date.parse("2026-12-16T10:00:02Z") }];
  assert.ok(judgeTakeoverRefusal("codex", "thread-9", [cx], {}, rollouts)?.includes(JUDGE_STAYS));
  assert.equal(judgeTakeoverRefusal("codex", "thread-9", [{ ...cx, readOnly: undefined }], {}, rollouts), null);
});

test("H7 CLI: takeover of a judge is refused before anything moves, for Claude and Codex", { skip: !fs.existsSync(CLI) ? "the CLI is not built" : false }, () => {
  const root = tmp();
  const judge = judgeRow();
  fs.mkdirSync(path.join(root, "host"), { recursive: true });
  fs.writeFileSync(path.join(root, "host", "sessions.json"), JSON.stringify({ [judge.key]: judge }));
  const env = { ...process.env, HOME: path.join(root, "home"), AGENT_SWITCH_HOME: root, AGENT_SWITCH_HOST_SOCKET: `as-test-judge-cli-${process.pid}` };
  for (const k of Object.keys(env)) if (/^(AGENT_SWITCH_(HOST_PANE|PARENT|SWARM)|CLAUDECODE|CLAUDE_CODE|CODEX_)/.test(k)) delete (env as Record<string, string | undefined>)[k];
  const cli = (...a: string[]) => spawnSync(process.execPath, [CLI, ...a], { env, encoding: "utf8" });
  for (const r of [
    cli("takeover", judge.sessionId, "--to", "other", "--provider", "claude"),
    cli("takeover", "thread-1", "--to", "other", "--provider", "codex", "--in-place", "--hosted", judge.key),
    spawnSync(process.execPath, [CLI, "takeover", judge.sessionId, "--to", "other", "--provider", "claude", "--in-place"], { env: { ...env, AGENT_SWITCH_HOST_PANE: judge.key }, encoding: "utf8" }),
  ]) {
    assert.notEqual(r.status, 0);
    assert.ok(r.stderr.includes(JUDGE_STAYS), r.stderr);
  }
});

// H8
test("H8: switching a judge to chat is refused before its window is parked; the bridge refuses its conversation too", () => {
  const rows = [judgeRow()];
  const log: string[] = [];
  const host: ViewDeps["host"] = {
    list: () => rows.map((r) => ({ ...r, alive: true })),
    park: (key) => (log.push(`park ${key}`), rows[0]!),
    respawn: (key) => (log.push(`respawn ${key}`), rows[0]!),
    unparked: () => {},
  };
  const d: ViewDeps = { host, turnRunning: () => false, writer: () => null, bin: (p) => p, configDir: (p, a) => `/cfg/${p}/${a}`, parked: (k) => ["notice", k], hasConversation: () => true };
  assert.throws(() => toChat(d, rows[0]!.key), (e: unknown) => e instanceof ViewRefused && (e as Error).message.includes(JUDGE_STAYS));
  assert.deepEqual(log, [], "nothing parked");
  // The chat's bridge: a judge's conversation, by its key or a later part of it, is never resumed there.
  assert.equal(judgeOf(rows[0]!.key, rows)?.key, rows[0]!.key);
  assert.equal(judgeOf("claude/work/later", rows, [rows[0]!.key, "claude/work/later"])?.key, rows[0]!.key);
  assert.equal(judgeOf("claude/work/other", rows), null);
});

// M5
test("M5: the sweep skips an old subdirectory and a link (never followed), and never blocks a start", posixOnly, () => {
  const root = tmp();
  const t = recordingTmux(root);
  const host = new TmuxHost(root, { socket: "rec", tmux: t.bin });
  const dir = path.join(root, "host", "read-only");
  fs.mkdirSync(path.join(dir, "old-dir.json"), { recursive: true });
  const outside = path.join(root, "outside.json");
  fs.writeFileSync(outside, "keep");
  fs.symlinkSync(outside, path.join(dir, "link.json"));
  fs.writeFileSync(path.join(dir, "orphan.json"), "{}");
  const old = new Date(Date.now() - 3_600_000);
  for (const n of ["old-dir.json", "orphan.json"]) fs.utimesSync(path.join(dir, n), old, old);
  fs.lutimesSync(path.join(dir, "link.json"), old, old);
  assert.deepEqual(host.sweepReadOnlySettings(new Set(), 60_000), ["orphan.json"]);
  assert.ok(fs.statSync(path.join(dir, "old-dir.json")).isDirectory());
  assert.ok(fs.lstatSync(path.join(dir, "link.json")).isSymbolicLink());
  assert.equal(fs.readFileSync(outside, "utf8"), "keep");
});
