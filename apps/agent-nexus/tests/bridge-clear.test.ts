// A window that keeps its conversation, bridge half (roadmap road-to-a-window-that-keeps-its-conversation
// 1.5, 1.6, 1.7, 3.1): every `init` is announced, a new id is a successor, a same-id re-init is
// nothing, and a clear respawns under a minted id in the old session's folder. Fixtures only: no test
// here starts a real agent.
import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { PassThrough } from "node:stream";
import { fileURLToPath } from "node:url";
import type { ChildProcess, SpawnOptions } from "node:child_process";

import { ClaudeBridge, type BridgeOutput, type ClaudeBridgeOptions, type Successor } from "../src/bridge/claude-bridge.js";
import { BRIDGE_LINEAGE_KINDS, bridgeLineage, clearedRecord, eventFile, lineageFromEnv, readEvents } from "../src/hooks.js";
import { InputLeases } from "../src/host/lease.js";
import { findLaunch, LaunchWriter, moveLaunch } from "../src/launches.js";
import { readPending, writePending } from "../src/bridge/pending.js";
import { SessionPlace, clearGuard } from "../src/commands/bridge.js";

function fakeChild() {
  const child = new EventEmitter() as ChildProcess & EventEmitter;
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  Object.assign(child, { stdin, stdout, stderr: new PassThrough(), pid: 4242 });
  const written: Record<string, unknown>[] = [];
  let buf = "";
  let ended = false;
  stdin.on("data", (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf("\n")) >= 0) {
      written.push(JSON.parse(buf.slice(0, i)));
      buf = buf.slice(i + 1);
    }
  });
  stdin.on("finish", () => ((ended = true), child.emit("exit", 0)));
  return { child, stdout, written, ended: () => ended };
}

const tick = (ms = 10) => new Promise((r) => setTimeout(r, ms));
const line = (o: unknown) => JSON.stringify(o) + "\n";
const init = (id: string) => line({ type: "system", subtype: "init", session_id: id, model: "claude-opus-5-5", permissionMode: "default", slash_commands: ["compact", "clear"] });
const result = line({ type: "result", subtype: "success", is_error: false });
const sessionLines = (out: BridgeOutput[]) => out.filter((o) => "bridge" in o && o.bridge === "session") as Extract<BridgeOutput, { bridge: "session" }>[];
const bridgeLines = (out: BridgeOutput[], kind: string) => out.filter((o) => "bridge" in o && o.bridge === kind);
const userText = (w: Record<string, unknown>) => {
  const c = (w.message as { content: unknown } | undefined)?.content;
  return typeof c === "string" ? c : Array.isArray(c) ? (c as { type: string; text?: string }[]).filter((b) => b.type === "text").map((b) => b.text).join("") : undefined;
};

interface Rig {
  b: ClaudeBridge;
  out: BridgeOutput[];
  kids: ReturnType<typeof fakeChild>[];
  spawns: { args: string[]; opts: SpawnOptions }[];
  successors: Successor[];
  sessions: string[];
}

/** A bridge on session sess-1111 that has announced itself, whose every spawn gets a new fake child. */
async function rig(extra: Partial<ClaudeBridgeOptions> = {}, announce = true): Promise<Rig> {
  const out: BridgeOutput[] = [];
  const kids: ReturnType<typeof fakeChild>[] = [];
  const spawns: Rig["spawns"] = [];
  const successors: Successor[] = [];
  const sessions: string[] = [];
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
    onSession: (id) => sessions.push(id),
    onSuccessor: (s) => successors.push(s),
    spawn: (_cmd, args, opts) => {
      const k = fakeChild();
      kids.push(k);
      spawns.push({ args, opts });
      return k.child;
    },
    ...extra,
  });
  b.start();
  if (announce) {
    kids[0].stdout.write(init("sess-1111"));
    await tick();
  }
  return { b, out, kids, spawns, successors, sessions };
}

// ---------- 1.5: every init is announced ----------

