import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { ceilingHere, codexConfigMode, codexModeArgs, heldBelowOwn, keepModeArgs, MODE_ORDER, ModeAboveStarter, modeRank, NO_FACTS, normalMode, processFacts, sessionModeFromDisk, startersFrom, starterCeiling, strictestCeiling, startModeArgs } from "../src/start-mode.js";
import { cmdSwarm, memberStartArgs, type Self } from "../src/commands/swarm.js";
import { configDir } from "../src/profiles.js";
import { readSwarms, SWARMS_FILE } from "../src/swarms.js";

test("the mode order: plan < default < acceptEdits < auto < dontAsk < bypassPermissions; `manual` is `default`", () => {
  assert.deepEqual([...MODE_ORDER], ["plan", "default", "acceptEdits", "auto", "dontAsk", "bypassPermissions"]);
  for (let i = 1; i < MODE_ORDER.length; i++) assert.ok(modeRank(MODE_ORDER[i - 1]) < modeRank(MODE_ORDER[i]!));
  assert.equal(normalMode("manual"), "default");
  assert.equal(modeRank("manual"), modeRank("default"));
  // A mode the code does not know is ranked above every known one: it is never under a ceiling.
  assert.equal(normalMode("yolo"), null);
  assert.ok(modeRank("yolo") > modeRank("bypassPermissions"));
  assert.ok(modeRank(undefined) > modeRank("bypassPermissions"));
});

test("startersFrom: every session the env or the host names is a candidate; none at all is the person", () => {
  assert.deepEqual(startersFrom({ AGENT_SWITCH_HOST_PANE: "claude/work/1111-2222" }, NO_FACTS), [{ kind: "session", key: "claude/work/1111-2222" }]);
  assert.deepEqual(startersFrom({ CLAUDECODE: "1" }, NO_FACTS), [{ kind: "session", key: null }]);
  assert.deepEqual(startersFrom({ CODEX_THREAD_ID: "t1" }, NO_FACTS), [{ kind: "session", key: null }]);
  // A malformed key is not trusted as a name, but the process is still inside a session.
  assert.deepEqual(startersFrom({ AGENT_SWITCH_HOST_PANE: "../../etc" }, NO_FACTS), [{ kind: "session", key: null }]);
  assert.deepEqual(startersFrom({}, NO_FACTS), []);
});

test("startersFrom: a hosted child that dropped every inherited marker is still its pane's session (host facts, not env)", () => {
  assert.deepEqual(startersFrom({}, { hostedKey: "claude/work/1111-2222", inPane: true, underAgent: true }), [{ kind: "session", key: "claude/work/1111-2222" }]);
  // Without a pane the host knows, an agent above counts as an unnamed session next to any name the env offers:
  // a name the caller sets can only lower the ceiling, never lift it.
  assert.deepEqual(startersFrom({ AGENT_SWITCH_PARENT_SESSION: "claude/w/bbbb-2222" }, { hostedKey: null, inPane: false, underAgent: true }), [{ kind: "session", key: "claude/w/bbbb-2222" }, { kind: "session", key: null }]);
  // Inside a Nexus pane whose registry entry is unknown, or under a claude/codex process: still a session.
  assert.deepEqual(startersFrom({}, { hostedKey: null, inPane: true, underAgent: false }), [{ kind: "session", key: null }]);
  assert.deepEqual(startersFrom({}, { hostedKey: null, inPane: false, underAgent: true }), [{ kind: "session", key: null }]);
});

test("strictestCeiling: a caller-supplied parent never raises the ceiling above the hosted session's own mode", () => {
  const modes: Record<string, string> = { "claude/w/aaaa-1111": "plan", "claude/w/bbbb-2222": "bypassPermissions" };
  const read = (k: string) => modes[k] ?? null;
  const env = { AGENT_SWITCH_PARENT_SESSION: "claude/w/bbbb-2222" };
  const c = strictestCeiling(startersFrom(env, { hostedKey: "claude/w/aaaa-1111", inPane: true, underAgent: true }), read);
  assert.equal(c.mode, "plan");
  assert.match(c.why, /aaaa-1111/);
  // The env pane names a looser session than the pane the process really runs in: the stricter wins too.
  assert.equal(strictestCeiling(startersFrom({ AGENT_SWITCH_HOST_PANE: "claude/w/bbbb-2222" }, { hostedKey: "claude/w/aaaa-1111", inPane: true, underAgent: false }), read).mode, "plan");
  assert.equal(strictestCeiling([], read).mode, null);
});

