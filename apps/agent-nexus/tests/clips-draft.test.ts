// The far side of a remote draft without ssh or tmux (runs on every platform): which clip it may type, which
// switch stops it, what the frame may say. The real path is clips-draft-sshd.test.ts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { Readable } from "node:stream";

import { decodeDraftFrame, draftRemote, encodeDraftFrame, senderLabel, serveDraft, validSession, type Typist } from "../src/commands/clip-draft.js";
import { encodeFrame, receiveClip } from "../src/commands/clip-remote.js";
import { openClipStore, type ClipStore } from "../src/clips/store.js";
import { openDriverSync } from "../src/store/driver.js";
import { raised, readRemote, setClipDrafts, type RemoteSettings } from "../src/remote.js";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "nx-clipdraft-"));
const sha = (s: string) => createHash("sha256").update(Buffer.from(s, "utf8")).digest("hex");
const input = (s: string) => Readable.from([Buffer.from(s)]);
const KEY = "codex/work/0b6f2d1e-4a5b-4c3d-9e8f-123456789abc";
const BOTH: RemoteSettings = { remoteControlAccounts: [], ssh: false, clips: true, clipDrafts: true };

function store(): ClipStore {
  const s = openClipStore({ dir: path.join(tmp(), "clips"), open: openDriverSync });
  s.settings.set({ on: true });
  return s;
}

/** A clip that came in over ssh: through `receiveClip`, so it is in Inbox with the source `remote:ssh`. */
async function received(s: ClipStore, text: string): Promise<number> {
  const r = await receiveClip(input(encodeFrame({ kind: "text", bytes: new Uint8Array(Buffer.from(text)) }) + "\n"), { remote: BOTH, open: () => s });
  assert.ok(r.ok);
  return r.id;
}

function typist(answer: Awaited<ReturnType<Typist>> = { ok: true }) {
  const calls: { session: string; text: string; from: string }[] = [];
  const type: Typist = async (session, text, from) => {
    calls.push({ session, text, from });
    return answer;
  };
  return { type, calls };
}

const frame = (clip: number, text: string, over: Record<string, unknown> = {}) => JSON.stringify({ v: 1, clip, sha256: sha(text), session: KEY, from: "laptop", ...over }) + "\n";

test("a received Inbox clip with the same bytes is handed to the typist with its session and sender", async () => {
  const s = store();
  const id = await received(s, "line one\nline two");
  const t = typist();
  const r = await serveDraft(input(frame(id, "line one\nline two")), { remote: BOTH, open: () => s, type: t.type });
  assert.deepEqual(r, { ok: true, session: KEY });
  assert.deepEqual(t.calls, [{ session: KEY, text: "line one\nline two", from: "laptop" }]);
});

test("the switches: clips over ssh off, or drafts off (the default), type nothing and read nothing", async () => {
  const s = store();
  const id = await received(s, "x y z");
  for (const remote of [{ ...BOTH, clips: false }, { ...BOTH, clipDrafts: false }, { remoteControlAccounts: [], ssh: false, clips: true }]) {
    const t = typist();
    const r = await serveDraft(input(frame(id, "x y z")), { remote, open: () => s, type: t.type });
    assert.equal(r.ok, false);
    assert.equal((r as { reason: string }).reason, remote.clips ? "drafts-off" : "off");
    assert.equal(t.calls.length, 0);
  }
});

test("only a clip that came over ssh into the Inbox: a local clip, one outside Inbox, and other bytes are not-found", async () => {
  const s = store();
  const local = s.add({ kind: "text", text: "typed here" });
  assert.ok(local.ok);
  const away = await received(s, "taken out of inbox");
  const inbox = s.listCollections().find((c) => c.name === "Inbox")!.id;
  s.removeFromCollection(inbox, away);
  const kept = await received(s, "the real one");
  for (const [id, text] of [[local.clip.id, "typed here"], [away, "taken out of inbox"], [kept, "something else"], [99999, "x"]] as const) {
    const t = typist();
    const r = await serveDraft(input(frame(id, text)), { remote: BOTH, open: () => s, type: t.type });
    assert.equal((r as { reason: string }).reason, "not-found", `clip ${id}`);
    assert.equal(t.calls.length, 0);
  }
});

test("the typist's refusal is the answer; the clip stays where it is", async () => {
  const s = store();
  const id = await received(s, "kept anyway");
  const t = typist({ ok: false, reason: "lease-held", message: "busy" });
  const r = await serveDraft(input(frame(id, "kept anyway")), { remote: BOTH, open: () => s, type: t.type });
  assert.equal((r as { reason: string }).reason, "lease-held");
  assert.ok(s.get(id));
});

