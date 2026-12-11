// `<ROOT>/voice/settings.json` (road-to-a-voice-that-stops-when-you-do OQ-V3,
// OQ-V5, OQ-V6): approvals by voice, the voice hint and the self-opening mic.
// Every setting is off until the person turns it on, and anything the file holds
// that is not exactly a known value reads as off.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawn } from "node:child_process";

import { parseVoiceArgs } from "../src/commands/voice.js";
import {
  DEFAULT_VOICE_SETTINGS,
  readVoiceSettings,
  resetVoiceSettings,
  setVoiceSetting,
  settingRefusal,
  SETTINGS_FILE,
  type VoiceSettings,
} from "../src/voice/settings.js";

const tmpRoot = () => fs.mkdtempSync(path.join(os.tmpdir(), "asw-voice-set-"));
const file = (root: string) => path.join(root, "voice", SETTINGS_FILE);
const OFF: VoiceSettings = { v: 1, approvals: "off", hint: false, selfOpen: false, sendOthers: false };

function plant(root: string, text: string): void {
  fs.mkdirSync(path.join(root, "voice"), { recursive: true });
  fs.writeFileSync(file(root), text);
}

test("defaults: every setting is off", () => {
  assert.deepEqual(DEFAULT_VOICE_SETTINGS, OFF);
});

test("defaults: a fresh install (no root, no voice folder) reads all off and writes nothing", () => {
  const root = path.join(tmpRoot(), "never-created");
  assert.deepEqual(readVoiceSettings(root), OFF);
  assert.equal(fs.existsSync(root), false, "reading creates nothing");
});

test("defaults: a missing file reads all off", () => {
  const root = tmpRoot();
  fs.mkdirSync(path.join(root, "voice"));
  assert.deepEqual(readVoiceSettings(root), OFF);
});

test("defaults: a corrupt file reads all off, per setting", () => {
  for (const text of ["{half", "", "null", "[]", '"allowed"', "\u0000\u0001", '{"v":2,"approvals":"allowed","hint":true,"selfOpen":true}']) {
    const root = tmpRoot();
    plant(root, text);
    assert.deepEqual(readVoiceSettings(root), OFF, JSON.stringify(text));
  }
});

test("defaults: an unknown value reads as off, one setting at a time", () => {
  const cases: [Record<string, unknown>, keyof VoiceSettings][] = [
    [{ approvals: "always" }, "approvals"],
    [{ approvals: "ALLOWED" }, "approvals"],
    [{ approvals: true }, "approvals"],
    [{ approvals: "key_held" }, "approvals"],
    [{ hint: "true" }, "hint"],
    [{ hint: 1 }, "hint"],
    [{ hint: "on" }, "hint"],
    [{ selfOpen: "true" }, "selfOpen"],
    [{ selfOpen: 1 }, "selfOpen"],
    [{ selfOpen: null }, "selfOpen"],
    [{ sendOthers: "true" }, "sendOthers"],
    [{ sendOthers: 1 }, "sendOthers"],
    [{ sendOthers: "on" }, "sendOthers"],
    [{ sendOthers: null }, "sendOthers"],
  ];
  for (const [o, key] of cases) {
    const root = tmpRoot();
    plant(root, JSON.stringify({ v: 1, ...o }));
    assert.equal(readVoiceSettings(root)[key], OFF[key], JSON.stringify(o));
  }
  // A valid setting beside an invalid one is kept; the invalid one is off.
  const root = tmpRoot();
  plant(root, JSON.stringify({ v: 1, approvals: "key-held", hint: "yes", selfOpen: true, extra: 1 }));
  assert.deepEqual(readVoiceSettings(root), { v: 1, approvals: "key-held", hint: false, selfOpen: true, sendOthers: false });
});

test("a file with CRLF line ends reads the same", () => {
  const root = tmpRoot();
  plant(root, '{\r\n  "v": 1,\r\n  "approvals": "allowed",\r\n  "hint": true,\r\n  "selfOpen": true\r\n}\r\n');
  assert.deepEqual(readVoiceSettings(root), { v: 1, approvals: "allowed", hint: true, selfOpen: true, sendOthers: false });
});