test("processFacts: the pane a process runs in is found by walking its parents to Agent Nexus's tmux server", () => {
  const table = new Map([
    [500, { ppid: 400, args: "/bin/zsh -c node agent-nexus host start" }],
    [400, { ppid: 300, args: "env -i /bin/sh" }],
    [300, { ppid: 200, args: "claude --session-id aaaa-1111" }],
    [200, { ppid: 1, args: "tmux -L as-501 -f /dev/null start-server ; new-session -e AGENT_SWITCH_HOST_PANE=claude/w/zzzz-9999 -- claude" }],
  ]);
  const asked: string[] = [];
  const f = processFacts(table, 500, (socket, panePid) => (asked.push(`${socket} ${panePid}`), panePid === 300 ? "claude/w/aaaa-1111" : null));
  assert.deepEqual(f, { hostedKey: "claude/w/aaaa-1111", inPane: true, underAgent: true });
  assert.deepEqual(asked, ["as-501 300"], "the pane is the server's direct child; the server's own args are never read for a key");
  // The person's own terminal: no Nexus server, no agent above.
  const own = new Map([[10, { ppid: 9, args: "node agent-nexus host start" }], [9, { ppid: 1, args: "-zsh" }]]);
  assert.deepEqual(processFacts(own, 10, () => "claude/w/x"), NO_FACTS);
  // The user's own tmux (not -L as-…) is not a Nexus pane; a node-run Claude Code is an agent.
  const user = new Map([[10, { ppid: 9, args: "sh" }], [9, { ppid: 8, args: "node /usr/lib/node_modules/@anthropic-ai/claude-code/cli.js" }], [8, { ppid: 1, args: "tmux new -s mine" }]]);
  assert.deepEqual(processFacts(user, 10, () => "claude/w/x"), { hostedKey: null, inPane: false, underAgent: true });
});

test("starterCeiling: read from the starter's own record, never from the caller; a named session whose mode cannot be read is `plan`", () => {
  assert.equal(starterCeiling({ kind: "person" }, () => "bypassPermissions").mode, null);
  assert.equal(starterCeiling({ kind: "session", key: "claude/w/1111-2222" }, () => "acceptEdits").mode, "acceptEdits");
  assert.equal(starterCeiling({ kind: "session", key: "claude/w/1111-2222" }, () => "manual").mode, "default");
  // 2026-12-09 (review item 1): a named starter whose mode is not known may run in plan; it never counts above that.
  const unread = starterCeiling({ kind: "session", key: "claude/w/1111-2222" }, () => null);
  assert.equal(unread.mode, "plan");
  assert.match(unread.why, /claude\/w\/1111-2222/);
  assert.match(unread.why, /strictest/);
  assert.equal(starterCeiling({ kind: "session", key: "claude/w/1111-2222" }, () => "something-new").mode, "plan");
  assert.equal(starterCeiling({ kind: "session", key: null }, () => "bypassPermissions").mode, "default");
});

const fromDefault = { mode: "default" as const, why: "the starting session claude/w/1111-2222 runs in default" };

test("startModeArgs: a member asking a mode above its starter's is refused with the reason", () => {
  assert.throws(
    () => startModeArgs("claude", "bypassPermissions", fromDefault, () => null),
    (e: unknown) => e instanceof ModeAboveStarter && /bypassPermissions/.test(e.message) && /above/.test(e.message) && /default/.test(e.message) && /claude\/w\/1111-2222/.test(e.message),
  );
  assert.throws(() => startModeArgs("claude", "auto", { mode: "acceptEdits", why: "x" }, () => null), ModeAboveStarter);
  assert.throws(() => startModeArgs("claude", "nonsense", { mode: null, why: "the person" }, () => null), /not a permission mode/);
});

