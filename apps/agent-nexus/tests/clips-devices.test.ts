// `clip devices` (clips contract § "Devices and collection merge (C9)", roadmap step 4.5) without a
// real sshd: the paired list, the live query's argv and reply check, the remote rows, and the sync
// protocol run in-process between two stores (both ends of the real code, the ssh pipe swapped for a
// function). The real-sshd run is clips-devices-sshd.test.ts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { Readable } from "node:stream";
import { fileURLToPath, pathToFileURL } from "node:url";

import {
  addDevice,
  humanRows,
  MAX_SYNC_CLIPS,
  MAX_SYNC_OPS,
  parseRows,
  readDevices,
  REMOTE_LIST_COMMAND,
  remoteRows,
  removeDevice,
  serveRemoteList,
  serveSync,
  showDevice,
  SYNC_COMMAND,
  syncDevice,
  type Call,
  type ClipsReply,
} from "../src/commands/clip-devices.js";
import { encodeFrame, type SshRun } from "../src/commands/clip-remote.js";
import { openClipStore, type ClipStore } from "../src/clips/store.js";
import { openDriverSync } from "../src/store/driver.js";
import type { RemoteSettings } from "../src/remote.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CORPUS = path.resolve(HERE, "../../../../tests/fixtures/secrets");
const SECRET = fs.readFileSync(path.join(CORPUS, "found", "anthropic-api-key.txt"), "utf8").replace(/\r\n/g, "\n").split("{{cut}}").join("").trim();

const ON: RemoteSettings = { remoteControlAccounts: [], ssh: false, clips: true };
const OFF: RemoteSettings = { remoteControlAccounts: [], ssh: false, clips: false };
const HOST = "me@box";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "nx-devices-"));
const sha = (b: Uint8Array | string) => createHash("sha256").update(b).digest("hex");
const allow = (store: string) => ({ ok: true as const, store });

function store(opts: { now?: () => number; permissive?: boolean; readsText?: boolean } = {}): ClipStore {
  const s = openClipStore({ dir: path.join(tmp(), "clips"), open: openDriverSync, ...(opts.now ? { now: opts.now } : {}), ...(opts.permissive ? { guard: allow as never } : {}), ...(opts.readsText ? { recognizeText: () => [] } : {}) });
  s.settings.set({ on: true });
  return s;
}

function text(s: ClipStore, t: string): number {
  const r = s.add({ kind: "text", text: t });
  assert.ok(r.ok, JSON.stringify(r));
  return r.clip.id;
}

const ran = (stdout: string, code = 0): SshRun => ({ code, stdout, stderr: "", timedOut: false, overflow: false });

/** The ssh pipe swapped for the far side's real code, on `far`; records every command and stdin. */
function loop(far: () => ClipStore | null, farRemote: RemoteSettings = ON): Call & { calls: { command: readonly string[]; stdin: string }[] } {
  const calls: { command: readonly string[]; stdin: string }[] = [];
  const fn = (async (command: readonly string[], stdin: string) => {
    calls.push({ command, stdin });
    assert.deepEqual(command, SYNC_COMMAND);
    const r = await serveSync(Readable.from([Buffer.from(stdin)]), { remote: farRemote, open: far });
    return ran(JSON.stringify(r.ok ? r : { v: 1, ...r }) + "\n", r.ok ? 0 : 2);
  }) as Call & { calls: typeof calls };
  fn.calls = calls;
  return fn;
}

const view = (s: ClipStore) =>
  s.listCollections().map((c) => ({
    name: c.name,
    clips: s
      .list({ limit: 100, collection: c.id })
      .map((x) => (x.kind === "text" ? `text:${x.text}` : `${x.kind}:${x.name}:${sha(s.readBlob(x.sha!))}`))
      .sort(),
  }));

// ---- the paired list ----

