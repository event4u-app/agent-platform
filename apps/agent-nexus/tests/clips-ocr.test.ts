// Text in pictures (clips contract § "Text in pictures"; roadmap step 7.5, spike 0.11, decision C4):
// a picture's recognized text goes through the guard raw and normalized; a hit refuses the add and
// writes nothing; a picture text recognition did not check asks (an explicit confirm) before it
// leaves the machine; a hit at send time refuses even with the confirm. The recognizer is a fake:
// CI on Linux and Windows has no Vision, and no test reads a real picture.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { Readable } from "node:stream";

import { serveSync, syncDevice, SYNC_COMMAND, type Call, type ClipsReply } from "../src/commands/clip-devices.js";
import { encodeFrame, outgoing, receiveClip, sendClip, type SshRun } from "../src/commands/clip-remote.js";
import { checkTexts, ocrTexts } from "../src/clips/guard.js";
import { openClipStore as openStore, RecognitionBudget, type ClipStore, type OpenOptions, type Recognizer } from "../src/clips/store.js";
import { openDriverSync } from "../src/store/driver.js";
import type { RemoteSettings } from "../src/remote.js";
import { guardWrite } from "../src/vendor/secret-guard/index.js";

const ON: RemoteSettings = { remoteControlAccounts: [], ssh: false, clips: true };
const HOST = "me@box";

/** Fixed pseudo-random characters, so no token is a placeholder and every run sees the same one. */
function rand(seed: number, alphabet: string, n: number): string {
  let s = seed >>> 0;
  let out = "";
  for (let i = 0; i < n; i++) {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    out += alphabet[s % alphabet.length];
  }
  return out;
}
const ALNUM = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
const GHP = "ghp_" + rand(7, ALNUM, 36);
// An AWS key id whose 0 came out as Ø and whose W came out as w: the exact pattern misses it raw.
const AKIA_TRUE = "AKIA" + "Q7" + "0" + "LMN" + "W" + "R2TZ" + "5" + "HKD3";
const AKIA_OCR = AKIA_TRUE.replace("0", "Ø").replace("W", "w");

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 9, 8, 7, 6]);
/** A picture by its bytes only: no image name or type. */
const JPEG_BYTES = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 5]);

// Every temp folder and store handle made here goes away after the file's tests.
const made: string[] = [];
const opened: ClipStore[] = [];
const tmp = () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "nx-clipocr-"));
  made.push(d);
  return d;
};
const openClipStore = (o: OpenOptions): ClipStore => {
  const s = openStore(o);
  opened.push(s);
  return s;
};
after(() => {
  for (const s of opened) s.close();
  for (const d of made) fs.rmSync(d, { recursive: true, force: true });
});

function store(recognizeText?: Recognizer | null, dir = path.join(tmp(), "clips")): { s: ClipStore; dir: string } {
  const s = openClipStore({ dir, open: openDriverSync, ...(recognizeText !== undefined ? { recognizeText } : {}) });
  s.settings.set({ on: true });
  return { s, dir };
}

/** Every file under `dir` whose bytes hold `needle`, case-insensitively. */
function holding(dir: string, needle: string): string[] {
  const n = needle.toLowerCase();
  const walk = (p: string): string[] => (fs.lstatSync(p).isDirectory() ? fs.readdirSync(p).flatMap((x) => walk(path.join(p, x))) : fs.readFileSync(p).toString("latin1").toLowerCase().includes(n) ? [p] : []);
  return walk(dir);
}

const rows = (dir: string, sql: string): unknown[] => {
  const db = openDriverSync(path.join(dir, "clips.db"));
  try {
    return db.all(sql);
  } finally {
    db.close();
  }
};

