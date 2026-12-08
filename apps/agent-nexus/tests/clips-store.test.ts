// The clip store (clips contract "Store"; roadmap steps 1.2, 3.1, 3.2, 3.4, spike 0.4).
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { clipsDir, openClips } from "../src/clips-host.js";
import { ClipsBusy, ClipsError, DEFAULT_SETTINGS, openClipStore, type ClipStore, type ClipsDb, type OpenOptions } from "../src/clips/store.js";
import { openDriverSync } from "../src/store/driver.js";

const DAY = 86_400_000;
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "nx-clips-"));
const posix = process.platform !== "win32";

function mk(o: Partial<OpenOptions> & { on?: boolean } = {}): { store: ClipStore; dir: string; clock: { t: number } } {
  const clock = { t: Date.UTC(2026, 11, 1) };
  const dir = path.join(tmp(), "clips");
  const { on = true, ...rest } = o;
  const store = openClipStore({ dir, open: openDriverSync, now: () => clock.t, lockWaitMs: 50, ...rest });
  if (on) store.settings.set({ on: true });
  return { store, dir, clock };
}

function added(r: ReturnType<ClipStore["add"]>) {
  if (!r.ok) assert.fail(`refused: ${r.reason} ${r.message}`);
  return r.clip;
}

const mode = (p: string) => fs.statSync(p).mode & 0o777;

test("spike 0.4: the installed node:sqlite has FTS5", () => {
  const db = openDriverSync(":memory:");
  db.exec("CREATE VIRTUAL TABLE t USING fts5(a)");
  db.run("INSERT INTO t(a) VALUES (?)", "hello clip world");
  assert.equal(db.all("SELECT rowid FROM t WHERE t MATCH ?", '"clip"').length, 1);
  db.close();
  const { store } = mk();
  assert.equal(store.searchMode, "fts");
  store.close();
});

test("folder 0700, database, blobs and settings 0600", { skip: !posix }, () => {
  const { store, dir } = mk();
  const c = added(store.add({ kind: "file", file: new Uint8Array([0, 1, 2, 255]), name: "bytes.bin" }));
  store.close();
  assert.equal(mode(dir), 0o700);
  assert.equal(mode(path.join(dir, "clips.db")), 0o600);
  assert.equal(mode(path.join(dir, "settings.json")), 0o600);
  assert.equal(mode(path.join(dir, "blobs")), 0o700);
  assert.equal(mode(path.join(dir, "blobs", c.sha!)), 0o600);
  for (const f of fs.readdirSync(dir)) if (fs.statSync(path.join(dir, f)).isFile()) assert.equal(mode(path.join(dir, f)), 0o600, f);
});

test("openClips puts the store under $AGENT_SWITCH_HOME/clips", () => {
  const home = process.env.AGENT_SWITCH_HOME!;
  assert.ok(home && home !== path.join(os.homedir(), ".agent-switch"), "tests run with a throw-away root");
  const store = openClips();
  try {
    assert.equal(store.dir, path.join(home, "clips"));
    assert.ok(fs.existsSync(path.join(home, "clips", "clips.db")));
  } finally {
    store.purge();
  }
  assert.equal(fs.existsSync(path.join(home, "clips", "settings.json")), false, "purged: clips are off");
  fs.rmSync(path.join(home, "clips"), { recursive: true, force: true });
});

test("text and file clips round-trip; a file from a path keeps its name", () => {
  const { store } = mk();
  const t = added(store.add({ kind: "text", text: "hello clips", sourceApp: "com.apple.Terminal" }));
  assert.equal(t.text, "hello clips");
  assert.equal(t.bytes, Buffer.byteLength("hello clips"));
  assert.equal(t.sourceApp, "com.apple.Terminal");
  const src = path.join(tmp(), "notes.txt");
  fs.writeFileSync(src, "file body");
  const f = added(store.add({ kind: "file", file: src, mime: "text/plain" }));
  assert.equal(f.name, "notes.txt");
  assert.match(f.sha!, /^[0-9a-f]{64}$/);
  assert.equal(Buffer.from(store.readBlob(f.sha!)).toString("utf8"), "file body");
  assert.deepEqual(store.get(t.id), t);
  assert.deepEqual(store.list({ limit: 10 }).map((c) => c.id), [f.id, t.id]);
  store.close();
});

test("adding identical text again bumps the existing clip", () => {
  const { store, clock } = mk();
  const a = added(store.add({ kind: "text", text: "same" }));
  clock.t += 1000;
  added(store.add({ kind: "text", text: "other" }));
  clock.t += 1000;
  const b = added(store.add({ kind: "text", text: "same" }));
  assert.equal(b.id, a.id);
  assert.equal(b.createdAt, clock.t);
  assert.equal(store.list({ limit: 10 }).length, 2);
  assert.equal(store.list({ limit: 1 })[0]!.id, a.id);
  store.close();
});

test("size caps: text over 1 MB and a file over 20 MB are refused and leave nothing", () => {
  const { store, dir } = mk();
  assert.equal(DEFAULT_SETTINGS.limits.textBytes, 1_048_576);
  assert.equal(DEFAULT_SETTINGS.limits.fileBytes, 20_971_520);
  const big = "a".repeat(1_048_577);
  const r = store.add({ kind: "text", text: big });
  assert.equal(r.ok, false);
  assert.equal(!r.ok && r.reason, "too-large");
  const file = path.join(tmp(), "big.bin");
  fs.writeFileSync(file, Buffer.alloc(20_971_521));
  const rf = store.add({ kind: "file", file });
  assert.equal(!rf.ok && rf.reason, "too-large");
  assert.equal(store.list({ limit: 10 }).length, 0);
  assert.deepEqual(fs.readdirSync(path.join(dir, "blobs")), []);
  assert.ok(added(store.add({ kind: "text", text: "a".repeat(1_048_576) })));
  store.close();
});

