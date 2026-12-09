// `clip send` / `clip receive` without a real sshd: the host check, the ssh argv,
// the frame, the size caps, the refusals on both sides and the receiver's guard.
// The real-sshd run is clips-send-sshd.test.ts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { Readable } from "node:stream";
import { fileURLToPath } from "node:url";

import { decodeFrame, encodeFrame, FRAME_CAP, INBOX, receiveClip, RECEIVE_COMMAND, safeName, sendClip, sshArgs, validHost } from "../src/commands/clip-remote.js";
import { MAX_FILE_BYTES, MAX_TEXT_BYTES, openClipStore, type ClipStore } from "../src/clips/store.js";
import { openDriverSync } from "../src/store/driver.js";
import { setClips, type RemoteSettings } from "../src/remote.js";
import { startersHere } from "../src/voice/deliver.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CLI = path.resolve(HERE, "../../dist/index.js");
const built = { skip: fs.existsSync(CLI) ? false : "run `npm run build` first (dist/index.js missing)" };
const CORPUS = path.resolve(HERE, "../../../../tests/fixtures/secrets");
const SECRET = fs.readFileSync(path.join(CORPUS, "found", "anthropic-api-key.txt"), "utf8").replace(/\r\n/g, "\n").split("{{cut}}").join("").trim();

const ON: RemoteSettings = { remoteControlAccounts: [], ssh: false, clips: true };
const OFF: RemoteSettings = { remoteControlAccounts: [], ssh: false, clips: false };

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "nx-clipsend-"));
const sha = (b: Uint8Array | string) => createHash("sha256").update(b).digest("hex");

function store(guard?: (store: string) => { ok: true; store: string }): { s: ClipStore; dir: string } {
  const dir = path.join(tmp(), "clips");
  const s = openClipStore({ dir, open: openDriverSync, ...(guard ? { guard: guard as never } : {}) });
  s.settings.set({ on: true });
  return { s, dir };
}

/** A fake `ssh`: node runs it, it records argv and stdin, then answers with `reply` and `code`. */
function fakeSsh(reply: string, code = 0, delayMs = 0): { command: string; args: string[]; log: string } {
  const dir = tmp();
  const log = path.join(dir, "call.json");
  const script = path.join(dir, "ssh.mjs");
  fs.writeFileSync(
    script,
    `import * as fs from "node:fs";
const chunks = [];
for await (const c of process.stdin) chunks.push(c);
fs.writeFileSync(${JSON.stringify(log)}, JSON.stringify({ argv: process.argv.slice(2), stdin: Buffer.concat(chunks).toString("utf8") }));
await new Promise((r) => setTimeout(r, ${delayMs}));
// A pipe write is asynchronous on macOS: exit only once it is out, or a long reply is cut.
process.stdout.write(${JSON.stringify(reply)}, () => process.exit(${code}));
`,
  );
  return { command: process.execPath, args: [script], log };
}

const okReply = (body: string) => {
  const d = decodeFrame(body.replace(/\r?\n$/, ""));
  assert.ok(d.ok);
  return JSON.stringify({ v: 1, ok: true, id: 7, kind: d.kind, bytes: d.bytes.length, sha256: sha(d.bytes), collection: INBOX }) + "\n";
};

// ---- host and argv ----

test("a host is a plain name: no leading dash, no shell or URL characters", () => {
  for (const h of ["box", "me@box.local", "10.0.0.2", "build-01", "fe80::1", "a".repeat(254)]) assert.equal(validHost(h), true, h);
  for (const h of ["", "-oProxyCommand=touch /tmp/x", "-p22", "a b", "a;b", "$(id)", "`id`", "ssh://box", "box/x", "box\n", "a\\b", "'box'", "a".repeat(255), ".box", "@box"])
    assert.equal(validHost(h), false, JSON.stringify(h));
});

test("the ssh argv: BatchMode, `--` before the host, the fixed receive command, nothing else", () => {
  const argv = sshArgs("me@box");
  assert.ok(argv.includes("BatchMode=yes"));
  const dd = argv.indexOf("--");
  assert.ok(dd >= 0 && argv[dd + 1] === "me@box", "`--` comes right before the host");
  assert.deepEqual(argv.slice(dd + 2), RECEIVE_COMMAND);
  assert.deepEqual(RECEIVE_COMMAND, ["agent-nexus", "clip", "receive", "--json"]);
  assert.throws(() => sshArgs("-oProxyCommand=x"), /host/);
});

