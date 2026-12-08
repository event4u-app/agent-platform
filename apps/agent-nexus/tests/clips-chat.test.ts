// `clip paste <ID> --into <chat>` (clips C7, step 4.1): the clip goes into the composer of the chat
// open in the window, through that chat's bridge inbox, never as a turn. The built CLI runs against
// a throw-away AGENT_SWITCH_HOME; this test plays the bridge: it holds the session's lease as
// `bridge:<own pid>` and drains the inbox with the real applier. No agent, no tmux, no real state.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

import { bridgeApplier, clipBlobPath, drainInbox, inboxDir, type BridgeSend, type DraftOut } from "../src/bridge/inbox.js";
import { InputLeases } from "../src/host/lease.js";

const CLI = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../dist/index.js");
const gate = { skip: fs.existsSync(CLI) ? false : "run `npm run build` first (dist/index.js missing)" };
const KEY = "claude/work/00000000-0000-4000-8000-0000000000c7";
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 1, 2, 3]);

function fixture() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "asw-clips-chat-"));
  const home = path.join(base, "home");
  fs.mkdirSync(home);
  // No text recognition (a CI machine has none): every picture here is "not checked" and asks for --yes.
  const env = { ...process.env, AGENT_SWITCH_HOME: home, HOME: home, USERPROFILE: home, NO_COLOR: "1", AGENT_NEXUS_OCR_HELPER: "off" };
  const run = (args: string[]) => {
    const r = spawnSync(process.execPath, [CLI, "clip", ...args], { encoding: "utf8", env });
    return { status: r.status, stdout: r.stdout, json: () => JSON.parse(r.stdout) };
  };
  /** Keep a text clip through stdin; its id. */
  const addText = (input: string): number => JSON.parse(spawnSync(process.execPath, [CLI, "clip", "add", "--stdin", "--json"], { encoding: "utf8", input, env }).stdout).clip.id;
  /** Run the CLI while a stand-in bridge (this process) drains the inbox, as `agent-nexus bridge` does every 300 ms. */
  const runWithBridge = (args: string[], bridge: { drain: boolean }) =>
    new Promise<{ status: number | null; stdout: string; drafts: DraftOut[]; sent: BridgeSend[] }>((resolve) => {
      const drafts: DraftOut[] = [];
      const sent: BridgeSend[] = [];
      const apply = bridgeApplier(() => [], (c) => sent.push(c), () => true, (d) => drafts.push(d), (sha) => clipBlobPath(home, sha));
      const timer = setInterval(() => bridge.drain && drainInbox(home, KEY, apply), 50);
      const child = spawn(process.execPath, [CLI, "clip", ...args], { env });
      let stdout = "";
      child.stdout.on("data", (b: Buffer) => (stdout += b.toString("utf8")));
      child.on("close", (status) => {
        clearInterval(timer);
        resolve({ status, stdout, drafts, sent });
      });
    });
  const holdAsBridge = (pid = process.pid) => new InputLeases(home, Date.now, (p) => p === process.pid).acquire(KEY, { id: `bridge:${pid}`, pid, kind: "app" });
  const inboxLeft = () => (fs.existsSync(inboxDir(home, KEY)) ? fs.readdirSync(inboxDir(home, KEY)) : []);
  return { base, home, run, addText, runWithBridge, holdAsBridge, inboxLeft };
}

test("a text clip goes into the chat's message box, control characters stripped, never sent; the inbox is left empty", gate, async () => {
  const f = fixture();
  f.run(["on"]);
  const clip = f.addText("one\x1b[31m red\r\ntwo\x07");
  f.holdAsBridge();
  const r = await f.runWithBridge(["paste", String(clip), "--into", KEY, "--json"], { drain: true });
  assert.equal(r.status, 0, r.stdout);
  assert.deepEqual(JSON.parse(r.stdout), { v: 1, ok: true, clip, into: KEY, via: "chat" });
  assert.deepEqual(r.drafts, [{ text: "one[31m red\ntwo", attachments: [] }]);
  assert.deepEqual(r.sent, [], "no turn was sent");
  assert.deepEqual(f.inboxLeft(), [], "request and acknowledgement are gone");
  const listed = f.run(["list", "--json"]).json().clips.find((c: { id: number }) => c.id === clip);
  assert.notEqual(listed.lastUsedAt, null, "a clip that went in is marked used");
});