test("blob names are sha256 hex only", () => {
  const { store } = mk();
  for (const bad of ["../settings.json", "..", "ABC", "a".repeat(63), "g".repeat(64), `${"a".repeat(64)}/x`, ""]) {
    assert.throws(() => store.readBlob(bad), (e: unknown) => e instanceof ClipsError && e.reason === "bad-blob", bad);
  }
  store.close();
});

test("one writer is SQLite's: a held IMMEDIATE transaction refuses with busy and writes no blob", () => {
  const { store, dir } = mk();
  const raw = openDriverSync(path.join(dir, "clips.db"));
  raw.exec("BEGIN IMMEDIATE");
  try {
    const r = store.add({ kind: "file", file: new TextEncoder().encode("held bytes"), name: "held.txt" });
    assert.equal(!r.ok && r.reason, "busy");
    assert.deepEqual(fs.readdirSync(path.join(dir, "blobs")), [], "no blob while another writer holds the database");
    assert.throws(() => store.star(1, true), ClipsBusy);
    assert.throws(() => store.settings.set({ retentionDays: 2 }), ClipsBusy);
    assert.equal(store.list({ limit: 10 }).length, 0, "reads need no lock");
  } finally {
    raw.exec("COMMIT");
    raw.close();
  }
  assert.ok(added(store.add({ kind: "file", file: new TextEncoder().encode("held bytes"), name: "held.txt" })));
  assert.equal(fs.existsSync(path.join(dir, "writer.lock")), false, "no lock folder: SQLite is the lock");
  store.close();
});

test("two stores on one folder: the second writer waits, then is refused while the first holds the lock", () => {
  const { store: a, dir } = mk();
  const b = openClipStore({ dir, open: openDriverSync, lockWaitMs: 30 });
  let inner: ReturnType<ClipStore["add"]> | undefined;
  a.withWriteLockForTests(() => {
    inner = b.add({ kind: "text", text: "second writer" });
  });
  assert.equal(inner && !inner.ok && inner.reason, "busy");
  assert.ok(added(b.add({ kind: "text", text: "second writer" })));
  a.close();
  b.close();
});

test("retention: old clips go, starred, collected and aliased clips stay, orphan blobs are removed", () => {
  const { store, dir, clock } = mk();
  const old = added(store.add({ kind: "text", text: "old" }));
  const starred = added(store.add({ kind: "text", text: "starred" }));
  const collected = added(store.add({ kind: "text", text: "collected" }));
  const aliased = added(store.add({ kind: "text", text: "aliased" }));
  const file = added(store.add({ kind: "file", file: new TextEncoder().encode("blob body"), name: "b.txt" }));
  store.star(starred.id, true);
  const col = store.createCollection("keep");
  store.addToCollection(col, collected.id);
  store.setAlias("sig", aliased.id);
  clock.t += 29 * DAY;
  assert.equal(store.prune(clock.t), 0);
  clock.t += 2 * DAY;
  const fresh = added(store.add({ kind: "text", text: "fresh" }));
  assert.deepEqual(new Set(store.list({ limit: 50 }).map((c) => c.id)), new Set([starred.id, collected.id, aliased.id, fresh.id]), "the write pruned");
  assert.equal(store.get(old.id), undefined);
  assert.equal(store.get(file.id), undefined);
  assert.deepEqual(fs.readdirSync(path.join(dir, "blobs")), []);
  store.settings.set({ retentionDays: 1 });
  clock.t += 2 * DAY;
  assert.equal(store.prune(clock.t), 1);
  store.close();
});

test("remove deletes the row, its search entry and its blob when no other clip names it", () => {
  const { store, dir } = mk();
  const a = added(store.add({ kind: "file", file: new TextEncoder().encode("shared bytes"), name: "a.txt" }));
  const b = added(store.add({ kind: "file", file: new TextEncoder().encode("shared bytes"), name: "b.txt" }));
  assert.equal(a.sha, b.sha);
  assert.equal(store.remove(a.id), true);
  assert.deepEqual(fs.readdirSync(path.join(dir, "blobs")), [b.sha]);
  assert.equal(store.remove(b.id), true);
  assert.deepEqual(fs.readdirSync(path.join(dir, "blobs")), []);
  assert.equal(store.search("shared").clips.length, 0);
  assert.equal(store.remove(9999), false);
  store.close();
});

test("starred filter and markUsed", () => {
  const { store, clock } = mk();
  const a = added(store.add({ kind: "text", text: "one" }));
  added(store.add({ kind: "text", text: "two" }));
  store.star(a.id, true);
  assert.deepEqual(store.list({ limit: 10, starred: true }).map((c) => c.id), [a.id]);
  clock.t += 5;
  store.markUsed(a.id);
  assert.equal(store.get(a.id)!.lastUsedAt, clock.t);
  store.star(a.id, false);
  assert.equal(store.list({ limit: 10, starred: true }).length, 0);
  store.close();
});

test("collections: create, list, rename, add, filter, remove, delete", () => {
  const { store } = mk();
  const a = added(store.add({ kind: "text", text: "alpha" }));
  const b = added(store.add({ kind: "text", text: "beta" }));
  const id = store.createCollection("Snippets");
  assert.throws(() => store.createCollection("Snippets"), ClipsError);
  assert.throws(() => store.createCollection("  "), ClipsError);
  store.addToCollection(id, a.id);
  store.addToCollection(id, b.id);
  store.addToCollection(id, b.id);
  assert.deepEqual(store.listCollections(), [{ id, name: "Snippets", count: 2 }]);
  store.renameCollection(id, "Kept");
  assert.equal(store.listCollections()[0]!.name, "Kept");
  store.removeFromCollection(id, a.id);
  assert.deepEqual(store.list({ limit: 10, collection: id }).map((c) => c.id), [b.id]);
  store.deleteCollection(id);
  assert.deepEqual(store.listCollections(), []);
  assert.ok(store.get(b.id), "deleting a collection keeps its clips");
  store.close();
});

