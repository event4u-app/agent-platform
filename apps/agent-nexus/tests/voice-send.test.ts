// `agent-nexus voice send` (road-to-a-voice-that-stops-when-you-do 2.6): text the
// owner spoke reaches a running session through the session core's send path,
// labelled as spoken; a hosted session with a draft or a menu refuses with the
// sentence `continue` gives; nothing here answers an approval.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

import { bridgeApplier, drainInbox, inboxDir, type BridgeSend } from "../src/bridge/inbox.js";
import { InputLeases } from "../src/host/lease.js";
import type { TmuxHost } from "../src/host/tmux-host.js";
import { ROOT } from "../src/profiles.js";
import { typeIntoHosted } from "../src/commands/continue.js";
import { deliver } from "../src/commands/send.js";
import { parseVoiceArgs } from "../src/commands/voice.js";
import { callerRefusal, startersHere, voiceSend } from "../src/voice/deliver.js";
import { NO_FACTS } from "../src/start-mode.js";

const CLI = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../dist/index.js");
const gate = { skip: fs.existsSync(CLI) ? false : "run `npm run build` first (dist/index.js missing)" };
let n = 0;
const nextKey = () => `claude/work/0b6f1c2e-1111-4222-8333-9444555566${String(++n).padStart(2, "0")}`;
const person = () => [];
const CHAT = { chat: true, hosted: false };
const HOSTED = { chat: false, hosted: true };

/** Plays the chat's bridge on ROOT's inbox while `run` waits for its acknowledgement. */
async function asBridge<T>(key: string, open: string[], run: () => Promise<T>): Promise<{ result: T; sent: BridgeSend[] }> {
  const sent: BridgeSend[] = [];
  const apply = bridgeApplier(() => open, (c) => sent.push(c), () => false);
  const tick = setInterval(() => drainInbox(ROOT, key, apply), 20);
  try {
    return { result: await run(), sent };
  } finally {
    clearInterval(tick);
  }
}

/** A hosted window stand-in: what tmux shows, and every call made to it. */
function fakeHost(screen: string) {
  const calls: string[][] = [];
  const host = {
    windowOf: () => "@1",
    run: (args: string[]) => {
      calls.push(args);
      return args[0] === "capture-pane" ? { ok: true, out: screen, err: "" } : { ok: true, out: "", err: "" };
    },
  } as unknown as TmuxHost;
  return { host, calls };
}

/** What `continue` answers for the same window, the sentence the voice path must repeat. */
function continueSentence(key: string, screen: string): string {
  try {
    typeIntoHosted(fakeHost(screen).host, new InputLeases(fs.mkdtempSync(path.join(os.tmpdir(), "asw-voice-"))), key, { id: "cli-1", pid: process.pid, kind: "cli" }, "go on");
  } catch (err) {
    return (err as Error).message;
  }
  throw new Error("continue did not refuse");
}

test("voice send to a chat: the text arrives as its next turn labelled voice and never as seen", async () => {
  const key = nextKey();
  const { result, sent } = await asBridge(key, [], () => voiceSend(key, "Erst die Tests, dann der Build", { facts: CHAT, startedBy: person, waitMs: 5_000 }));
  assert.deepEqual({ via: result.via, status: result.status, input: result.input }, { via: "chat", status: "delivered", input: { mode: "voice", seen: false } });
  assert.deepEqual(sent, [{ cmd: "send", text: "Erst die Tests, dann der Build", input: { mode: "voice", seen: false } }]);
  const file = fs.readdirSync(inboxDir(ROOT, key)).find((f) => f.endsWith(".ack"))!;
  assert.ok(file, "the bridge acknowledged the request");
});

test("deliver cannot be asked for a seen voice turn: the inbox request carries no seen field", async () => {
  const key = nextKey();
  const r = await deliver(key, "spoken", { source: "voice", mode: "voice", seen: true, wait: false, facts: CHAT } as Parameters<typeof deliver>[2]);
  assert.deepEqual(r.input, { mode: "voice", seen: false });
  const file = fs.readdirSync(inboxDir(ROOT, key)).find((f) => f.endsWith(".json"))!;
  const written = JSON.parse(fs.readFileSync(path.join(inboxDir(ROOT, key), file), "utf8"));
  assert.equal(written.mode, "voice");
  assert.equal("seen" in written, false, "seen:true never reaches the inbox");
});

