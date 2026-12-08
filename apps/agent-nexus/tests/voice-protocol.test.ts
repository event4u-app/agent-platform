import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { parseVoiceEvent, encodeVoiceCommand, VOICE_STATES, VOICE_ERROR_CODES, type VoiceCommand } from "../src/protocol/voice.js";
import { OPS } from "../src/protocol/messages.js";

const find = (rel: string) => {
  let dir = path.dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 6; i++) {
    const c = path.join(dir, rel);
    if (fs.existsSync(c)) return c;
    dir = path.dirname(dir);
  }
  throw new Error(`not found: ${rel}`);
};
const FIX = find(path.join("tests", "fixtures", "voice"));
const files = (dir: string) => fs.readdirSync(dir).filter((f) => f.endsWith(".json")).sort().map((f) => ({ f, line: fs.readFileSync(path.join(dir, f), "utf8").replace(/\r?\n$/, "") }));

test("every valid fixture is one line and parses", () => {
  const valid = files(FIX);
  assert.ok(valid.length >= 7);
  for (const { f, line } of valid) {
    assert.ok(!/[\r\n]/.test(line), `${f} is one line`);
    const e = parseVoiceEvent(line);
    assert.ok(!("error" in e), `${f}: ${"error" in e ? e.error : ""}`);
  }
});

test("there is a fixture for every event kind", () => {
  const kinds = new Set(files(FIX).map((x) => (parseVoiceEvent(x.line) as { t: string }).t));
  for (const t of ["voice.state", "voice.level", "voice.partial", "voice.final", "voice.wake", "voice.said", "voice.error"]) assert.ok(kinds.has(t), t);
});

test("every invalid fixture is refused", () => {
  const bad = files(path.join(FIX, "invalid"));
  assert.ok(bad.length >= 4);
  for (const { f, line } of bad) assert.ok("error" in parseVoiceEvent(line), `${f} must be refused`);
});

test("refusals: non-JSON, wrong version, wrong types, non-finite numbers, cmd lines", () => {
  const bad = ["", "nope", "[]", "null", '{"t":"voice.state","state":"armed"}', '{"v":2,"t":"voice.state","state":"armed"}',
    '{"v":1,"t":"voice.said","id":5}', '{"v":1,"t":"voice.said","id":""}', '{"v":1,"t":"voice.level","level":"0.5"}',
    '{"v":1,"t":"voice.level","level":-0.1}', '{"v":1,"t":"voice.level","level":1e999}', '{"v":1,"t":"voice.level","level":null}',
    '{"v":1,"t":"voice.final","utt":"u","text":"x","lang":"de","engine":"f","start":1e999,"reason":"silence"}',
    '{"v":1,"t":"voice.final","utt":"u","text":"x","lang":"de","engine":"f","start":1,"reason":"timeout"}',
    '{"v":1,"t":"voice.error","code":"boom","message":"x"}', '{"v":1,"t":"voice.error","code":"io","message":"x","owner":{"pid":1}}',
    '{"v":1,"t":"voice.error","code":"owner_busy","message":"x","owner":{"pid":1,"kind":"app","since":1,"beat":2,"x":1}}',
    '{"v":1,"t":"__proto__"}', '{"v":1,"t":"voice.state","state":"armed","cmd":"arm"}'];
  for (const l of bad) assert.ok("error" in parseVoiceEvent(l), l);
  assert.ok(!("error" in parseVoiceEvent(JSON.stringify({ v: 1, t: "voice.partial", utt: "u", text: "a".repeat(4096) }))));
  assert.ok("error" in parseVoiceEvent(JSON.stringify({ v: 1, t: "voice.partial", utt: "u", text: "a".repeat(4097) })));
  assert.ok(!("error" in parseVoiceEvent('{"v":1,"t":"voice.level","level":0}')));
  assert.ok(!("error" in parseVoiceEvent('{"v":1,"t":"voice.level","level":1}')));
});

test("the ear states and error codes are the contract's", () => {
  assert.deepEqual([...VOICE_STATES], ["off", "muted", "armed", "listening", "pause", "writing", "speaking"]);
  assert.deepEqual([...VOICE_ERROR_CODES], ["owner_busy", "no_device", "no_model", "bad_command", "io"]);
});

const CMDS: VoiceCommand[] = [
  { cmd: "arm" }, { cmd: "listen", lang: "de" }, { cmd: "listen", lang: "en" }, { cmd: "stop" }, { cmd: "cancel" },
  { cmd: "mute", on: true }, { cmd: "mute", on: false }, { cmd: "say", id: "s1", text: "Zeile eins\nZeile zwei" },
  { cmd: "hush" }, { cmd: "vocab", names: ["Nexus", "Ünal"] }, { cmd: "quit" },
];

test("commands encode to one line and read back unchanged", () => {
  for (const c of CMDS) {
    const line = encodeVoiceCommand(c);
    assert.ok(!/[\r\n]/.test(line), line);
    assert.deepEqual(JSON.parse(line), c);
  }
});

test("a command that breaks the contract is not encoded", () => {
  const bad = [{ cmd: "answer" }, { cmd: "listen" }, { cmd: "listen", lang: "fr" }, { cmd: "mute", on: "yes" }, { cmd: "arm", extra: 1 },
    { cmd: "say", id: "s", text: "a".repeat(4097) }, { cmd: "say", id: "", text: "x" }, { cmd: "vocab", names: [1] },
    { cmd: "vocab", names: "x" }, { t: "voice.state" }, { cmd: "stop", v: 1 }, null, "arm"] as unknown[];
  for (const c of bad) assert.throws(() => encodeVoiceCommand(c as VoiceCommand), Error, JSON.stringify(c));
});

test("a vocab name is at most 128 characters, at most 256 names", () => {
  assert.doesNotThrow(() => encodeVoiceCommand({ cmd: "vocab", names: ["n".repeat(128)] }));
  assert.doesNotThrow(() => encodeVoiceCommand({ cmd: "vocab", names: Array(256).fill("n") }));
  assert.throws(() => encodeVoiceCommand({ cmd: "vocab", names: ["n".repeat(129)] }), Error);
  assert.throws(() => encodeVoiceCommand({ cmd: "vocab", names: Array(257).fill("n") }), Error);
});

test("voice adds no engine op (T7)", () => {
  assert.deepEqual([...OPS], ["hello", "ingest", "hook", "sessions", "children", "watch", "timeline"]);
});

test("the GUI mirror of the voice protocol is the app's, byte for byte", () => {
  const a = fs.readFileSync(find(path.join("gui", "src", "voice", "protocol.ts")), "utf8");
  const b = fs.readFileSync(find(path.join("src", "protocol", "voice.ts")), "utf8");
  assert.equal(a.replace(/\r\n/g, "\n"), b.replace(/\r\n/g, "\n"), "gui/src/voice/protocol.ts drifted from src/protocol/voice.ts");
});