test("1.5 two inits: a new id in the same process is a successor, announced with the session it came from", async () => {
  const r = await rig({}, false);
  r.kids[0].stdout.write(init("sess-1111"));
  await tick();
  r.kids[0].stdout.write(init("sess-9999"));
  await tick();
  const s = sessionLines(r.out);
  assert.equal(s.length, 2);
  assert.equal(s[0].key, "claude/work/sess-1111");
  assert.equal("clearedFrom" in s[0], false, "the first announcement is the plain line");
  assert.equal(s[1].key, "claude/work/sess-9999");
  assert.equal(s[1].clearedFrom, "claude/work/sess-1111");
  assert.deepEqual(r.sessions, ["sess-1111"], "onSession names the first session only");
  assert.equal(r.successors.length, 1);
  assert.deepEqual({ ...r.successors[0] }, { sessionId: "sess-9999", key: "claude/work/sess-9999", previousKey: "claude/work/sess-1111", carry: null, started: false, cwd: "/work" });
  // A message after the successor goes to the same process, under the new key.
  r.b.command({ cmd: "send", text: "go on" });
  assert.equal(userText(r.kids[0].written.at(-1)!), "go on");
});

test("1.5 same-id re-init (resume, reconnect, after a compact): nothing happens, never a successor", async () => {
  const r = await rig({}, false);
  r.kids[0].stdout.write(init("sess-1111"));
  await tick();
  r.b.command({ cmd: "send", text: "hi" });
  r.kids[0].stdout.write(result + init("sess-1111") + init("sess-1111"));
  await tick();
  assert.equal(sessionLines(r.out).length, 1, "announced once");
  assert.deepEqual(r.sessions, ["sess-1111"], "onSession once: no second lease acquire, no second bindSession");
  assert.equal(r.successors.length, 0);
});

test("1.5 a minted id: its own init is a same-id re-init, and a rejection before init still restarts unnamed", async () => {
  const out: BridgeOutput[] = [];
  const kids: ReturnType<typeof fakeChild>[] = [];
  const sessions: string[] = [];
  let rejected = 0;
  const b = new ClaudeBridge({
    key: "claude/work/m1",
    bin: "x",
    configDir: "/c",
    cwd: "/w",
    sessionId: "m1",
    fresh: true,
    mode: "default",
    approvals: null,
    out: (o) => out.push(o),
    onSession: (id) => sessions.push(id),
    onMintRejected: () => (rejected++, "claude/work/new"),
    spawn: () => {
      const k = fakeChild();
      kids.push(k);
      return k.child;
    },
  });
  b.start();
  b.command({ cmd: "send", text: "first" });
  kids[0].child.emit("exit", 1);
  await tick();
  assert.equal(rejected, 1);
  assert.equal(userText(kids[1].written[0]), "first", "replayed to the unnamed start");
  kids[1].stdout.write(init("real-1") + init("real-1"));
  await tick();
  assert.deepEqual(sessions, ["real-1"]);
  assert.equal(sessionLines(out).length, 1);
});

// ---------- 3.1: clear refusals ----------

test("3.1 clear is refused, never queued: turn, approval, question, queued, subagents, lease", async () => {
  {
    const r = await rig();
    r.b.command({ cmd: "send", text: "work" });
    r.b.command({ cmd: "clear" });
    assert.deepEqual(bridgeLines(r.out, "clear-refused"), [{ bridge: "clear-refused", reason: "turn" }]);
    r.b.command({ cmd: "send", text: "more" });
    r.kids[0].stdout.write(result);
    await tick();
    // `more` now runs; a clear while it is queued behind nothing but running is "turn" again.
    assert.equal(r.spawns.length, 1, "nothing was spawned");
  }
  {
    const r = await rig();
    r.b.command({ cmd: "send", text: "a" });
    r.b.command({ cmd: "send", text: "b" });
    // The turn ended with b still queued would dispatch it; hold the queue by checking before.
    assert.equal(r.b.queued, 1);
    r.b.command({ cmd: "clear" });
    assert.equal((bridgeLines(r.out, "clear-refused")[0] as { reason: string }).reason, "turn", "a running turn is named first");
  }
  {
    const r = await rig();
    r.kids[0].stdout.write(line({ type: "control_request", request_id: "q1", request: { subtype: "can_use_tool", tool_name: "Bash", input: { command: "ls" } } }));
    await tick();
    r.b.command({ cmd: "clear" });
    assert.equal((bridgeLines(r.out, "clear-refused")[0] as { reason: string }).reason, "approval");
  }
  {
    const r = await rig();
    r.kids[0].stdout.write(line({ type: "control_request", request_id: "q2", request: { subtype: "can_use_tool", tool_name: "AskUserQuestion", input: { questions: [] } } }));
    await tick();
    r.b.command({ cmd: "clear" });
    assert.equal((bridgeLines(r.out, "clear-refused")[0] as { reason: string }).reason, "question");
  }
  for (const reason of ["subagents", "lease"] as const) {
    const r = await rig({ clearGuard: () => reason });
    r.b.command({ cmd: "clear" });
    assert.deepEqual(bridgeLines(r.out, "clear-refused"), [{ bridge: "clear-refused", reason }]);
    assert.equal(r.spawns.length, 1);
  }
});