test("startModeArgs: at or below the starter's mode it runs as asked; the person may start any mode", () => {
  assert.deepEqual(startModeArgs("claude", "default", fromDefault, () => null), ["--permission-mode", "default"]);
  assert.deepEqual(startModeArgs("claude", "plan", fromDefault, () => null), ["--permission-mode", "plan"]);
  assert.deepEqual(startModeArgs("claude", "manual", fromDefault, () => null), ["--permission-mode", "default"]);
  assert.deepEqual(startModeArgs("claude", "bypassPermissions", { mode: null, why: "the person" }, () => null), ["--permission-mode", "bypassPermissions"]);
  assert.deepEqual(startModeArgs("claude", undefined, fromDefault, () => "default"), ["--permission-mode", "default"]);
  assert.deepEqual(startModeArgs("claude", undefined, { mode: null, why: "the person" }, () => "bypassPermissions"), []);
});

test("startModeArgs: a member whose account would start it above the starter's mode is held to that mode", () => {
  assert.deepEqual(startModeArgs("claude", undefined, fromDefault, () => "bypassPermissions"), ["--permission-mode", "default"]);
  assert.deepEqual(startModeArgs("claude", undefined, { mode: "plan", why: "x" }, () => null), ["--permission-mode", "plan"]);
  assert.deepEqual(startModeArgs("claude", undefined, fromDefault, () => "a-mode-from-the-future"), ["--permission-mode", "default"]);
});

test("startModeArgs: under a ceiling a Claude start is always pinned, so settings synced or read later cannot lift it", () => {
  // The account's own default at or below the ceiling is kept, but stated on the command line.
  assert.deepEqual(startModeArgs("claude", undefined, fromDefault, () => "plan"), ["--permission-mode", "plan"]);
  assert.deepEqual(startModeArgs("claude", undefined, fromDefault, () => null), ["--permission-mode", "default"]);
  assert.deepEqual(startModeArgs("claude", undefined, { mode: "auto", why: "x" }, () => "acceptEdits"), ["--permission-mode", "acceptEdits"]);
});

test("startModeArgs: a mode is only asked for Claude members; a Codex member under a ceiling is pinned to the same order", () => {
  assert.throws(() => startModeArgs("codex", "acceptEdits", { mode: null, why: "the person" }, () => null), /only for Claude/);
  assert.deepEqual(startModeArgs("codex", undefined, { mode: null, why: "the person" }, () => "bypassPermissions"), []);
  // A plan-mode session cannot start a Codex account set to run without approvals.
  assert.deepEqual(startModeArgs("codex", undefined, { mode: "plan", why: "x" }, () => "bypassPermissions"), codexModeArgs("plan"));
  assert.deepEqual(startModeArgs("codex", undefined, fromDefault, () => null), codexModeArgs("default"), "an account whose mode cannot be read is held to the ceiling");
  assert.deepEqual(startModeArgs("codex", undefined, { mode: "dontAsk", why: "x" }, () => "default"), codexModeArgs("default"), "a stricter account keeps its own mode");
  assert.throws(() => startModeArgs("antigravity", undefined, fromDefault, () => null), (e: unknown) => e instanceof ModeAboveStarter && /antigravity/.test((e as Error).message) && /default/.test((e as Error).message));
  assert.deepEqual(startModeArgs("antigravity", undefined, { mode: null, why: "the person" }, () => null), []);
});

test("codexModeArgs: never above the mode it stands for", () => {
  assert.deepEqual(codexModeArgs("plan"), ["--sandbox", "read-only", "--ask-for-approval", "never"]);
  assert.deepEqual(codexModeArgs("default"), ["--sandbox", "read-only", "--ask-for-approval", "on-request"]);
  assert.deepEqual(codexModeArgs("acceptEdits"), codexModeArgs("default"), "Codex cannot free edits but ask for commands, so it gets the stricter one");
  assert.deepEqual(codexModeArgs("auto"), ["--sandbox", "workspace-write", "--ask-for-approval", "on-request"]);
  assert.deepEqual(codexModeArgs("dontAsk"), ["--sandbox", "workspace-write", "--ask-for-approval", "never"]);
  assert.deepEqual(codexModeArgs("bypassPermissions"), ["--dangerously-bypass-approvals-and-sandbox"]);
});