// ---- frame ----

test("a frame round-trips text and bytes, and its hash is checked", () => {
  const t = decodeFrame(encodeFrame({ kind: "text", bytes: Buffer.from("héllo\nwörld"), name: "note" }));
  assert.ok(t.ok);
  assert.equal(t.kind, "text");
  assert.equal(Buffer.from(t.bytes).toString("utf8"), "héllo\nwörld");
  assert.equal(t.name, "note");
  const bin = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, 1, 2, 255]);
  const f = decodeFrame(encodeFrame({ kind: "image", bytes: bin, name: "shot.png", mime: "image/png" }));
  assert.ok(f.ok);
  assert.deepEqual([...f.bytes], [...bin]);
  assert.equal(f.mime, "image/png");
  assert.ok(!encodeFrame({ kind: "text", bytes: Buffer.from("x") }).includes("\n"), "one line");
});

test("a bad frame is refused bad-input, never echoing what it held", () => {
  const good = JSON.parse(encodeFrame({ kind: "text", bytes: Buffer.from("payload-123") }));
  const cases: unknown[] = [
    "not json",
    { ...good, v: 2 },
    { ...good, kind: "exe" },
    { ...good, extra: 1 },
    { ...good, data: "!!!not base64" },
    { ...good, sha256: sha("other") },
    { ...good, name: 5 },
    { kind: "text", data: good.data, sha256: good.sha256 },
    { ...JSON.parse(encodeFrame({ kind: "text", bytes: new Uint8Array([0xff, 0xfe, 0x41]) })) },
  ];
  for (const c of cases) {
    const r = decodeFrame(typeof c === "string" ? c : JSON.stringify(c));
    assert.equal(r.ok, false, JSON.stringify(c).slice(0, 80));
    if (!r.ok) {
      assert.equal(r.reason, "bad-input");
      assert.ok(!r.message.includes("payload-123"));
    }
  }
});

test("a received name is reduced to a plain file name", () => {
  assert.equal(safeName("../../etc/passwd"), "passwd");
  assert.equal(safeName("C:\\Users\\x\\shot.png"), "shot.png");
  assert.equal(safeName("a\u0000b\u001b[31m.txt"), "ab[31m.txt");
  assert.equal(safeName(".."), undefined);
  assert.equal(safeName("."), undefined);
  assert.equal(safeName("dir/"), undefined);
  assert.equal(safeName(undefined), undefined);
  assert.equal(safeName("x".repeat(400))!.length, 255);
});

test("the frame cap covers a file at the cap in base64, and not much more", () => {
  assert.ok(FRAME_CAP >= Math.ceil(MAX_FILE_BYTES / 3) * 4);
  assert.ok(FRAME_CAP < Math.ceil(MAX_FILE_BYTES / 3) * 4 + 64 * 1024);
});

// ---- send ----

test("send refuses while remote clips are off, before any ssh runs", async () => {
  const { s } = store();
  const c = s.add({ kind: "text", text: "hello" });
  assert.ok(c.ok);
  const fake = fakeSsh("");
  const r = await sendClip({ store: s, clip: c.clip, host: "box", remote: OFF, ssh: fake });
  assert.equal(r.ok, false);
  if (!r.ok) assert.equal(r.reason, "off");
  assert.equal(fs.existsSync(fake.log), false, "ssh never ran");
});

test("send refuses a host that could be read as an option, before any ssh runs", async () => {
  const { s } = store();
  const c = s.add({ kind: "text", text: "hello" });
  assert.ok(c.ok);
  const fake = fakeSsh("");
  const r = await sendClip({ store: s, clip: c.clip, host: "-oProxyCommand=touch pwned", remote: ON, ssh: fake });
  assert.equal(r.ok, false);
  if (!r.ok) assert.equal(r.reason, "bad-host");
  assert.equal(fs.existsSync(fake.log), false);
});