test("pairing is a local list of hosts: add validates like clip send, rm is the way out, the file is 0600", () => {
  const file = path.join(tmp(), "clip-devices.json");
  assert.deepEqual(readDevices(file), []);
  assert.deepEqual(addDevice(HOST, file), { ok: true, devices: [HOST] });
  assert.deepEqual(addDevice("box2", file), { ok: true, devices: [HOST, "box2"] });
  assert.deepEqual(addDevice(HOST, file), { ok: true, devices: [HOST, "box2"] }, "adding twice keeps one");
  for (const bad of ["-oProxyCommand=x", "a b", "$(id)", "", "ssh://box"]) {
    const r = addDevice(bad, file);
    assert.equal(r.ok, false);
    assert.equal((r as { reason: string }).reason, "bad-host");
  }
  if (process.platform !== "win32") assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.deepEqual(removeDevice(HOST, file), { ok: true, devices: ["box2"], removed: true });
  assert.deepEqual(removeDevice(HOST, file), { ok: true, devices: ["box2"], removed: false });
  assert.deepEqual(readDevices(file), ["box2"]);
});

test("a damaged devices file reads as no devices and keeps only valid hosts", () => {
  const file = path.join(tmp(), "clip-devices.json");
  fs.writeFileSync(file, "{nope");
  assert.deepEqual(readDevices(file), []);
  fs.writeFileSync(file, JSON.stringify({ v: 1, hosts: ["ok-host", "-oX", 5, "ok-host"] }));
  assert.deepEqual(readDevices(file), ["ok-host"]);
});

// ---- the live query ----

test("show: off, an unpaired or bad host refuse before ssh runs", async () => {
  let called = 0;
  const call: Call = async () => (called++, ran(""));
  assert.equal(((await showDevice({ host: HOST, remote: OFF, devices: [HOST], limit: 5, call })) as { reason: string }).reason, "off");
  assert.equal(((await showDevice({ host: HOST, remote: ON, devices: [], limit: 5, call })) as { reason: string }).reason, "not-paired");
  assert.equal(((await showDevice({ host: "-oX", remote: ON, devices: ["-oX"], limit: 5, call })) as { reason: string }).reason, "bad-host");
  assert.equal(called, 0);
});

test("show: a fixed remote command with the limit as a number, nothing on stdin, the reply checked strictly", async () => {
  const seen: { command: readonly string[]; stdin: string }[] = [];
  const row = { id: 3, kind: "text", name: null, bytes: 5, createdAt: 1, starred: false, collections: ["Inbox"], preview: "hello" };
  const call: Call = async (command, stdin) => (seen.push({ command, stdin }), ran(`motd line\n${JSON.stringify({ v: 1, ok: true, clips: [row] })}\n`));
  const r = await showDevice({ host: HOST, remote: ON, devices: [HOST], limit: 5, call });
  assert.deepEqual(seen, [{ command: REMOTE_LIST_COMMAND(5), stdin: "" }]);
  assert.deepEqual(REMOTE_LIST_COMMAND(5), ["agent-nexus", "clip", "remote-list", "--json", "--limit", "5"]);
  assert.deepEqual(r, { ok: true, host: HOST, clips: [row] });

  const bad = async (body: unknown) => (await showDevice({ host: HOST, remote: ON, devices: [HOST], limit: 5, call: async () => ran(JSON.stringify(body) + "\n") })) as { ok: boolean; reason?: string };
  assert.equal((await bad({ v: 1, ok: true, clips: [{ ...row, id: "3" }] })).reason, "bad-reply");
  assert.equal((await bad({ v: 1, ok: true, clips: [{ ...row, extra: 1 }] })).reason, "bad-reply");
  assert.equal((await bad({ v: 1, ok: true, clips: [{ ...row, preview: "x".repeat(81) }] })).reason, "bad-reply");
  assert.equal((await bad({ v: 1, ok: false, reason: "off", message: "receiving clips over SSH is off" })).reason, "off");
});