test("codexConfigMode: the account's config.toml mapped onto the order; anything it cannot be sure of is null", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cx-mode-"));
  const cfg = (s: string) => (fs.writeFileSync(path.join(dir, "config.toml"), s), codexConfigMode(dir));
  assert.equal(cfg('approval_policy = "never"\nsandbox_mode = "danger-full-access"\n'), "bypassPermissions");
  assert.equal(cfg('approval_policy = "on-request"\nsandbox_mode = "danger-full-access"\n'), "bypassPermissions");
  assert.equal(cfg('approval_policy = "never"\nsandbox_mode = "workspace-write"\n'), "dontAsk");
  assert.equal(cfg('approval_policy = "on-request"\nsandbox_mode = "workspace-write"\n'), "auto");
  assert.equal(cfg('approval_policy = "untrusted"\nsandbox_mode = "read-only"\n'), "default");
  assert.equal(cfg('approval_policy = "never"\nsandbox_mode = "read-only"\n'), "plan");
  assert.equal(cfg('model = "gpt-5"\n'), null, "not set: Codex decides by folder trust");
  assert.equal(cfg('profile = "fast"\napproval_policy = "on-request"\nsandbox_mode = "read-only"\n'), null, "a profile may override it");
  assert.equal(cfg('[profiles.x]\napproval_policy = "never"\nsandbox_mode = "read-only"\n'), null, "only top-level keys count");
  fs.rmSync(path.join(dir, "config.toml"));
  assert.equal(codexConfigMode(dir), null);
});

/** Hosted-session records as `host start` writes them (the registry under the state folder). */
function hostedRecords(rows: Record<string, { startMode?: string }>): void {
  const file = path.join(process.env.AGENT_SWITCH_HOME!, "host", "sessions.json");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const reg: Record<string, unknown> = {};
  for (const [key, over] of Object.entries(rows)) {
    const [provider, account, sessionId] = key.split("/");
    reg[key] = { key, provider, account, sessionId, window: "@9", cwd: "/w", startedAt: "t", ...over };
  }
  fs.writeFileSync(file, JSON.stringify(reg));
}

test("sessionModeFromDisk: the newest transcript line's mode, else the mode its hosted start pinned; never the account's default", () => {
  const dir = configDir("claude", "modes");
  fs.mkdirSync(path.join(dir, "projects", "-w"), { recursive: true });
  fs.writeFileSync(path.join(dir, "projects", "-w", "aaaa-1111.jsonl"), [{ permissionMode: "bypassPermissions" }, { permissionMode: "default" }].map((l) => JSON.stringify(l)).join("\n") + "\n");
  assert.equal(sessionModeFromDisk("claude/modes/aaaa-1111"), "default");
  // 2026-12-09 (review item 1a): the account's default is not what a session runs in; started in plan, it is plan.
  fs.writeFileSync(path.join(dir, "settings.json"), JSON.stringify({ permissions: { defaultMode: "acceptEdits" } }));
  hostedRecords({ "claude/modes/cccc-3333": { startMode: "plan" }, "codex/modes/dddd-4444": { startMode: "plan" } });
  assert.equal(sessionModeFromDisk("claude/modes/cccc-3333"), "plan");
  assert.equal(sessionModeFromDisk("claude/modes/bbbb-2222"), null, "nothing recorded: not known");
  // 1b: a Codex session's mode is the one its start pinned; nothing else says it.
  assert.equal(sessionModeFromDisk("codex/modes/dddd-4444"), "plan");
  assert.equal(sessionModeFromDisk("codex/modes/aaaa-1111"), null);
  assert.equal(sessionModeFromDisk("not a key"), null);
  hostedRecords({});
});