test("the OCR-mangled forms escape the raw guard (the fixtures are what the normalization is for)", () => {
  assert.equal(checkTexts(guardWrite, [`Access key ID ${AKIA_OCR}`]).ok, true, "raw AKIA with Ø and w");
  assert.equal(checkTexts(guardWrite, [GHP.slice(0, 24), GHP.slice(24)]).ok, true, "a token split over two lines");
  assert.equal(checkTexts(guardWrite, [rand(11, ALNUM, 40)]).ok, true, "a long random value without a keyword on its line");
  assert.equal(checkTexts(guardWrite, ocrTexts([`Access key ID ${AKIA_OCR}`])).ok, false);
  assert.equal(checkTexts(guardWrite, ocrTexts(["token:", GHP.slice(0, 24), GHP.slice(24)])).ok, false);
  assert.equal(checkTexts(guardWrite, ocrTexts(["Your new API token", rand(11, ALNUM, 40)])).ok, false);
  // No false alarm on ordinary screen text.
  assert.equal(checkTexts(guardWrite, ocrTexts(["$ git push origin main", "Enumerating objects: 42, done.", "build ok in 2.4 s, 0 warnings", "Settings > Developer settings"])).ok, true);
});

test("a picture whose recognized text holds a token is refused and leaves nothing on disk", () => {
  const seen: { bytes: number; mime: string | null }[] = [];
  const { s, dir } = store((b, mime) => (seen.push({ bytes: b.length, mime }), ["$ export GITHUB_TOKEN=" + GHP]));
  assert.ok(s.add({ kind: "text", text: "a clean clip first" }).ok);
  const r = s.add({ kind: "image", file: PNG, name: "shot.png", mime: "image/png" });
  assert.equal(r.ok, false);
  if (!r.ok) {
    assert.equal(r.reason, "secret");
    assert.ok(r.categories?.includes("github-pat"), JSON.stringify(r.categories));
    assert.match(r.message, /picture/);
    assert.ok(!r.message.includes(GHP.slice(4, 20)));
  }
  assert.deepEqual(seen, [{ bytes: PNG.length, mime: "image/png" }]);
  assert.equal(s.list({ limit: 10 }).length, 1, "no row");
  assert.deepEqual(fs.readdirSync(path.join(dir, "blobs")), [], "no blob");
  s.close();
  assert.deepEqual(holding(dir, GHP.slice(4, 24)), []);
});

test("an OCR-mangled token (Ø for 0, w for W) is refused through the normalized text", () => {
  const { s, dir } = store(() => ["Access key ID", AKIA_OCR]);
  const r = s.add({ kind: "file", file: PNG, name: "keys.png" });
  assert.equal(r.ok, false);
  if (!r.ok) assert.equal(r.reason, "secret");
  assert.equal(s.list({ limit: 10 }).length, 0);
  assert.deepEqual(fs.readdirSync(path.join(dir, "blobs")), []);
});

test("a picture by its bytes alone (no image name or type) is recognized too", () => {
  const { s } = store(() => [GHP]);
  const r = s.add({ kind: "file", file: JPEG_BYTES, name: "data.bin" });
  assert.equal(r.ok, false);
  if (!r.ok) assert.equal(r.reason, "secret");
});

test("a picture with no credential in its text is kept and marked checked; a recognizer that saw nothing too", () => {
  const { s } = store(() => ["build ok in 2.4 s, 0 warnings"]);
  const r = s.add({ kind: "image", file: PNG, name: "shot.png" });
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal(s.textCheck(r.clip.id), "checked");
  const { s: s2 } = store(() => []);
  const r2 = s2.add({ kind: "image", file: PNG, name: "blank.png" });
  assert.ok(r2.ok);
  assert.equal(s2.textCheck(r2.clip.id), "checked");
});

test("no recognizer, a failing one or a throwing one: the picture is kept as not checked, never as clean", () => {
  for (const rec of [undefined, null, () => null, () => { throw new Error("vision crashed"); }] as (Recognizer | null | undefined)[]) {
    const { s } = store(rec);
    const r = s.add({ kind: "image", file: PNG, name: "shot.png" });
    assert.ok(r.ok, JSON.stringify(r));
    assert.equal(s.textCheck(r.clip.id), "unchecked");
    s.close();
  }
});

test("text clips and non-picture files never reach the recognizer; their text check is null", () => {
  let calls = 0;
  const { s } = store(() => (calls++, []));
  const t = s.add({ kind: "text", text: "hello" });
  const f = s.add({ kind: "file", file: new Uint8Array([1, 2, 3]), name: "data.bin" });
  assert.ok(t.ok && f.ok);
  assert.equal(calls, 0);
  assert.equal(s.textCheck(t.clip.id), null);
  assert.equal(s.textCheck(f.clip.id), null);
});