test("set writes one setting atomically and leaves no temp file; reset is the way out and removes the file", () => {
  const root = tmpRoot();
  assert.deepEqual(setVoiceSetting(root, "approvals", "key-held"), { ...OFF, approvals: "key-held" });
  assert.deepEqual(setVoiceSetting(root, "hint", "on"), { ...OFF, approvals: "key-held", hint: true });
  assert.deepEqual(setVoiceSetting(root, "selfOpen", "on"), { v: 1, approvals: "key-held", hint: true, selfOpen: true, sendOthers: false });
  assert.deepEqual(readVoiceSettings(root), { v: 1, approvals: "key-held", hint: true, selfOpen: true, sendOthers: false });
  assert.deepEqual(fs.readdirSync(path.join(root, "voice")), [SETTINGS_FILE]);
  assert.deepEqual(setVoiceSetting(root, "hint", "off").hint, false);
  resetVoiceSettings(root);
  assert.equal(fs.existsSync(file(root)), false);
  assert.deepEqual(readVoiceSettings(root), OFF);
  resetVoiceSettings(root); // twice is fine
});

test("set refuses an unknown key or value and changes nothing", () => {
  const root = tmpRoot();
  setVoiceSetting(root, "approvals", "allowed");
  for (const [k, v] of [["approvals", "always"], ["approvals", "on"], ["hint", "true"], ["hint", "yes"], ["selfOpen", "1"], ["mode", "plan"], ["model", "opus"], ["account", "x"]] as const) {
    assert.throws(() => setVoiceSetting(root, k, v), /approvals|hint|selfOpen|setting/, `${k}=${v}`);
  }
  assert.deepEqual(readVoiceSettings(root), { ...OFF, approvals: "allowed" });
});

test("a symlinked voice folder is refused for writes and reads as off", { skip: process.platform === "win32" ? "symlinks need privileges on Windows" : false }, () => {
  const root = tmpRoot();
  const elsewhere = tmpRoot();
  fs.writeFileSync(path.join(elsewhere, SETTINGS_FILE), JSON.stringify({ v: 1, approvals: "allowed", hint: true, selfOpen: true }));
  fs.symlinkSync(elsewhere, path.join(root, "voice"));
  assert.deepEqual(readVoiceSettings(root), OFF, "a folder that is a link is not read");
  assert.throws(() => setVoiceSetting(root, "hint", "on"), /symlink/);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(elsewhere, SETTINGS_FILE), "utf8")).hint, true, "nothing was written through the link");
});

test("a settings file that is itself a link reads as off, and a write replaces the link, never its target", { skip: process.platform === "win32" ? "symlinks need privileges on Windows" : false }, () => {
  const root = tmpRoot();
  fs.mkdirSync(path.join(root, "voice"));
  const target = path.join(tmpRoot(), "planted.json");
  fs.writeFileSync(target, JSON.stringify({ v: 1, approvals: "allowed", hint: true, selfOpen: true }));
  fs.symlinkSync(target, file(root));
  assert.deepEqual(readVoiceSettings(root), OFF);
  setVoiceSetting(root, "hint", "on");
  assert.equal(fs.lstatSync(file(root)).isSymbolicLink(), false);
  assert.equal(JSON.parse(fs.readFileSync(target, "utf8")).approvals, "allowed", "the link's target is untouched");
});

test("raising a setting refuses an agent caller; lowering one and reset are open to every caller", () => {
  const agent = [{ kind: "session" as const, key: "claude/work/s-1" }] as never;
  assert.match(settingRefusal("approvals", "allowed", agent) ?? "", /agent/);
  assert.match(settingRefusal("approvals", "key-held", agent) ?? "", /agent/);
  assert.match(settingRefusal("hint", "on", agent) ?? "", /agent/);
  assert.match(settingRefusal("selfOpen", "on", agent) ?? "", /agent/);
  assert.match(settingRefusal("sendOthers", "on", agent) ?? "", /agent/);
  assert.match(settingRefusal("sendOthers", "on", null) ?? "", /process table/);
  assert.equal(settingRefusal("sendOthers", "off", agent), null);
  assert.match(settingRefusal("approvals", "allowed", null) ?? "", /process table/, "fail-closed where the table cannot be read");
  assert.equal(settingRefusal("approvals", "off", agent), null);
  assert.equal(settingRefusal("hint", "off", null), null);
  assert.equal(settingRefusal("selfOpen", "off", agent), null);
  assert.equal(settingRefusal("approvals", "allowed", []), null);
});

