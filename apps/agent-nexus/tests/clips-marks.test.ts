// The editor's marks beside an image clip (clips contract "Marks"; roadmap step 7.2): kept in clips.db with the
// clip, guarded like any other text before a byte reaches the disk, and gone with the clip — rm, prune, purge.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

import { ClipsError, MAX_MARKS_BYTES, openClipStore, tightenModes, type ClipStore, type OpenOptions } from "../src/clips/store.js";
import { openDriverSync } from "../src/store/driver.js";

const DAY = 86_400_000;
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "nx-clipmarks-"));
const posix = process.platform !== "win32";
const CORPUS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../../tests/fixtures/secrets");
/** A fixture credential, put together the way clips-guard.test reads the corpus (CRLF-safe). */
const SECRET = fs.readFileSync(path.join(CORPUS, "found", "github-pat.txt"), "utf8").replace(/\r\n/g, "\n").split("{{cut}}").join("").trim();
const NEEDLE = (SECRET.match(/[A-Za-z0-9_]{20,}/) ?? [""])[0]!;
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);

function mk(o: Partial<OpenOptions> = {}): { store: ClipStore; dir: string; clock: { t: number } } {
  const clock = { t: Date.UTC(2026, 11, 1) };
  const dir = path.join(tmp(), "clips");
  const store = openClipStore({ dir, open: openDriverSync, now: () => clock.t, lockWaitMs: 50, ...o });
  store.settings.set({ on: true });
  return { store, dir, clock };
}

function image(store: ClipStore, name = "shot.png") {
  const r = store.add({ kind: "image", file: PNG, name, mime: "image/png" });
  if (!r.ok) assert.fail(`refused: ${r.reason}`);
  return r.clip;
}

const doc = (text = "look here") => JSON.stringify({ marks: [{ id: "m1", kind: "arrow", color: "#ef4444", width: 4, a: { x: 1, y: 2 }, b: { x: 30, y: 40 } }, { id: "m2", kind: "text", color: "#111111", size: 18, at: { x: 5, y: 6 }, text }], crop: null });

/** Files under `dir` whose bytes hold `needle` (case-insensitive, as the guard test reads the store). */
function holding(dir: string, needle: string): string[] {
  const out: string[] = [];
  const walk = (p: string) => {
    const st = fs.lstatSync(p);
    if (st.isDirectory()) return fs.readdirSync(p).forEach((n) => walk(path.join(p, n)));
    if (fs.readFileSync(p).toString("latin1").toLowerCase().includes(needle.toLowerCase())) out.push(path.relative(dir, p));
  };
  walk(dir);
  return out;
}

const markRows = (dir: string) => {
  const db = openDriverSync(path.join(dir, "clips.db"));
  try {
    return Number(db.get<{ n: number }>("SELECT count(*) AS n FROM marks")!.n);
  } finally {
    db.close();
  }
};

test("marks round-trip with an image clip; a clip without marks reads null", () => {
  const { store } = mk();
  const c = image(store);
  assert.equal(store.getMarks(c.id), null);
  const r = store.setMarks(c.id, doc());
  assert.deepEqual(r, { ok: true, bytes: Buffer.byteLength(doc(), "utf8") });
  assert.deepEqual(JSON.parse(store.getMarks(c.id)!), JSON.parse(doc()));
  assert.equal(store.setMarks(c.id, doc("moved")).ok, true, "a second save replaces the first");
  assert.equal(JSON.parse(store.getMarks(c.id)!).marks[1].text, "moved");
  assert.equal(store.clearMarks(c.id), true);
  assert.equal(store.getMarks(c.id), null);
  assert.equal(store.clearMarks(c.id), false);
  store.close();
});