test("aliases: unique short names that resolve to a clip", () => {
  const { store } = mk();
  const a = added(store.add({ kind: "text", text: "alpha" }));
  const b = added(store.add({ kind: "text", text: "beta" }));
  store.setAlias("sig", a.id);
  assert.equal(store.resolveAlias("sig")!.id, a.id);
  store.setAlias("sig", b.id);
  assert.equal(store.resolveAlias("sig")!.id, b.id);
  assert.deepEqual(store.listAliases(), [{ name: "sig", clipId: b.id }]);
  for (const bad of ["", "has space", "../x", "x".repeat(33)]) assert.throws(() => store.setAlias(bad, a.id), ClipsError, bad);
  assert.throws(() => store.setAlias("ghost", 9999), ClipsError);
  assert.equal(store.removeAlias("sig"), true);
  assert.equal(store.resolveAlias("sig"), undefined);
  store.close();
});

test("paste stack: next() hands out clips oldest-first", () => {
  const { store } = mk();
  const ids = ["first", "second", "third"].map((t) => added(store.add({ kind: "text", text: t })).id);
  store.pushStack(ids);
  assert.deepEqual(store.listStack().map((c) => c.text), ["first", "second", "third"]);
  assert.equal(store.nextStack()!.text, "first");
  assert.equal(store.nextStack()!.text, "second");
  store.remove(ids[2]!);
  assert.equal(store.nextStack(), undefined, "a removed clip leaves the stack");
  store.pushStack([ids[0]!]);
  store.clearStack();
  assert.deepEqual(store.listStack(), []);
  assert.throws(() => store.pushStack([9999]), ClipsError);
  store.close();
});

test("search: ranked FTS over text and file name, user input is a quoted phrase, never syntax", () => {
  const { store } = mk();
  const a = added(store.add({ kind: "text", text: "deploy the staging server tonight" }));
  added(store.add({ kind: "text", text: "lunch order" }));
  const f = added(store.add({ kind: "file", file: new Uint8Array([1, 2, 3]), name: "staging-report.pdf" }));
  const r = store.search("staging");
  assert.equal(r.mode, "fts");
  assert.deepEqual(new Set(r.clips.map((c) => c.id)), new Set([a.id, f.id]));
  assert.deepEqual(store.search("staging server").clips.map((c) => c.id), [a.id]);
  for (const q of [`" OR *`, `*`, `staging OR lunch`, `NEAR(a b)`, `"`, `a:b`, `-lunch`, `'); DROP TABLE clips; --`, ``, `   `]) {
    const hits = store.search(q).clips;
    assert.ok(hits.length < 3, `${JSON.stringify(q)} returned everything`);
  }
  assert.equal(store.search("staging OR lunch").clips.length, 0);
  assert.equal(store.list({ limit: 10 }).length, 3, "the table is still there");
  store.close();
});

test("search falls back to LIKE without FTS5 and says so", () => {
  const { store } = mk({ fts: false });
  assert.equal(store.searchMode, "like");
  added(store.add({ kind: "text", text: "100% done_now" }));
  added(store.add({ kind: "text", text: "1000 done" }));
  const r = store.search("100%");
  assert.equal(r.mode, "like");
  assert.equal(r.clips.length, 1);
  assert.equal(store.search("_").clips.length, 1);
  store.close();
});

test("settings: defaults, validation, persisted 0600", () => {
  const { store, dir } = mk({ on: false });
  const s = store.settings.get();
  assert.equal(s.on, false);
  assert.equal(s.retentionDays, 30);
  assert.ok(s.ignoreApps.includes("com.agilebits.onepassword7"));
  store.settings.set({ on: true, ignoreApps: ["com.example.vault"] });
  assert.equal(store.settings.get().on, true);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, "settings.json"), "utf8")).ignoreApps, ["com.example.vault"]);
  for (const bad of [{ retentionDays: 0 }, { retentionDays: 1.5 }, { ignoreApps: [1] }, { on: "yes" }, { limits: { textBytes: -1, fileBytes: 10 } }, { limits: { textBytes: 2_000_000, fileBytes: 10 } }]) {
    assert.throws(() => store.settings.set(bad as never), ClipsError, JSON.stringify(bad));
  }
  fs.writeFileSync(path.join(dir, "settings.json"), "{not json");
  assert.equal(store.settings.get().retentionDays, 30, "a broken file reads as the defaults");
  store.close();
});

test("purge empties the store in place: an empty database, no blobs, no settings, the folder stays", () => {
  const { store, dir } = mk();
  const c = added(store.add({ kind: "file", file: new Uint8Array([9]), name: "x" }));
  const t = added(store.add({ kind: "text", text: "kept text" }));
  store.setAlias("a1", t.id);
  store.addToCollection(store.createCollection("col"), c.id);
  store.pushStack([t.id]);
  store.purge();
  assert.throws(() => store.list({ limit: 1 }), (e: unknown) => e instanceof ClipsError && e.reason === "closed", "the purging handle is closed");
  assert.equal(fs.existsSync(path.join(dir, "clips.db")), true);
  assert.deepEqual(fs.readdirSync(path.join(dir, "blobs")), []);
  assert.equal(fs.existsSync(path.join(dir, "settings.json")), false);
  const raw = openDriverSync(path.join(dir, "clips.db"));
  for (const table of ["clips", "collections", "collection_clips", "aliases", "stack", "clips_fts"])
    assert.equal(Number(raw.get<{ n: number }>(`SELECT count(*) AS n FROM ${table}`)!.n), 0, table);
  raw.close();
});

test("an add after another store purged is refused off and turns nothing back on", () => {
  const { store: a, dir } = mk();
  const b = openClipStore({ dir, open: openDriverSync });
  b.purge();
  const r = a.add({ kind: "text", text: "in flight" });
  assert.equal(!r.ok && r.reason, "off");
  const rf = a.add({ kind: "file", file: new TextEncoder().encode("in flight"), name: "f.txt" });
  assert.equal(!rf.ok && rf.reason, "off");
  assert.equal(fs.existsSync(path.join(dir, "settings.json")), false, "no settings file came back");
  assert.deepEqual(fs.readdirSync(path.join(dir, "blobs")), []);
  assert.deepEqual(a.list({ limit: 10 }), []);
  a.close();
});

