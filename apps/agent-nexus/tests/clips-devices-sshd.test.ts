// `clip devices show|sync` → `ssh` → a real `sshd` on loopback → `clip remote-list|sync` on the far side
// (clips contract § "Devices and collection merge (C9)", roadmap step 4.5). Two temp stores, collections
// changed on both sides, one sync, both converge; a credential-shaped member never reaches the near disk.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

import { openClipStore } from "../src/clips/store.js";
import { openDriverSync } from "../src/store/driver.js";
import { setClips } from "../src/remote.js";
import { mustRun, runCli as run, SSH, SSHD, startSshd, why, type Sshd } from "./sshd-fixture.js";

const CORPUS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../../tests/fixtures/secrets");
const SECRET = fs.readFileSync(path.join(CORPUS, "found", "github-pat.txt"), "utf8").replace(/\r\n/g, "\n").split("{{cut}}").join("").trim();

test("on a Linux or macOS CI runner the sshd fixture is there", { skip: !mustRun }, () => {
  assert.ok(SSHD && SSH, "sshd or ssh is missing on a CI runner; the workflow installs openssh-server");
});

const gate = { skip: why };
let fx: Sshd | undefined;
let near: NodeJS.ProcessEnv = {};
let far: NodeJS.ProcessEnv = {};
const HOST = "nexus-devices";
const clipsOn = (env: NodeJS.ProcessEnv) => setClips(true, path.join(env.AGENT_SWITCH_HOME!, "remote.json"));

before(async () => {
  if (why) return;
  // A space and an apostrophe in every fixture path: the launcher, the ssh wrapper and both configs quote them.
  fx = await startSshd("nx dev'sshd-");
  near = fx.sendEnv;
  far = fx.recvEnv;
  for (const env of [near, far]) {
    // Turning clips on through the CLI is refused inside an agent session (raising, docs/contracts/remote.md); this
    // test owns the state root, so it writes the switch itself and keeps the CLI for what it tests.
    clipsOn(env);
    assert.equal(run(env, ["clip", "on"]).status, 0);
  }
});

after(() => fx?.stop());