test("3.1 queued messages refuse a clear (a turn that ended hands the next one out first)", async () => {
  const r = await rig();
  // Queue state without a running turn cannot be reached through `send` (the queue drains at turn end);
  // the refusal order is: turn, approval, question, queued. Asserted through the internal queue.
  (r.b as unknown as { queue: unknown[] }).queue.push({ type: "user", message: { role: "user", content: "x" } });
  r.b.command({ cmd: "clear" });
  assert.equal((bridgeLines(r.out, "clear-refused")[0] as { reason: string }).reason, "queued");
});

// ---------- 3.1 + 1.7: the respawn ----------

test("3.1/1.7 clear: a minted successor in the old session's folder, write before repoint, held text goes to it with the prefix", async () => {
  const r = await rig({ clearCwd: () => "/work/.worktrees/feature" });
  r.b.command({ cmd: "clear", carry: { kind: "handoff", firstPromptPrefix: "[handoff]", pins: 2 } });
  assert.equal(r.spawns.length, 2, "the successor is started");
  const args = r.spawns[1].args;
  assert.deepEqual(args.slice(args.indexOf("--session-id"), args.indexOf("--session-id") + 2), ["--session-id", "sess-2222"]);
  assert.ok(!args.includes("--resume"));
  assert.equal(r.spawns[1].opts.cwd, "/work/.worktrees/feature", "1.7: the exact folder the old session works in");
  // Typed during the clear: waits in memory, reaches neither agent yet.
  r.b.command({ cmd: "send", text: "next task" });
  assert.equal(r.kids[0].written.length, 0);
  assert.equal(r.kids[1].written.length, 0);
  assert.equal(r.successors.length, 0, "nothing moves before the successor stood up");
  assert.equal(sessionLines(r.out).length, 1);
  await tick(40);
  // Past the grace the successor gets the held text as its first turn; only its init confirms it.
  assert.equal(r.successors.length, 0, "not before the successor's init");
  assert.equal(r.kids[0].ended(), false);
  r.kids[1].stdout.write(init("sess-2222"));
  await tick();
  assert.equal(r.successors.length, 1);
  assert.deepEqual({ ...r.successors[0] }, { sessionId: "sess-2222", key: "claude/work/sess-2222", previousKey: "claude/work/sess-1111", carry: { kind: "handoff", pins: 2 }, started: true, cwd: "/work/.worktrees/feature" });
  const s = sessionLines(r.out);
  assert.equal(s.length, 2);
  assert.equal(s[1].key, "claude/work/sess-2222");
  assert.equal(s[1].clearedFrom, "claude/work/sess-1111");
  assert.deepEqual(s[1].carry, { kind: "handoff", pins: 2 });
  assert.equal(s[1].model, "claude-opus-5-5", "the model the old session reported");
  assert.deepEqual(s[1].commands, ["compact", "clear"]);
  assert.ok(r.kids[0].ended(), "the old agent is closed");
  assert.deepEqual(bridgeLines(r.out, "exit"), [], "its exit is not the bridge's");
  assert.equal(userText(r.kids[1].written[0]), "[handoff]\n\nnext task", "held text, prefixed, to the successor");
  // The successor's own init (same minted id) changes nothing.
  r.kids[1].stdout.write(init("sess-2222"));
  await tick();
  assert.equal(sessionLines(r.out).length, 2);
  assert.equal(r.successors.length, 1);
  // The prefix went once.
  r.kids[1].stdout.write(result);
  await tick();
  r.b.command({ cmd: "send", text: "again" });
  assert.equal(userText(r.kids[1].written.at(-1)!), "again");
  // The successor's end is the bridge's end.
  r.b.command({ cmd: "close" });
  await tick();
  assert.equal(bridgeLines(r.out, "exit").length, 1);
});