test("voice send never answers an approval: 'erlauben' and 'allow' reach the turn as plain spoken text", async () => {
  for (const word of ["erlauben", "allow", "allow always", "ja"]) {
    const key = nextKey();
    const { result, sent } = await asBridge(key, ["ap-1"], () => voiceSend(key, word, { facts: CHAT, startedBy: person, waitMs: 5_000 }));
    assert.equal(result.op, "send");
    assert.equal(result.status, "delivered");
    assert.deepEqual(sent, [{ cmd: "send", text: word, input: { mode: "voice", seen: false } }], `${word}: a message, never approve/deny of ap-1`);
  }
});

test("voice send to a hosted session: typed through the input lease like continue; the keystrokes carry no label", async () => {
  const key = nextKey();
  const { host, calls } = fakeHost("> ");
  const r = await voiceSend(key, "go on with the tests", { facts: HOSTED, host, startedBy: person });
  assert.deepEqual({ via: r.via, status: r.status, input: r.input }, { via: "host", status: "delivered", input: null });
  assert.deepEqual(calls.filter((c) => c[0] === "send-keys"), [["send-keys", "-t", "@1", "-l", "go on with the tests"], ["send-keys", "-t", "@1", "Enter"]]);
});

test("voice send to a hosted session with a draft or an open menu refuses with continue's own sentence; nothing is typed", async () => {
  for (const screen of ["│ > my own half-written message │", "Do you want to proceed?\n❯ 1. Yes\n  2. No"]) {
    const key = nextKey();
    const { host, calls } = fakeHost(screen);
    const r = await voiceSend(key, "go on", { facts: HOSTED, host, startedBy: person });
    assert.equal(r.status, "refused");
    assert.equal(r.reason, continueSentence(key, screen));
    assert.deepEqual(calls.filter((c) => c[0] === "send-keys"), [], "not a key reaches the window");
  }
});

test("voice send started by an agent session is refused, and nothing reaches the inbox", async () => {
  const key = nextKey();
  const r = await voiceSend(key, "allow", { facts: CHAT, startedBy: () => [{ kind: "session", key: null }], waitMs: 200 });
  assert.equal(r.status, "refused");
  assert.equal(r.code, "not_offered");
  assert.match(r.reason, /an agent session/);
  assert.equal(fs.existsSync(inboxDir(ROOT, key)), false);
});

test("who called is read from the host's process table: a person passes, and where that table cannot be read the call is refused", () => {
  assert.deepEqual(startersHere(() => NO_FACTS, {}), [], "facts available and nothing above the process: the person");
  assert.equal(callerRefusal(startersHere(() => NO_FACTS, {})), null);
  assert.deepEqual(startersHere(() => ({ ...NO_FACTS, underAgent: true }), {}), [{ kind: "session", key: null }]);
  assert.equal(startersHere(() => null, {}), null, "no process table: unknown, never the person");
  assert.match(callerRefusal(null) ?? "", /cannot yet tell an agent from a person/);
});

test("voice send where the host cannot tell an agent from a person is refused, and nothing reaches the inbox", async () => {
  const key = nextKey();
  const r = await voiceSend(key, "go on", { facts: CHAT, startedBy: () => null, waitMs: 200 });
  assert.equal(r.status, "refused");
  assert.equal(r.code, "not_offered");
  assert.match(r.reason, /cannot yet tell an agent from a person/);
  assert.equal(fs.existsSync(inboxDir(ROOT, key)), false);
});

test("the other callers of the send path keep their labels: send stays remote, an MCP proposal stays mcp", async () => {
  const a = nextKey();
  const plain = await deliver(a, "from the cli", { source: "cli", wait: false, facts: CHAT });
  assert.deepEqual(plain.input, { mode: "remote", seen: false });
  const file = fs.readdirSync(inboxDir(ROOT, a)).find((f) => f.endsWith(".json"))!;
  const written = JSON.parse(fs.readFileSync(path.join(inboxDir(ROOT, a), file), "utf8"));
  assert.equal("mode" in written, false, "a remote message is written as before, without a mode");
  assert.equal("seen" in written, false);
  const sent: BridgeSend[] = [];
  drainInbox(ROOT, a, bridgeApplier(() => [], (c) => sent.push(c), () => false));
  assert.deepEqual(sent, [{ cmd: "send", text: "from the cli", input: { mode: "remote", seen: false } }]);

  const b = nextKey();
  const mcp = await deliver(b, "proposal", { source: "mcp", mode: "mcp", wait: false, facts: CHAT });
  assert.deepEqual(mcp.input, { mode: "mcp", seen: false });
});