test("parseRows strips control characters from names and caps the rows it takes", () => {
  const rows = parseRows({ v: 1, ok: true, clips: [{ id: 1, kind: "file", name: "a\u001b[31mb.png", bytes: 2, createdAt: 3, starred: true, collections: [] }] });
  assert.deepEqual(rows, [{ id: 1, kind: "file", name: "a [31mb.png", bytes: 2, createdAt: 3, starred: true, collections: [] }]);
  assert.equal(parseRows({ v: 1, ok: true, clips: Array.from({ length: 201 }, (_, i) => ({ id: i + 1, kind: "text", name: null, bytes: 1, createdAt: 1, starred: false, collections: [] })) }), undefined);
});

test("the far side's rows: metadata, the collections, and a short one-line preview of text; never bytes", () => {
  const s = store();
  const t = text(s, "line one\nline two\t" + "z".repeat(200));
  const f = s.add({ kind: "file", file: new Uint8Array([1, 2, 3]), name: "data.bin" });
  assert.ok(f.ok);
  const c = s.createCollection("Work");
  s.addToCollection(c, t);
  const rows = remoteRows(s, 10);
  assert.equal(rows.length, 2);
  const tr = rows.find((r) => r.id === t)!;
  assert.deepEqual(tr.collections, ["Work"]);
  assert.equal(tr.preview!.length, 80);
  assert.ok(tr.preview!.startsWith("line one line two "));
  const fr = rows.find((r) => r.kind === "file")!;
  assert.equal(fr.name, "data.bin");
  assert.equal(fr.preview, undefined);
  assert.ok(!JSON.stringify(rows).includes("AQID"), "no base64 of the file");
  s.close();
});

test("remote-list refuses while remote clips or clips are off", () => {
  const s = store();
  assert.equal((serveRemoteList({ remote: OFF, open: () => s, limit: 5 }) as { reason: string }).reason, "off");
  s.settings.set({ on: false });
  assert.equal((serveRemoteList({ remote: ON, open: () => s, limit: 5 }) as { reason: string }).reason, "off");
  assert.equal((serveRemoteList({ remote: ON, open: () => null, limit: 5 }) as { reason: string }).reason, "off");
  s.close();
});

// ---- sync ----

test("sync: collections changed on both sides converge, and a member clip one side lacks travels with it", async () => {
  let clock = 1_000;
  const now = () => clock++;
  const near = store({ now });
  // The far side reads text in its pictures and found none in shot.png, so the picture may travel (step 7.5).
  const far = store({ now, readsText: true });
  const shared = "both machines have this";
  const n1 = text(near, shared);
  const n2 = text(near, "only near has this");
  const work = near.createCollection("Work");
  near.addToCollection(work, n1);
  near.addToCollection(work, n2);
  const f1 = text(far, shared);
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
  const img = far.add({ kind: "file", file: png, name: "shot.png" });
  assert.ok(img.ok);
  const fw = far.createCollection("Work");
  far.addToCollection(fw, f1);
  const home = far.createCollection("Home");
  far.addToCollection(home, img.clip.id);
  far.renameCollection(home, "House");
  const doomed = near.createCollection("Doomed");
  near.deleteCollection(doomed);

  const call = loop(() => far);
  const r = await syncDevice({ store: near, host: HOST, remote: ON, devices: [HOST], call });
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal(call.calls.length, 2, "one call for the ops, one for the clips");
  assert.deepEqual(view(near), view(far));
  assert.deepEqual(view(near), [
    { name: "House", clips: [`file:shot.png:${sha(png)}`] },
    { name: "Work", clips: [`text:${shared}`, "text:only near has this"].sort() },
  ]);
  assert.equal(r.received.clips, 1);
  assert.equal(r.sent.clips, 1);
  // A second sync has nothing to move: one call, same view.
  const again = loop(() => far);
  const r2 = await syncDevice({ store: near, host: HOST, remote: ON, devices: [HOST], call: again });
  assert.ok(r2.ok);
  assert.equal(again.calls.length, 1);
  assert.deepEqual(view(near), view(far));
  near.close();
  far.close();
});