test("clips off: the recognizer is not run (nothing to keep)", () => {
  let calls = 0;
  const { s } = store(() => (calls++, []));
  s.settings.set({ on: false });
  assert.equal(s.add({ kind: "image", file: PNG, name: "shot.png" }).ok, false);
  assert.equal(calls, 0);
});

test("the same picture again, now checked, marks the kept clip checked", () => {
  const dir = path.join(tmp(), "clips");
  const { s: a } = store(null, dir);
  const r1 = a.add({ kind: "image", file: PNG, name: "shot.png" });
  assert.ok(r1.ok);
  assert.equal(a.textCheck(r1.clip.id), "unchecked");
  a.close();
  const b = openClipStore({ dir, open: openDriverSync, recognizeText: () => [] });
  const r2 = b.add({ kind: "image", file: PNG, name: "shot.png" });
  assert.ok(r2.ok);
  assert.equal(r2.clip.id, r1.clip.id, "deduplicated");
  assert.equal(b.textCheck(r1.clip.id), "checked");
});

test("a store from before text checks gets the table on open; its pictures count as not checked", () => {
  const dir = path.join(tmp(), "clips");
  const { s } = store(() => [], dir);
  const r = s.add({ kind: "image", file: PNG, name: "shot.png" });
  assert.ok(r.ok);
  s.close();
  const db = openDriverSync(path.join(dir, "clips.db"));
  db.exec("DROP TABLE text_checks");
  db.close();
  const again = openClipStore({ dir, open: openDriverSync });
  assert.equal(again.textCheck(r.clip.id), "unchecked");
});

test("rm, prune and purge take the text-check rows with the clip (the way out)", () => {
  let now = Date.now();
  const dir = path.join(tmp(), "clips");
  const s = openClipStore({ dir, open: openDriverSync, recognizeText: () => [], now: () => now });
  s.settings.set({ on: true, retentionDays: 1 });
  const a = s.add({ kind: "image", file: PNG, name: "a.png" });
  const b = s.add({ kind: "image", file: JPEG_BYTES, name: "b.jpg" });
  const c = s.add({ kind: "image", file: new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 1]), name: "c.gif" });
  assert.ok(a.ok && b.ok && c.ok);
  assert.equal(rows(dir, "SELECT * FROM text_checks").length, 3);
  s.remove(a.clip.id);
  assert.equal(rows(dir, "SELECT * FROM text_checks").length, 2);
  now += 3 * 86_400_000;
  s.prune();
  assert.equal(rows(dir, "SELECT * FROM text_checks").length, 0);
  const d = s.add({ kind: "image", file: PNG, name: "d.png" });
  assert.ok(d.ok);
  assert.equal(rows(dir, "SELECT * FROM text_checks").length, 1);
  s.purge();
  assert.equal(rows(dir, "SELECT * FROM text_checks").length, 0);
});

// ---- before it leaves the machine ----

test("send: a picture not checked asks (unchecked-image) and goes only with the confirm", () => {
  const { s } = store(null);
  const r = s.add({ kind: "image", file: PNG, name: "shot.png", mime: "image/png" });
  assert.ok(r.ok);
  const asked = outgoing(s, r.clip);
  assert.ok("ok" in asked);
  if ("ok" in asked) {
    assert.equal(asked.reason, "unchecked-image");
    assert.match(asked.message, /--yes/);
  }
  const confirmed = outgoing(s, r.clip, { confirmUnchecked: true });
  assert.ok(!("ok" in confirmed), JSON.stringify(confirmed));
  // A checked picture and a text clip need no confirm.
  const { s: c } = store(() => []);
  const k = c.add({ kind: "image", file: PNG, name: "shot.png" });
  assert.ok(k.ok);
  assert.ok(!("ok" in outgoing(c, k.clip)));
  const t = c.add({ kind: "text", text: "plain" });
  assert.ok(t.ok);
  assert.ok(!("ok" in outgoing(c, t.clip)));
});

