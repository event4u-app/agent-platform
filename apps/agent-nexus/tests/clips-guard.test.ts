// The clip guard (clips contract "Guard", threat-model rows for add; roadmap
// step 1.3): markers, the ignore list and the shared secret-guard run before a
// byte reaches the disk, and a refusal leaves no file, row, blob or index entry.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

import { CLIP_MARKERS, openClipStore, type ClipStore, type OpenOptions } from "../src/clips/store.js";
import { openDriverSync } from "../src/store/driver.js";

const CORPUS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../../tests/fixtures/secrets");
const read = (dir: string) =>
  fs
    .readdirSync(path.join(CORPUS, dir))
    .filter((f) => f.endsWith(".txt"))
    .sort()
    .map((f) => ({ name: f.slice(0, -4), text: fs.readFileSync(path.join(CORPUS, dir, f), "utf8").replace(/\r\n/g, "\n").split("{{cut}}").join("") }));
const LIMITS = new Set(
  fs
    .readFileSync(path.join(CORPUS, "limits.txt"), "utf8")
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((l) => l.replace(/#.*/, "").trim())
    .filter(Boolean),
);
const FOUND = read("found").filter((f) => !LIMITS.has(f.name));
const CLEAN = read("clean");

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "nx-clipguard-"));

function mk(o: Partial<OpenOptions> = {}): { store: ClipStore; dir: string } {
  const dir = path.join(tmp(), "clips");
  const store = openClipStore({ dir, open: openDriverSync, ...o });
  store.settings.set({ on: true });
  return { store, dir };
}

/** The long word-like runs of a fixture: what would show if any of it reached the disk. */
const needles = (text: string) => [...new Set((text.match(/[A-Za-z0-9+/_=.-]{12,}/g) ?? []).map((n) => n.toLowerCase()))];

/** Every file under `dir` whose bytes hold one of `needles`, case-insensitively (the index lowercases). */
function holding(dir: string, list: readonly string[]): string[] {
  const out: string[] = [];
  const walk = (p: string) => {
    const st = fs.lstatSync(p);
    if (st.isDirectory()) return fs.readdirSync(p).forEach((n) => walk(path.join(p, n)));
    const body = fs.readFileSync(p).toString("latin1").toLowerCase();
    for (const n of list) if (body.includes(n) || path.basename(p).toLowerCase().includes(n)) out.push(`${path.relative(dir, p)}: ${n}`);
  };
  walk(dir);
  return out;
}

test("the corpus is there and the high-confidence set is not empty", () => {
  assert.ok(FOUND.length >= 20, `found ${FOUND.length}`);
  assert.ok(CLEAN.length >= 10);
  for (const f of FOUND) assert.ok(needles(f.text).length > 0, `${f.name} has a needle`);
});

test("every high-confidence found/ fixture is refused as text and leaves nothing on disk", () => {
  const { store, dir } = mk();
  // A clean clip first, so the database, its index and pages exist when the refusals come.
  assert.ok(store.add({ kind: "text", text: "a clean clip" }).ok);
  for (const f of FOUND) {
    const r = store.add({ kind: "text", text: f.text });
    assert.equal(r.ok, false, f.name);
    if (r.ok) continue;
    assert.equal(r.reason, "secret", f.name);
    assert.ok(r.categories && r.categories.length > 0, f.name);
    for (const n of needles(f.text)) assert.ok(!r.message.toLowerCase().includes(n), `${f.name}: the message names the value`);
    assert.match(r.message, /nexus\.clips/);
  }
  store.close();
  assert.deepEqual(holding(dir, FOUND.flatMap((f) => needles(f.text))), []);
  const again = openClipStore({ dir, open: openDriverSync });
  assert.equal(again.list({ limit: 100 }).length, 1);
  for (const f of FOUND) for (const n of needles(f.text).slice(0, 1)) assert.equal(again.search(n).clips.length, 0, `${f.name}: index entry`);
  again.close();
});

