// `agent-nexus voice status|doctor|mute|models`: what the ear's lease says, the
// CLI's mute flag the ear reads, an honest doctor (device and permission are the
// app's to know), and the models' way out.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

import { parseVoiceArgs } from "../src/commands/voice.js";
import { isMuted, MUTE_FILE, readOwner, setMute, voiceDoctor, voiceStatus } from "../src/voice/control.js";

const CLI = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../dist/index.js");
const gate = { skip: fs.existsSync(CLI) ? false : "run `npm run build` first (dist/index.js missing)" };

const tmpRoot = () => fs.mkdtempSync(path.join(os.tmpdir(), "asw-voice-ctl-"));
const voiceDir = (root: string) => path.join(root, "voice");

function writeOwner(root: string, o: unknown): void {
  fs.mkdirSync(voiceDir(root), { recursive: true });
  fs.writeFileSync(path.join(voiceDir(root), "owner.json"), typeof o === "string" ? o : JSON.stringify(o));
}

test("readOwner: absent is null; a lease is fresh until its beat is older than 5 s; garbage is null", () => {
  const root = tmpRoot();
  assert.equal(readOwner(root), null);
  writeOwner(root, { pid: 42, kind: "app", since: 1_000, beat: 10_000 });
  assert.deepEqual(readOwner(root, 15_000), { pid: 42, kind: "app", since: 1_000, beat: 10_000, fresh: true });
  assert.equal(readOwner(root, 15_001)?.fresh, false);
  writeOwner(root, "{half");
  assert.equal(readOwner(root, 15_000), null);
  writeOwner(root, { pid: "42", kind: "app", since: 1, beat: 1 });
  assert.equal(readOwner(root, 2), null, "the contract's fields are numbers");
});

test("setMute on writes the flag file with 'on'; off removes it; nothing else lands in voice/", () => {
  const root = tmpRoot();
  assert.equal(isMuted(root), false);
  setMute(root, true);
  assert.equal(fs.readFileSync(path.join(voiceDir(root), MUTE_FILE), "utf8"), "on");
  assert.equal(isMuted(root), true);
  assert.deepEqual(fs.readdirSync(voiceDir(root)), [MUTE_FILE]);
  setMute(root, true);
  assert.deepEqual(fs.readdirSync(voiceDir(root)), [MUTE_FILE], "muting twice leaves one file");
  setMute(root, false);
  assert.equal(isMuted(root), false);
  assert.deepEqual(fs.readdirSync(voiceDir(root)), []);
  setMute(root, false);
});

test("mute off only removes the flag and asks no caller: it unmutes nothing by itself, the app's main window does", () => {
  const root = tmpRoot();
  // Marks this process as running inside an agent session, the caller the old check refused.
  const before = process.env.CLAUDECODE;
  process.env.CLAUDECODE = "1";
  try {
    setMute(root, true);
    assert.equal(isMuted(root), true);
    setMute(root, false);
    assert.equal(isMuted(root), false, "the flag is gone, whoever asked");
  } finally {
    if (before === undefined) delete process.env.CLAUDECODE;
    else process.env.CLAUDECODE = before;
  }
});

test("anything at voice/mute means muted, read by lstat only: a folder, a dangling link and a FIFO; voice status never opens it", { skip: process.platform === "win32" ? "no FIFOs or unprivileged symlinks on Windows" : false }, async () => {
  const dir = (root: string) => (fs.mkdirSync(voiceDir(root), { recursive: true }), path.join(voiceDir(root), MUTE_FILE));
  const a = tmpRoot();
  fs.mkdirSync(dir(a));
  assert.equal(isMuted(a), true, "a folder");
  const b = tmpRoot();
  fs.symlinkSync(path.join(b, "nowhere"), dir(b));
  assert.equal(isMuted(b), true, "a dangling link");
  const c = tmpRoot();
  const fifo = spawnSync("mkfifo", [dir(c)]);
  assert.equal(fifo.status, 0, "mkfifo");
  const t0 = Date.now();
  assert.equal(isMuted(c), true, "a FIFO");
  assert.equal((await voiceStatus(c)).muted, true);
  assert.ok(Date.now() - t0 < 2_000, "a FIFO nobody writes never stalls status");
  const e = tmpRoot();
  fs.mkdirSync(voiceDir(e));
  fs.writeFileSync(dir(e), "");
  assert.equal(isMuted(e), true, "an empty file");
});

