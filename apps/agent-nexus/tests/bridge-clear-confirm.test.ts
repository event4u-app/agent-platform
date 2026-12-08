// A window that keeps its conversation, fix round (road-to-a-window-that-keeps-its-conversation D3, AC4):
// a successor counts only once it is confirmed; the hand-over runs lease → launch → edge → release; a
// note is carried only when its turn succeeded and wrote it; an init is a successor once; an earlier
// inbox is read only while nobody else holds its session. Fixtures only: no test starts a real agent.
import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { PassThrough } from "node:stream";
import type { ChildProcess, SpawnOptions } from "node:child_process";

import { ClaudeBridge, type BridgeOutput, type ClaudeBridgeOptions, type Successor } from "../src/bridge/claude-bridge.js";
import { eventFile, readEvents } from "../src/hooks.js";
import { InputLeases } from "../src/host/lease.js";
import { bindSession, findLaunch, LaunchWriter, moveLaunch } from "../src/launches.js";
import { SessionPlace, unsupportedLine } from "../src/commands/bridge.js";
import { checkLine } from "../src/contract/session-line.js";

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
const failed = line({ type: "result", subtype: "error_during_execution", is_error: true, result: "refused" });
const sessionLines = (out: BridgeOutput[]) => out.filter((o) => "bridge" in o && o.bridge === "session") as Extract<BridgeOutput, { bridge: "session" }>[];
const bridgeLines = (out: BridgeOutput[], kind: string) => out.filter((o) => "bridge" in o && o.bridge === kind);
const userText = (w: Record<string, unknown> | undefined) => {
  const c = (w?.message as { content: unknown } | undefined)?.content;
  return typeof c === "string" ? c : Array.isArray(c) ? (c as { type: string; text?: string }[]).filter((b) => b.type === "text").map((b) => b.text).join("") : undefined;
};

async function rig(extra: Partial<ClaudeBridgeOptions> = {}) {
  const out: BridgeOutput[] = [];
  const kids: ReturnType<typeof fakeChild>[] = [];
  const spawns: { args: string[]; opts: SpawnOptions }[] = [];
  const successors: Successor[] = [];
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
  kids[0].stdout.write(init("sess-1111"));
  await tick();
  return { b, out, kids, spawns, successors };
}

// ---------- #2: a successor counts once it is confirmed ----------

test("#2 a successor alive past the grace without an init is not committed: the old agent stays, held input waits", async () => {
  const r = await rig();
  r.b.command({ cmd: "clear" });
  r.b.command({ cmd: "send", text: "typed meanwhile" });
  await tick(50);
  assert.equal(r.successors.length, 0, "nothing moved without the successor's init");
  assert.equal(sessionLines(r.out).length, 1, "the window is not told");
  assert.equal(r.kids[0].ended(), false, "the old agent is not retired");
  assert.equal(r.b.isClearing, true);
  assert.equal(userText(r.kids[1].written[0]), "typed meanwhile", "the first message is the successor's first turn");
  assert.equal(r.out.filter((o) => "event" in o && o.event.t === "message").length, 0, "not shown before the successor is confirmed");
});

test("#2 a successor that rejects its first turn after the grace: clear-failed, the held input goes to the old session intact", async () => {
  for (const how of ["exit", "result"] as const) {
    const r = await rig();
    r.b.command({ cmd: "clear", carry: { kind: "handoff", firstPromptPrefix: "[handoff]" } });
    r.b.command({ cmd: "send", text: "one" });
    r.b.command({ cmd: "send", text: "two" });
    await tick(50);
    if (how === "exit") r.kids[1].child.emit("exit", 1);
    else r.kids[1].stdout.write(failed);
    await tick();
    assert.equal(bridgeLines(r.out, "clear-failed").length, 1, how);
    assert.equal(r.successors.length, 0, how);
    assert.equal(sessionLines(r.out).length, 1, how);
    assert.equal(r.kids[0].ended(), false, how);
    assert.equal(userText(r.kids[0].written[0]), "one", `${how}: unprefixed, to the old session`);
    r.kids[0].stdout.write(result);
    await tick();
    assert.equal(userText(r.kids[0].written[1]), "two", how);
    assert.deepEqual(bridgeLines(r.out, "exit"), [], how);
  }
});