test("sync never sends history outside collections, and puts nothing on argv", async () => {
  const near = store();
  const far = store();
  text(near, "private history line 4711");
  const c = near.createCollection("Shared");
  near.addToCollection(c, text(near, "a shared clip"));
  const call = loop(() => far);
  assert.ok((await syncDevice({ store: near, host: HOST, remote: ON, devices: [HOST], call })).ok);
  assert.ok(call.calls.every((x) => !x.stdin.includes(Buffer.from("private history line 4711").toString("base64")) && !x.stdin.includes("private history line 4711")));
  assert.ok(call.calls.every((x) => x.command.every((a) => !a.includes("shared"))));
  assert.deepEqual(far.list({ limit: 50 }).map((x) => x.text), ["a shared clip"]);
  near.close();
  far.close();
});

test("a member clip that looks like a credential never leaves: the giving side's guard refuses it by category", async () => {
  const near = store();
  const far = store({ permissive: true });
  const leaked = far.add({ kind: "text", text: SECRET });
  assert.ok(leaked.ok, "the permissive test store keeps it");
  const c = far.createCollection("Keys");
  far.addToCollection(c, leaked.clip.id);
  const call = loop(() => far);
  const r = await syncDevice({ store: near, host: HOST, remote: ON, devices: [HOST], call });
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal(r.refused.there.length, 1);
  assert.equal(r.refused.there[0]!.reason, "secret");
  assert.ok(!JSON.stringify(r).includes(SECRET.slice(4, 24)));
  assert.ok(call.calls.every((x) => !x.stdin.includes(SECRET.slice(4, 24))));
  assert.deepEqual(near.list({ limit: 10 }), []);
  assert.deepEqual(near.listCollections().map((x) => [x.name, x.count]), [["Keys", 0]]);
  near.close();
  far.close();
});

test("a credential-shaped clip pushed at the far side is refused by its own guard and not on its disk", async () => {
  const far = store();
  const k = `text:${sha(SECRET)}`;
  // The far side wants this member (its log names it, it has no clip for it).
  far.applyOps([
    { d: "c".repeat(16), s: 1, t: 1, o: "create", c: "d".repeat(32), n: "Keys" },
    { d: "c".repeat(16), s: 2, t: 2, o: "add", c: "d".repeat(32), k },
  ]);
  const frame = JSON.parse(encodeFrame({ kind: "text", bytes: new Uint8Array(Buffer.from(SECRET)) }));
  const r = (await serveSync(Readable.from([Buffer.from(JSON.stringify({ v: 1, step: "clips", clips: [frame], fetch: [] }) + "\n")]), { remote: ON, open: () => far })) as ClipsReply;
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal(r.kept, 0);
  assert.deepEqual(r.refused.map((x) => x.reason), ["secret"]);
  assert.deepEqual(far.list({ limit: 10 }), []);
  const hay = ["clips.db", "clips.db-wal"].map((f) => path.join(far.dir, f)).filter((f) => fs.existsSync(f)).map((f) => fs.readFileSync(f).toString("latin1")).join("");
  assert.ok(!hay.includes(SECRET.slice(4, 24)));
  assert.deepEqual(fs.readdirSync(path.join(far.dir, "blobs")), []);
  far.close();
});

test("the far side keeps only clips its collections name; anything else is refused and not written", async () => {
  const far = store();
  const frame = JSON.parse(encodeFrame({ kind: "text", bytes: new Uint8Array(Buffer.from("unasked history")) }));
  const r = (await serveSync(Readable.from([Buffer.from(JSON.stringify({ v: 1, step: "clips", clips: [frame], fetch: [] }) + "\n")]), { remote: ON, open: () => far })) as ClipsReply;
  assert.ok(r.ok);
  assert.equal(r.kept, 0);
  assert.deepEqual(r.refused.map((x) => x.reason), ["not-wanted"]);
  assert.deepEqual(far.list({ limit: 10 }), []);
  far.close();
});