test("setMute refuses a symlinked voice/ folder or mute file instead of writing through it", { skip: process.platform === "win32" ? "symlinks need privileges on Windows" : false }, () => {
  const root = tmpRoot();
  const elsewhere = tmpRoot();
  fs.symlinkSync(elsewhere, voiceDir(root));
  assert.throws(() => setMute(root, true), /symlink/);
  assert.deepEqual(fs.readdirSync(elsewhere), []);

  const root2 = tmpRoot();
  fs.mkdirSync(voiceDir(root2));
  const target = path.join(elsewhere, "target");
  fs.writeFileSync(target, "keep");
  fs.symlinkSync(target, path.join(voiceDir(root2), MUTE_FILE));
  setMute(root2, true);
  assert.equal(fs.readFileSync(target, "utf8"), "keep", "the link is replaced, its target untouched");
  assert.equal(fs.lstatSync(path.join(voiceDir(root2), MUTE_FILE)).isFile(), true);
});

test("voiceStatus names the owner, the mute and the models", async () => {
  const root = tmpRoot();
  assert.deepEqual(await voiceStatus(root, 5_000), { v: 1, owner: null, muted: false, models: [] });
  writeOwner(root, { pid: 7, kind: "cli", since: 1_000, beat: 4_000 });
  setMute(root, true);
  fs.mkdirSync(path.join(voiceDir(root), "models"));
  fs.writeFileSync(path.join(voiceDir(root), "models", "tiny-en"), "abc");
  assert.deepEqual(await voiceStatus(root, 5_000), {
    v: 1,
    owner: { pid: 7, kind: "cli", since: 1_000, beat: 4_000, fresh: true },
    muted: true,
    models: [{ id: "tiny-en", bytes: 3, verified: false }],
  });
});

test("voiceDoctor names device, permission, model and owner; device and permission are the app's to check", async () => {
  const root = tmpRoot();
  const d = await voiceDoctor(root, 5_000);
  assert.deepEqual(d.checks.map((c) => c.name), ["device", "permission", "model", "owner", "mute"]);
  const by = Object.fromEntries(d.checks.map((c) => [c.name, c]));
  assert.equal(by.device!.status, "app");
  assert.equal(by.permission!.status, "app");
  assert.match(by.device!.detail, /checked by the app/);
  assert.match(by.permission!.detail, /checked by the app/);
  assert.equal(by.model!.status, "blocks", "no model stored");
  assert.equal(by.owner!.status, "ok");
  assert.match(by.owner!.detail, /no ear/);
  assert.equal(by.mute!.status, "ok");
  assert.equal(d.ok, false);

  writeOwner(root, { pid: 9, kind: "app", since: 1, beat: 1 });
  setMute(root, true);
  const d2 = await voiceDoctor(root, 10_000);
  const by2 = Object.fromEntries(d2.checks.map((c) => [c.name, c]));
  assert.match(by2.owner!.detail, /pid 9/);
  assert.match(by2.owner!.detail, /stale/);
  assert.equal(by2.mute!.status, "blocks");
});

test("voice arguments: status, doctor, mute and models take only what they name", () => {
  assert.deepEqual(parseVoiceArgs(["status"]), { sub: "status", json: false });
  assert.deepEqual(parseVoiceArgs(["status", "--json"]), { sub: "status", json: true });
  assert.deepEqual(parseVoiceArgs(["doctor", "--json"]), { sub: "doctor", json: true });
  assert.deepEqual(parseVoiceArgs(["mute"]), { sub: "mute", on: true, json: false });
  assert.deepEqual(parseVoiceArgs(["mute", "on", "--json"]), { sub: "mute", on: true, json: true });
  assert.deepEqual(parseVoiceArgs(["mute", "off"]), { sub: "mute", on: false, json: false });
  assert.deepEqual(parseVoiceArgs(["models"]), { sub: "models", action: "list", json: false });
  assert.deepEqual(parseVoiceArgs(["models", "list", "--json"]), { sub: "models", action: "list", json: true });
  assert.deepEqual(parseVoiceArgs(["models", "rm", "tiny-en"]), { sub: "models", action: "rm", id: "tiny-en", json: false });
  assert.deepEqual(parseVoiceArgs(["models", "rm", "--all", "--json"]), { sub: "models", action: "rm-all", json: true });
  for (const bad of [
    ["status", "x"],
    ["status", "--seen"],
    ["doctor", "--fix"],
    ["mute", "maybe"],
    ["mute", "on", "off"],
    ["models", "download", "tiny-en"],
    ["models", "rm"],
    ["models", "rm", "tiny-en", "--all"],
    ["models", "list", "tiny-en"],
    ["models", "list", "--all"],
  ]) {
    assert.throws(() => parseVoiceArgs(bad), Error, bad.join(" "));
  }
});