test("every high-confidence found/ fixture in a UTF-8 file, or as its name, is refused and leaves no blob", () => {
  const { store, dir } = mk();
  for (const f of FOUND) {
    const src = path.join(tmp(), "pasted.txt");
    fs.writeFileSync(src, f.text);
    const r = store.add({ kind: "file", file: src });
    assert.equal(!r.ok && r.reason, "secret", `${f.name} (path)`);
    const rb = store.add({ kind: "file", file: new TextEncoder().encode(f.text), name: "x.txt" });
    assert.equal(!rb.ok && rb.reason, "secret", `${f.name} (bytes)`);
  }
  const named = FOUND.find((f) => f.name === "github-pat")!;
  const token = named.text.match(/[A-Za-z0-9_]{30,}/)![0];
  const rn = store.add({ kind: "file", file: new Uint8Array([0xff, 0xfe, 0]), name: `${token}.bin` });
  assert.equal(!rn.ok && rn.reason, "secret", "a credential as the file name");
  store.close();
  assert.deepEqual(fs.readdirSync(path.join(dir, "blobs")), []);
  assert.deepEqual(holding(dir, FOUND.flatMap((f) => needles(f.text))), []);
});

test("every clean/ fixture is accepted", () => {
  const { store } = mk();
  for (const f of CLEAN) {
    const r = store.add({ kind: "text", text: f.text });
    assert.equal(r.ok, true, `${f.name}: ${r.ok ? "" : r.message}`);
  }
  assert.equal(store.list({ limit: 100 }).length, CLEAN.length);
  store.close();
});

test("a password-manager copy (concealed marker, formatless password) leaves nothing on disk", () => {
  const { store, dir } = mk();
  const password = "Plumtree-Orbit-Velvet-42";
  const r = store.add({ kind: "text", text: password, markers: ["org.nspasteboard.ConcealedType"], sourceApp: "com.example.unknown" });
  assert.equal(!r.ok && r.reason, "marker");
  assert.ok(!r.ok && !r.message.includes(password));
  for (const m of CLIP_MARKERS) {
    const rm = store.add({ kind: "text", text: password, markers: ["public.utf8-plain-text", m] });
    assert.equal(!rm.ok && rm.reason, "marker", m);
  }
  const rf = store.add({ kind: "file", file: new TextEncoder().encode(password), name: "p.txt", markers: ["org.nspasteboard.TransientType"] });
  assert.equal(!rf.ok && rf.reason, "marker");
  store.close();
  assert.deepEqual(holding(dir, [password.toLowerCase()]), []);
});

test("a clip from an app on the ignore list leaves nothing on disk; the list is the person's", () => {
  const { store, dir } = mk();
  const password = "Quietly-Folded-Lantern-7";
  const r = store.add({ kind: "text", text: password, sourceApp: "com.1password.1password" });
  assert.equal(!r.ok && r.reason, "ignored-app");
  store.settings.set({ ignoreApps: ["com.example.vault"] });
  assert.equal(store.add({ kind: "text", text: password, sourceApp: "com.example.vault" }).ok, false);
  store.close();
  assert.deepEqual(holding(dir, [password.toLowerCase()]), []);
});

test("the guard fails closed: missing or throwing, every add is refused", () => {
  for (const guard of [null, () => { throw new Error("boom"); }]) {
    const { store, dir } = mk({ guard: guard as never });
    const r = store.add({ kind: "text", text: "harmless words" });
    assert.equal(!r.ok && r.reason, "secret");
    assert.match(!r.ok ? r.message : "", /not working/);
    store.close();
    assert.deepEqual(holding(dir, ["harmless words"]), []);
  }
});

test("a binary file without a credential is stored as a blob", () => {
  const { store, dir } = mk();
  const r = store.add({ kind: "image", file: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0xff, 0x00]), name: "shot.png", mime: "image/png" });
  assert.equal(r.ok, true);
  assert.equal(fs.readdirSync(path.join(dir, "blobs")).length, 1);
  store.close();
});

const PAT = FOUND.find((f) => f.name === "github-pat")!;
const PAT_TOKEN = PAT.text.match(/[A-Za-z0-9_]{30,}/)![0];

function utf16le(text: string, bom: boolean): Uint8Array {
  const body = Buffer.from(text, "utf16le");
  return new Uint8Array(bom ? Buffer.concat([Buffer.from([0xff, 0xfe]), body]) : body);
}