test("CLI: voice settings [--json], set <key> <value> [--json] and reset [--json] parse strictly", () => {
  assert.deepEqual(parseVoiceArgs(["settings"]), { sub: "settings", action: "show", json: false });
  assert.deepEqual(parseVoiceArgs(["settings", "--json"]), { sub: "settings", action: "show", json: true });
  assert.deepEqual(parseVoiceArgs(["settings", "set", "approvals", "key-held", "--json"]), { sub: "settings", action: "set", key: "approvals", value: "key-held", json: true });
  assert.deepEqual(parseVoiceArgs(["settings", "set", "hint", "on"]), { sub: "settings", action: "set", key: "hint", value: "on", json: false });
  assert.deepEqual(parseVoiceArgs(["settings", "reset", "--json"]), { sub: "settings", action: "reset", json: true });
  for (const bad of [
    ["settings", "set"],
    ["settings", "set", "approvals"],
    ["settings", "set", "approvals", "always"],
    ["settings", "set", "hint", "true"],
    ["settings", "set", "mode", "plan"],
    ["settings", "set", "approvals", "allowed", "extra"],
    ["settings", "reset", "approvals"],
    ["settings", "show"],
    ["settings", "--force"],
    ["settings", "set", "approvals", "allowed", "--always"],
  ]) {
    assert.throws(() => parseVoiceArgs(bad), /usage|does not take|takes no more/, bad.join(" "));
  }
});

/** `set <key> <value>` in another process, as a second window or a CLI would; settles with its exit code. */
function setElsewhere(root: string, pairs: [string, string][]): { done: Promise<number | null>; running: () => boolean } {
  const mod = new URL("../src/voice/settings.js", import.meta.url).href;
  const code = `const { setVoiceSetting } = await import(${JSON.stringify(mod)}); for (const [k, v] of JSON.parse(process.argv[2])) setVoiceSetting(process.argv[1], k, v);`;
  const child = spawn(process.execPath, ["--input-type=module", "-e", code, root, JSON.stringify(pairs)], { stdio: ["ignore", "ignore", "inherit"] });
  let exited = false;
  const done = new Promise<number | null>((resolve) => child.on("exit", (c) => ((exited = true), resolve(c))));
  return { done, running: () => !exited };
}

test("set changes one key under a lock, reading the file again inside it: a concurrent off is never undone", async () => {
  const root = tmpRoot();
  setVoiceSetting(root, "approvals", "allowed");
  // Another writer holds the lock and is turning approvals off.
  const lock = `${file(root)}.lock`;
  fs.writeFileSync(lock, `${process.pid} ${Date.now()} other\n`);
  const other = setElsewhere(root, [["hint", "on"]]);
  await new Promise((r) => setTimeout(r, 400));
  assert.equal(other.running(), true, "the second writer waits for the lock");
  fs.writeFileSync(file(root), JSON.stringify({ v: 1, approvals: "off", hint: false, selfOpen: false }));
  fs.unlinkSync(lock);
  assert.equal(await other.done, 0);
  assert.deepEqual(readVoiceSettings(root), { v: 1, approvals: "off", hint: true, selfOpen: false, sendOthers: false }, "the off stands, and hint is set");
  assert.deepEqual(fs.readdirSync(path.join(root, "voice")), [SETTINGS_FILE], "no lock or temp file is left");
});

test("two processes setting different keys at once: both keys survive", async () => {
  const root = tmpRoot();
  const flips = (k: string): [string, string][] => Array.from({ length: 600 }, (_, i) => [k, i % 2 === 0 ? "off" : "on"]);
  const a = setElsewhere(root, flips("hint"));
  const b = setElsewhere(root, flips("selfOpen"));
  assert.deepEqual(await Promise.all([a.done, b.done]), [0, 0]);
  assert.deepEqual(readVoiceSettings(root), { v: 1, approvals: "off", hint: true, selfOpen: true, sendOthers: false });
});

test("sendOthers: off by default, set on and off, garbage reads off, reset removes it", () => {
  const root = tmpRoot();
  assert.equal(readVoiceSettings(root).sendOthers, false);
  assert.equal(setVoiceSetting(root, "sendOthers", "on").sendOthers, true);
  assert.equal(readVoiceSettings(root).sendOthers, true);
  assert.equal(setVoiceSetting(root, "sendOthers", "off").sendOthers, false);
  assert.throws(() => setVoiceSetting(root, "sendOthers", "yes"), /sendOthers/);
  setVoiceSetting(root, "sendOthers", "on");
  resetVoiceSettings(root);
  assert.equal(fs.existsSync(file(root)), false);
  assert.equal(readVoiceSettings(root).sendOthers, false);
});