test("send: recognition at send time runs when a recognizer is there; a hit refuses even with the confirm", () => {
  const dir = path.join(tmp(), "clips");
  const { s: capture } = store(null, dir);
  const r = capture.add({ kind: "image", file: PNG, name: "shot.png" });
  assert.ok(r.ok);
  capture.close();
  let calls = 0;
  const later = openClipStore({ dir, open: openDriverSync, recognizeText: () => (calls++, ["key", GHP]) });
  for (const confirmUnchecked of [false, true]) {
    const out = outgoing(later, later.get(r.clip.id)!, { confirmUnchecked });
    assert.ok("ok" in out);
    if ("ok" in out) {
      assert.equal(out.reason, "secret");
      assert.match(out.message, /Nothing was sent/);
    }
  }
  assert.equal(calls, 1, "the second send is refused from the recorded hit, without reading again");
  // A clean result at send time lets a picture not checked at capture go without the confirm.
  const dir2 = path.join(tmp(), "clips");
  const { s: capture2 } = store(null, dir2);
  const r2 = capture2.add({ kind: "image", file: PNG, name: "shot.png" });
  assert.ok(r2.ok);
  const clean = openClipStore({ dir: dir2, open: openDriverSync, recognizeText: () => ["hello"] });
  assert.ok(!("ok" in outgoing(clean, clean.get(r2.clip.id)!)));
  // A recognizer that fails at send time falls back to what the capture recorded.
  const flaky = openClipStore({ dir: dir2, open: openDriverSync, recognizeText: () => null });
  const f = outgoing(flaky, flaky.get(r2.clip.id)!);
  assert.ok("ok" in f && f.reason === "unchecked-image");
});

test("sendClip refuses an unchecked picture before dialing ssh", async () => {
  const { s } = store(null);
  const r = s.add({ kind: "image", file: PNG, name: "shot.png" });
  assert.ok(r.ok);
  const sent = await sendClip({ store: s, clip: r.clip, host: HOST, remote: ON, ssh: { command: path.join(tmp(), "no-such-ssh"), args: [] } });
  assert.equal(sent.ok, false);
  if (!sent.ok) assert.equal(sent.reason, "unchecked-image");
});

const ran = (stdout: string, code = 0): SshRun => ({ code, stdout, stderr: "", timedOut: false, overflow: false });
function loop(far: () => ClipStore | null): Call {
  return async (command: readonly string[], stdin: string) => {
    assert.deepEqual(command, SYNC_COMMAND);
    const r = await serveSync(Readable.from([Buffer.from(stdin)]), { remote: ON, open: far });
    return ran(JSON.stringify(r.ok ? r : { v: 1, ...r }) + "\n", r.ok ? 0 : 2);
  };
}

test("sync: an unchecked picture in a collection stays here (unchecked-image) unless the sync is confirmed", async () => {
  const { s: near } = store(null);
  const { s: far } = store(null);
  const img = near.add({ kind: "image", file: PNG, name: "shot.png" });
  assert.ok(img.ok);
  near.addToCollection(near.createCollection("Shots"), img.clip.id);
  const r = await syncDevice({ store: near, host: HOST, remote: ON, devices: [HOST], call: loop(() => far) });
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal(r.sent.clips, 0);
  assert.deepEqual(r.refused.here.map((x) => x.reason), ["unchecked-image"]);
  assert.equal(far.list({ limit: 10 }).length, 0);
  const ok = await syncDevice({ store: near, host: HOST, remote: ON, devices: [HOST], call: loop(() => far), confirmUnchecked: true });
  assert.ok(ok.ok, JSON.stringify(ok));
  assert.equal(ok.sent.clips, 1);
  assert.equal(far.list({ limit: 10 }).length, 1);
});