test("3.1 clear without anything typed: the prefix waits for the first send to the successor", async () => {
  const r = await rig();
  r.b.command({ cmd: "clear", carry: { kind: "handoff", firstPromptPrefix: "P" } });
  await tick(40);
  assert.equal(r.kids[1].written.length, 0);
  r.b.command({ cmd: "send", text: "hello", attachments: [] });
  assert.equal(userText(r.kids[1].written[0]), "P\n\nhello");
});

test("3.1/D3 a successor that fails to start leaves the window on the old session; held text goes there", async () => {
  const r = await rig();
  r.b.command({ cmd: "clear" });
  r.b.command({ cmd: "send", text: "typed meanwhile" });
  (r.kids[1].child.stderr as PassThrough).write("--session-id refused\n");
  r.kids[1].child.emit("exit", 1);
  await tick(40);
  const failed = bridgeLines(r.out, "clear-failed") as { message: string }[];
  assert.equal(failed.length, 1);
  assert.match(failed[0].message, /exit|refused/);
  assert.equal(r.successors.length, 0, "nothing moved");
  assert.equal(sessionLines(r.out).length, 1);
  assert.deepEqual(bridgeLines(r.out, "exit"), [], "the bridge goes on");
  assert.equal(userText(r.kids[0].written.at(-1)!), "typed meanwhile", "the old session gets it");
  // The window can clear again later.
  r.kids[0].stdout.write(result);
  await tick();
  r.b.command({ cmd: "clear" });
  assert.equal(r.spawns.length, 3);
});

test("3.1 a spawn error of the successor is a failed clear, not the end of the bridge", async () => {
  const r = await rig();
  r.b.command({ cmd: "clear" });
  r.kids[1].child.emit("error", new Error("spawn claude ENOENT"));
  await tick(40);
  assert.equal(bridgeLines(r.out, "clear-failed").length, 1);
  assert.deepEqual(bridgeLines(r.out, "exit"), []);
  assert.equal(r.successors.length, 0);
});

test("3.1 a second clear while one runs is refused", async () => {
  const r = await rig();
  r.b.command({ cmd: "clear" });
  r.b.command({ cmd: "clear" });
  assert.equal(r.spawns.length, 2);
  assert.equal((bridgeLines(r.out, "clear-refused")[0] as { reason: string }).reason, "turn");
});

// ---------- 3.1: the note path ----------