test("send: the clip goes on stdin as one frame; argv carries none of it", async () => {
  const { s } = store();
  const text = "only-on-stdin-4711 and more";
  const c = s.add({ kind: "text", text, name: "n1" });
  assert.ok(c.ok);
  const reply = okReply(encodeFrame({ kind: "text", bytes: Buffer.from(text), name: "n1" }));
  const fake = fakeSsh(reply);
  const r = await sendClip({ store: s, clip: c.clip, host: "me@box", remote: ON, ssh: fake });
  assert.ok(r.ok, JSON.stringify(r));
  const call = JSON.parse(fs.readFileSync(fake.log, "utf8"));
  assert.deepEqual(call.argv, sshArgs("me@box"));
  assert.ok(!call.argv.join(" ").includes("4711"));
  assert.ok(call.stdin.endsWith("\n"));
  const d = decodeFrame(call.stdin.slice(0, -1));
  assert.ok(d.ok);
  assert.equal(Buffer.from(d.bytes).toString("utf8"), text);
  if (r.ok) assert.equal(r.remote.id, 7);
});

test("send: a file clip goes as its bytes", async () => {
  const { s } = store();
  const bytes = new Uint8Array(4096).map((_, i) => (i * 7) & 0xff);
  const c = s.add({ kind: "file", file: bytes, name: "data.bin" });
  assert.ok(c.ok);
  const reply = okReply(encodeFrame({ kind: "file", bytes, name: "data.bin" }));
  const fake = fakeSsh(reply);
  const r = await sendClip({ store: s, clip: c.clip, host: "box", remote: ON, ssh: fake });
  assert.ok(r.ok, JSON.stringify(r));
  const d = decodeFrame(JSON.parse(fs.readFileSync(fake.log, "utf8")).stdin.trim());
  assert.ok(d.ok);
  assert.equal(sha(d.bytes), sha(bytes));
});

test("send: a clip that would not pass the guard today never leaves the machine", async () => {
  const { s } = store((name) => ({ ok: true, store: name }));
  const c = s.add({ kind: "text", text: `token ${SECRET}` });
  assert.ok(c.ok, "planted through a store without a guard");
  const fake = fakeSsh("");
  const r = await sendClip({ store: s, clip: c.clip, host: "box", remote: ON, ssh: fake });
  assert.equal(r.ok, false);
  if (!r.ok) {
    assert.equal(r.reason, "secret");
    assert.ok(!r.message.includes(SECRET.slice(8, 30)));
  }
  assert.equal(fs.existsSync(fake.log), false);
});

test("send: ssh failing, no receiver, a garbled reply, a refusal there and a timeout each say so", async () => {
  const { s } = store();
  const c = s.add({ kind: "text", text: "hello" });
  assert.ok(c.ok);
  const run = (reply: string, code: number, delay = 0, timeoutMs?: number) => sendClip({ store: s, clip: c.clip, host: "box", remote: ON, ssh: fakeSsh(reply, code, delay), ...(timeoutMs ? { timeoutMs } : {}) });
  const why = async (p: ReturnType<typeof run>) => {
    const r = await p;
    assert.equal(r.ok, false);
    return r.ok ? "" : r.reason;
  };
  assert.equal(await why(run("", 255)), "ssh-failed");
  assert.equal(await why(run("", 127)), "no-receiver");
  assert.equal(await why(run("welcome!\nnot json\n", 0)), "bad-reply");
  assert.equal(await why(run(JSON.stringify({ v: 1, ok: false, reason: "secret", message: "a credential (github-token) was found; nothing was saved" }) + "\n", 2)), "secret");
  assert.equal(await why(run(JSON.stringify({ v: 1, ok: true, id: 1, kind: "text", bytes: 5, sha256: sha("other"), collection: INBOX }) + "\n", 0)), "bad-reply");
  assert.equal(await why(run("", 0, 3000, 300)), "timeout");
});

test("send: over the cap is refused before dialing", async () => {
  const { s } = store();
  const c = s.add({ kind: "text", text: "x" });
  assert.ok(c.ok);
  const fake = fakeSsh("");
  const r = await sendClip({ store: s, clip: { ...c.clip, text: "x".repeat(MAX_TEXT_BYTES + 1) }, host: "box", remote: ON, ssh: fake });
  assert.equal(r.ok, false);
  if (!r.ok) assert.equal(r.reason, "too-large");
  assert.equal(fs.existsSync(fake.log), false);
});

// ---- receive (in process) ----