test("4.8 review item 1: a named starter in plan never yields a ceiling above plan, whatever its account defaults to", () => {
  const claude = configDir("claude", "lift");
  fs.mkdirSync(claude, { recursive: true });
  fs.writeFileSync(path.join(claude, "settings.json"), JSON.stringify({ permissions: { defaultMode: "bypassPermissions" } }));
  const codex = configDir("codex", "lift");
  fs.mkdirSync(codex, { recursive: true });
  fs.writeFileSync(path.join(codex, "config.toml"), 'approval_policy = "on-request"\nsandbox_mode = "workspace-write"\n');
  // (a) started in plan, no transcript record yet: its start record says plan.
  hostedRecords({ "claude/lift/eeee-5555": { startMode: "plan" }, "codex/lift/ffff-6666": { startMode: "plan" } });
  const a = ceilingHere({ AGENT_SWITCH_HOST_PANE: "claude/lift/eeee-5555" }, NO_FACTS);
  assert.equal(a.mode, "plan", a.why);
  assert.deepEqual(startModeArgs("claude", undefined, a, () => "bypassPermissions"), ["--permission-mode", "plan"]);
  assert.throws(() => startModeArgs("claude", "acceptEdits", a, () => null), ModeAboveStarter);
  // (b) a Codex starter in read-only / never: no `on-request` child.
  const b = ceilingHere({ AGENT_SWITCH_HOST_PANE: "codex/lift/ffff-6666" }, NO_FACTS);
  assert.equal(b.mode, "plan", b.why);
  assert.deepEqual(startModeArgs("codex", undefined, b, () => "auto"), codexModeArgs("plan"));
  // No start record at all: the strictest, said so, never the account default.
  hostedRecords({});
  for (const key of ["claude/lift/eeee-5555", "codex/lift/ffff-6666"]) {
    const c = ceilingHere({ AGENT_SWITCH_HOST_PANE: key }, NO_FACTS);
    assert.equal(c.mode, "plan", c.why);
    assert.match(c.why, /strictest/);
  }
});

test("memberStartArgs: the asked mode reaches the member's own start, where it is checked again", () => {
  const args = memberStartArgs({ tool: "claude", model: "", effort: "" }, "work", "/tmp/x", "go", false, {}, "plan");
  assert.deepEqual(args.slice(args.indexOf("--permission-mode"), args.indexOf("--permission-mode") + 2), ["--permission-mode", "plan"]);
  assert.equal(memberStartArgs({ tool: "claude", model: "", effort: "" }, "work", "/tmp/x", "go", false).includes("--permission-mode"), false);
});

/** A command that ends in die(): process.exit throws instead, and what it said is returned. */
async function refused(run: () => unknown): Promise<string> {
  const said: string[] = [];
  const { log, error } = console;
  const exit = process.exit;
  console.log = (...a: unknown[]) => void said.push(a.join(" "));
  console.error = (...a: unknown[]) => void said.push(a.join(" "));
  process.exit = ((code?: number) => {
    throw new Error(`exit ${code}`);
  }) as typeof process.exit;
  try {
    await assert.rejects(async () => run(), /exit 1/);
  } finally {
    Object.assign(console, { log, error });
    process.exit = exit;
  }
  return said.join("\n");
}

test("4.8 verify: a swarm start from a default-mode session asking a member in bypassPermissions is refused with the reason", async () => {
  const dir = configDir("claude", "starter");
  fs.mkdirSync(path.join(dir, "projects", "-w"), { recursive: true });
  fs.writeFileSync(path.join(dir, "projects", "-w", "cccc-3333.jsonl"), JSON.stringify({ permissionMode: "default" }) + "\n");
  fs.rmSync(SWARMS_FILE, { force: true });
  const calls: string[][] = [];
  const self: Self = (a) => (calls.push(a), { ok: true, out: "{}", err: "" });
  const before = { pane: process.env.AGENT_SWITCH_HOST_PANE, parent: process.env.AGENT_SWITCH_PARENT_SESSION };
  process.env.AGENT_SWITCH_HOST_PANE = "claude/starter/cccc-3333";
  delete process.env.AGENT_SWITCH_PARENT_SESSION;
  try {
    const said = await refused(() => cmdSwarm("start", undefined, { cwd: fs.mkdtempSync(path.join(os.tmpdir(), "sw-mode-")), prompt: "go", members: "claude", "permission-mode": "bypassPermissions", json: true }, self, () => true));
    assert.match(said, /bypassPermissions is above default/);
    assert.match(said, /claude\/starter\/cccc-3333/);
    assert.deepEqual(calls, [], "no member was started");
    assert.equal(readSwarms().length, 0, "no swarm was written");
  } finally {
    if (before.pane === undefined) delete process.env.AGENT_SWITCH_HOST_PANE;
    else process.env.AGENT_SWITCH_HOST_PANE = before.pane;
    if (before.parent !== undefined) process.env.AGENT_SWITCH_PARENT_SESSION = before.parent;
  }
});