test("a planted inbox file cannot make a message read as typed or as seen, whatever its seen field says", () => {
  const key = nextKey();
  const dir = inboxDir(ROOT, key);
  fs.mkdirSync(dir, { recursive: true });
  const at = new Date().toISOString();
  fs.writeFileSync(path.join(dir, `${"a".repeat(32)}.json`), JSON.stringify({ kind: "message", text: "one", source: "cli", at, mode: "typed" }));
  fs.writeFileSync(path.join(dir, `${"b".repeat(32)}.json`), JSON.stringify({ kind: "message", text: "two", source: "cli", at, mode: "voice", seen: "yes" }));
  fs.writeFileSync(path.join(dir, `${"c".repeat(32)}.json`), JSON.stringify({ kind: "message", text: "three", source: "cli", at, mode: "voice", seen: true }));
  fs.writeFileSync(path.join(dir, `${"d".repeat(32)}.json`), JSON.stringify({ kind: "message", text: "four", source: "cli", at, mode: "mcp", seen: true }));
  fs.writeFileSync(path.join(dir, `${"e".repeat(32)}.json`), JSON.stringify({ kind: "message", text: "five", source: "cli", at, seen: true }));
  const sent: BridgeSend[] = [];
  drainInbox(ROOT, key, bridgeApplier(() => [], (c) => sent.push(c), () => false));
  const byText = Object.fromEntries(sent.map((s) => (s.cmd === "send" ? [s.text, s.input] : ["", null])));
  assert.deepEqual(byText, {
    one: { mode: "remote", seen: false },
    two: { mode: "voice", seen: false },
    three: { mode: "voice", seen: false },
    four: { mode: "mcp", seen: false },
    five: { mode: "remote", seen: false },
  });
});

test("voice arguments: send takes a session, text or - and --json, and nothing else; --seen is refused", () => {
  assert.deepEqual(parseVoiceArgs(["send", "claude/w/s", "hello there", "--json"]), { sub: "send", key: "claude/w/s", text: "hello there", json: true });
  assert.deepEqual(parseVoiceArgs(["send", "claude/w/s", "-"]), { sub: "send", key: "claude/w/s", text: "-", json: false });
  assert.throws(() => parseVoiceArgs(["send", "claude/w/s", "hello there", "--seen", "--json"]), /does not take --seen/);
  for (const bad of [["send", "claude/w/s", "hi", "--seen"], ["send", "claude/w/s", "hi", "--mode", "plan"], ["send", "claude/w/s", "hi", "--always"], ["send", "claude/w/s", "hi", "--decision", "allow"], ["send", "claude/w/s"], ["send"], ["answer", "claude/w/s", "a1", "allow"], []]) {
    assert.throws(() => parseVoiceArgs(bad), Error, bad.join(" "));
  }
});

test("voice send through the CLI: an unknown flag or an answer verb is refused before anything is sent", gate, () => {
  const h = fs.mkdtempSync(path.join(os.tmpdir(), "asw-voice-cli-"));
  const env = { ...process.env, AGENT_SWITCH_HOME: h, HOME: h, USERPROFILE: h, NO_COLOR: "1" };
  for (const args of [["voice", "send", "claude/w/s", "hi", "--mode", "plan"], ["voice", "send", "claude/w/s", "hi", "--seen"], ["voice", "answer", "claude/w/s", "a1", "allow"]]) {
    const r = spawnSync(process.execPath, [CLI, ...args], { env, encoding: "utf8" });
    assert.equal(r.status, 1, args.join(" "));
    assert.match(r.stderr, /voice/);
    if (args.includes("--seen")) assert.match(r.stderr, /does not take --seen/);
    assert.equal(fs.existsSync(path.join(h, "bridge", "inbox")), false);
  }
});