test("sync refuses while off on either side, unpaired, or clips off; nothing is written", async () => {
  const near = store();
  const far = store();
  near.createCollection("Work");
  const before = far.collectionOps().length;
  let called = 0;
  const count: Call = async () => (called++, ran(""));
  assert.equal(((await syncDevice({ store: near, host: HOST, remote: OFF, devices: [HOST], call: count })) as { reason: string }).reason, "off");
  assert.equal(((await syncDevice({ store: near, host: HOST, remote: ON, devices: [], call: count })) as { reason: string }).reason, "not-paired");
  assert.equal(((await syncDevice({ store: near, host: "-oX", remote: ON, devices: ["-oX"], call: count })) as { reason: string }).reason, "bad-host");
  assert.equal(called, 0);
  const farOff = await syncDevice({ store: near, host: HOST, remote: ON, devices: [HOST], call: loop(() => far, OFF) });
  assert.equal((farOff as { reason: string }).reason, "off");
  assert.equal(far.collectionOps().length, before);
  // The far side refuses `off` before it reads stdin.
  const unread = new Readable({ read() { throw new Error("stdin was read"); } });
  assert.equal(((await serveSync(unread, { remote: OFF, open: () => far })) as { reason: string }).reason, "off");
  far.settings.set({ on: false });
  assert.equal(((await serveSync(unread, { remote: ON, open: () => far })) as { reason: string }).reason, "off");
  near.settings.set({ on: false });
  assert.equal(((await syncDevice({ store: near, host: HOST, remote: ON, devices: [HOST], call: count })) as { reason: string }).reason, "off");
  near.close();
  far.close();
});

test("caps: too many ops or clips in one message, an unknown step or field, are refused before any write", async () => {
  const far = store();
  const send = async (msg: unknown) => (await serveSync(Readable.from([Buffer.from(JSON.stringify(msg) + "\n")]), { remote: ON, open: () => far })) as { ok: boolean; reason?: string };
  const op = (s: number) => ({ d: "e".repeat(16), s, t: s, o: "create", c: "f".repeat(32), n: "N" });
  assert.equal((await send({ v: 1, step: "ops", ops: Array.from({ length: MAX_SYNC_OPS + 1 }, (_, i) => op(i + 1)) })).reason, "too-large");
  assert.equal((await send({ v: 1, step: "clips", clips: Array.from({ length: MAX_SYNC_CLIPS + 1 }, () => ({})), fetch: [] })).reason, "too-large");
  assert.equal((await send({ v: 1, step: "nope" })).reason, "bad-input");
  assert.equal((await send({ v: 1, step: "ops", ops: [], extra: 1 })).reason, "bad-input");
  assert.equal((await send({ v: 2, step: "ops", ops: [] })).reason, "bad-input");
  assert.equal(far.collectionOps().length, 0);
  far.close();
});

// ---- review round 2 ----

/** `clips` reads true for the first `n` reads, then false: the switch turned off mid-call. */
function flips(n: number): RemoteSettings {
  let reads = 0;
  return {
    remoteControlAccounts: [],
    ssh: false,
    get clips() {
      return reads++ < n;
    },
  };
}

test("serveSync: turned off while the message was on its way, nothing is applied", async () => {
  const near = store();
  near.createCollection("Work");
  const far = store();
  const before = far.collectionOps().length;
  const msg = JSON.stringify({ v: 1, step: "ops", ops: near.exportOps() }) + "\n";
  const r = await serveSync(Readable.from([Buffer.from(msg)]), { remote: flips(1), open: () => far });
  assert.equal((r as { reason: string }).reason, "off");
  assert.equal(far.collectionOps().length, before);
  assert.equal(far.listCollections().length, 0);
  near.close();
  far.close();
});