const input = (s: string) => Readable.from([Buffer.from(s)]);

test("receive: off on this side refuses, reads nothing and writes nothing", async () => {
  const { s, dir } = store();
  const before = fs.readdirSync(path.join(dir, "blobs"));
  const src = input(encodeFrame({ kind: "text", bytes: Buffer.from("hi") }) + "\n");
  const r = await receiveClip(src, { remote: OFF, open: () => s });
  assert.equal(r.ok, false);
  if (!r.ok) assert.equal(r.reason, "off");
  assert.equal(s.list({ limit: 10 }).length, 0);
  assert.deepEqual(fs.readdirSync(path.join(dir, "blobs")), before);
  const noStore = await receiveClip(input(""), { remote: ON, open: () => null });
  assert.equal(noStore.ok, false);
  if (!noStore.ok) assert.equal(noStore.reason, "off");
});

test("receive: a clip lands in the Inbox collection from remote:ssh, under a plain name", async () => {
  const { s } = store();
  const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
  const r = await receiveClip(input(encodeFrame({ kind: "image", bytes, name: "../../x/shot.png", mime: "image/png" }) + "\n"), { remote: ON, open: () => s });
  assert.ok(r.ok, JSON.stringify(r));
  const inbox = s.listCollections().find((c) => c.name === INBOX);
  assert.ok(inbox);
  const got = s.list({ limit: 10, collection: inbox.id });
  assert.equal(got.length, 1);
  assert.equal(got[0]!.sourceApp, "remote:ssh");
  assert.equal(got[0]!.name, "shot.png");
  assert.equal(got[0]!.kind, "image");
  assert.equal(sha(s.readBlob(got[0]!.sha!)), sha(bytes));
  const t = await receiveClip(input(encodeFrame({ kind: "text", bytes: Buffer.from("two") })), { remote: ON, open: () => s });
  assert.ok(t.ok, "no trailing line break is fine");
  assert.equal(s.listCollections().filter((c) => c.name === INBOX).length, 1, "one Inbox");
});

test("receive: a credential is refused and no byte of it is in the store's files", async () => {
  const { s, dir } = store();
  const r = await receiveClip(input(encodeFrame({ kind: "text", bytes: Buffer.from(`deploy with ${SECRET}`) }) + "\n"), { remote: ON, open: () => s });
  assert.equal(r.ok, false);
  if (!r.ok) {
    assert.equal(r.reason, "secret");
    assert.ok(!JSON.stringify(r).includes(SECRET.slice(10, 30)));
  }
  const asFile = await receiveClip(input(encodeFrame({ kind: "file", bytes: Buffer.from(`k=${SECRET}\n`), name: "env.txt" }) + "\n"), { remote: ON, open: () => s });
  assert.equal(asFile.ok, false);
  s.close();
  const needle = SECRET.slice(10, 30).toLowerCase();
  const walk = (p: string): string[] => (fs.lstatSync(p).isDirectory() ? fs.readdirSync(p).flatMap((n) => walk(path.join(p, n))) : fs.readFileSync(p).toString("latin1").toLowerCase().includes(needle) ? [p] : []);
  assert.deepEqual(walk(dir), []);
});

test("receive: a frame over the cap is refused too-large without reading on", async () => {
  const { s } = store();
  let pulled = 0;
  const big = new Readable({
    read() {
      pulled += 1 << 20;
      this.push(pulled > FRAME_CAP + 8 * (1 << 20) ? null : Buffer.alloc(1 << 20, 0x41));
    },
  });
  const r = await receiveClip(big, { remote: ON, open: () => s });
  assert.equal(r.ok, false);
  if (!r.ok) assert.equal(r.reason, "too-large");
  assert.ok(pulled <= FRAME_CAP + 2 * (1 << 20), `stopped reading (${pulled})`);
  assert.equal(s.list({ limit: 10 }).length, 0);
});

test("receive: clips off in the store refuses off and writes nothing", async () => {
  const { s } = store();
  s.settings.set({ on: false });
  const r = await receiveClip(input(encodeFrame({ kind: "text", bytes: Buffer.from("hi") })), { remote: ON, open: () => s });
  assert.equal(r.ok, false);
  if (!r.ok) assert.equal(r.reason, "off");
  assert.equal(s.listCollections().length, 0, "no Inbox made");
});