test("keepModeArgs: a respawn or take-over from a default-mode starter never brings a bypassPermissions session back above default", () => {
  // The session's account defaults to bypassPermissions and its transcript records no mode: held to the ceiling, not refused.
  assert.deepEqual(keepModeArgs("claude", null, fromDefault, () => "bypassPermissions"), ["--permission-mode", "default"]);
  // Its own recorded mode above the ceiling is held to the ceiling too; the caller's flags never enter.
  assert.deepEqual(keepModeArgs("claude", "bypassPermissions", fromDefault, () => null), ["--permission-mode", "default"]);
  // At or below the ceiling it keeps its own recorded mode, ahead of the account's default.
  assert.deepEqual(keepModeArgs("claude", "plan", fromDefault, () => "bypassPermissions"), ["--permission-mode", "plan"]);
  assert.deepEqual(keepModeArgs("claude", "acceptEdits", { mode: "auto", why: "x" }, () => "default"), ["--permission-mode", "acceptEdits"]);
  // Codex: pinned on the same order from its account's config.
  assert.deepEqual(keepModeArgs("codex", null, fromDefault, () => "bypassPermissions"), codexModeArgs("default"));
});

test("keepModeArgs: the person (no ceiling) brings a session back in the mode it last recorded, never lifted to the account default", () => {
  assert.deepEqual(keepModeArgs("claude", "default", { mode: null, why: "the person" }, () => "bypassPermissions"), ["--permission-mode", "default"]);
  assert.deepEqual(keepModeArgs("claude", "manual", { mode: null, why: "the person" }, () => null), ["--permission-mode", "default"]);
  // Nothing recorded: unchanged, the account's own start.
  assert.deepEqual(keepModeArgs("claude", null, { mode: null, why: "the person" }, () => "bypassPermissions"), []);
  assert.deepEqual(keepModeArgs("claude", "a-mode-from-the-future", { mode: null, why: "the person" }, () => null), []);
  assert.deepEqual(keepModeArgs("codex", null, { mode: null, why: "the person" }, () => "bypassPermissions"), []);
});

test("keepModeArgs: before its first turn a session comes back in the mode its start pinned, ahead of the account default (review item 3)", () => {
  const person = { mode: null, why: "the person" };
  assert.deepEqual(keepModeArgs("claude", null, person, () => "bypassPermissions", "plan"), ["--permission-mode", "plan"]);
  // Its transcript, once it has one, is newer than its start.
  assert.deepEqual(keepModeArgs("claude", "acceptEdits", person, () => null, "plan"), ["--permission-mode", "acceptEdits"]);
  assert.deepEqual(keepModeArgs("codex", null, person, () => "bypassPermissions", "plan"), codexModeArgs("plan"));
  // Under a ceiling the start record is its own mode, held to the ceiling.
  assert.deepEqual(keepModeArgs("claude", null, { mode: "auto", why: "x" }, () => "bypassPermissions", "plan"), ["--permission-mode", "plan"]);
  assert.deepEqual(keepModeArgs("claude", null, fromDefault, () => null, "bypassPermissions"), ["--permission-mode", "default"]);
});

test("heldBelowOwn: says when a session comes back below its own mode, naming both modes", () => {
  const line = heldBelowOwn("claude/w/1111-2222", "bypassPermissions", fromDefault);
  assert.ok(line && /bypassPermissions/.test(line) && /\bdefault\b/.test(line) && /claude\/w\/1111-2222/.test(line), String(line));
  assert.equal(heldBelowOwn("claude/w/1111-2222", "plan", fromDefault), null);
  assert.equal(heldBelowOwn("claude/w/1111-2222", null, fromDefault), null);
  assert.equal(heldBelowOwn("claude/w/1111-2222", "bypassPermissions", { mode: null, why: "the person" }), null);
});