test("an image clip goes in as an attachment by its blob path; a non-image file clip is refused and nothing is written", gate, async () => {
  const f = fixture();
  f.run(["on"]);
  const png = path.join(f.base, "shot.png");
  fs.writeFileSync(png, PNG);
  const img = f.run(["add", "--file", png, "--json"]).json().clip;
  f.holdAsBridge();
  // Text recognition did not check the picture: it asks first, nothing goes in (step 7.5).
  const asked = await f.runWithBridge(["paste", String(img.id), "--into", KEY, "--json"], { drain: true });
  assert.equal(asked.status, 2, asked.stdout);
  const body = JSON.parse(asked.stdout);
  assert.equal(body.reason, "unchecked-image");
  assert.match(body.message, new RegExp(`clip paste ${img.id} --into \\S+ --yes`));
  assert.deepEqual(asked.drafts, []);
  assert.deepEqual(f.inboxLeft(), []);
  const r = await f.runWithBridge(["paste", String(img.id), "--into", KEY, "--yes", "--json"], { drain: true });
  assert.equal(r.status, 0, r.stdout);
  assert.equal(r.drafts.length, 1);
  assert.equal(r.drafts[0]!.text, "");
  assert.deepEqual(r.drafts[0]!.attachments.map((a) => a.name), ["shot.png"]);
  const blob = r.drafts[0]!.attachments[0]!.path;
  assert.equal(path.dirname(blob), path.join(fs.realpathSync.native(f.home), "clips", "blobs"));
  assert.ok(fs.readFileSync(blob).equals(PNG), "the path is the clip's own blob; no copy was made");

  const txt = path.join(f.base, "notes.bin");
  fs.writeFileSync(txt, "plain notes");
  const file = f.run(["add", "--file", txt, "--json"]).json().clip.id;
  const before = fs.readdirSync(f.home, { recursive: true }).length;
  const refused = await f.runWithBridge(["paste", String(file), "--into", KEY, "--json"], { drain: true });
  assert.equal(refused.status, 2);
  assert.equal(JSON.parse(refused.stdout).reason, "not-image");
  assert.deepEqual(refused.drafts, []);
  assert.deepEqual(f.inboxLeft(), []);
  assert.equal(fs.readdirSync(f.home, { recursive: true }).length, before, "nothing new on disk");
});

test("no running bridge: refused no-bridge, nothing written; text over the inbox cap: too-large", gate, async () => {
  const f = fixture();
  f.run(["on"]);
  const clip = f.addText("hello");
  // A bridge that is gone left its lease: a dead pid.
  const dead = spawnSync(process.execPath, ["-e", "0"]).pid!;
  f.holdAsBridge(dead);
  const r = f.run(["paste", String(clip), "--into", KEY, "--json"]);
  assert.equal(r.status, 2);
  const j = r.json();
  assert.equal(j.reason, "no-bridge");
  assert.match(j.message, /open the chat in the window first/);
  assert.deepEqual(f.inboxLeft(), [], "nothing written");

  const bigId = f.addText("x".repeat(64 * 1024 + 1));
  f.holdAsBridge();
  const tooLarge = await f.runWithBridge(["paste", String(bigId), "--into", KEY, "--json"], { drain: true });
  assert.equal(tooLarge.status, 2);
  assert.equal(JSON.parse(tooLarge.stdout).reason, "too-large");
  assert.deepEqual(tooLarge.drafts, []);
  assert.deepEqual(f.inboxLeft(), []);
});

test("the text output says the clip was handed to the chat, not that it is in the message box", gate, async () => {
  const f = fixture();
  f.run(["on"]);
  const clip = f.addText("words");
  f.holdAsBridge();
  const r = await f.runWithBridge(["paste", String(clip), "--into", KEY], { drain: true });
  assert.equal(r.status, 0, r.stdout);
  assert.match(r.stdout, /^Handed clip \d+ to the chat of /);
  assert.doesNotMatch(r.stdout, /into the message box/);
});

test("an image clip into a chat the window does not have open: no-bridge, the route decided before the clip's kind", gate, () => {
  const f = fixture();
  f.run(["on"]);
  const png = path.join(f.base, "shot.png");
  fs.writeFileSync(png, PNG);
  const img = f.run(["add", "--file", png, "--json"]).json().clip.id;
  const dead = spawnSync(process.execPath, ["-e", "0"]).pid!;
  f.holdAsBridge(dead);
  const r = f.run(["paste", String(img), "--into", KEY, "--json"]);
  assert.equal(r.status, 2);
  assert.equal(r.json().reason, "no-bridge");
  assert.deepEqual(f.inboxLeft(), [], "nothing written");
});

test("a bridge that never takes the clip: the request is taken back, nothing goes in, the clip is not marked used", gate, async () => {
  const f = fixture();
  f.run(["on"]);
  const clip = f.addText("later");
  f.holdAsBridge();
  const r = await f.runWithBridge(["paste", String(clip), "--into", KEY, "--json"], { drain: false });
  assert.equal(r.status, 2);
  assert.equal(JSON.parse(r.stdout).reason, "not-applied");
  assert.deepEqual(f.inboxLeft(), [], "withdrawn: a bridge that wakes later finds nothing");
  assert.equal(f.run(["list", "--json"]).json().clips.find((c: { id: number }) => c.id === clip).lastUsedAt, null);
});