// ---- through the built CLI ----

const clipsOn = (home: string) => setClips(true, path.join(home, "remote.json"));

function cli(home: string, args: string[], stdin?: string, extraEnv: Record<string, string> = {}) {
  const r = spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8", input: stdin ?? "", env: { ...process.env, AGENT_SWITCH_HOME: home, HOME: home, USERPROFILE: home, NO_COLOR: "1", ...extraEnv } });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr, json: () => JSON.parse(r.stdout.trim().split("\n").at(-1)!) };
}

test("remote clips on|off is kept, shown in remote status and is off by default", built, () => {
  const home = tmp();
  assert.equal(cli(home, ["remote", "--json"]).json().clips, false);
  // Raising is refused where the caller is an agent session or the process table cannot be read; both branches.
  const on = cli(home, ["remote", "clips", "on"]);
  const starters = startersHere();
  if (starters === null || starters.length > 0) {
    assert.equal(on.status, 1, on.stdout);
    assert.equal(cli(home, ["remote", "--json"]).json().clips, false);
    clipsOn(home);
  } else assert.equal(on.status, 0, on.stderr);
  assert.equal(cli(home, ["remote", "--json"]).json().clips, true);
  assert.match(cli(home, ["remote"]).stdout, /clip send\/receive.*on/i);
  assert.equal(cli(home, ["remote", "clips", "off"]).status, 0);
  assert.equal(cli(home, ["remote", "--json"]).json().clips, false);
  assert.equal(cli(home, ["remote", "clips", "maybe"]).status, 1);
});

test("clip receive through the CLI: off refuses with exit 2 and creates nothing", built, () => {
  const home = tmp();
  const r = cli(home, ["clip", "receive", "--json"], encodeFrame({ kind: "text", bytes: Buffer.from("hi") }) + "\n");
  assert.equal(r.status, 2);
  assert.deepEqual(Object.keys(r.json()).sort(), ["message", "ok", "reason", "v"]);
  assert.equal(r.json().reason, "off");
  assert.equal(fs.existsSync(path.join(home, "clips")), false);
});

test("clip receive through the CLI: on both settings, the clip is in the Inbox", built, () => {
  const home = tmp();
  clipsOn(home);
  cli(home, ["clip", "on"]);
  const r = cli(home, ["clip", "receive", "--json"], encodeFrame({ kind: "text", bytes: Buffer.from("over ssh") }) + "\n");
  assert.equal(r.status, 0, r.stderr);
  const j = r.json();
  assert.equal(j.ok, true);
  assert.equal(j.collection, INBOX);
  assert.equal(j.sha256, sha("over ssh"));
  const list = cli(home, ["clip", "list", "--collection", INBOX, "--json"]).json();
  assert.equal(list.clips.length, 1);
  assert.equal(list.clips[0].text, "over ssh");
});

test("clip send through the CLI: bad host and remote off are refused before ssh is looked up", built, () => {
  const home = tmp();
  cli(home, ["clip", "on"]);
  const id = cli(home, ["clip", "add", "hello", "--json"]).json().clip.id;
  const off = cli(home, ["clip", "send", String(id), "box", "--json"], undefined, { PATH: tmp() });
  assert.equal(off.status, 2);
  assert.equal(off.json().reason, "off");
  clipsOn(home);
  const bad = cli(home, ["clip", "send", String(id), "-oProxyCommand=id", "--json"], undefined, { PATH: tmp() });
  assert.equal(bad.status, 2);
  assert.equal(bad.json().reason, "bad-host");
  const missing = cli(home, ["clip", "send", "999", "box", "--json"]);
  assert.equal(missing.status, 1);
  assert.equal(missing.json().reason, "not-found");
  // Windows keeps its own `Path` key beside this one, so ssh.exe could still be found there.
  if (process.platform === "win32") return;
  const noSsh = cli(home, ["clip", "send", String(id), "box", "--json"], undefined, { PATH: tmp() });
  assert.equal(noSsh.status, 2);
  assert.equal(noSsh.json().reason, "no-ssh");
});

// ---- review round 2 ----

/** A RemoteSettings whose `clips` reads true for the first `n` reads, then false: the switch turned off mid-call. */
function flips(n: number): RemoteSettings & { reads: () => number } {
  let reads = 0;
  return {
    remoteControlAccounts: [],
    ssh: false,
    get clips() {
      return reads++ < n;
    },
    reads: () => reads,
  };
}