test("3.1 note carry: one note turn, then the clear; the note's size decides whether it is carried", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nx-note-"));
  try {
    const note = path.join(dir, "note.md");
    const r = await rig();
    r.b.command({ cmd: "clear", carry: { kind: "note", notePrompt: "write the note", notePath: note, maxNoteBytes: 1000, firstPromptPrefix: "read the note" } });
    assert.equal(userText(r.kids[0].written[0]), "write the note", "the note turn runs on the old session");
    assert.equal(r.spawns.length, 1, "no successor before the note turn ended");
    r.b.command({ cmd: "send", text: "later" });
    assert.equal(r.kids[0].written.length, 1, "held, not queued to the old session");
    fs.writeFileSync(note, "goal: x\n");
    r.kids[0].stdout.write(result);
    await tick(40);
    assert.equal(r.spawns.length, 2);
    r.kids[1].stdout.write(init("sess-2222"));
    await tick();
    assert.deepEqual(r.successors[0].carry, { kind: "note" });
    assert.equal(userText(r.kids[1].written[0]), "read the note\n\nlater");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("3.1 note carry: a note over the limit is not carried and its prefix not sent (none written: tests/bridge-clear-confirm)", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nx-note-"));
  try {
    {
      const note = path.join(dir, "n-big.md");
      const r = await rig();
      r.b.command({ cmd: "clear", carry: { kind: "note", notePrompt: "n", notePath: note, maxNoteBytes: 1000, firstPromptPrefix: "read it", pins: 1 } });
      fs.writeFileSync(note, "x".repeat(2000));
      r.kids[0].stdout.write(result);
      await tick(40);
      r.b.command({ cmd: "send", text: "go" });
      assert.equal(userText(r.kids[1].written[0]), "go");
      r.kids[1].stdout.write(init("sess-2222"));
      await tick();
      assert.deepEqual(r.successors[0].carry, { kind: "none", pins: 1 });
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("3.1 an interrupted note turn ends the clear", async () => {
  const r = await rig();
  r.b.command({ cmd: "clear", carry: { kind: "note", notePrompt: "n", notePath: "/nowhere/n.md" } });
  r.b.command({ cmd: "interrupt" });
  r.kids[0].stdout.write(result);
  await tick(40);
  assert.equal(r.spawns.length, 1);
  assert.equal(bridgeLines(r.out, "clear-failed").length, 1);
});

// ---------- 3.1: compact ----------

test("3.1 compact: the provider's /compact as a command, never a user message in the timeline; refused mid-turn", async () => {
  const r = await rig();
  r.b.command({ cmd: "compact" });
  assert.deepEqual(r.kids[0].written[0], { type: "user", message: { role: "user", content: "/compact" } });
  assert.equal(r.out.filter((o) => "event" in o && o.event.t === "message").length, 0);
  assert.equal(r.b.isRunning, true);
  r.b.command({ cmd: "compact" });
  assert.equal(r.kids[0].written.length, 1);
  assert.deepEqual(bridgeLines(r.out, "compact-refused"), [{ bridge: "compact-refused", reason: "turn" }]);
  r.kids[0].stdout.write(init("sess-1111") + result);
  await tick();
  assert.equal(sessionLines(r.out).length, 1, "a compaction keeps the id");
  assert.equal(r.b.isRunning, false);
});

test("probe 0.1 replay (Claude Code 2.1.332): an in-process /clear is a successor; /compact keeps the id and draws one notice", async () => {
  const fix = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../tests/fixtures/timeline/claude-clear-compact-2.1.332.jsonl");
  const lines = fs.readFileSync(fix, "utf8").split(/\r?\n/).filter(Boolean);
  // Five turns on the stream, each ending with its `result`: one, /clear, two, /compact, three.
  const segs: string[][] = [[]];
  for (const l of lines) {
    segs.at(-1)!.push(l);
    if (JSON.parse(l).type === "result") segs.push([]);
  }
  assert.equal(segs.filter((x) => x.length).length, 5);
  const first = "00000000-0000-4000-8000-000000000001";
  const second = "00000000-0000-4000-8000-000000000002";
  const r = await rig({ key: `claude/work/${first}`, sessionId: first }, false);
  const feed = async (i: number) => (r.kids[0].stdout.write(segs[i].join("\n") + "\n"), await tick());
  r.b.command({ cmd: "send", text: "Reply with exactly the word: one" });
  await feed(0);
  await feed(1);
  const s = sessionLines(r.out);
  assert.deepEqual(s.map((x) => [x.key, x.clearedFrom ?? null]), [[`claude/work/${first}`, null], [`claude/work/${second}`, `claude/work/${first}`]]);
  assert.equal(r.successors.length, 1);
  assert.equal(r.successors[0].started, false, "the agent moved on its own; nothing was respawned");
  assert.equal(r.kids.length, 1);
  r.b.command({ cmd: "send", text: "Reply with exactly the word: two" });
  await feed(2);
  r.b.command({ cmd: "compact" });
  assert.equal(userText(r.kids[0].written.at(-1)!), "/compact");
  await feed(3);
  assert.equal(r.b.isRunning, false);
  r.b.command({ cmd: "send", text: "Reply with exactly the word: three" });
  await feed(4);
  const events = r.out.filter((o): o is Extract<BridgeOutput, { event: unknown }> => "event" in o).map((o) => o.event);
  const userMsgs = events.filter((e) => e.t === "message" && e.role === "user").map((e) => (e as { text: string }).text);
  assert.deepEqual(userMsgs, ["Reply with exactly the word: one", "Reply with exactly the word: two", "Reply with exactly the word: three"], "the summary is not a prompt; /compact is a command");
  assert.deepEqual(events.filter((e) => e.t === "notice").map((e) => (e as { kind: string }).kind), ["compacted"]);
  assert.equal(events.some((e) => e.t === "unknown" && (e as { kind: string }).kind === "conversation_reset"), false);
  assert.equal(sessionLines(r.out).length, 2, "a compaction keeps the id");
});

// ---------- 1.6: the cleared kind ----------

test("1.6 cleared is a kind a bridge may record, with its carry mark; the env cannot claim one", () => {
  assert.deepEqual([...BRIDGE_LINEAGE_KINDS], ["cleared"]);
  assert.deepEqual(bridgeLineage("claude/work/sess-1111", "cleared", { kind: "note", pins: 2, automatic: true }), { parent: "claude/work/sess-1111", kind: "cleared", source: "bridge", carry: { kind: "note", pins: 2, automatic: true } });
  assert.deepEqual(bridgeLineage("codex/work/t-1234", "cleared", null), { parent: "codex/work/t-1234", kind: "cleared", source: "bridge" });
  assert.equal(bridgeLineage("claude/work/sess-1111", "subagent" as never, null), undefined);
  assert.equal(bridgeLineage("not a key", "cleared", null), undefined);
  assert.deepEqual(bridgeLineage("claude/work/sess-1111", "cleared", { kind: "weird" as never, pins: -1 }), { parent: "claude/work/sess-1111", kind: "cleared", source: "bridge", carry: { kind: "none" } });
  // D2: an env var never makes a clear edge.
  assert.equal(lineageFromEnv({ AGENT_SWITCH_PARENT_SESSION: "claude/work/sess-1111", AGENT_SWITCH_PARENT_KIND: "cleared" }, "sess-2222")?.kind, "other");
  const rec = clearedRecord("sess-2222", bridgeLineage("claude/work/sess-1111", "cleared", { kind: "handoff" })!, "/w", "2026-12-07T10:00:00.000Z");
  assert.deepEqual(rec, { event: "SessionStart", source: "clear", sessionId: "sess-2222", cwd: "/w", lineage: { parent: "claude/work/sess-1111", kind: "cleared", source: "bridge", carry: { kind: "handoff" } }, at: "2026-12-07T10:00:00.000Z" });
});

// ---------- 1.5 (commands/bridge): lease, queue and launch move ----------

test("1.5/D3 SessionPlace: a started successor records the edge, then lease, pending and launch move; a same id is nothing", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "nx-place-"));
  try {
    const file = path.join(root, "store.db");
    const leases = new InputLeases(root);
    const holder = { id: `bridge:${process.pid}`, pid: process.pid, kind: "app" as const };
    const launch = new LaunchWriter(file, { id: "sess-1111", provider: "claude", account: "work", sessionId: "sess-1111", origin: "as-chat", cwd: "/w", mode: "default", model: null, startedAt: new Date().toISOString() });
    launch.write({});
    leases.acquire("claude/work/sess-1111", holder);
    writePending(root, { key: "claude/work/sess-1111", pid: process.pid, items: [{ id: "x", tool: "Bash", summary: "ls", since: new Date().toISOString() }] });
    const place = new SessionPlace({ root, file, leases, holder, target: { key: "claude/work/sess-1111", provider: "claude", account: "work", sessionId: "sess-1111" }, launch });
    place.named("sess-1111");
    assert.equal(place.key, "claude/work/sess-1111", "the session's own id again: nothing");
    place.successor({ sessionId: "sess-2222", key: "claude/work/sess-2222", previousKey: "claude/work/sess-1111", carry: { kind: "handoff", pins: 1 }, started: true, cwd: "/w/tree" });
    assert.equal(place.key, "claude/work/sess-2222");
    assert.deepEqual(place.inboxKeys, ["claude/work/sess-1111", "claude/work/sess-2222"], "the old key's inbox is still read, for the successor");
    assert.equal(leases.read("claude/work/sess-1111"), null, "old lease released");
    assert.equal(leases.read("claude/work/sess-2222")?.holder.id, holder.id);
    assert.equal(readPending(root, () => true).length, 0, "the old pending file is gone");
    assert.equal(findLaunch(file, "claude", "work", "sess-2222")?.sessionId, "sess-2222", "the launch record moved");
    assert.equal(launch.base.sessionId, "sess-2222");
    const ring = readEvents(eventFile(root, "claude", "work"));
    assert.equal(ring.length, 1);
    assert.deepEqual(ring[0].lineage, { parent: "claude/work/sess-1111", kind: "cleared", source: "bridge", carry: { kind: "handoff", pins: 1 } });
    assert.equal(ring[0].sessionId, "sess-2222");
    assert.equal(ring[0].cwd, "/w/tree");
    // A successor in the same process (not started by the bridge) moves the same things, but records no edge (the hook does, D2).
    place.successor({ sessionId: "sess-3333", key: "claude/work/sess-3333", previousKey: "claude/work/sess-2222", carry: null, started: false, cwd: "/w" });
    assert.equal(readEvents(eventFile(root, "claude", "work")).length, 1);
    assert.equal(place.key, "claude/work/sess-3333");
    assert.equal(leases.read("claude/work/sess-2222"), null);
    // A repeat of the same successor is nothing.
    place.named("sess-3333");
    assert.equal(leases.read("claude/work/sess-3333")?.holder.id, holder.id);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("1.5 SessionPlace: a session named for the first time is bound once", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "nx-place-"));
  try {
    const file = path.join(root, "store.db");
    const leases = new InputLeases(root);
    const holder = { id: `bridge:${process.pid}`, pid: process.pid, kind: "app" as const };
    const launch = new LaunchWriter(file, { id: "l_x", provider: "codex", account: "work", sessionId: null, origin: "as-chat", cwd: "/w", mode: "default", model: null, startedAt: new Date().toISOString() });
    launch.write({});
    const place = new SessionPlace({ root, file, leases, holder, target: { key: "codex/work/new", provider: "codex", account: "work", sessionId: null }, launch });
    place.named("t-1");
    place.named("t-1");
    assert.equal(place.key, "codex/work/t-1");
    assert.equal(findLaunch(file, "codex", "work", "t-1")?.id, "l_x");
    assert.equal(leases.read("codex/work/t-1")?.holder.id, holder.id);
    assert.deepEqual(place.inboxKeys, ["codex/work/t-1"]);
    assert.equal(moveLaunch(file, "l_x", "nope", "t-2"), false, "a move names the session it moves from");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("3.1 clearGuard: running subagents and a lease held by someone else refuse a clear", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "nx-guard-"));
  try {
    const leases = new InputLeases(root);
    const me = { id: "bridge:1", pid: process.pid, kind: "app" as const };
    const ring = eventFile(root, "claude", "work");
    assert.equal(clearGuard({ root, leases, holder: me, key: "claude/work/sess-1111" }), null);
    fs.mkdirSync(path.dirname(ring), { recursive: true });
    fs.writeFileSync(ring, line({ event: "SubagentStart", sessionId: "sess-1111", agentId: "a1", at: new Date().toISOString() }));
    assert.equal(clearGuard({ root, leases, holder: me, key: "claude/work/sess-1111" }), "subagents");
    fs.appendFileSync(ring, line({ event: "SubagentStop", sessionId: "sess-1111", agentId: "a1", at: new Date().toISOString() }));
    assert.equal(clearGuard({ root, leases, holder: me, key: "claude/work/sess-1111" }), null);
    leases.acquire("claude/work/sess-1111", { id: "terminal:2", pid: process.pid, kind: "app" });
    assert.equal(clearGuard({ root, leases, holder: me, key: "claude/work/sess-1111" }), "lease");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