test("voice status, mute and models through the CLI, in a fresh home", gate, () => {
  const h = fs.mkdtempSync(path.join(os.tmpdir(), "asw-voice-cli-"));
  const env = { ...process.env, AGENT_SWITCH_HOME: h, HOME: h, USERPROFILE: h, NO_COLOR: "1" };
  const run = (...args: string[]) => spawnSync(process.execPath, [CLI, "voice", ...args], { env, encoding: "utf8" });

  const s = run("status", "--json");
  assert.equal(s.status, 0, s.stderr);
  assert.deepEqual(JSON.parse(s.stdout), { v: 1, owner: null, muted: false, models: [] });

  const m = run("mute", "on", "--json");
  assert.equal(m.status, 0, m.stderr);
  assert.deepEqual(JSON.parse(m.stdout), { v: 1, muted: true });
  assert.equal(fs.readFileSync(path.join(h, "voice", MUTE_FILE), "utf8"), "on");

  const d = run("doctor", "--json");
  assert.equal(d.status, 1, "no model and muted: voice is blocked");
  assert.equal(JSON.parse(d.stdout).ok, false);
  const dt = run("doctor");
  assert.match(dt.stdout, /device/);
  assert.match(dt.stdout, /checked by the app/);

  fs.mkdirSync(path.join(h, "voice", "models"));
  fs.writeFileSync(path.join(h, "voice", "models", "tiny-en"), "abc");
  assert.deepEqual(JSON.parse(run("models", "--json").stdout), { v: 1, models: [{ id: "tiny-en", bytes: 3, verified: false }] });
  const rm = run("models", "rm", "tiny-en", "--json");
  assert.equal(rm.status, 0, rm.stderr);
  assert.deepEqual(JSON.parse(rm.stdout), { v: 1, removed: ["tiny-en"] });
  assert.equal(run("models", "rm", "tiny-en").status, 1, "nothing to remove");
  fs.writeFileSync(path.join(h, "voice", "models", "other"), "x");
  assert.equal(run("models", "rm", "--all").status, 0);
  assert.equal(fs.existsSync(path.join(h, "voice", "models")), false);
  assert.equal(fs.existsSync(path.join(h, "voice", MUTE_FILE)), true, "rm --all leaves the rest of voice/");
});

test("voice/ made by several processes at the same moment: none of them fails on the folder the others made", async () => {
  const { spawn } = await import("node:child_process");
  const mod = new URL("../src/voice/control.js", import.meta.url).href;
  const code = `const { voiceDir } = await import(${JSON.stringify(mod)}); voiceDir(process.argv[1]);`;
  const failed: string[] = [];
  for (let round = 0; round < 40; round++) {
    const root = tmpRoot();
    const kids = Array.from({ length: 4 }, () => new Promise<number | null>((resolve) => {
      const c = spawn(process.execPath, ["--input-type=module", "-e", code, root], { stdio: ["ignore", "ignore", "pipe"] });
      let err = "";
      c.stderr.on("data", (d) => (err += d));
      c.on("exit", (n) => (n === 0 || failed.push(err.split("\n").find((l) => l.includes("Error")) ?? `exit ${n}`), resolve(n)));
    }));
    await Promise.all(kids);
    assert.equal(fs.lstatSync(voiceDir(root)).isDirectory(), true);
  }
  assert.deepEqual(failed, []);
});