test("a frame near the file cap decodes: the base64 check does not recurse per character", () => {
  const bytes = new Uint8Array(MAX_FILE_BYTES - 1024).map((_, i) => (i * 31) & 0xff);
  const d = decodeFrame(encodeFrame({ kind: "file", bytes, name: "big.bin" }));
  assert.ok(d.ok, d.ok ? "" : d.message);
  assert.equal(d.bytes.length, bytes.length);
  for (const data of ["QQ", "QQ=", "Q===", "QQ==QQ==", "QUJD\nRA==", "QUJ-"]) {
    const good = JSON.parse(encodeFrame({ kind: "file", bytes: Buffer.from("ABC") }));
    const r = decodeFrame(JSON.stringify({ ...good, data }));
    assert.equal(r.ok, false, data);
  }
});

test("receive: a near-cap file through the reader lands and gets a structured reply", async () => {
  const { s } = store();
  const bytes = new Uint8Array(MAX_FILE_BYTES - 4096).map((_, i) => (i * 13) & 0xff);
  const r = await receiveClip(input(encodeFrame({ kind: "file", bytes, name: "big.bin" }) + "\n"), { remote: ON, open: () => s });
  assert.ok(r.ok, JSON.stringify(r));
});

test("send: a reply naming the right hash but a bad id, kind or size is bad-reply", async () => {
  const { s } = store();
  const c = s.add({ kind: "text", text: "hello" });
  assert.ok(c.ok);
  const base = { v: 1, ok: true, id: 7, kind: "text", bytes: 5, sha256: sha("hello"), collection: INBOX };
  for (const bad of [{ id: -1 }, { id: 1.5 }, { id: 0 }, { id: "7" }, { kind: "file" }, { kind: "\u001b[2J" }, { bytes: 6 }, { bytes: -5 }, { bytes: 5.5 }]) {
    const r = await sendClip({ store: s, clip: c.clip, host: "box", remote: ON, ssh: fakeSsh(JSON.stringify({ ...base, ...bad }) + "\n") });
    assert.equal(r.ok, false, JSON.stringify(bad));
    if (!r.ok) assert.equal(r.reason, "bad-reply", JSON.stringify(bad));
  }
});

test("send: a peer's collection other than Inbox is dropped, never shown", async () => {
  const { s } = store();
  const c = s.add({ kind: "text", text: "hello" });
  assert.ok(c.ok);
  const base = { v: 1, ok: true, id: 7, kind: "text", bytes: 5, sha256: sha("hello") };
  const evil = await sendClip({ store: s, clip: c.clip, host: "box", remote: ON, ssh: fakeSsh(JSON.stringify({ ...base, collection: "\u001b]0;pwned\u0007Inbox" }) + "\n") });
  assert.ok(evil.ok, JSON.stringify(evil));
  if (evil.ok) assert.equal(evil.remote.collection, undefined);
  const none = await sendClip({ store: s, clip: c.clip, host: "box", remote: ON, ssh: fakeSsh(JSON.stringify(base) + "\n") });
  assert.ok(none.ok);
  if (none.ok) assert.equal(none.remote.collection, undefined);
  const inbox = await sendClip({ store: s, clip: c.clip, host: "box", remote: ON, ssh: fakeSsh(JSON.stringify({ ...base, collection: INBOX }) + "\n") });
  assert.ok(inbox.ok);
  if (inbox.ok) assert.equal(inbox.remote.collection, INBOX);
});

test("send: a login banner longer than the stdout cap before the reply still reads the reply", async () => {
  const { s } = store();
  const c = s.add({ kind: "text", text: "hello" });
  assert.ok(c.ok);
  const banner = ("motd ".repeat(20) + "\n").repeat(800);
  assert.ok(banner.length > 70 * 1024);
  const r = await sendClip({ store: s, clip: c.clip, host: "box", remote: ON, ssh: fakeSsh(banner + okReply(encodeFrame({ kind: "text", bytes: Buffer.from("hello") }))) });
  assert.ok(r.ok, JSON.stringify(r));
});