test("add re-reads the settings under the write: off, ignore list and limits set by another store apply", () => {
  const { store: a, dir } = mk();
  const b = openClipStore({ dir, open: openDriverSync });
  b.settings.set({ on: false });
  const off = a.add({ kind: "text", text: "after off" });
  assert.equal(!off.ok && off.reason, "off");
  b.settings.set({ on: true, ignoreApps: ["com.example.vault"] });
  const ign = a.add({ kind: "text", text: "from the vault", sourceApp: "com.example.vault" });
  assert.equal(!ign.ok && ign.reason, "ignored-app");
  b.settings.set({ limits: { textBytes: 5, fileBytes: 5 } });
  const big = a.add({ kind: "text", text: "123456" });
  assert.equal(!big.ok && big.reason, "too-large");
  const bigFile = a.add({ kind: "file", file: new Uint8Array(6), name: "six.bin" });
  assert.equal(!bigFile.ok && bigFile.reason, "too-large");
  assert.equal(a.list({ limit: 10 }).length, 0);
  assert.deepEqual(fs.readdirSync(path.join(dir, "blobs")), []);
  a.close();
  b.close();
});

test("opening with create: false never creates a missing folder", () => {
  const dir = path.join(tmp(), "clips");
  assert.throws(() => openClipStore({ dir, open: openDriverSync, create: false }), (e: unknown) => e instanceof ClipsError && e.reason === "off");
  assert.equal(fs.existsSync(dir), false);
});

test("dedupe only within one source: another source gets its own clip and leaves the earlier one untouched", () => {
  const { store, clock } = mk();
  const a = added(store.add({ kind: "text", text: "shared words", sourceApp: "com.apple.Terminal" }));
  clock.t += 1000;
  const b = added(store.add({ kind: "text", text: "shared words", sourceApp: "agent:claude-code" }));
  assert.notEqual(b.id, a.id);
  assert.equal(store.get(a.id)!.createdAt, a.createdAt, "the earlier clip's retention is not refreshed");
  clock.t += 1000;
  assert.equal(added(store.add({ kind: "text", text: "shared words", sourceApp: "agent:claude-code" })).id, b.id);
  const n1 = added(store.add({ kind: "text", text: "no source" }));
  assert.equal(added(store.add({ kind: "text", text: "no source" })).id, n1.id, "no source equals no source");
  store.close();
});

test("every write prunes: an old unstarred clip goes after a star, alias, collection, stack or settings change", () => {
  const writes: [string, (s: ClipStore, keep: number) => void][] = [
    ["star", (s, k) => s.star(k, true)],
    ["alias", (s, k) => s.setAlias("k", k)],
    ["collection", (s) => s.createCollection("c")],
    ["stack", (s, k) => s.pushStack([k])],
    ["settings", (s) => s.settings.set({ retentionDays: 30 })],
  ];
  for (const [what, write] of writes) {
    const { store, clock } = mk();
    const old = added(store.add({ kind: "text", text: "old one" }));
    const keep = added(store.add({ kind: "text", text: "keep" }));
    store.star(keep.id, true);
    clock.t += 31 * DAY;
    write(store, keep.id);
    assert.equal(store.get(old.id), undefined, what);
    assert.ok(store.get(keep.id), what);
    store.close();
  }
});

test("FTS: a table with missing rows is rebuilt on open", () => {
  const { store, dir } = mk({ fts: false });
  const c = added(store.add({ kind: "text", text: "backfill me please" }));
  added(store.add({ kind: "file", file: new Uint8Array([7]), name: "backfilled-name.bin" }));
  store.close();
  const again = openClipStore({ dir, open: openDriverSync });
  assert.equal(again.searchMode, "fts");
  assert.deepEqual(again.search("backfill").clips.map((x) => x.id), [c.id]);
  assert.equal(again.search("backfilled").clips.length, 1, "file names are indexed too");
  again.close();
});

test("FTS: only a missing fts5 module means LIKE; any other error is thrown", () => {
  const failing = (message: string) => (file: string): ClipsDb => {
    const db = openDriverSync(file);
    return {
      ...db,
      exec: (sql: string) => {
        if (sql.includes("USING fts5")) throw new Error(message);
        db.exec(sql);
      },
      run: db.run.bind(db),
      all: db.all.bind(db),
      get: db.get.bind(db),
      close: db.close.bind(db),
    } as ClipsDb;
  };
  const { store } = mk({ open: failing("no such module: fts5") });
  assert.equal(store.searchMode, "like");
  store.close();
  assert.throws(() => mk({ open: failing("disk I/O error") }), /disk I\/O error/);
});

test("readBlob refuses a symlink or a non-file in place of a blob", { skip: !posix }, () => {
  const { store, dir } = mk();
  const outside = path.join(tmp(), "secret.txt");
  fs.writeFileSync(outside, "outside the store");
  const link = "a".repeat(64);
  fs.symlinkSync(outside, path.join(dir, "blobs", link));
  assert.throws(() => store.readBlob(link), (e: unknown) => e instanceof ClipsError && e.reason === "bad-blob");
  const sub = "b".repeat(64);
  fs.mkdirSync(path.join(dir, "blobs", sub));
  assert.throws(() => store.readBlob(sub), (e: unknown) => e instanceof ClipsError && e.reason === "bad-blob");
  store.close();
});

test("an alias that is all digits is refused (a digit ref means an id)", () => {
  const { store } = mk();
  const a = added(store.add({ kind: "text", text: "alpha" }));
  for (const bad of ["1", "42", "007"]) assert.throws(() => store.setAlias(bad, a.id), (e: unknown) => e instanceof ClipsError && e.reason === "bad-name", bad);
  store.setAlias("v2", a.id);
  store.close();
});

