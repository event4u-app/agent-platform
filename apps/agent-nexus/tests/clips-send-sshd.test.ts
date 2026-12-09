// `clip send` → `ssh` → a real `sshd` on loopback → `clip receive`. The sshd runs as this user,
// on a free 127.0.0.1 port, with its own host key, its own authorized_keys and a
// throw-away state root for the receiver; the sender's `ssh` is a wrapper that
// adds a config file of its own, so production code runs plain `ssh` and no
// test reads ~/.ssh. Runs where an sshd exists and the OS is not Windows; on a
// Linux or macOS CI runner a missing sshd fails instead of skipping.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";

import { setClips } from "../src/remote.js";
import { CLI, mustRun, runCli as run, SSH, SSHD, startSshd, why, type Sshd } from "./sshd-fixture.js";

test("on a Linux or macOS CI runner the sshd fixture is there", { skip: !mustRun }, () => {
  assert.ok(SSHD, "sshd is missing on a CI runner; the workflow installs openssh-server");
  assert.ok(SSH, "ssh is missing on a CI runner");
  assert.ok(fs.existsSync(CLI), "dist/index.js is missing");
});

const gate = { skip: why };
const sha = (b: Uint8Array | string) => createHash("sha256").update(b).digest("hex");

let fx: Sshd | undefined;
let base = "";
let sendEnv: NodeJS.ProcessEnv = {};
let recvEnv: NodeJS.ProcessEnv = {};
const sshdLog = () => fx?.log() ?? "";

before(async () => {
  if (why) return;
  fx = await startSshd();
  ({ base, sendEnv, recvEnv } = fx);
});

after(() => fx?.stop());

const sender = (args: string[]) => run(sendEnv, args);
const receiver = (args: string[]) => run(recvEnv, args);
// Raising clips through the CLI is refused inside an agent session (docs/contracts/remote.md); the test owns both roots.
const clipsOn = (env: NodeJS.ProcessEnv) => setClips(true, path.join(env.AGENT_SWITCH_HOME!, "remote.json"));

test("a text clip and an image file clip arrive in the receiver's Inbox with identical bytes", gate, () => {
  for (const env of [sendEnv, recvEnv]) {
    clipsOn(env);
    assert.equal(run(env, ["clip", "on"]).status, 0);
  }
  const text = "from the other machine\nsecond line ü";
  const added = spawnSync(process.execPath, [CLI, "clip", "add", "--stdin", "--json"], { encoding: "utf8", env: sendEnv, input: text });
  assert.equal(added.status, 0, added.stderr);
  const textId = JSON.parse(added.stdout).clip.id;

  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from(Array.from({ length: 70_000 }, (_, i) => (i * 31 + 7) & 0xff))]);
  const pngFile = path.join(base, "shot.png");
  fs.writeFileSync(pngFile, png);
  const img = sender(["clip", "add", "--file", pngFile, "--json"]);
  assert.equal(img.status, 0, img.stderr);
  const imgId = img.json().clip.id;

  const s1 = sender(["clip", "send", String(textId), "nexus-test", "--json"]);
  assert.equal(s1.status, 0, `${s1.stdout}\n${s1.stderr}\n${sshdLog()}`);
  assert.equal(s1.json().ok, true);
  // A picture text recognition did not check asks first (step 7.5); --yes sends it.
  const asked = sender(["clip", "send", String(imgId), "nexus-test", "--json"]);
  assert.equal(asked.status, 2, asked.stdout);
  assert.equal(asked.json().reason, "unchecked-image");
  const s2 = sender(["clip", "send", String(imgId), "nexus-test", "--yes", "--json"]);
  assert.equal(s2.status, 0, `${s2.stdout}\n${s2.stderr}`);

  const inbox = receiver(["clip", "list", "--collection", "Inbox", "--json"]).json().clips as { id: number; kind: string; text: string | null; name: string | null; sourceApp: string }[];
  assert.equal(inbox.length, 2);
  assert.ok(inbox.every((c) => c.sourceApp === "remote:ssh"));
  const gotText = inbox.find((c) => c.kind === "text")!;
  assert.equal(gotText.text, text);
  const gotImg = inbox.find((c) => c.kind === "file")!;
  assert.equal(gotImg.name, "shot.png");
  const out = path.join(base, "out.png");
  assert.equal(receiver(["clip", "get", String(gotImg.id), "--out", out, "--json"]).status, 0);
  assert.equal(sha(fs.readFileSync(out)), sha(png));
});

test("remote clips off on the receiver refuses over ssh and writes nothing there", gate, () => {
  for (const env of [sendEnv, recvEnv]) {
    clipsOn(env);
    run(env, ["clip", "on"]);
  }
  const added = spawnSync(process.execPath, [CLI, "clip", "add", "--stdin", "--json"], { encoding: "utf8", env: sendEnv, input: "refused on arrival 0815" });
  const id = JSON.parse(added.stdout).clip.id;
  assert.equal(receiver(["remote", "clips", "off"]).status, 0);
  const listBefore = receiver(["clip", "list", "--limit", "500", "--json"]).json().clips.length;
  const blobs = path.join(recvEnv.AGENT_SWITCH_HOME!, "clips", "blobs");
  const blobsBefore = fs.readdirSync(blobs).sort();
  const r = sender(["clip", "send", String(id), "nexus-test", "--json"]);
  assert.equal(r.status, 2, `${r.stdout}\n${r.stderr}`);
  assert.equal(r.json().reason, "off");
  assert.equal(receiver(["clip", "list", "--limit", "500", "--json"]).json().clips.length, listBefore);
  assert.deepEqual(fs.readdirSync(blobs).sort(), blobsBefore);
  const db = fs.readFileSync(path.join(recvEnv.AGENT_SWITCH_HOME!, "clips", "clips.db"));
  const wal = path.join(recvEnv.AGENT_SWITCH_HOME!, "clips", "clips.db-wal");
  const hay = Buffer.concat([db, fs.existsSync(wal) ? fs.readFileSync(wal) : Buffer.alloc(0)]).toString("latin1");
  assert.ok(!hay.includes("refused on arrival 0815"));
});