test("send: an endless stdout is still ended too-large", async () => {
  const { s } = store();
  const c = s.add({ kind: "text", text: "hello" });
  assert.ok(c.ok);
  const dir = tmp();
  const script = path.join(dir, "ssh.mjs");
  fs.writeFileSync(script, `for await (const _ of process.stdin);\nconst b = Buffer.alloc(1 << 20, 0x78);\nfor (let i = 0; i < 64; i++) if (!process.stdout.write(b)) await new Promise((r) => process.stdout.once("drain", r));\n`);
  const r = await sendClip({ store: s, clip: c.clip, host: "box", remote: ON, ssh: { command: process.execPath, args: [script] } });
  assert.equal(r.ok, false);
  if (!r.ok) assert.equal(r.reason, "too-large");
});

test("send: turned off between the precheck and dialing, ssh never runs", async () => {
  const { s } = store();
  const c = s.add({ kind: "text", text: "hello" });
  assert.ok(c.ok);
  const fake = fakeSsh("");
  const r = await sendClip({ store: s, clip: c.clip, host: "box", remote: flips(1), ssh: fake });
  assert.equal(r.ok, false);
  if (!r.ok) assert.equal(r.reason, "off");
  assert.equal(fs.existsSync(fake.log), false);
});

test("receive: turned off while the frame was on its way, nothing is saved", async () => {
  const { s } = store();
  const r = await receiveClip(input(encodeFrame({ kind: "text", bytes: Buffer.from("late") }) + "\n"), { remote: flips(1), open: () => s });
  assert.equal(r.ok, false);
  if (!r.ok) assert.equal(r.reason, "off");
  assert.equal(s.list({ limit: 10 }).length, 0);
  assert.equal(s.listCollections().length, 0);
});

test("receive: a frame that is not UTF-8 is refused bad-input, not repaired", async () => {
  const { s } = store();
  const frame = Buffer.from(encodeFrame({ kind: "text", bytes: Buffer.from("x"), name: "NAMEMARK" }));
  const at = frame.indexOf("NAMEMARK");
  frame[at] = 0xff;
  const r = await receiveClip(Readable.from([Buffer.concat([frame, Buffer.from("\n")])]), { remote: ON, open: () => s });
  assert.equal(r.ok, false);
  if (!r.ok) assert.equal(r.reason, "bad-input");
  assert.equal(s.list({ limit: 10 }).length, 0);
});

/** `s` with `addToCollection` replaced; everything else passes through. */
function withAdd(s: ClipStore, add: (c: number, id: number) => void, create?: (name: string) => number): ClipStore {
  return new Proxy(s, {
    get(t, p) {
      if (p === "addToCollection") return add;
      if (p === "createCollection" && create) return create;
      const v = Reflect.get(t, p, t);
      return typeof v === "function" ? v.bind(t) : v;
    },
  });
}

test("receive: Inbox deleted between the add and the filing is made again; the reply says Inbox truthfully", async () => {
  const { s } = store();
  s.createCollection(INBOX);
  let first = true;
  const w = withAdd(s, (c, id) => {
    if (first) {
      first = false;
      s.deleteCollection(c);
    }
    s.addToCollection(c, id);
  });
  const r = await receiveClip(input(encodeFrame({ kind: "text", bytes: Buffer.from("raced") }) + "\n"), { remote: ON, open: () => w });
  assert.ok(r.ok, JSON.stringify(r));
  if (r.ok) assert.equal(r.collection, INBOX);
  const inbox = s.listCollections().find((c) => c.name === INBOX);
  assert.ok(inbox);
  assert.equal(s.list({ limit: 10, collection: inbox.id }).length, 1);
});

test("receive: when filing into Inbox keeps failing, the clip is kept and the reply names no collection", async () => {
  const { s } = store();
  const w = withAdd(
    s,
    () => {
      throw new Error("busy");
    },
    () => {
      throw new Error("busy");
    },
  );
  const r = await receiveClip(input(encodeFrame({ kind: "text", bytes: Buffer.from("kept") }) + "\n"), { remote: ON, open: () => w });
  assert.ok(r.ok, JSON.stringify(r));
  if (r.ok) assert.equal(r.collection, undefined);
  assert.equal(s.list({ limit: 10 }).length, 1);
  assert.equal(s.listCollections().find((c) => c.name === INBOX), undefined);
});