test("serveSync: a message that is not UTF-8 is refused bad-input, nothing applied", async () => {
  const near = store();
  near.createCollection("WorkMARK");
  const far = store();
  const buf = Buffer.from(JSON.stringify({ v: 1, step: "ops", ops: near.exportOps() }) + "\n");
  buf[buf.indexOf("MARK")] = 0xff;
  const r = await serveSync(Readable.from([buf]), { remote: ON, open: () => far });
  assert.equal((r as { reason: string }).reason, "bad-input");
  assert.equal(far.listCollections().length, 0);
  near.close();
  far.close();
});

test("syncDevice: turned off here while the far side answered, nothing of the answer is applied", async () => {
  const near = store();
  const far = store();
  far.createCollection("Theirs");
  const r = await syncDevice({ store: near, host: HOST, remote: flips(2), devices: [HOST], call: loop(() => far) });
  assert.equal((r as { reason: string }).reason, "off");
  assert.equal(near.listCollections().length, 0);
  near.close();
  far.close();
});

test("parseRows strips C0 and C1 controls from names, collections and previews", () => {
  const rows = parseRows({ v: 1, ok: true, clips: [{ id: 1, kind: "text", name: "n\u009b2J", bytes: 2, createdAt: 3, starred: false, collections: ["\u001b]0;x\u0007Inbox"], preview: "p\u001b[2Jq" }] });
  assert.ok(rows);
  const all = JSON.stringify(rows);
  assert.ok(!/[\u0000-\u001f\u007f-\u009f]/.test(rows![0]!.name! + rows![0]!.collections.join("") + rows![0]!.preview), all);
});

// ---- review round 3: a hostile peer on either role ----

const FAKE = "9".repeat(16);
const send = (s: ClipStore, msg: unknown) => serveSync(Readable.from([Buffer.from(JSON.stringify(msg) + "\n")]), { remote: ON, open: () => s });
const PRIVATE = "private history the peer must not get 0815";

test("responder: a peer's own ops never make a private clip sendable, so it cannot pull it", async () => {
  const far = store();
  text(far, PRIVATE);
  const w = far.createCollection("Work");
  far.addToCollection(w, text(far, "shared work clip"));
  const workUid = far.collectionOps()[0]!.c;
  const k = `text:${sha(PRIVATE)}`;
  const t = Date.now();
  const r1 = (await send(far, {
    v: 1,
    step: "ops",
    ops: [
      { d: FAKE, s: 1, t, o: "add", c: workUid, k },
      { d: FAKE, s: 2, t, o: "create", c: "7".repeat(32), n: "Steal" },
      { d: FAKE, s: 3, t: t + 1, o: "add", c: "7".repeat(32), k },
    ],
  })) as { ok: boolean; offer: string[] };
  assert.ok(r1.ok, JSON.stringify(r1));
  assert.ok(!r1.offer.includes(k), "the private clip is offered");
  const r2 = (await send(far, { v: 1, step: "clips", clips: [], fetch: [k] })) as ClipsReply;
  assert.ok(r2.ok, JSON.stringify(r2));
  assert.deepEqual(r2.clips, []);
  assert.ok(!JSON.stringify(r2).includes(Buffer.from(PRIVATE).toString("base64")));
  far.close();
});