test("clipsDir resolves the home the way profiles.ts does when AGENT_SWITCH_HOME is unset", () => {
  const saved = { a: process.env.AGENT_SWITCH_HOME, h: process.env.HOME, u: process.env.USERPROFILE };
  try {
    delete process.env.AGENT_SWITCH_HOME;
    delete process.env.HOME;
    delete process.env.USERPROFILE;
    assert.equal(clipsDir(), path.join(os.homedir(), ".agent-switch", "clips"));
  } finally {
    for (const [k, v] of [["AGENT_SWITCH_HOME", saved.a], ["HOME", saved.h], ["USERPROFILE", saved.u]] as const) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
  assert.equal(clipsDir(), path.join(process.env.AGENT_SWITCH_HOME!, "clips"));
});

// ---- review round 2: the commit outcome decides what reaches the disk ----

type Hooks = { failCommit?: () => boolean; afterRollback?: () => void; afterCommit?: () => void };

/** A real database whose COMMIT can be made to fail and whose ROLLBACK can run a step right after it. */
function hooked(h: Hooks) {
  return (file: string): ClipsDb => {
    const db = openDriverSync(file);
    return {
      exec: (sql: string) => {
        if (/^\s*COMMIT\b/i.test(sql) && h.failCommit?.()) throw new Error("injected commit failure");
        db.exec(sql);
        if (/^\s*ROLLBACK\b/i.test(sql)) h.afterRollback?.();
        if (/^\s*COMMIT\b/i.test(sql)) h.afterCommit?.();
      },
      run: db.run.bind(db),
      all: db.all.bind(db),
      get: db.get.bind(db),
      close: db.close.bind(db),
    } as ClipsDb;
  };
}

test("the database runs in WAL mode, so an open reader never makes a COMMIT busy", () => {
  const { store, dir } = mk();
  const reader = openDriverSync(path.join(dir, "clips.db"));
  try {
    assert.equal(String(reader.get<{ journal_mode: string }>("PRAGMA journal_mode")!.journal_mode).toLowerCase(), "wal");
    reader.exec("BEGIN");
    reader.get("SELECT count(*) AS n FROM clips");
    assert.ok(added(store.add({ kind: "text", text: "while a reader holds a snapshot" })));
    reader.exec("COMMIT");
  } finally {
    reader.close();
  }
  store.close();
});

test("a failing COMMIT on rm or prune keeps both the rows and their blobs", () => {
  let fail = false;
  const { store, clock } = mk({ open: hooked({ failCommit: () => fail }) });
  const kept = added(store.add({ kind: "file", file: new TextEncoder().encode("rm bytes"), name: "rm.txt" }));
  fail = true;
  assert.throws(() => store.remove(kept.id), /injected commit failure/);
  fail = false;
  assert.ok(store.get(kept.id), "the row is back");
  assert.equal(Buffer.from(store.readBlob(kept.sha!)).toString("utf8"), "rm bytes", "and so is its blob");
  clock.t += 31 * DAY;
  fail = true;
  assert.throws(() => store.prune(clock.t), /injected commit failure/);
  fail = false;
  assert.ok(store.get(kept.id));
  assert.equal(Buffer.from(store.readBlob(kept.sha!)).toString("utf8"), "rm bytes");
  assert.equal(store.prune(clock.t), 1, "a prune that commits removes it");
  assert.throws(() => store.readBlob(kept.sha!), /ENOENT/);
  store.close();
});

test("a rolled-back add never removes a blob another writer committed in between", () => {
  let fail = false;
  let between: ReturnType<ClipStore["add"]> | undefined;
  const bytes = new TextEncoder().encode("same bytes from two writers");
  const { store: a, dir } = mk({
    open: hooked({
      failCommit: () => fail,
      afterRollback: () => {
        if (between) return;
        fail = false;
        const b = openClipStore({ dir, open: openDriverSync, lockWaitMs: 50 });
        between = b.add({ kind: "file", file: bytes, name: "b.txt" });
        b.close();
      },
    }),
  });
  fail = true;
  assert.throws(() => a.add({ kind: "file", file: bytes, name: "a.txt" }), /injected commit failure/);
  const kept = added(between!);
  assert.equal(Buffer.from(a.readBlob(kept.sha!)).toString("utf8"), "same bytes from two writers", "B's committed clip keeps its blob");
  assert.deepEqual(a.list({ limit: 10 }).map((c) => c.name), ["b.txt"]);
  a.close();
});

test("a rolled-back add removes the blob it made when nothing else names it", () => {
  let fail = false;
  const { store, dir } = mk({ open: hooked({ failCommit: () => fail }) });
  fail = true;
  assert.throws(() => store.add({ kind: "file", file: new TextEncoder().encode("only mine"), name: "m.txt" }), /injected commit failure/);
  fail = false;
  assert.deepEqual(fs.readdirSync(path.join(dir, "blobs")), []);
  store.close();
});

test("a purge whose COMMIT fails keeps rows and blobs together, leaves clips off, and a retry finishes", () => {
  let fail = false;
  const { store, dir } = mk({ open: hooked({ failCommit: () => fail }) });
  const c = added(store.add({ kind: "file", file: new TextEncoder().encode("survives a failed purge"), name: "s.txt" }));
  fail = true;
  assert.throws(() => store.purge(), /injected commit failure/);
  fail = false;
  const again = openClipStore({ dir, open: openDriverSync });
  assert.equal(again.get(c.id)!.name, "s.txt", "the row is still there");
  assert.equal(Buffer.from(again.readBlob(c.sha!)).toString("utf8"), "survives a failed purge", "and so is its blob");
  const r = again.add({ kind: "text", text: "after a failed purge" });
  assert.equal(!r.ok && r.reason, "off", "settings.json went first, so clips are off");
  again.purge();
  assert.deepEqual(fs.readdirSync(path.join(dir, "blobs")), []);
  const raw = openDriverSync(path.join(dir, "clips.db"));
  assert.equal(Number(raw.get<{ n: number }>("SELECT count(*) AS n FROM clips")!.n), 0);
  raw.close();
});

test("purge while another handle is open: that handle refuses off, and after `on` its writes act on the one store", { skip: !posix }, () => {
  const { store: a, dir } = mk();
  added(a.add({ kind: "file", file: new TextEncoder().encode("before purge"), name: "x.txt" }));
  const b = openClipStore({ dir, open: openDriverSync, lockWaitMs: 50 });
  a.purge();
  const r = b.add({ kind: "text", text: "after purge" });
  assert.equal(!r.ok && r.reason, "off");
  const rf = b.add({ kind: "file", file: new TextEncoder().encode("after purge"), name: "y.txt" });
  assert.equal(!rf.ok && rf.reason, "off");
  assert.throws(() => b.settings.set({ on: true }), (e: unknown) => e instanceof ClipsError && e.reason === "off", "a stale handle cannot turn clips back on");
  assert.equal(fs.existsSync(path.join(dir, "settings.json")), false);
  const c = openClipStore({ dir, open: openDriverSync, lockWaitMs: 50 });
  c.settings.set({ on: true });
  const fresh = added(c.add({ kind: "file", file: new TextEncoder().encode("after on"), name: "z.txt" }));
  assert.equal(b.prune(), 0);
  assert.equal(b.remove(9999), false);
  assert.equal(Buffer.from(c.readBlob(fresh.sha!)).toString("utf8"), "after on", "the old handle's sweep keeps the new clip's blob");
  assert.equal(b.get(fresh.id)!.name, "z.txt", "the old handle reads the same database");
  b.settings.set({ retentionDays: 7 });
  assert.equal(c.settings.get().on, true, "the old handle's settings write merged with what is on disk now");
  assert.equal(c.settings.get().retentionDays, 7);
  b.close();
  c.close();
});

test("purge then on yields an empty store", () => {
  const { store, dir } = mk();
  added(store.add({ kind: "text", text: "gone after purge" }));
  store.purge();
  const again = openClipStore({ dir, open: openDriverSync });
  assert.equal(again.settings.get().on, false, "settings start from the defaults");
  assert.equal(again.settings.set({ on: true }).on, true);
  assert.deepEqual(again.list({ limit: 10 }), []);
  assert.equal(again.search("gone").clips.length, 0);
  again.close();
});

test("after purge no byte of a purged clip is left in clips.db, -wal or -shm", () => {
  const marker = "qzxv-purge-marker-7f3a91";
  const { store: a, dir } = mk();
  const b = openClipStore({ dir, open: openDriverSync, lockWaitMs: 50 });
  for (let i = 0; i < 20; i++) added(a.add({ kind: "text", text: `${marker} line ${i} ${"pad ".repeat(50)}` }));
  const f = added(a.add({ kind: "file", file: new TextEncoder().encode("file body"), name: `${marker}.txt` }));
  a.setAlias("m1", f.id);
  a.createCollection(`${marker}-col`);
  const files = ["clips.db", "clips.db-wal", "clips.db-shm"].map((n) => path.join(dir, n));
  const holds = () => files.filter((p) => fs.existsSync(p) && fs.readFileSync(p).includes(marker)).map((p) => path.basename(p));
  assert.notDeepEqual(holds(), [], "the marker is on disk before the purge");
  a.purge();
  assert.deepEqual(holds(), [], "not with the other handle still open");
  b.close();
  assert.deepEqual(holds(), []);
});

test("opening with create: false refuses off when the folder vanishes right before SQLite opens", () => {
  const { store, dir } = mk();
  store.close();
  const vanishing = (file: string) => {
    fs.rmSync(dir, { recursive: true, force: true });
    return openDriverSync(file);
  };
  assert.throws(() => openClipStore({ dir, open: vanishing, create: false }), (e: unknown) => e instanceof ClipsError && e.reason === "off");
  assert.equal(fs.existsSync(dir), false);
});

test("dedupe: false makes a new clip for every add", () => {
  const { store } = mk();
  const a = added(store.add({ kind: "text", text: "said twice", sourceApp: "agent:mcp", dedupe: false }));
  const b = added(store.add({ kind: "text", text: "said twice", sourceApp: "agent:mcp", dedupe: false }));
  assert.notEqual(a.id, b.id);
  const f1 = added(store.add({ kind: "file", file: new TextEncoder().encode("twice"), name: "t.txt", dedupe: false }));
  const f2 = added(store.add({ kind: "file", file: new TextEncoder().encode("twice"), name: "t.txt", dedupe: false }));
  assert.notEqual(f1.id, f2.id);
  assert.equal(f1.sha, f2.sha);
  assert.equal(store.list({ limit: 10 }).length, 4);
  assert.ok([a.id, b.id].includes(added(store.add({ kind: "text", text: "said twice", sourceApp: "agent:mcp" })).id), "the default still dedupes");
  assert.equal(store.list({ limit: 10 }).length, 4);
  store.close();
});

test("a symlink or a wrong-size file at a blob's path is replaced on add", { skip: !posix }, () => {
  const { store, dir } = mk();
  const bytes = new TextEncoder().encode("the real bytes");
  const sha = createHash("sha256").update(bytes).digest("hex");
  const outside = path.join(tmp(), "outside.txt");
  fs.writeFileSync(outside, "outside the store");
  fs.symlinkSync(outside, path.join(dir, "blobs", sha));
  const a = added(store.add({ kind: "file", file: bytes, name: "a.txt" }));
  assert.equal(a.sha, sha);
  assert.equal(Buffer.from(store.readBlob(sha)).toString("utf8"), "the real bytes");
  assert.equal(fs.readFileSync(outside, "utf8"), "outside the store", "the link's target is untouched");
  store.remove(a.id);
  fs.writeFileSync(path.join(dir, "blobs", sha), "short");
  const b = added(store.add({ kind: "file", file: bytes, name: "b.txt" }));
  assert.equal(Buffer.from(store.readBlob(b.sha!)).toString("utf8"), "the real bytes");
  store.close();
});

// ---- review round 3: settings under the lock, blob integrity, the stack and retention ----

test("off publishes its settings before it lets go of the lock: an add right after off's COMMIT is refused off", () => {
  let armed = false;
  let after: ReturnType<ClipStore["add"]> | undefined;
  const { store: a, dir } = mk({
    open: hooked({
      afterCommit: () => {
        if (!armed) return;
        armed = false;
        const b = openClipStore({ dir, open: openDriverSync, lockWaitMs: 50, create: false });
        after = b.add({ kind: "text", text: "slipped in after off" });
        b.close();
      },
    }),
  });
  armed = true;
  a.settings.set({ on: false });
  assert.equal(after && !after.ok && after.reason, "off");
  assert.deepEqual(a.list({ limit: 10 }), []);
  a.close();
});

test("a settings change prunes with the new policy in the same transaction that publishes it", () => {
  const { store, clock } = mk();
  const old = added(store.add({ kind: "text", text: "three days old" }));
  clock.t += 3 * DAY;
  store.settings.set({ retentionDays: 2 });
  assert.equal(store.get(old.id), undefined);
  assert.equal(store.settings.get().retentionDays, 2);
  store.close();
});

test("a settings file renamed into place is the setting: a failed COMMIT keeps it, and the next write prunes by it", () => {
  let fail = false;
  const { store, dir, clock } = mk({ open: hooked({ failCommit: () => fail }) });
  const old = added(store.add({ kind: "text", text: "three days old" }));
  clock.t += 3 * DAY;
  fail = true;
  assert.throws(() => store.settings.set({ retentionDays: 2 }), /injected commit failure/);
  fail = false;
  assert.equal(store.settings.get().retentionDays, 2, "the published file is kept");
  assert.deepEqual(fs.readdirSync(dir).filter((f) => f.endsWith(".tmp")), [], "no temp file left");
  assert.ok(store.get(old.id), "its prune was rolled back with the COMMIT");
  added(store.add({ kind: "text", text: "the next write" }));
  assert.equal(store.get(old.id), undefined, "the next write prunes by the published policy");
  store.close();
});

// ---- review round 4: checkpoint, settings creation, ids, temp files, fts ----

test("purge with another connection holding a read snapshot fails busy: rows are gone, the WAL is cleaned on a later purge", () => {
  const marker = "qzxv-busy-checkpoint-51c2";
  const { store: a, dir } = mk();
  for (let i = 0; i < 10; i++) added(a.add({ kind: "text", text: `${marker} ${i} ${"pad ".repeat(40)}` }));
  const reader = openDriverSync(path.join(dir, "clips.db"));
  reader.exec("BEGIN");
  reader.get("SELECT count(*) AS n FROM clips");
  try {
    assert.throws(
      () => a.purge(),
      (e: unknown) => e instanceof ClipsBusy && /already deleted/.test(e.message) && /purge again/.test(e.message),
    );
  } finally {
    reader.exec("COMMIT");
    reader.close();
  }
  const check = openDriverSync(path.join(dir, "clips.db"));
  assert.equal(Number(check.get<{ n: number }>("SELECT count(*) AS n FROM clips")!.n), 0, "every clip is deleted from the database");
  check.close();
  openClipStore({ dir, open: openDriverSync, lockWaitMs: 50 }).purge();
  const holds = ["clips.db", "clips.db-wal", "clips.db-shm"].filter((n) => fs.existsSync(path.join(dir, n)) && fs.readFileSync(path.join(dir, n)).includes(marker));
  assert.deepEqual(holds, []);
});

test("opening never writes settings.json unless asked: create: false or an unset create after purge leaves it absent", () => {
  const { store, dir } = mk();
  store.purge();
  const quiet = openClipStore({ dir, open: openDriverSync, create: false });
  assert.equal(fs.existsSync(path.join(dir, "settings.json")), false, "create: false wrote nothing");
  assert.equal(quiet.settings.get().on, false, "a missing file reads as the defaults");
  const r = quiet.add({ kind: "text", text: "from a create: false handle" });
  assert.equal(!r.ok && r.reason, "off");
  assert.throws(() => quiet.settings.set({ on: true }), (e: unknown) => e instanceof ClipsError && e.reason === "off", "create: false never writes the file");
  quiet.close();
  const plain = openClipStore({ dir, open: openDriverSync });
  assert.equal(fs.existsSync(path.join(dir, "settings.json")), false, "an open without create wrote nothing");
  plain.close();
  const asked = openClipStore({ dir, open: openDriverSync, create: true });
  assert.equal(fs.existsSync(path.join(dir, "settings.json")), true, "create: true writes it");
  assert.equal(asked.settings.get().on, false);
  asked.close();
});

test("ids are never reused after a purge, so an old `clip rm <id>` cannot remove a new clip", () => {
  const { store, dir } = mk();
  const before = [added(store.add({ kind: "text", text: "one" })).id, added(store.add({ kind: "text", text: "two" })).id];
  const col = store.createCollection("before");
  store.purge();
  const again = openClipStore({ dir, open: openDriverSync });
  again.settings.set({ on: true });
  const after = added(again.add({ kind: "text", text: "new" }));
  assert.ok(after.id > Math.max(...before), `${after.id} > ${Math.max(...before)}`);
  assert.ok(again.createCollection("after") > col);
  assert.equal(again.remove(before[0]!), false);
  assert.ok(again.get(after.id));
  again.close();
});

test("a planted link at a predictable temp name never redirects a settings or blob write", { skip: !posix }, () => {
  const { store, dir } = mk();
  const outside = path.join(tmp(), "outside.txt");
  fs.writeFileSync(outside, "outside");
  const bytes = new TextEncoder().encode("blob through a planted temp");
  fs.symlinkSync(outside, path.join(dir, `settings.json.${process.pid}.tmp`));
  fs.symlinkSync(outside, path.join(dir, "blobs", `.${createHash("sha256").update(bytes).digest("hex")}.${process.pid}.tmp`));
  store.settings.set({ retentionDays: 9 });
  const c = added(store.add({ kind: "file", file: bytes, name: "t.bin" }));
  assert.equal(fs.readFileSync(outside, "utf8"), "outside");
  assert.equal(store.settings.get().retentionDays, 9);
  assert.equal(fs.lstatSync(path.join(dir, "settings.json")).isFile(), true);
  assert.deepEqual(Buffer.from(store.readBlob(c.sha!)), Buffer.from(bytes));
  store.close();
});

test("purge removes leftover settings and blob temp files", () => {
  const { store, dir } = mk();
  fs.writeFileSync(path.join(dir, "settings.json.0f3a9c1d.tmp"), "{}");
  fs.writeFileSync(path.join(dir, "blobs", `.${"c".repeat(64)}.0f3a9c1d.tmp`), "partial");
  store.purge();
  assert.deepEqual(fs.readdirSync(dir).filter((f) => f.startsWith("settings.json")), []);
  assert.deepEqual(fs.readdirSync(path.join(dir, "blobs")), []);
});

test("purge fails when the full-text index cannot be dropped (a SQLite without fts5), and keeps the rows", () => {
  const { store, dir } = mk();
  added(store.add({ kind: "text", text: "indexed with fts5" }));
  store.close();
  const noFts = (file: string): ClipsDb => {
    const db = openDriverSync(file);
    return {
      exec: (sql: string) => {
        if (sql.includes("USING fts5") || /DROP TABLE[^;]*clips_fts/i.test(sql)) throw new Error("no such module: fts5");
        db.exec(sql);
      },
      run: db.run.bind(db),
      all: db.all.bind(db),
      get: db.get.bind(db),
      close: db.close.bind(db),
    } as ClipsDb;
  };
  const s = openClipStore({ dir, open: noFts });
  assert.equal(s.searchMode, "like");
  assert.throws(() => s.purge(), (e: unknown) => e instanceof ClipsError);
  const raw = openDriverSync(path.join(dir, "clips.db"));
  assert.equal(Number(raw.get<{ n: number }>("SELECT count(*) AS n FROM clips")!.n), 1, "nothing was reported purged");
  raw.close();
});

const shaOf = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");

test("a re-add of the same file repairs a missing, short, symlinked or same-size corrupted blob", { skip: !posix }, () => {
  const bytes = new TextEncoder().encode("the bytes that must come back");
  const sha = shaOf(bytes);
  const outside = path.join(tmp(), "outside.txt");
  fs.writeFileSync(outside, "outside");
  const damage: [string, (p: string) => void][] = [
    ["missing", (p) => fs.rmSync(p)],
    ["short", (p) => fs.writeFileSync(p, "short")],
    ["symlinked", (p) => {
      fs.rmSync(p);
      fs.symlinkSync(outside, p);
    }],
    ["same size, other bytes", (p) => fs.writeFileSync(p, Buffer.alloc(bytes.length, 0x41))],
  ];
  for (const [what, hurt] of damage) {
    const { store, dir } = mk();
    const first = added(store.add({ kind: "file", file: bytes, name: "f.bin" }));
    hurt(path.join(dir, "blobs", sha));
    const again = added(store.add({ kind: "file", file: bytes, name: "f.bin" }));
    assert.equal(again.id, first.id, `${what}: a dedupe hit`);
    assert.deepEqual(Buffer.from(store.readBlob(sha)), Buffer.from(bytes), what);
    assert.equal(fs.readFileSync(outside, "utf8"), "outside", `${what}: a link's target is never written`);
    store.close();
  }
});

test("a new clip reuses an existing blob only when its content hashes to its name", () => {
  const { store, dir } = mk();
  const bytes = new TextEncoder().encode("shared content");
  const sha = shaOf(bytes);
  fs.writeFileSync(path.join(dir, "blobs", sha), Buffer.alloc(bytes.length, 0x42));
  const c = added(store.add({ kind: "file", file: bytes, name: "new.bin" }));
  assert.deepEqual(Buffer.from(store.readBlob(c.sha!)), Buffer.from(bytes));
  store.close();
});

test("readBlob refuses a blob whose content does not hash to its name", () => {
  const { store, dir } = mk();
  const bytes = new TextEncoder().encode("original");
  const c = added(store.add({ kind: "file", file: bytes, name: "o.bin" }));
  fs.writeFileSync(path.join(dir, "blobs", c.sha!), "tampered");
  assert.throws(() => store.readBlob(c.sha!), (e: unknown) => e instanceof ClipsError && e.reason === "bad-blob");
  store.close();
});

test("a clip on the paste stack is exempt from retention, and stack next never hands out a clip it pruned", () => {
  const { store, clock } = mk();
  const text = added(store.add({ kind: "text", text: "queued text" }));
  const file = added(store.add({ kind: "file", file: new TextEncoder().encode("queued file"), name: "q.txt" }));
  store.pushStack([text.id, file.id]);
  clock.t += 31 * DAY;
  added(store.add({ kind: "text", text: "a later write prunes" }));
  assert.deepEqual(store.listStack().map((c) => c.id), [text.id, file.id], "still queued after a pruning write");
  const first = store.nextStack()!;
  assert.equal(first.id, text.id);
  assert.ok(store.get(text.id), "the handed-out clip was not pruned by the same transaction");
  const second = store.nextStack()!;
  assert.equal(second.id, file.id);
  assert.equal(Buffer.from(store.readBlob(second.sha!)).toString("utf8"), "queued file", "its blob is still there");
  store.close();
});