test("a credential as the source app is refused and never stored or echoed", () => {
  const { store, dir } = mk();
  const r = store.add({ kind: "text", text: "harmless words", sourceApp: PAT_TOKEN });
  assert.equal(!r.ok && r.reason, "secret");
  assert.ok(!r.ok && !r.message.includes(PAT_TOKEN));
  const ra = store.add({ kind: "text", text: "harmless words", sourceApp: `agent:${PAT_TOKEN}` });
  assert.equal(!ra.ok && ra.reason, "secret");
  store.close();
  assert.deepEqual(holding(dir, [PAT_TOKEN.toLowerCase()]), []);
});

test("source app, mime and name are checked: a bad source or an over-long name is bad-input, a bad mime is dropped", () => {
  const { store, dir } = mk();
  for (const bad of ["my app", "", ".hidden", "a".repeat(129), "x\u0000y", "com.example/../x", "app;rm -rf"]) {
    const r = store.add({ kind: "text", text: "words", sourceApp: bad });
    assert.equal(!r.ok && r.reason, "bad-input", JSON.stringify(bad));
  }
  const ok = store.add({ kind: "text", text: "words", sourceApp: "agent:claude-code" });
  assert.equal(ok.ok, true);
  const long = store.add({ kind: "file", file: new Uint8Array([1]), name: "n".repeat(256) });
  assert.equal(!long.ok && long.reason, "bad-input");
  const kept = store.add({ kind: "file", file: new Uint8Array([2]), name: "a.png", mime: "image/png" });
  assert.equal(kept.ok && kept.clip.mime, "image/png");
  const dropped = store.add({ kind: "file", file: new Uint8Array([3]), name: "b.png", mime: "image/png; x=\"y\"" });
  assert.equal(dropped.ok && dropped.clip.mime, null);
  store.close();
  assert.equal(fs.readdirSync(path.join(dir, "blobs")).length, 2);
});

test("a UTF-16 file (with or without BOM) or UTF-8 with one bad byte is still scanned, and leaves nothing", () => {
  const { store, dir } = mk();
  const env = `GITHUB_TOKEN=${PAT_TOKEN}\nOTHER=1\n`;
  const be = Buffer.from(utf16le(env, false));
  be.swap16();
  const cases: [string, Uint8Array][] = [
    ["utf-16le with BOM", utf16le(env, true)],
    ["utf-16le without BOM", utf16le(env, false)],
    ["utf-16be with BOM", new Uint8Array(Buffer.concat([Buffer.from([0xfe, 0xff]), be]))],
    ["utf-8 with one invalid byte", new Uint8Array(Buffer.concat([Buffer.from("x\n"), Buffer.from([0xc3, 0x28]), Buffer.from(env)]))],
  ];
  for (const [what, bytes] of cases) {
    const r = store.add({ kind: "file", file: bytes, name: ".env" });
    assert.equal(!r.ok && r.reason, "secret", what);
  }
  store.close();
  assert.deepEqual(fs.readdirSync(path.join(dir, "blobs")), []);
  assert.deepEqual(holding(dir, [PAT_TOKEN.toLowerCase()]), []);
});

const OPENAI = FOUND.find((f) => f.name === "openai-api-key")!;
const OPENAI_KEY = OPENAI.text.match(/sk-[A-Za-z0-9]{20,}/)![0];

test("mime is capped at 100 characters and guarded like the other metadata", () => {
  const { store, dir } = mk();
  const long = store.add({ kind: "file", file: new Uint8Array([4]), name: "c.bin", mime: `application/${"x".repeat(90)}` });
  assert.equal(!long.ok && long.reason, "bad-input");
  const r = store.add({ kind: "file", file: new Uint8Array([5]), name: "d.bin", mime: `application/${OPENAI_KEY}` });
  assert.equal(!r.ok && r.reason, "secret");
  assert.ok(!r.ok && !r.message.includes(OPENAI_KEY));
  const rt = store.add({ kind: "text", text: "harmless words", mime: `text/${OPENAI_KEY}` });
  assert.equal(!rt.ok && rt.reason, "secret");
  store.close();
  assert.deepEqual(fs.readdirSync(path.join(dir, "blobs")), []);
  assert.deepEqual(holding(dir, [OPENAI_KEY.toLowerCase()]), []);
});