test("#2 the successor's init confirms it: then the hand-over, the window, the held input, and the old agent ends", async () => {
  const r = await rig();
  r.b.command({ cmd: "clear", carry: { kind: "handoff", firstPromptPrefix: "P" } });
  r.b.command({ cmd: "send", text: "one" });
  r.b.command({ cmd: "send", text: "two" });
  await tick(50);
  assert.equal(r.kids[1].written.length, 1, "only the first turn before the confirmation");
  r.kids[1].stdout.write(init("sess-2222"));
  await tick();
  assert.equal(r.successors.length, 1);
  assert.equal(sessionLines(r.out)[1].key, "claude/work/sess-2222");
  assert.ok(r.kids[0].ended(), "retired after the confirmation");
  assert.equal(userText(r.kids[1].written[0]), "P\n\none");
  assert.equal(r.kids[1].written.length, 1, "the next one waits for the running first turn");
  const msgs = r.out.filter((o) => "event" in o && o.event.t === "message");
  assert.equal(msgs.length, 1, "the first message is shown once, after the window moved");
  assert.ok(r.out.indexOf(sessionLines(r.out)[1]) < r.out.indexOf(msgs[0]));
  r.kids[1].stdout.write(result);
  await tick();
  assert.equal(userText(r.kids[1].written[1]), "two");
});

test("#2 a clear with nothing typed: the first send after the grace is the successor's first turn; its init commits", async () => {
  const r = await rig();
  r.b.command({ cmd: "clear" });
  await tick(50);
  assert.equal(r.successors.length, 0);
  r.b.command({ cmd: "send", text: "hello" });
  assert.equal(userText(r.kids[1].written[0]), "hello");
  assert.equal(r.kids[0].written.length, 0);
  r.kids[1].stdout.write(init("sess-2222"));
  await tick();
  assert.equal(r.successors.length, 1);
  assert.ok(r.kids[0].ended());
});

test("#2/#3 a hand-over that fails on commit (the caller throws): clear-failed, the old session keeps the held input", async () => {
  const r = await rig({
    onSuccessor: () => {
      throw new Error("the successor's lease is held elsewhere");
    },
  });
  r.b.command({ cmd: "clear" });
  r.b.command({ cmd: "send", text: "keep me" });
  await tick(50);
  r.kids[1].stdout.write(init("sess-2222"));
  await tick();
  const f = bridgeLines(r.out, "clear-failed") as { message: string }[];
  assert.equal(f.length, 1);
  assert.match(f[0].message, /lease is held elsewhere/);
  assert.equal(sessionLines(r.out).length, 1);
  assert.equal(r.kids[0].ended(), false);
  assert.ok(r.kids[1].ended(), "the unconfirmed successor is let go");
  assert.equal(userText(r.kids[0].written[0]), "keep me");
});

// ---------- #5: the note is carried only when its turn succeeded and wrote it ----------