test("the frame is strict: unknown fields, another version, a session that is no key, a sender with shell characters", () => {
  const good = { v: 1, clip: 3, sha256: "a".repeat(64), session: KEY, from: "laptop" };
  assert.ok(decodeDraftFrame(JSON.stringify(good)).ok);
  assert.equal(decodeDraftFrame(encodeDraftFrame({ clip: 3, sha256: "a".repeat(64), session: KEY, from: "laptop" })).ok, true);
  for (const bad of [{ ...good, extra: 1 }, { ...good, v: 2 }, { ...good, clip: 0 }, { ...good, clip: "3" }, { ...good, sha256: "A".repeat(64) }, { ...good, session: "codex/work/x; rm -rf ~" }, { ...good, session: "../../etc" }, { ...good, from: "-oProxyCommand=x" }, { ...good, from: "a b" }])
    assert.equal(decodeDraftFrame(JSON.stringify(bad)).ok, false, JSON.stringify(bad));
  assert.equal(decodeDraftFrame("not json").ok, false);
});

test("session keys: provider/account/id only", () => {
  assert.ok(validSession(KEY));
  assert.ok(validSession("claude/me@example.com/0b6f2d1e-4a5b-4c3d-9e8f-123456789abc"));
  for (const bad of ["", "codex/work", "Codex/work/12345678", "codex/work/1234", "codex//12345678", "codex/work/12345678\n", "codex/work/12345678 x", "-codex/work/12345678"]) assert.equal(validSession(bad), false, bad);
});

test("the sender's label is a plain host word whatever the host name holds", () => {
  assert.equal(senderLabel("mbp.local"), "mbp");
  assert.equal(senderLabel("my mac's \"box\"; x"), "mymacsboxx");
  assert.equal(senderLabel("..."), "another-machine");
  assert.equal(senderLabel(""), "another-machine");
});

test("draftRemote: a reply for another session is bad-reply; a far refusal is passed on with the host in front", async () => {
  const dir = tmp();
  const script = path.join(dir, "ssh.mjs");
  const reply = (body: string) => {
    fs.writeFileSync(script, `process.stdin.resume(); process.stdin.on("end", () => { process.stdout.write(${JSON.stringify(body)} + "\\n"); });`);
    return { command: process.execPath, args: [script] };
  };
  const f = { clip: 1, sha256: "b".repeat(64), session: KEY, from: "laptop" };
  const other = await draftRemote({ host: "box", frame: f, ssh: reply(JSON.stringify({ v: 1, ok: true, session: "codex/work/99999999" })) });
  assert.equal((other as { reason: string }).reason, "bad-reply");
  const off = await draftRemote({ host: "box", frame: f, ssh: reply(JSON.stringify({ v: 1, ok: false, reason: "drafts-off", message: "off\u001b[2J there" })) });
  assert.equal((off as { reason: string }).reason, "drafts-off");
  assert.equal((off as { message: string }).message, "box: off [2J there");
  const ok = await draftRemote({ host: "box", frame: f, ssh: reply(JSON.stringify({ v: 1, ok: true, session: KEY })) });
  assert.deepEqual(ok, { ok: true, host: "box", session: KEY });
});

test("remote.json: drafts are off unless set, turning them on is a raise, and off is not", () => {
  const file = path.join(tmp(), "remote.json");
  assert.equal(readRemote(file).clipDrafts, false);
  const before = readRemote(file);
  const after = setClipDrafts(true, file);
  assert.equal(readRemote(file).clipDrafts, true);
  assert.deepEqual(raised(before, after), ["letting paired machines draft into sessions here"]);
  assert.deepEqual(raised(after, setClipDrafts(false, file)), []);
  assert.equal(readRemote(file).clipDrafts, false);
});

test("once the typist typed, a failure afterwards still answers success: a retry would type the text twice", async () => {
  const s = store();
  const id = await received(s, "typed once");
  const t = typist();
  const broken = new Proxy(s, { get: (o, k) => (k === "markUsed" ? () => { throw new Error("disk full"); } : Reflect.get(o, k, o)) });
  const r = await serveDraft(input(frame(id, "typed once")), { remote: BOTH, open: () => broken, type: t.type });
  assert.deepEqual(r, { ok: true, session: KEY });
  assert.equal(t.calls.length, 1);
});