test("sync, far side: an unchecked picture is not served; a token found there is refused", async () => {
  const { s: far } = store(null);
  const img = far.add({ kind: "image", file: PNG, name: "shot.png" });
  assert.ok(img.ok);
  const key = `image:${far.get(img.clip.id)!.sha}`;
  far.addToCollection(far.createCollection("Shots"), img.clip.id);
  const ask = async (s: ClipStore) => (await serveSync(Readable.from([Buffer.from(JSON.stringify({ v: 1, step: "clips", clips: [], fetch: [key] }) + "\n")]), { remote: ON, open: () => s })) as ClipsReply;
  const r = await ask(far);
  assert.equal(r.clips.length, 0);
  assert.deepEqual(r.refused.map((x) => x.reason), ["unchecked-image"]);
  far.close();
  const seeing = openClipStore({ dir: far.dir, open: openDriverSync, recognizeText: () => [GHP] });
  const r2 = await ask(seeing);
  assert.equal(r2.clips.length, 0);
  assert.deepEqual(r2.refused.map((x) => x.reason), ["secret"]);
});

test("receive: the receiver's own recognizer applies; a token picture is refused and nothing is kept", async () => {
  const { s, dir } = store(() => ["export GITHUB_TOKEN=" + GHP]);
  const frame = encodeFrame({ kind: "image", bytes: PNG, name: "shot.png", mime: "image/png" }) + "\n";
  const r = await receiveClip(Readable.from([Buffer.from(frame)]), { remote: ON, open: () => s });
  assert.equal(r.ok, false);
  if (!r.ok) assert.equal(r.reason, "secret");
  assert.equal(s.list({ limit: 10 }).length, 0);
  assert.deepEqual(fs.readdirSync(path.join(dir, "blobs")), []);
});

// ---- review findings (step 7.5) ----

test("recognized text over the line or length limit is not a check: the picture stays not checked, at add and at send", () => {
  const many = [...Array.from({ length: 2000 }, (_, i) => `line ${i}`), "export GITHUB_TOKEN=" + GHP];
  const long = ["x".repeat(4100) + " " + GHP];
  for (const lines of [many, long]) {
    const { s } = store(() => lines);
    const r = s.add({ kind: "image", file: PNG, name: "shot.png" });
    assert.ok(r.ok, JSON.stringify(r));
    assert.equal(s.textCheck(r.clip.id), "unchecked");
    const out = outgoing(s, r.clip);
    assert.ok("ok" in out && out.reason === "unchecked-image", JSON.stringify(out));
  }
});

test("a credential found at send time is remembered: with no recognizer later the picture is still refused, also with --yes", () => {
  const dir = path.join(tmp(), "clips");
  const { s: capture } = store(() => [], dir);
  const r = capture.add({ kind: "image", file: PNG, name: "shot.png" });
  assert.ok(r.ok);
  assert.equal(capture.textCheck(r.clip.id), "checked");
  const twin = capture.add({ kind: "image", file: PNG, name: "shot.png", sourceApp: "com.other.app" });
  assert.ok(twin.ok && twin.clip.id !== r.clip.id);
  const seeing = openClipStore({ dir, open: openDriverSync, recognizeText: () => [GHP] });
  const hit = outgoing(seeing, seeing.get(r.clip.id)!);
  assert.ok("ok" in hit && hit.reason === "secret");
  for (const rec of [null, () => null] as (Recognizer | null)[]) {
    const blind = openClipStore({ dir, open: openDriverSync, recognizeText: rec });
    for (const id of [r.clip.id, twin.clip.id])
      for (const confirmUnchecked of [false, true]) {
        const out = outgoing(blind, blind.get(id)!, { confirmUnchecked });
        assert.ok("ok" in out && out.reason === "secret", `${id} ${confirmUnchecked}: ${JSON.stringify(out)}`);
      }
    assert.equal(blind.textCheck(r.clip.id), "secret");
  }
});

/** An ISO media file whose major brand is generic and whose image brand is only a compatible one. */
const isoFile = (major: string, compatible: string[]) => {
  const size = 16 + 4 * compatible.length;
  const head = Buffer.alloc(8);
  head.writeUInt32BE(size, 0);
  head.write("ftyp", 4, "latin1");
  return new Uint8Array(Buffer.concat([head, Buffer.from(major, "latin1"), Buffer.alloc(4), Buffer.from(compatible.join(""), "latin1"), Buffer.from([1, 2, 3])]));
};