test("#5 a stale note from an earlier clear is not carried: the clear does not happen, said why", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nx-note-"));
  try {
    const note = path.join(dir, "note.md");
    fs.writeFileSync(note, "old constraints\n");
    const r = await rig();
    r.b.command({ cmd: "clear", carry: { kind: "note", notePrompt: "update the note", notePath: note, maxNoteBytes: 1000, firstPromptPrefix: "read it" } });
    r.kids[0].stdout.write(result);
    await tick(50);
    assert.equal(r.spawns.length, 1, "no successor");
    const f = bridgeLines(r.out, "clear-failed") as { message: string }[];
    assert.equal(f.length, 1);
    assert.match(f[0].message, /note/);
    assert.equal(r.b.isClearing, false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("#5 a note turn that failed is not carried even when it wrote the file; none written either", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nx-note-"));
  try {
    for (const c of ["failed", "unwritten"] as const) {
      const note = path.join(dir, `n-${c}.md`);
      const r = await rig();
      r.b.command({ cmd: "clear", carry: { kind: "note", notePrompt: "n", notePath: note, maxNoteBytes: 1000 } });
      r.b.command({ cmd: "send", text: "later" });
      if (c === "failed") fs.writeFileSync(note, "half a note\n");
      r.kids[0].stdout.write(c === "failed" ? failed : result);
      await tick(50);
      assert.equal(r.spawns.length, 1, c);
      assert.equal(bridgeLines(r.out, "clear-failed").length, 1, c);
      assert.equal(userText(r.kids[0].written.at(-1)), "later", `${c}: the held text goes to the old session`);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("#5 a note the turn rewrote (it existed before) is carried", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nx-note-"));
  try {
    const note = path.join(dir, "note.md");
    fs.writeFileSync(note, "old\n");
    const r = await rig();
    r.b.command({ cmd: "clear", carry: { kind: "note", notePrompt: "n", notePath: note, maxNoteBytes: 1000 } });
    fs.writeFileSync(note, "old\nand a new constraint\n");
    r.kids[0].stdout.write(result);
    await tick(50);
    assert.equal(r.spawns.length, 2);
    r.kids[1].stdout.write(init("sess-2222"));
    await tick();
    assert.deepEqual(r.successors[0].carry, { kind: "note" });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ---------- #6: an init is a successor once ----------

test("#6 the successor names an id other than the minted one: one hand-over to that id, in the edge and the window alike", async () => {
  const r = await rig();
  r.b.command({ cmd: "clear" });
  await tick(50);
  r.b.command({ cmd: "send", text: "go" });
  r.kids[1].stdout.write(init("sess-3333"));
  await tick();
  assert.equal(r.successors.length, 1);
  assert.equal(r.successors[0].key, "claude/work/sess-3333");
  assert.equal(r.successors[0].previousKey, "claude/work/sess-1111");
  assert.equal(r.successors[0].started, true);
  const s = sessionLines(r.out);
  assert.equal(s.length, 2, "announced once");
  assert.equal(s[1].key, "claude/work/sess-3333");
  assert.equal(s[1].clearedFrom, "claude/work/sess-1111");
  r.kids[1].stdout.write(init("sess-3333") + init("sess-2222"));
  await tick();
  assert.equal(sessionLines(r.out).length, 2, "the minted id, seen as the one this bridge asked for, is nothing");
  assert.equal(r.successors.length, 1);
});

test("#6 an id seen before (a late init of an earlier part) is nothing, never a successor back", async () => {
  const r = await rig();
  r.kids[0].stdout.write(init("sess-9999"));
  await tick();
  r.kids[0].stdout.write(init("sess-1111"));
  await tick();
  assert.equal(r.successors.length, 1);
  assert.equal(sessionLines(r.out).length, 2);
  assert.equal(sessionLines(r.out)[1].key, "claude/work/sess-9999");
});

// ---------- R2: compact refusals are structured lines ----------

test("R2 a refused compact is a compact-refused line with its reason; an agent without one says unsupported", async () => {
  const r = await rig();
  r.b.command({ cmd: "send", text: "work" });
  r.b.command({ cmd: "compact" });
  assert.deepEqual(bridgeLines(r.out, "compact-refused"), [{ bridge: "compact-refused", reason: "turn" }]);
  assert.deepEqual(bridgeLines(r.out, "error"), []);
  assert.deepEqual(unsupportedLine("codex", "compact"), { bridge: "compact-refused", reason: "unsupported" });
  assert.deepEqual(unsupportedLine("acp", "clear"), { bridge: "error", message: "Clearing the context is not available for acp sessions in the chat yet" });
  assert.deepEqual(checkLine(JSON.stringify({ bridge: "compact-refused", reason: "unsupported" })), []);
  assert.deepEqual(checkLine(JSON.stringify({ bridge: "compact-refused", reason: "lease" })), []);
  assert.notDeepEqual(checkLine(JSON.stringify({ bridge: "compact-refused", reason: "busy" })), []);
  assert.notDeepEqual(checkLine(JSON.stringify({ bridge: "compact-refused" })), []);
});

// ---------- #3: lease → launch → edge → release, or nothing ----------

function placeRig(launchSession: string | null = "sess-1111") {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "nx-place-"));
  const file = path.join(root, "store.db");
  const leases = new InputLeases(root);
  const holder = { id: `bridge:${process.pid}`, pid: process.pid, kind: "app" as const };
  const launch = new LaunchWriter(file, { id: "sess-1111", provider: "claude", account: "work", sessionId: launchSession, origin: "as-chat", cwd: "/w", mode: "default", model: null, startedAt: new Date().toISOString() });
  launch.write({});
  leases.acquire("claude/work/sess-1111", holder);
  const place = new SessionPlace({ root, file, leases, holder, target: { key: "claude/work/sess-1111", provider: "claude", account: "work", sessionId: "sess-1111" }, launch });
  const succ: Successor = { sessionId: "sess-2222", key: "claude/work/sess-2222", previousKey: "claude/work/sess-1111", carry: { kind: "none" }, started: true, cwd: "/w" };
  return { root, file, leases, holder, launch, place, succ };
}

test("#3 the successor's lease is held elsewhere: the hand-over fails before anything is published; the chat stays on its session", () => {
  const p = placeRig();
  try {
    p.leases.acquire("claude/work/sess-2222", { id: "bridge:other", pid: process.pid, kind: "app" });
    assert.throws(() => p.place.successor(p.succ), /sess-2222/);
    assert.equal(readEvents(eventFile(p.root, "claude", "work")).length, 0, "no edge");
    assert.equal(p.place.key, "claude/work/sess-1111");
    assert.equal(p.leases.read("claude/work/sess-1111")?.holder.id, p.holder.id, "the old lease is kept");
    assert.equal(findLaunch(p.file, "claude", "work", "sess-1111")?.sessionId, "sess-1111", "the launch did not move");
  } finally {
    fs.rmSync(p.root, { recursive: true, force: true });
  }
});

test("#3 the launch cannot move (another bridge moved it): the successor's lease is let go, no edge, the chat stays", () => {
  const p = placeRig();
  try {
    assert.equal(moveLaunch(p.file, "sess-1111", "sess-1111", "sess-elsewhere"), true);
    assert.throws(() => p.place.successor(p.succ), /launch/);
    assert.equal(p.leases.read("claude/work/sess-2222"), null, "the successor's lease is released");
    assert.equal(readEvents(eventFile(p.root, "claude", "work")).length, 0, "no edge");
    assert.equal(p.place.key, "claude/work/sess-1111");
    assert.equal(p.leases.read("claude/work/sess-1111")?.holder.id, p.holder.id);
  } finally {
    fs.rmSync(p.root, { recursive: true, force: true });
  }
});

test("#3 the edge cannot be written: the launch moves back, the successor's lease is let go", () => {
  const p = placeRig();
  try {
    // The events folder is a file: nothing can be appended under it.
    fs.writeFileSync(path.join(p.root, "events"), "");
    assert.throws(() => p.place.successor(p.succ), /edge/);
    assert.equal(findLaunch(p.file, "claude", "work", "sess-1111")?.sessionId, "sess-1111", "moved back");
    assert.equal(p.launch.base.sessionId, "sess-1111");
    assert.equal(p.leases.read("claude/work/sess-2222"), null);
    assert.equal(p.place.key, "claude/work/sess-1111");
  } finally {
    fs.rmSync(p.root, { recursive: true, force: true });
  }
});

test("#3 a launch bound to no session yet is bound to the successor; bindSession refuses a bound one", () => {
  const p = placeRig(null);
  try {
    p.place.successor(p.succ);
    assert.equal(findLaunch(p.file, "claude", "work", "sess-2222")?.sessionId, "sess-2222");
    assert.equal(bindSession(p.file, "sess-1111", "sess-x"), false);
  } finally {
    fs.rmSync(p.root, { recursive: true, force: true });
  }
});

// ---------- #7: an earlier inbox is read only while nobody else holds its session ----------

test("#7 two bridges: after A → B the first reads A's inbox only until another bridge takes A", () => {
  const p = placeRig();
  try {
    p.place.successor(p.succ);
    assert.deepEqual(p.place.drainKeys(), ["claude/work/sess-1111", "claude/work/sess-2222"], "a sender who knew A reaches the chat now");
    // A second bridge opens A (its successor has no transcript yet, so A still resolves) and takes its lease.
    const other = { id: "bridge:second", pid: process.pid, kind: "app" as const };
    p.leases.acquire("claude/work/sess-1111", other);
    assert.deepEqual(p.place.drainKeys(), ["claude/work/sess-2222"], "A's inbox is the bridge's that holds A now");
    p.leases.release("claude/work/sess-1111", other);
    assert.deepEqual(p.place.drainKeys(), ["claude/work/sess-1111", "claude/work/sess-2222"]);
  } finally {
    fs.rmSync(p.root, { recursive: true, force: true });
  }
});

// ---------- 3.6: a clear with nothing typed after it says it waits ----------

test("3.6 a clear with nothing typed says once that it waits for the first message; a typed message or a failure ends it", async () => {
  const r = await rig();
  r.b.command({ cmd: "clear" });
  assert.deepEqual(bridgeLines(r.out, "clear-waiting"), [], "not before the successor stood up");
  await tick(50);
  const waiting = bridgeLines(r.out, "clear-waiting");
  assert.equal(waiting.length, 1);
  assert.deepEqual(checkLine(JSON.stringify(waiting[0])), []);
  r.b.command({ cmd: "send", text: "now" });
  r.kids[1].stdout.write(init("sess-2222"));
  await tick();
  assert.equal(bridgeLines(r.out, "clear-waiting").length, 1, "said once");
  assert.equal(sessionLines(r.out).length, 2, "the session line ends the wait");
});

test("3.6 a clear with a message typed meanwhile never says it waits", async () => {
  const r = await rig();
  r.b.command({ cmd: "clear" });
  r.b.command({ cmd: "send", text: "typed meanwhile" });
  await tick(50);
  assert.deepEqual(bridgeLines(r.out, "clear-waiting"), []);
});