test("a file clip with an image type or name takes marks; text and other files do not", () => {
  const { store } = mk();
  const f = store.add({ kind: "file", file: PNG, name: "drop.png", mime: "image/png" });
  assert.ok(f.ok);
  assert.equal(store.setMarks(f.clip.id, doc()).ok, true);
  const named = store.add({ kind: "file", file: new Uint8Array([...PNG, 7]), name: "Screenshot 2026-12-08.PNG" });
  assert.ok(named.ok);
  assert.equal(store.setMarks(named.clip.id, doc()).ok, true, "`clip add --file` sets no type; the name says image");
  const t = store.add({ kind: "text", text: "plain words" });
  assert.ok(t.ok);
  const r = store.setMarks(t.clip.id, doc());
  assert.equal(r.ok, false);
  assert.equal(!r.ok && r.reason, "not-image");
  const pdf = store.add({ kind: "file", file: new TextEncoder().encode("%PDF-1.7"), name: "a.pdf", mime: "application/pdf" });
  assert.ok(pdf.ok);
  assert.equal(store.setMarks(pdf.clip.id, doc()).ok, false);
  assert.throws(() => store.setMarks(9999, doc()), (e: unknown) => e instanceof ClipsError && e.reason === "not-found");
  store.close();
});

test("a text mark holding a credential is refused and leaves no byte on disk", () => {
  assert.ok(NEEDLE.length >= 20, "the fixture has a long run");
  const { store, dir } = mk();
  const c = image(store);
  assert.equal(store.setMarks(c.id, doc("before")).ok, true);
  const r = store.setMarks(c.id, doc(`token ${SECRET}`));
  assert.equal(r.ok, false);
  assert.equal(!r.ok && r.reason, "secret");
  assert.ok(!r.ok && r.categories && r.categories.length > 0);
  assert.ok(!r.ok && !r.message.includes(NEEDLE), "the message names the category, never the value");
  assert.equal(JSON.parse(store.getMarks(c.id)!).marks[1].text, "before", "the earlier marks stay");
  store.close();
  assert.deepEqual(holding(dir, NEEDLE), []);
});

test("a credential hidden in a key, an escape or a nested value is found too", () => {
  const { store, dir } = mk();
  const c = image(store);
  const esc = JSON.stringify(SECRET).slice(1, -1).replace(/[a-z]/g, (ch) => `\\u00${ch.charCodeAt(0).toString(16)}`);
  const escaped = `{"marks":[],"crop":null,"note":"${esc}"}`;
  assert.equal(JSON.parse(escaped).note, SECRET);
  for (const body of [JSON.stringify({ marks: [], crop: null, [SECRET]: 1 }), escaped, JSON.stringify({ marks: [{ deep: [{ text: SECRET }] }], crop: null })]) {
    const r = store.setMarks(c.id, body);
    assert.equal(!r.ok && r.reason, "secret", body.slice(0, 40));
  }
  store.close();
  assert.deepEqual(holding(dir, NEEDLE), []);
});

test("too large, not a JSON object, or clips off: refused, nothing written", () => {
  const { store, dir } = mk();
  const c = image(store);
  const big = JSON.stringify({ marks: [], crop: null, pad: "x".repeat(MAX_MARKS_BYTES) });
  const tooBig = store.setMarks(c.id, big);
  assert.equal(!tooBig.ok && tooBig.reason, "too-large");
  for (const bad of ["not json", "[]", "null", "42", '"s"']) {
    const r = store.setMarks(c.id, bad);
    assert.equal(!r.ok && r.reason, "bad-input", bad);
  }
  store.settings.set({ on: false });
  const off = store.setMarks(c.id, doc("while off qzv-off-marker"));
  assert.equal(!off.ok && off.reason, "off");
  assert.equal(store.clearMarks(c.id), false, "clearing works while off; there was nothing to clear");
  store.close();
  assert.equal(markRows(dir), 0);
  assert.deepEqual(holding(dir, "qzv-off-marker"), []);
});

test("rm and prune take the marks with the clip", () => {
  const { store, dir, clock } = mk();
  const a = image(store, "a.png");
  const b = store.add({ kind: "image", file: new Uint8Array([...PNG, 9]), name: "b.png", mime: "image/png" });
  assert.ok(b.ok);
  assert.equal(store.setMarks(a.id, doc()).ok, true);
  assert.equal(store.setMarks(b.clip.id, doc()).ok, true);
  assert.equal(markRows(dir), 2);
  store.remove(a.id);
  assert.equal(markRows(dir), 1);
  clock.t += 31 * DAY;
  assert.equal(store.prune(), 1);
  assert.equal(markRows(dir), 0);
  store.close();
});