test("a HEIF whose image brand is only a compatible brand is a picture, also as data.bin with no type", () => {
  const heif = isoFile("iso8", ["iso8", "mif1", "heic"]);
  const { s } = store(() => [GHP]);
  const r = s.add({ kind: "file", file: heif, name: "data.bin" });
  assert.equal(r.ok, false);
  if (!r.ok) assert.equal(r.reason, "secret");
  const { s: blind } = store(null);
  const k = blind.add({ kind: "file", file: heif, name: "data.bin" });
  assert.ok(k.ok);
  assert.equal(blind.textCheck(k.clip.id), "unchecked");
  const out = outgoing(blind, k.clip);
  assert.ok("ok" in out && out.reason === "unchecked-image");
  // A video (no image brand anywhere) stays a file.
  let calls = 0;
  const { s: v } = store(() => (calls++, []));
  assert.ok(v.add({ kind: "file", file: isoFile("isom", ["isom", "iso2", "mp41"]), name: "clip.mp4" }).ok);
  assert.equal(calls, 0);
});

test("the cheap refusals come before recognition: a picture over the file limit or from an ignored app is never read", () => {
  let calls = 0;
  const { s } = store(() => (calls++, []));
  s.settings.set({ limits: { textBytes: 1000, fileBytes: 8 }, ignoreApps: ["com.example.shots"] });
  const big = s.add({ kind: "image", file: PNG, name: "shot.png" });
  assert.equal(big.ok, false);
  if (!big.ok) assert.equal(big.reason, "too-large");
  s.settings.set({ limits: { textBytes: 1000, fileBytes: 1000 } });
  const ignored = s.add({ kind: "image", file: PNG, name: "shot.png", sourceApp: "com.example.shots" });
  assert.equal(ignored.ok, false);
  if (!ignored.ok) assert.equal(ignored.reason, "ignored-app");
  assert.equal(calls, 0);
});

test("a recognition budget bounds the reads: once spent, the rest are kept or sent as not checked", () => {
  let clock = 0;
  let calls = 0;
  const slow: Recognizer = () => {
    calls++;
    clock += 20_000;
    return [];
  };
  const { s } = store(slow);
  const budget = new RecognitionBudget(60_000, 20_000, () => clock);
  const ids: number[] = [];
  for (let i = 0; i < 7; i++) {
    const bytes = new Uint8Array([...PNG, i]);
    const r = s.add({ kind: "image", file: bytes, name: `s${i}.png`, budget });
    assert.ok(r.ok);
    ids.push(r.clip.id);
  }
  assert.equal(calls, 3);
  assert.deepEqual(ids.map((id) => s.textCheck(id)), ["checked", "checked", "checked", "unchecked", "unchecked", "unchecked", "unchecked"]);
  // Spent: a send under the same budget does not read again and falls back to the record.
  const out = outgoing(s, s.get(ids[6]!)!, { budget });
  assert.ok("ok" in out && out.reason === "unchecked-image");
  assert.equal(calls, 3);
});

test("sync: each side's reads are bounded per message, so 7 slow pictures do not outlast the ssh call; the far side answers with all 7 kept", async () => {
  let clock = 0;
  let farCalls = 0;
  const { s: near } = store(() => []);
  const { s: far } = store(() => {
    farCalls++;
    clock += 20_000;
    return [];
  });
  const shots = near.createCollection("Shots");
  for (let i = 0; i < 7; i++) {
    const r = near.add({ kind: "image", file: new Uint8Array([...PNG, 50 + i]), name: `s${i}.png` });
    assert.ok(r.ok);
    near.addToCollection(shots, r.clip.id);
  }
  const call: Call = async (command, stdin) => {
    const started = clock;
    const r = await serveSync(Readable.from([Buffer.from(stdin)]), { remote: ON, open: () => far, budget: new RecognitionBudget(60_000, 20_000, () => clock) });
    assert.ok(clock - started <= 60_000, `the far side read for ${clock - started} ms in one message`);
    return ran(JSON.stringify(r.ok ? r : { v: 1, ...r }) + "\n", r.ok ? 0 : 2);
  };
  const r = await syncDevice({ store: near, host: HOST, remote: ON, devices: [HOST], call });
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal(r.received.clips, 0);
  assert.equal(r.sent.clips, 7);
  assert.equal(far.list({ limit: 20 }).length, 7);
  assert.equal(farCalls, 3);
});