test("BOM-less UTF-16 behind a long CJK prefix is still scanned as UTF-16 (LE and BE)", () => {
  const { store, dir } = mk();
  // U+4E2D has no NUL byte in either order, so the first 4 KiB look like nothing but text.
  const text = `${"中".repeat(4000)}\nGITHUB_TOKEN=${PAT_TOKEN}\n`;
  const le = Buffer.from(text, "utf16le");
  const be = Buffer.from(le);
  be.swap16();
  for (const [what, bytes] of [["le", le], ["be", be]] as const) {
    const r = store.add({ kind: "file", file: new Uint8Array(bytes), name: "notes.txt" });
    assert.equal(!r.ok && r.reason, "secret", what);
  }
  store.close();
  assert.deepEqual(fs.readdirSync(path.join(dir, "blobs")), []);
  assert.deepEqual(holding(dir, [PAT_TOKEN.toLowerCase()]), []);
});

test("a credential as a collection name is refused, never echoed, and leaves nothing on disk", () => {
  const { store, dir } = mk();
  const id = store.createCollection("work");
  for (const write of [() => store.createCollection(PAT_TOKEN), () => store.renameCollection(id, `x ${PAT_TOKEN}`)]) {
    assert.throws(write, (e: Error & { reason?: string }) => e.reason === "secret" && !e.message.includes(PAT_TOKEN));
  }
  assert.deepEqual(store.listCollections().map((c) => c.name), ["work"]);
  store.close();
  assert.deepEqual(holding(dir, [PAT_TOKEN.toLowerCase()]), []);
});

test("a missing guard refuses a collection name too", () => {
  const { store } = mk({ guard: null as never });
  assert.throws(() => store.createCollection("work"), (e: Error & { reason?: string }) => e.reason === "secret");
  store.close();
});

/** A token with an ESC inside it: the guard sees no token, the terminal (ESC stripped) gets one. */
const ESC_SPLIT = `token ${PAT_TOKEN.slice(0, 2)}\x1b${PAT_TOKEN.slice(2)}`;

test("a credential split by a control character is refused at add, as the terminal would see it", () => {
  const { store, dir } = mk();
  const r = store.add({ kind: "text", text: ESC_SPLIT });
  assert.equal(!r.ok && r.reason, "secret");
  assert.ok(!r.ok && !r.message.includes(PAT_TOKEN));
  store.close();
  assert.deepEqual(holding(dir, [PAT_TOKEN.slice(2).toLowerCase()]), []);
});

/** Alias-shaped runs of the found/ corpus the guard refuses on their own: the credentials an alias could carry. */
const ALIAS_SHAPED = [
  ...new Set(
    FOUND.flatMap((f) => f.text.match(/[A-Za-z0-9][A-Za-z0-9._-]{11,31}/g) ?? []).filter((t) => /^[A-Za-z0-9][A-Za-z0-9._-]{0,31}$/.test(t) && !/^\d+$/.test(t)),
  ),
];

test("a credential as an alias is refused, never echoed, and leaves nothing on disk", () => {
  const { store, dir } = mk();
  const clip = store.add({ kind: "text", text: "harmless words" });
  assert.ok(clip.ok);
  const secrets = ALIAS_SHAPED.filter((t) => !store.checkOutgoing(t).ok);
  assert.ok(secrets.length > 0, "the corpus has an alias-shaped credential");
  for (const s of secrets) {
    assert.throws(
      () => store.setAlias(s, clip.ok ? clip.clip.id : 0),
      (e: Error & { reason?: string }) => e.reason === "secret" && !e.message.includes(s),
      s.slice(0, 4),
    );
  }
  assert.deepEqual(store.listAliases(), []);
  store.close();
  assert.deepEqual(holding(dir, secrets.map((s) => s.toLowerCase())), []);
});

test("a missing guard refuses an alias too", () => {
  const { store } = mk({ guard: null as never });
  assert.throws(() => store.setAlias("hi", 1), (e: Error & { reason?: string }) => e.reason === "secret");
  store.close();
});