test("after purge no byte of a mark is left in clips.db, -wal or -shm", () => {
  const marker = "qzxv-marks-purge-7f3a91";
  const { store: a, dir } = mk();
  const b = openClipStore({ dir, open: openDriverSync, lockWaitMs: 50 });
  for (let i = 0; i < 5; i++) {
    const c = image(a, `s${i}.png`);
    assert.equal(a.setMarks(c.id, doc(`${marker} ${i} ${"pad ".repeat(80)}`)).ok, true);
  }
  const files = ["clips.db", "clips.db-wal", "clips.db-shm"].map((n) => path.join(dir, n));
  const holds = () => files.filter((p) => fs.existsSync(p) && fs.readFileSync(p).includes(marker)).map((p) => path.basename(p));
  assert.notDeepEqual(holds(), [], "the marker is on disk before the purge");
  a.purge();
  assert.deepEqual(holds(), []);
  b.close();
  assert.deepEqual(holds(), []);
  assert.equal(markRows(dir), 0);
});

test("a store made before marks existed gets the table on open", () => {
  const dir = path.join(tmp(), "clips");
  const first = openClipStore({ dir, open: openDriverSync });
  first.settings.set({ on: true });
  const c = image(first);
  first.close();
  const db = openDriverSync(path.join(dir, "clips.db"));
  db.exec("DROP TABLE marks");
  db.close();
  const again = openClipStore({ dir, open: openDriverSync });
  assert.equal(again.getMarks(c.id), null);
  assert.equal(again.setMarks(c.id, doc()).ok, true);
  again.close();
});

test("clips.db stays 0600 with marks in it", { skip: !posix }, () => {
  const { store, dir } = mk();
  const c = image(store);
  assert.equal(store.setMarks(c.id, doc()).ok, true);
  store.close();
  assert.equal(fs.statSync(dir).mode & 0o777, 0o700);
  for (const f of fs.readdirSync(dir)) if (fs.statSync(path.join(dir, f)).isFile()) assert.equal(fs.statSync(path.join(dir, f)).mode & 0o777, 0o600, f);
});

// ---- `agent-nexus clip marks …` through the built CLI, against a throw-away AGENT_SWITCH_HOME ----

const CLI = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../dist/index.js");
const built = { skip: fs.existsSync(CLI) ? false : "run `npm run build` first (dist/index.js missing)" };

function cliFixture() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "asw-clipmarks-cli-"));
  const home = path.join(base, "home");
  fs.mkdirSync(home);
  const run = (args: string[], input?: string) => {
    const r = spawnSync(process.execPath, [CLI, "clip", ...args], { encoding: "utf8", input, env: { ...process.env, AGENT_SWITCH_HOME: home, HOME: home, USERPROFILE: home, NO_COLOR: "1" } });
    return { status: r.status, stdout: r.stdout, stderr: r.stderr, json: () => JSON.parse(r.stdout) };
  };
  return { base, home, clips: path.join(home, "clips"), run };
}

test("clip marks get|set|clear --json: the shapes the app reads", built, () => {
  const f = cliFixture();
  assert.equal(f.run(["on", "--json"]).status, 0);
  const png = path.join(f.base, "shot.png");
  fs.writeFileSync(png, PNG);
  const id = f.run(["add", "--file", png, "--json"]).json().clip.id as number;
  assert.deepEqual(f.run(["marks", "get", String(id), "--json"]).json(), { v: 1, ok: true, id, marks: null });
  // One line on stdin, as the app writes it (it cannot close the pipe); what follows the line is not read.
  const set = f.run(["marks", "set", String(id), "--stdin", "--json"], `${doc()}\nnot read`);
  assert.equal(set.status, 0, set.stderr);
  assert.deepEqual(set.json(), { v: 1, ok: true, id, bytes: Buffer.byteLength(doc(), "utf8") });
  assert.deepEqual(f.run(["marks", "get", String(id), "--json"]).json(), { v: 1, ok: true, id, marks: JSON.parse(doc()) });
  assert.deepEqual(f.run(["marks", "clear", String(id), "--json"]).json(), { v: 1, ok: true, id, cleared: true });
  assert.equal(f.run(["marks", "get", String(id), "--json"]).json().marks, null);
});