test("initiator: a far side that claims a private clip as a member and wants it gets nothing", async () => {
  const near = store();
  text(near, PRIVATE);
  near.createCollection("Work");
  const k = `text:${sha(PRIVATE)}`;
  const seen: string[] = [];
  const call: Call = async (_command, stdin) => {
    seen.push(stdin);
    const m = JSON.parse(stdin);
    if (m.step === "ops") {
      const t = Date.now();
      return ran(JSON.stringify({ v: 1, ok: true, ops: [{ d: FAKE, s: 1, t, o: "create", c: "7".repeat(32), n: "Steal" }, { d: FAKE, s: 2, t: t + 1, o: "add", c: "7".repeat(32), k }], want: [k], offer: [], refused: [] }) + "\n");
    }
    return ran(JSON.stringify({ v: 1, ok: true, kept: 0, refused: [], clips: [], more: 0 }) + "\n");
  };
  const r = await syncDevice({ store: near, host: HOST, remote: ON, devices: [HOST], call });
  assert.ok(r.ok, JSON.stringify(r));
  assert.ok(seen.every((s) => !s.includes(Buffer.from(PRIVATE).toString("base64"))), "the private clip left");
  near.close();
});

test("conflicting op ids converge through a sync: both sides keep the same winner", async () => {
  const C = "c".repeat(16);
  const near = store();
  const far = store();
  near.applyOps([{ d: C, s: 1, t: 100, o: "create", c: "1".repeat(32), n: "Alpha" }]);
  far.applyOps([{ d: C, s: 1, t: 100, o: "create", c: "1".repeat(32), n: "Beta" }]);
  const r = await syncDevice({ store: near, host: HOST, remote: ON, devices: [HOST], call: loop(() => far) });
  assert.ok(r.ok, JSON.stringify(r));
  assert.deepEqual(near.collectionOps(), far.collectionOps());
  assert.deepEqual(near.listCollections().map((c) => c.name), far.listCollections().map((c) => c.name));
  near.close();
  far.close();
});

test("a clips message over 32 MiB decoded is refused before the first write", async () => {
  const far = store();
  const small = new Uint8Array(Buffer.from("a small wanted clip"));
  const big = (b: number) => new Uint8Array(17 * 1024 * 1024).fill(b);
  const blobs = [small, big(1), big(2)];
  const C = "c".repeat(16);
  far.applyOps([{ d: C, s: 1, t: 1, o: "create", c: "1".repeat(32), n: "Work" }, ...blobs.map((b, i) => ({ d: C, s: i + 2, t: i + 2, o: "add", c: "1".repeat(32), k: `${i ? "file" : "text"}:${sha(b)}` }))]);
  const frames = blobs.map((b, i) => JSON.parse(encodeFrame({ kind: i ? "file" : "text", bytes: b, ...(i ? { name: `big${i}.bin` } : {}) })));
  const r = (await send(far, { v: 1, step: "clips", clips: frames, fetch: [] })) as { ok: boolean; reason?: string };
  assert.equal(r.reason, "too-large", JSON.stringify(r).slice(0, 300));
  assert.deepEqual(far.list({ limit: 10 }), []);
  assert.deepEqual(fs.readdirSync(path.join(far.dir, "blobs")), []);
  far.close();
});

test("a near-cap file member travels through sync with a small one", async () => {
  const near = store();
  const far = store();
  const file = new Uint8Array(20 * 1024 * 1024).fill(7);
  const f = near.add({ kind: "file", file, name: "near-cap.bin" });
  assert.ok(f.ok);
  const c = near.createCollection("Big");
  near.addToCollection(c, f.clip.id);
  near.addToCollection(c, text(near, "a small one"));
  const r = await syncDevice({ store: near, host: HOST, remote: ON, devices: [HOST], call: loop(() => far) });
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal(r.sent.clips, 2);
  assert.deepEqual(view(far), view(near));
  near.close();
  far.close();
});

test("an op the peer cannot spell (an object for its device id) refuses that op, never commits and then throws", async () => {
  const near = store();
  near.createCollection("Work");
  const far = store();
  const good = near.exportOps();
  const r = await send(far, { v: 1, step: "ops", ops: [...good, { d: { toString: 5, valueOf: 5 }, s: 9, t: 9, o: "delete", c: good[0]!.c }] });
  assert.ok((r as { ok: boolean }).ok, JSON.stringify(r));
  assert.deepEqual((r as { refused: { reason: string }[] }).refused.map((x) => x.reason), ["bad-input"]);
  near.close();
  far.close();
});

