// A chat's agent knows which session it is (roadmap step 9.2): the Claude chat bridge names the
// session to its child in AGENT_NEXUS_CHAT_SESSION, and whoami() honours it. Fixtures only: no
// test here starts a real agent or reads the person's state.
import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import * as path from "node:path";
import { PassThrough } from "node:stream";
import type { ChildProcess, SpawnOptions } from "node:child_process";

import { ClaudeBridge, CHAT_SESSION_ENV, type BridgeOutput, type ClaudeBridgeOptions } from "../src/bridge/claude-bridge.js";
import { whoami } from "../src/commands/link.js";
import { ROOT } from "../src/profiles.js";

const configOf = (profile: string) => path.join(ROOT, "claude", profile, "config");

// ---------- whoami ----------

test("whoami: the chat env with a matching config dir names the session, source chat", () => {
  const me = whoami({ CLAUDE_CONFIG_DIR: configOf("work"), [CHAT_SESSION_ENV]: "claude/work/sess-1111" }, 999_999);
  assert.deepEqual(me, { account: "claude/work", session: "claude/work/sess-1111", source: "chat" });
});

test("whoami: the chat env alone (no config dir) resolves like a hosted pane", () => {
  const me = whoami({ [CHAT_SESSION_ENV]: "claude/work/sess-1111" }, 999_999);
  assert.deepEqual(me, { account: "claude/work", session: "claude/work/sess-1111", source: "chat" });
});

test("whoami: a chat env naming another account than the config dir is refused (session null)", () => {
  const me = whoami({ CLAUDE_CONFIG_DIR: configOf("work"), [CHAT_SESSION_ENV]: "claude/home/sess-1111" }, 999_999);
  assert.equal(me.session, null);
  assert.equal(me.account, "claude/work", "the account still comes from the config dir");
  assert.notEqual(me.source, "chat");
});

test("whoami: a malformed chat env is ignored (session null)", () => {
  for (const bad of ["claude/work", "claude/work/a/b", "claude//sess", "/work/sess", "claude/work/", "", "claude/work/sess 1"]) {
    const me = whoami({ CLAUDE_CONFIG_DIR: configOf("work"), [CHAT_SESSION_ENV]: bad }, 999_999);
    assert.equal(me.session, null, `'${bad}' names no session`);
    assert.notEqual(me.source, "chat", `'${bad}' is not a chat identity`);
  }
});

// ---------- the bridge's spawn ----------

function fakeChild() {
  const child = new EventEmitter() as ChildProcess & EventEmitter;
  const stdout = new PassThrough();
  Object.assign(child, { stdin: new PassThrough(), stdout, stderr: new PassThrough(), pid: 4242 });
  return { child, stdout };
}

const tick = (ms = 10) => new Promise((r) => setTimeout(r, ms));
const init = (id: string) => JSON.stringify({ type: "system", subtype: "init", session_id: id, model: "m", permissionMode: "default", slash_commands: [] }) + "\n";

function rig(extra: Partial<ClaudeBridgeOptions>) {
  const kids: ReturnType<typeof fakeChild>[] = [];
  const spawns: { args: string[]; opts: SpawnOptions }[] = [];
  const out: BridgeOutput[] = [];
  const b = new ClaudeBridge({
    key: "claude/work/sess-1111",
    bin: "/bin/claude",
    configDir: "/cfg/work",
    cwd: "/work",
    sessionId: "sess-1111",
    mode: "default",
    approvals: null,
    mint: () => "sess-2222",
    clearGraceMs: 20,
    out: (o) => out.push(o),
    spawn: (_cmd, args, opts) => {
      const k = fakeChild();
      kids.push(k);
      spawns.push({ args, opts });
      return k.child;
    },
    ...extra,
  });
  return { b, kids, spawns, out };
}

const envOf = (s: { opts: SpawnOptions }) => (s.opts.env ?? {}) as Record<string, string | undefined>;

test("bridge: a known session id is passed to the agent as the chat env", () => {
  const r = rig({});
  r.b.start();
  assert.equal(envOf(r.spawns[0])[CHAT_SESSION_ENV], "claude/work/sess-1111");
  assert.equal(envOf(r.spawns[0]).CLAUDE_CONFIG_DIR, "/cfg/work");
});

test("bridge: a fresh chat under a minted id carries that id from the first spawn", () => {
  const r = rig({ key: "claude/work/m1", sessionId: "m1", fresh: true });
  r.b.start();
  assert.ok(r.spawns[0].args.includes("--session-id"));
  assert.equal(envOf(r.spawns[0])[CHAT_SESSION_ENV], "claude/work/m1");
});

test("bridge: no session id → the env is unset, even when the bridge itself inherited one", () => {
  const before = process.env[CHAT_SESSION_ENV];
  process.env[CHAT_SESSION_ENV] = "claude/other/stale";
  try {
    const r = rig({ key: "claude/work/new", sessionId: null });
    r.b.start();
    assert.equal(CHAT_SESSION_ENV in envOf(r.spawns[0]), false);
  } finally {
    if (before === undefined) delete process.env[CHAT_SESSION_ENV];
    else process.env[CHAT_SESSION_ENV] = before;
  }
});

test("bridge: an extra env cannot override the chat identity", () => {
  const r = rig({ env: { [CHAT_SESSION_ENV]: "claude/other/x" } });
  r.b.start();
  assert.equal(envOf(r.spawns[0])[CHAT_SESSION_ENV], "claude/work/sess-1111");
});

test("bridge: a minted id the agent refuses → the unnamed restart carries no chat env", async () => {
  const r = rig({ key: "claude/work/m1", sessionId: "m1", fresh: true, onMintRejected: () => "claude/work/new" });
  r.b.start();
  r.kids[0].child.emit("exit", 1);
  await tick();
  assert.equal(r.spawns.length, 2);
  assert.equal(CHAT_SESSION_ENV in envOf(r.spawns[1]), false);
});

test("bridge: a clear's successor is spawned with its own minted id as the chat env", async () => {
  const r = rig({});
  r.b.start();
  r.kids[0].stdout.write(init("sess-1111"));
  await tick();
  r.b.command({ cmd: "clear" });
  assert.equal(r.spawns.length, 2);
  assert.equal(envOf(r.spawns[1])[CHAT_SESSION_ENV], "claude/work/sess-2222");
});

test("bridge (projects 2.3): the first agent and a clear's successor both reach the recorded folders (Claude drops them on resume)", async () => {
  const r = rig({ addDirArgs: ["--add-dir", "/w/web"] });
  r.b.start();
  r.kids[0].stdout.write(init("sess-1111"));
  await tick();
  r.b.command({ cmd: "clear" });
  assert.equal(r.spawns.length, 2);
  for (const s of r.spawns) assert.deepEqual(s.args.filter((a, i) => a === "--add-dir" || s.args[i - 1] === "--add-dir"), ["--add-dir", "/w/web"]);
});