test("clip marks set: a credential is refused (exit 2, category only), nothing written; other refusals", built, () => {
  const f = cliFixture();
  f.run(["on", "--json"]);
  const png = path.join(f.base, "shot.png");
  fs.writeFileSync(png, PNG);
  const id = String(f.run(["add", "--file", png, "--json"]).json().clip.id);
  const r = f.run(["marks", "set", id, "--stdin", "--json"], `${doc(`see ${SECRET}`)}\n`);
  assert.equal(r.status, 2);
  const j = r.json();
  assert.equal(j.ok, false);
  assert.equal(j.reason, "secret");
  assert.ok(Array.isArray(j.categories) && j.categories.length > 0);
  assert.ok(!r.stdout.includes(NEEDLE) && !r.stderr.includes(NEEDLE));
  assert.deepEqual(holding(f.clips, NEEDLE), []);
  assert.equal(f.run(["marks", "set", id, "--stdin", "--json"], "nope\n").json().reason, "bad-input");
  assert.equal(f.run(["marks", "set", id, "--json"]).status, 2, "--stdin is required: marks never ride on argv");
  const text = String(f.run(["add", "--stdin", "--json"], "words").json().clip.id);
  assert.equal(f.run(["marks", "set", text, "--stdin", "--json"], `${doc()}\n`).json().reason, "not-image");
  const missing = f.run(["marks", "get", "999", "--json"]);
  assert.equal(missing.status, 1);
  assert.equal(missing.json().reason, "not-found");
});

test("clip marks: reads create nothing; purge leaves none", built, () => {
  const f = cliFixture();
  assert.equal(f.run(["marks", "get", "1", "--json"]).status, 1);
  assert.equal(fs.existsSync(f.clips), false, "a read never creates the store");
  f.run(["on", "--json"]);
  const png = path.join(f.base, "shot.png");
  fs.writeFileSync(png, PNG);
  const id = String(f.run(["add", "--file", png, "--json"]).json().clip.id);
  assert.equal(f.run(["marks", "set", id, "--stdin", "--json"], `${doc("qzv-cli-purge-marker")}\n`).status, 0);
  assert.equal(f.run(["purge", "--yes", "--json"]).status, 0);
  assert.deepEqual(holding(f.clips, "qzv-cli-purge-marker"), []);
  assert.equal(f.run(["marks", "get", id, "--json"]).status, 1);
});

// ---- review round (findings 1, 2, 5, 6) ----

test("a repeated key whose earlier value holds a credential: the guarded value is what is kept, no byte of it on disk", () => {
  const { store, dir } = mk();
  const c = image(store);
  // JSON.parse keeps the last "note"; the raw text still carries the first one.
  const body = `{"marks":[],"crop":null,"note":${JSON.stringify(SECRET)},"note":"fine"}`;
  assert.equal(JSON.parse(body).note, "fine");
  const r = store.setMarks(c.id, body);
  if (r.ok) assert.equal(store.getMarks(c.id)!.includes(NEEDLE), false, "the kept doc is what was guarded");
  else assert.equal(r.reason, "secret");
  store.close();
  for (const f of ["clips.db", "clips.db-wal", "clips.db-shm"]) {
    const p = path.join(dir, f);
    if (fs.existsSync(p)) assert.equal(fs.readFileSync(p).toString("latin1").includes(NEEDLE), false, f);
  }
  assert.deepEqual(holding(dir, NEEDLE), []);
});

