import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { MODE_ORDER, ModeAboveStarter, modeRank, normalMode, sessionModeFromDisk, starterCeiling, starterFromEnv, startModeArgs } from "../src/start-mode.js";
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

test("starterFromEnv: a hosted window or a lineage parent names the session; inside an agent without one it is an unnamed session; else the person", () => {
  assert.deepEqual(starterFromEnv({ AGENT_SWITCH_HOST_PANE: "claude/work/1111-2222" }), { kind: "session", key: "claude/work/1111-2222" });
  assert.deepEqual(starterFromEnv({ AGENT_SWITCH_PARENT_SESSION: "claude/work/3333-4444", AGENT_SWITCH_HOST_PANE: "claude/work/1111-2222" }), { kind: "session", key: "claude/work/3333-4444" });
  assert.deepEqual(starterFromEnv({ CLAUDECODE: "1" }), { kind: "session", key: null });
  assert.deepEqual(starterFromEnv({ CODEX_THREAD_ID: "t1" }), { kind: "session", key: null });
  // A malformed key is not trusted as a name, but the process is still inside a session.
  assert.deepEqual(starterFromEnv({ AGENT_SWITCH_HOST_PANE: "../../etc" }), { kind: "session", key: null });
  assert.deepEqual(starterFromEnv({}), { kind: "person" });
});

test("starterCeiling: read from the starter's own record, never from the caller; an unreadable session is `default`", () => {
  assert.equal(starterCeiling({ kind: "person" }, () => "bypassPermissions").mode, null);
  assert.equal(starterCeiling({ kind: "session", key: "claude/w/1111-2222" }, () => "acceptEdits").mode, "acceptEdits");
  assert.equal(starterCeiling({ kind: "session", key: "claude/w/1111-2222" }, () => "manual").mode, "default");
  assert.equal(starterCeiling({ kind: "session", key: "claude/w/1111-2222" }, () => null).mode, "default");
  assert.equal(starterCeiling({ kind: "session", key: "claude/w/1111-2222" }, () => "something-new").mode, "default");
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
  assert.deepEqual(startModeArgs("claude", undefined, fromDefault, () => "default"), []);
  assert.deepEqual(startModeArgs("claude", undefined, { mode: null, why: "the person" }, () => "bypassPermissions"), []);
});

test("startModeArgs: a member whose account would start it above the starter's mode is held to that mode", () => {
  assert.deepEqual(startModeArgs("claude", undefined, fromDefault, () => "bypassPermissions"), ["--permission-mode", "default"]);
  assert.deepEqual(startModeArgs("claude", undefined, { mode: "plan", why: "x" }, () => null), ["--permission-mode", "plan"]);
  assert.deepEqual(startModeArgs("claude", undefined, fromDefault, () => "a-mode-from-the-future"), ["--permission-mode", "default"]);
});

test("startModeArgs: a mode is only offered for Claude members", () => {
  assert.throws(() => startModeArgs("codex", "acceptEdits", { mode: null, why: "the person" }, () => null), /only for Claude/);
  assert.deepEqual(startModeArgs("codex", undefined, fromDefault, () => null), []);
});

test("sessionModeFromDisk: the newest transcript line's mode, else the account's default mode", () => {
  const dir = configDir("claude", "modes");
  fs.mkdirSync(path.join(dir, "projects", "-w"), { recursive: true });
  fs.writeFileSync(path.join(dir, "projects", "-w", "aaaa-1111.jsonl"), [{ permissionMode: "bypassPermissions" }, { permissionMode: "default" }].map((l) => JSON.stringify(l)).join("\n") + "\n");
  assert.equal(sessionModeFromDisk("claude/modes/aaaa-1111"), "default");
  fs.writeFileSync(path.join(dir, "settings.json"), JSON.stringify({ permissions: { defaultMode: "acceptEdits" } }));
  assert.equal(sessionModeFromDisk("claude/modes/bbbb-2222"), "acceptEdits");
  assert.equal(sessionModeFromDisk("codex/modes/aaaa-1111"), null);
  assert.equal(sessionModeFromDisk("not a key"), null);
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