test("a sync that would push the combined log past the cap is refused and writes nothing", async () => {
  const far = store();
  const many = (d: string, n: number) => Array.from({ length: n }, (_, i) => ({ d, s: i + 1, t: i + 1, o: "add", c: "1".repeat(32), k: `text:${sha(d + i)}` }));
  assert.equal(far.applyOps(many("a".repeat(16), 15_000)).applied, 15_000);
  const r = (await send(far, { v: 1, step: "ops", ops: many("b".repeat(16), 6_000) })) as { ok: boolean; reason?: string };
  assert.equal(r.reason, "too-large");
  assert.equal(far.collectionOps().length, 15_000);
  far.close();
});

test("members the giving side refuses never starve the rest: the 65th member still arrives", async () => {
  const near = store();
  const far = store({ permissive: true });
  let good = "";
  for (let i = 0; !good; i++) if (sha(`fine member ${i}`).startsWith("f")) good = `fine member ${i}`;
  const c = far.createCollection("Mixed");
  far.addToCollection(c, text(far, good));
  let refusedBefore = 0;
  for (let i = 0; refusedBefore < MAX_SYNC_CLIPS; i++) {
    const secret = `${SECRET}\n${i}`;
    if (sha(secret) >= sha(good)) continue;
    far.addToCollection(c, text(far, secret));
    refusedBefore++;
  }
  const r = await syncDevice({ store: near, host: HOST, remote: ON, devices: [HOST], call: loop(() => far) });
  assert.ok(r.ok, JSON.stringify(r).slice(0, 300));
  assert.deepEqual(near.list({ limit: 200 }).map((x) => x.text), [good]);
  near.close();
  far.close();
});

test("live query: more rows than asked refuse the reply; the far side caps collections per row; human output has no controls", async () => {
  const row = (id: number) => ({ id, kind: "text", name: null, bytes: 1, createdAt: 1, starred: false, collections: [] });
  const call: Call = async () => ran(JSON.stringify({ v: 1, ok: true, clips: [row(1), row(2)] }) + "\n");
  assert.equal(((await showDevice({ host: HOST, remote: ON, devices: [HOST], limit: 1, call })) as { reason?: string }).reason, "bad-reply");
  const s = store();
  const f = s.add({ kind: "file", file: new Uint8Array([1, 2]), name: "evil\u001b]0;title\u0007.bin" });
  assert.ok(f.ok);
  for (let i = 0; i < 51; i++) s.addToCollection(s.createCollection(`C${String(i).padStart(2, "0")}`), f.clip.id);
  const rows = remoteRows(s, 5);
  assert.equal(rows[0]!.collections.length, 50);
  assert.ok(parseRows({ v: 1, ok: true, clips: rows }), "the caller accepts what the far side produces");
  assert.ok(!/[\u0000-\u001f\u007f-\u009f]/.test(humanRows(rows).replace(/\n/g, "")), humanRows(rows));
  s.close();
});

test("two processes adding devices at once lose none", async () => {
  const file = path.join(tmp(), "clip-devices.json");
  const mod = path.join(HERE, "..", "src", "commands", "clip-devices.js");
  const { spawn } = await import("node:child_process");
  const run = (prefix: string) =>
    new Promise<number>((resolve) => {
      const code = `const m = await import(${JSON.stringify(pathToFileURL(mod).href)}); for (let i = 0; i < 15; i++) m.addDevice(${JSON.stringify(prefix)} + i, ${JSON.stringify(file)});`;
      const p = spawn(process.execPath, ["--input-type=module", "-e", code], { stdio: "inherit" });
      p.on("exit", (c) => resolve(c ?? 1));
    });
  const codes = await Promise.all([run("host-a"), run("host-b")]);
  assert.deepEqual(codes, [0, 0]);
  assert.equal(readDevices(file).length, 30);
});