test("marks saved on an image clip past retention: the clip is pruned in that write, the reply is not-found, not ok", () => {
  const { store, dir, clock } = mk();
  const c = image(store);
  clock.t += 31 * DAY;
  assert.throws(() => store.setMarks(c.id, doc()), (e: unknown) => e instanceof ClipsError && e.reason === "not-found");
  store.close();
  assert.equal(markRows(dir), 0);
});

test("tightenModes: the write path brings a loosened folder and database back to 0700/0600", { skip: posix ? false : "POSIX modes; the win32 branch is asserted in the next test" }, () => {
  const { store, dir } = mk();
  const c = image(store);
  store.close();
  fs.chmodSync(dir, 0o755);
  fs.chmodSync(path.join(dir, "blobs"), 0o755);
  fs.chmodSync(path.join(dir, "clips.db"), 0o644);
  const again = openClipStore({ dir, open: openDriverSync, create: false, lockWaitMs: 50 });
  assert.equal(again.setMarks(c.id, doc()).ok, true);
  again.close();
  assert.equal(fs.statSync(dir).mode & 0o777, 0o700);
  assert.equal(fs.statSync(path.join(dir, "blobs")).mode & 0o777, 0o700);
  for (const f of ["clips.db", "clips.db-wal", "clips.db-shm"]) {
    const p = path.join(dir, f);
    if (fs.existsSync(p)) assert.equal(fs.statSync(p).mode & 0o777, 0o600, f);
  }
});

test("tightenModes on win32 changes nothing (Windows has no POSIX modes; the folder's ACL is the user's)", () => {
  const dir = path.join(tmp(), "clips");
  fs.mkdirSync(path.join(dir, "blobs"), { recursive: true });
  fs.writeFileSync(path.join(dir, "clips.db"), "");
  fs.chmodSync(dir, 0o755);
  fs.chmodSync(path.join(dir, "clips.db"), 0o644);
  const before = [dir, path.join(dir, "clips.db")].map((p) => fs.statSync(p).mode);
  assert.equal(tightenModes(dir, "win32"), false);
  assert.deepEqual([dir, path.join(dir, "clips.db")].map((p) => fs.statSync(p).mode), before);
});

/** A marks doc of exactly `size` UTF-8 bytes, already in JSON.stringify's form. */
const docOf = (size: number) => {
  const head = JSON.stringify({ marks: [], crop: null, pad: "" });
  return JSON.stringify({ marks: [], crop: null, pad: "x".repeat(size - Buffer.byteLength(head, "utf8")) });
};

test("clip marks set: a doc exactly at the limit is kept with LF and with CRLF; one byte over is too-large", built, () => {
  const f = cliFixture();
  f.run(["on", "--json"]);
  const png = path.join(f.base, "shot.png");
  fs.writeFileSync(png, PNG);
  const id = String(f.run(["add", "--file", png, "--json"]).json().clip.id);
  const at = docOf(MAX_MARKS_BYTES);
  assert.equal(Buffer.byteLength(at, "utf8"), MAX_MARKS_BYTES);
  for (const eol of ["\n", "\r\n"]) {
    const r = f.run(["marks", "set", id, "--stdin", "--json"], `${at}${eol}`);
    assert.equal(r.status, 0, `${JSON.stringify(eol)}: ${r.stdout}${r.stderr}`);
    assert.equal(r.json().bytes, MAX_MARKS_BYTES);
  }
  for (const eol of ["\n", "\r\n"]) {
    const r = f.run(["marks", "set", id, "--stdin", "--json"], `${docOf(MAX_MARKS_BYTES + 1)}${eol}`);
    assert.equal(r.json().reason, "too-large", JSON.stringify(eol));
  }
});

test("agent-nexus --help lists clip marks get|set|clear", built, () => {
  const f = cliFixture();
  const r = spawnSync(process.execPath, [CLI, "--help"], { encoding: "utf8", env: { ...process.env, AGENT_SWITCH_HOME: f.home, HOME: f.home, USERPROFILE: f.home, NO_COLOR: "1" } });
  assert.match(r.stdout, /agent-nexus clip marks get\|set\|clear <ID\|ALIAS>/);
});