const ok = (r: ReturnType<typeof run>) => {
  assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}\n${fx?.log() ?? ""}`);
  return r.json();
};
const add = (env: NodeJS.ProcessEnv, text: string): number => ok(run(env, ["clip", "add", "--stdin", "--json"], text)).clip.id;
const collections = (env: NodeJS.ProcessEnv) => {
  const cols = ok(run(env, ["clip", "collection", "list", "--json"])).collections as { name: string }[];
  return cols
    .map((c) => ({ name: c.name, texts: (ok(run(env, ["clip", "list", "--collection", c.name, "--json"])).clips as { text: string | null; name: string | null }[]).map((x) => x.text ?? x.name).sort() }))
    .sort((a, b) => a.name.localeCompare(b.name));
};

test("an unpaired host is refused before ssh; pairing is a local list with a way out", gate, () => {
  const r = run(near, ["clip", "devices", "show", HOST, "--json"]);
  assert.equal(r.status, 2);
  assert.equal(r.json().reason, "not-paired");
  assert.deepEqual(ok(run(near, ["clip", "devices", "add", HOST, "--json"])).devices, [HOST]);
  assert.deepEqual(ok(run(near, ["clip", "devices", "list", "--json"])).devices, [HOST]);
  assert.equal(run(near, ["clip", "devices", "add", "-oProxyCommand=x", "--json"]).json().reason, "bad-host");
});

test("show asks the paired host live and writes nothing here", gate, () => {
  add(far, "a clip only the far machine has");
  const before = fs.readdirSync(path.join(near.AGENT_SWITCH_HOME!, "clips", "blobs")).length;
  const listBefore = ok(run(near, ["clip", "list", "--limit", "500", "--json"])).clips.length;
  const shown = ok(run(near, ["clip", "devices", "show", HOST, "--limit", "5", "--json"]));
  assert.equal(shown.host, HOST);
  assert.ok((shown.clips as { preview?: string }[]).some((c) => c.preview === "a clip only the far machine has"));
  assert.equal(ok(run(near, ["clip", "list", "--limit", "500", "--json"])).clips.length, listBefore);
  assert.equal(fs.readdirSync(path.join(near.AGENT_SWITCH_HOME!, "clips", "blobs")).length, before);
  const db = fs.readFileSync(path.join(near.AGENT_SWITCH_HOME!, "clips", "clips.db")).toString("latin1");
  assert.ok(!db.includes("a clip only the far machine has"));
});

test("collections changed on both machines converge after one sync; a credential-shaped member stays on its side", gate, () => {
  const shared = "shared on both machines";
  const nearOnly = "added on the near machine";
  const farOnly = "added on the far machine";
  const n1 = add(near, shared);
  const n2 = add(near, nearOnly);
  ok(run(near, ["clip", "collection", "create", "Work", "--json"]));
  ok(run(near, ["clip", "collection", "add", "Work", String(n1), "--json"]));
  ok(run(near, ["clip", "collection", "add", "Work", String(n2), "--json"]));
  ok(run(near, ["clip", "collection", "create", "Scratch", "--json"]));
  ok(run(near, ["clip", "collection", "delete", "Scratch", "--json"]));

  const f1 = add(far, shared);
  const f2 = add(far, farOnly);
  ok(run(far, ["clip", "collection", "create", "Work", "--json"]));
  ok(run(far, ["clip", "collection", "add", "Work", String(f1), "--json"]));
  ok(run(far, ["clip", "collection", "create", "Home", "--json"]));
  ok(run(far, ["clip", "collection", "add", "Home", String(f2), "--json"]));
  // A clip the guard would refuse, put into a far collection behind the guard's back (a store from before a rule).
  const s = openClipStore({ dir: path.join(far.AGENT_SWITCH_HOME!, "clips"), open: openDriverSync, guard: ((store: string) => ({ ok: true, store })) as never });
  const leaked = s.add({ kind: "text", text: SECRET });
  assert.ok(leaked.ok);
  s.addToCollection(s.listCollections().find((c) => c.name === "Home")!.id, leaked.clip.id);
  s.close();

  const synced = ok(run(near, ["clip", "devices", "sync", HOST, "--json"]));
  assert.equal(synced.ok, true);
  assert.deepEqual(
    (synced.refused.there as { reason: string }[]).map((r) => r.reason),
    ["secret"],
  );
  assert.ok(!JSON.stringify(synced).includes(SECRET.slice(4, 24)));

  const want = [
    { name: "Home", texts: [farOnly] },
    { name: "Work", texts: [nearOnly, shared].sort() },
  ];
  assert.deepEqual(collections(near), want);
  const farView = collections(far).map((c) => (c.name === "Home" ? { ...c, texts: c.texts.filter((t) => t !== SECRET) } : c));
  assert.deepEqual(farView, want);

  const files = (env: NodeJS.ProcessEnv) => {
    const dir = path.join(env.AGENT_SWITCH_HOME!, "clips");
    return ["clips.db", "clips.db-wal", "clips.db-shm"].map((f) => path.join(dir, f)).filter((f) => fs.existsSync(f)).concat(fs.readdirSync(path.join(dir, "blobs")).map((b) => path.join(dir, "blobs", b)));
  };
  for (const f of files(near)) assert.ok(!fs.readFileSync(f).toString("latin1").includes(SECRET.slice(4, 24)), `${f} holds the credential`);

  // Removing a clip on one side removes it from the collection on the other after the next sync.
  const nearWork = ok(run(near, ["clip", "list", "--collection", "Work", "--json"])).clips as { id: number; text: string }[];
  ok(run(near, ["clip", "rm", String(nearWork.find((c) => c.text === shared)!.id), "--json"]));
  ok(run(near, ["clip", "devices", "sync", HOST, "--json"]));
  assert.deepEqual(collections(far).find((c) => c.name === "Work")!.texts, [nearOnly]);
});

test("remote clips off on the far side refuses sync and show over ssh; rm unpairs", gate, () => {
  assert.equal(run(far, ["remote", "clips", "off"]).status, 0);
  const r = run(near, ["clip", "devices", "sync", HOST, "--json"]);
  assert.equal(r.status, 2, r.stdout + r.stderr);
  assert.equal(r.json().reason, "off");
  assert.equal(run(near, ["clip", "devices", "show", HOST, "--json"]).json().reason, "off");
  clipsOn(far);
  assert.deepEqual(ok(run(near, ["clip", "devices", "rm", HOST, "--json"])).devices, []);
  assert.equal(run(near, ["clip", "devices", "sync", HOST, "--json"]).json().reason, "not-paired");
});
