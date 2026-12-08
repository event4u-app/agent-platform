// Collections merged by an operation log (clips contract § "Devices and collection merge (C9)",
// roadmap step 4.5): the pure merge, its convergence under every order, and the log the store
// writes in the same transaction as the collection change it records.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";

import { mergeOps, parseOp, uidForName, type Op } from "../src/clips/oplog.js";
import { openClipStore, type ClipStore } from "../src/clips/store.js";
import { openDriverSync } from "../src/store/driver.js";

const CORPUS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../../tests/fixtures/secrets");
const SECRET = fs.readFileSync(path.join(CORPUS, "found", "anthropic-api-key.txt"), "utf8").replace(/\r\n/g, "\n").split("{{cut}}").join("").trim();
const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const key = (text: string) => `text:${sha(text)}`;
const A = "a".repeat(16);
const B = "b".repeat(16);
const U1 = uidForName("Work");
const U2 = uidForName("Home");

function permutations<T>(xs: T[]): T[][] {
  if (xs.length <= 1) return [xs];
  return xs.flatMap((x, i) => permutations([...xs.slice(0, i), ...xs.slice(i + 1)]).map((p) => [x, ...p]));
}

function convergesInEveryOrder(ops: Op[]): ReturnType<typeof mergeOps> {
  const first = mergeOps(ops);
  for (const p of permutations(ops)) assert.deepEqual(mergeOps(p), first, "the merge depends on order");
  // A duplicated op (sent twice) changes nothing.
  assert.deepEqual(mergeOps([...ops, ...ops]), first);
  return first;
}

// ---- the pure merge ----

test("a collection's uid comes from its name, so the same name on two machines is one collection", () => {
  assert.match(U1, /^[0-9a-f]{32}$/);
  assert.equal(uidForName("Work"), U1);
  assert.notEqual(uidForName("Work"), uidForName("work"));
});

test("creates and adds from two devices converge in every order", () => {
  const ops: Op[] = [
    { d: A, s: 1, t: 100, o: "create", c: U1, n: "Work" },
    { d: A, s: 2, t: 110, o: "add", c: U1, k: key("one") },
    { d: B, s: 1, t: 105, o: "create", c: U1, n: "Work" },
    { d: B, s: 2, t: 120, o: "add", c: U1, k: key("two") },
    { d: B, s: 3, t: 130, o: "create", c: U2, n: "Home" },
  ];
  const m = convergesInEveryOrder(ops);
  assert.deepEqual(m, [
    { uid: U2 < U1 ? U2 : U1, name: U2 < U1 ? "Home" : "Work", members: U2 < U1 ? [] : [key("one"), key("two")].sort() },
    { uid: U2 < U1 ? U1 : U2, name: U2 < U1 ? "Work" : "Home", members: U2 < U1 ? [key("one"), key("two")].sort() : [] },
  ]);
});

test("rename is last-writer-wins by (time, device); the later rename wins wherever it arrives", () => {
  const ops: Op[] = [
    { d: A, s: 1, t: 100, o: "create", c: U1, n: "Work" },
    { d: A, s: 2, t: 200, o: "rename", c: U1, n: "Job" },
    { d: B, s: 1, t: 300, o: "rename", c: U1, n: "Office" },
    { d: B, s: 2, t: 200, o: "rename", c: U1, n: "Tie" },
  ];
  assert.equal(convergesInEveryOrder(ops)[0]!.name, "Office");
  // Same time: the larger device id wins, on both sides.
  const tie = convergesInEveryOrder(ops.slice(0, 2).concat([{ d: B, s: 2, t: 200, o: "rename", c: U1, n: "Tie" }]));
  assert.equal(tie[0]!.name, "Tie");
});

test("add and remove of one clip: the later op decides; a remove before the add loses", () => {
  const k = key("x");
  const ops: Op[] = [
    { d: A, s: 1, t: 100, o: "create", c: U1, n: "Work" },
    { d: A, s: 2, t: 110, o: "add", c: U1, k },
    { d: B, s: 1, t: 120, o: "remove", c: U1, k },
  ];
  assert.deepEqual(convergesInEveryOrder(ops)[0]!.members, []);
  assert.deepEqual(convergesInEveryOrder([...ops, { d: A, s: 3, t: 130, o: "add", c: U1, k }])[0]!.members, [k]);
});

test("a delete is a tombstone: members before it are gone, an add after it revives the collection with that clip only", () => {
  const ops: Op[] = [
    { d: A, s: 1, t: 100, o: "create", c: U1, n: "Work" },
    { d: A, s: 2, t: 110, o: "add", c: U1, k: key("old") },
    { d: B, s: 1, t: 200, o: "delete", c: U1 },
  ];
  assert.deepEqual(convergesInEveryOrder(ops), []);
  const revived = convergesInEveryOrder([...ops, { d: A, s: 3, t: 300, o: "add", c: U1, k: key("new") }]);
  assert.deepEqual(revived, [{ uid: U1, name: "Work", members: [key("new")] }]);
  // An add that happened before the delete (a late arrival) does not revive it.
  assert.deepEqual(convergesInEveryOrder([...ops, { d: A, s: 3, t: 150, o: "add", c: U1, k: key("late") }]), []);
});

test("two collections that end with one name keep it apart, deterministically", () => {
  const X = "1".repeat(32);
  const Y = "2".repeat(32);
  const m = convergesInEveryOrder([
    { d: A, s: 1, t: 100, o: "create", c: X, n: "Same" },
    { d: B, s: 1, t: 100, o: "create", c: Y, n: "Same" },
  ]);
  assert.deepEqual(m.map((c) => c.name), ["Same", `Same (${Y.slice(0, 6)})`]);
});

test("an op with the same (device, seq) but other content is resolved the same way everywhere", () => {
  const ops: Op[] = [
    { d: A, s: 1, t: 100, o: "create", c: U1, n: "Work" },
    { d: A, s: 1, t: 100, o: "create", c: U1, n: "Evil" },
  ];
  const m = convergesInEveryOrder(ops);
  assert.equal(m.length, 1);
});

test("parseOp is strict: unknown fields, bad ids, long or control-character names and keys are refused", () => {
  assert.deepEqual(parseOp({ d: A, s: 1, t: 5, o: "create", c: U1, n: "Work" }), { d: A, s: 1, t: 5, o: "create", c: U1, n: "Work" });
  assert.deepEqual(parseOp({ d: A, s: 2, t: 5, o: "add", c: U1, k: key("q") }), { d: A, s: 2, t: 5, o: "add", c: U1, k: key("q") });
  const bad: unknown[] = [
    null,
    [],
    { d: A, s: 1, t: 5, o: "create", c: U1, n: "Work", x: 1 },
    { d: "ZZ", s: 1, t: 5, o: "create", c: U1, n: "Work" },
    { d: A, s: 0, t: 5, o: "create", c: U1, n: "Work" },
    { d: A, s: 1.5, t: 5, o: "create", c: U1, n: "Work" },
    { d: A, s: 1, t: -1, o: "create", c: U1, n: "Work" },
    { d: A, s: 1, t: 5, o: "drop", c: U1 },
    { d: A, s: 1, t: 5, o: "create", c: "x", n: "Work" },
    { d: A, s: 1, t: 5, o: "create", c: U1 },
    { d: A, s: 1, t: 5, o: "create", c: U1, n: "x".repeat(101) },
    { d: A, s: 1, t: 5, o: "create", c: U1, n: "a\u0007b" },
    { d: A, s: 1, t: 5, o: "create", c: U1, n: " padded " },
    { d: A, s: 1, t: 5, o: "add", c: U1 },
    { d: A, s: 1, t: 5, o: "add", c: U1, k: "text:abc" },
    { d: A, s: 1, t: 5, o: "add", c: U1, k: `blob:${sha("x")}` },
    { d: A, s: 1, t: 5, o: "delete", c: U1, n: "Work" },
  ];
  for (const b of bad) assert.equal(parseOp(b), undefined, JSON.stringify(b));
});

// ---- the log the store writes ----

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "nx-oplog-"));

function store(now?: () => number): ClipStore {
  const s = openClipStore({ dir: path.join(tmp(), "clips"), open: openDriverSync, ...(now ? { now } : {}) });
  s.settings.set({ on: true });
  return s;
}

function text(s: ClipStore, t: string): number {
  const r = s.add({ kind: "text", text: t });
  assert.ok(r.ok);
  return r.clip.id;
}

test("every collection change appends one op in the same write", () => {
  const s = store();
  const one = text(s, "first clip");
  const c = s.createCollection("Work");
  s.addToCollection(c, one);
  s.renameCollection(c, "Job");
  s.removeFromCollection(c, one);
  s.deleteCollection(c);
  const ops = s.collectionOps();
  assert.deepEqual(ops.map((o) => o.o), ["create", "add", "rename", "remove", "delete"]);
  assert.ok(ops.every((o) => o.c === U1 && o.d === ops[0]!.d));
  assert.deepEqual(ops.map((o) => o.s), [1, 2, 3, 4, 5]);
  assert.equal(ops[1]!.k, key("first clip"));
  assert.equal(ops[2]!.n, "Job");
  s.close();
});

test("a write that fails after the change leaves no op behind", () => {
  const s = store();
  const one = text(s, "kept clip");
  const c = s.createCollection("Work");
  const before = s.collectionOps().length;
  assert.throws(() =>
    s.withWriteLockForTests(() => {
      s.addToCollection(c, one);
      throw new Error("boom");
    }),
  );
  assert.equal(s.collectionOps().length, before);
  assert.equal(s.listCollections()[0]!.count, 0);
  s.close();
});

test("removing a clip records its removal from every collection it was in", () => {
  const s = store();
  const one = text(s, "goes away");
  const c = s.createCollection("Work");
  s.addToCollection(c, one);
  s.remove(one);
  assert.deepEqual(s.collectionOps().map((o) => o.o), ["create", "add", "remove"]);
  s.close();
});

test("a collection made before the op log gets a create and its members once, then logs as usual", () => {
  const dir = path.join(tmp(), "clips");
  const s = openClipStore({ dir, open: openDriverSync });
  s.settings.set({ on: true });
  const one = text(s, "legacy member");
  // A store from before the log: the rows without a uid or an op.
  s.withWriteLockForTests(() => {
    (s as unknown as { db: { run: (q: string, ...p: unknown[]) => void } }).db.run("INSERT INTO collections (name) VALUES ('Old')");
    (s as unknown as { db: { run: (q: string, ...p: unknown[]) => void } }).db.run("INSERT INTO collection_clips (collection_id, clip_id) SELECT id, ? FROM collections WHERE name = 'Old'", one);
  });
  assert.deepEqual(s.collectionOps(), []);
  const ops = s.exportOps();
  assert.deepEqual(ops.map((o) => o.o), ["create", "add"]);
  assert.equal(ops[0]!.c, uidForName("Old"));
  assert.equal(s.exportOps().length, 2, "the genesis is written once");
  s.close();
});

test("applying ops from another device builds the same collections here; a missing clip is reported, not invented", () => {
  const s = store();
  const here = text(s, "on both machines");
  const ops: Op[] = [
    { d: B, s: 1, t: 100, o: "create", c: U1, n: "Work" },
    { d: B, s: 2, t: 110, o: "add", c: U1, k: key("on both machines") },
    { d: B, s: 3, t: 120, o: "add", c: U1, k: key("only over there") },
  ];
  const r = s.applyOps(ops);
  assert.equal(r.applied, 3);
  assert.deepEqual(r.missing, [key("only over there")]);
  const cols = s.listCollections();
  assert.deepEqual(cols.map((c) => [c.name, c.count]), [["Work", 1]]);
  assert.deepEqual(s.list({ limit: 10, collection: cols[0]!.id }).map((c) => c.id), [here]);
  // Applied twice: nothing new.
  assert.equal(s.applyOps(ops).applied, 0);
  s.close();
});

test("applied ops never log ops of their own, and a name that looks like a credential is refused by category", () => {
  const s = store();
  const r = s.applyOps([
    { d: B, s: 1, t: 100, o: "create", c: U1, n: "Work" },
    { d: B, s: 2, t: 101, o: "create", c: U2, n: SECRET.slice(0, 100) },
  ]);
  assert.equal(r.applied, 1);
  assert.equal(r.refused.length, 1);
  assert.ok(!JSON.stringify(r.refused).includes(SECRET.slice(0, 20)));
  assert.ok(s.collectionOps().every((o) => o.d === B));
  assert.deepEqual(s.listCollections().map((c) => c.name), ["Work"]);
  s.close();
});

test("applying ops is refused while clips are off and writes nothing", () => {
  const s = store();
  s.settings.set({ on: false });
  assert.throws(() => s.applyOps([{ d: B, s: 1, t: 1, o: "create", c: U1, n: "Work" }]), /off/);
  assert.deepEqual(s.collectionOps(), []);
  s.close();
});

test("purge empties the op log and the device id", () => {
  const s = store();
  const c = s.createCollection("Work");
  void c;
  const device = s.collectionOps()[0]!.d;
  s.purge();
  const t = openClipStore({ dir: s.dir, open: openDriverSync, create: true });
  t.settings.set({ on: true });
  assert.deepEqual(t.collectionOps(), []);
  t.createCollection("Work");
  assert.notEqual(t.collectionOps()[0]!.d, device);
  const raw = fs.readFileSync(path.join(s.dir, "clips.db")).toString("latin1");
  assert.ok(!raw.includes(device), "the old device id is not left in the database file");
  t.close();
});

test("two stores that exchange their ops end with the same collections, whichever applies first", () => {
  let clock = 1000;
  const now = () => clock++;
  const a = store(now);
  const b = store(now);
  const shared = "shared text";
  const ia = text(a, shared);
  const ib = text(b, shared);
  const ca = a.createCollection("Work");
  a.addToCollection(ca, ia);
  const cb = b.createCollection("Work");
  b.addToCollection(cb, ib);
  b.renameCollection(cb, "Office");
  const cx = a.createCollection("Temp");
  a.deleteCollection(cx);
  const fromA = a.exportOps();
  const fromB = b.exportOps();
  b.applyOps(fromA);
  a.applyOps(fromB);
  const view = (s: ClipStore) => s.listCollections().map((c) => ({ name: c.name, keys: s.list({ limit: 50, collection: c.id }).map((x) => `${x.kind}:${sha(x.text ?? "")}`) }));
  assert.deepEqual(view(a), view(b));
  assert.deepEqual(view(a), [{ name: "Office", keys: [key(shared)] }]);
  a.close();
  b.close();
});

// ---- review round 3: forged ops, names on the way out, name collisions, conflicting ids ----

const db = (s: ClipStore) => (s as unknown as { db: { run: (q: string, ...p: unknown[]) => void; all: <T>(q: string, ...p: unknown[]) => T[] } }).db;

test("an incoming op under this store's own device id is refused, and the next local op still works", () => {
  const s = store();
  s.createCollection("Work");
  const own = s.collectionOps()[0]!.d;
  const r = s.applyOps([
    { d: own, s: 2 ** 40, t: 1, o: "create", c: U2, n: "Forged" },
    { d: own, s: 2, t: 1, o: "rename", c: U1, n: "Hijacked" },
  ]);
  assert.equal(r.applied, 0);
  assert.deepEqual(r.refused.map((x) => x.reason), ["own-device", "own-device"]);
  assert.ok(s.collectionOps().every((o) => o.n !== "Forged" && o.n !== "Hijacked"));
  // The next local op takes the next counter and is exported.
  s.createCollection("Next");
  assert.deepEqual(s.collectionOps().map((o) => o.s), [1, 2]);
  assert.equal(s.exportOps().length, 2);
  s.close();
});

test("a counter past 2^40 is refused, and an op more than a day in the receiver's future is refused", () => {
  assert.equal(parseOp({ d: A, s: 2 ** 40 + 1, t: 5, o: "create", c: U1, n: "Work" }), undefined);
  assert.ok(parseOp({ d: A, s: 2 ** 40, t: 5, o: "create", c: U1, n: "Work" }));
  let clock = 10_000_000;
  const s = store(() => clock);
  const r = s.applyOps([
    { d: B, s: 1, t: clock + 25 * 3600_000, o: "create", c: U1, n: "Work" },
    { d: B, s: 2, t: clock + 23 * 3600_000, o: "create", c: U2, n: "Home" },
  ]);
  assert.equal(r.applied, 1);
  assert.deepEqual(r.refused.map((x) => x.reason), ["future"]);
  s.close();
});

test("an owner's later local action wins over any accepted remote op, also one stamped ahead of this clock", () => {
  const clock = 10_000_000;
  const s = store(() => clock);
  const id = s.createCollection("Work");
  // A peer's delete stamped 23 h ahead (inside the bound) hides it.
  s.applyOps([{ d: B, s: 1, t: clock + 23 * 3600_000, o: "delete", c: U1 }]);
  assert.deepEqual(s.listCollections(), []);
  // Recreating it here makes it live again, at once and after a rebuild.
  s.createCollection("Work");
  assert.deepEqual(s.listCollections().map((c) => c.name), ["Work"]);
  s.reconcileCollections();
  assert.deepEqual(s.listCollections().map((c) => c.name), ["Work"]);
  // A later local rename beats a remote rename stamped ahead.
  s.applyOps([{ d: B, s: 2, t: clock + 23 * 3600_000 + 5, o: "rename", c: U1, n: "Theirs" }]);
  s.renameCollection(s.listCollections()[0]!.id, "Mine");
  s.reconcileCollections();
  assert.deepEqual(s.listCollections().map((c) => c.name), ["Mine"]);
  void id;
  s.close();
});

test("a name the guard refuses never leaves: a legacy collection's name, and a stored op's name, are withheld from the export", () => {
  const s = store();
  const name = SECRET.slice(0, 100);
  const one = text(s, "member of the legacy collection");
  s.withWriteLockForTests(() => {
    db(s).run("INSERT INTO collections (name) VALUES (?)", name);
    db(s).run("INSERT INTO collection_clips (collection_id, clip_id) SELECT id, ? FROM collections WHERE name = ?", one, name);
  });
  const out = s.exportOpsChecked();
  assert.ok(!JSON.stringify(out).includes(SECRET.slice(0, 20)), "the legacy name left in the export");
  assert.ok(!JSON.stringify(s.collectionOps()).includes(SECRET.slice(0, 20)), "the migration wrote the name into the log");
  assert.ok(out.ops.some((o) => o.o === "add"), "the members still go");
  // An op whose name passed once but is refused now (a rule added since) is withheld and reported by category.
  s.withWriteLockForTests(() => db(s).run("INSERT INTO collection_ops (device, seq, at, op, coll, name, ckey) VALUES (?, 1, 5, 'create', ?, ?, NULL)", B, U2, name));
  const again = s.exportOpsChecked();
  assert.ok(!JSON.stringify(again.ops).includes(SECRET.slice(0, 20)));
  assert.equal(again.withheld.length, 1);
  assert.equal(again.withheld[0]!.reason, "secret");
  assert.ok(!JSON.stringify(again.withheld).includes(SECRET.slice(0, 20)));
  assert.ok(!JSON.stringify(s.exportOps()).includes(SECRET.slice(0, 20)));
  s.close();
});

test("a suffixed name never collides again: a literal 'Work (abcdef)' and two losers with one uid prefix stay apart", () => {
  const W = "0".repeat(32);
  const L1 = "abcdef" + "1".repeat(26);
  const L2 = "abcdef" + "2".repeat(26);
  const X = "f".repeat(32);
  const ops: Op[] = [
    { d: A, s: 1, t: 100, o: "create", c: W, n: "Work" },
    { d: A, s: 2, t: 100, o: "create", c: L1, n: "Work" },
    { d: A, s: 3, t: 100, o: "create", c: L2, n: "Work" },
    { d: A, s: 4, t: 100, o: "create", c: X, n: "Work (abcdef)" },
  ];
  const m = convergesInEveryOrder(ops);
  const names = m.map((c) => c.name);
  assert.equal(new Set(names).size, names.length, JSON.stringify(names));
  assert.ok(names.every((n) => n.length <= 100));
  assert.ok(names.includes("Work") && names.includes("Work (abcdef)"));
  // The store builds them without a constraint failure.
  const s = store();
  assert.equal(s.applyOps(ops).applied, 4);
  assert.equal(s.listCollections().length, 4);
  s.close();
});

test("one (device, counter) with two contents: both stores keep the same winner in their log", () => {
  const C = "c".repeat(16);
  const alpha: Op = { d: C, s: 1, t: 100, o: "create", c: U1, n: "Alpha" };
  const beta: Op = { d: C, s: 1, t: 100, o: "create", c: U1, n: "Beta" };
  const a = store();
  const b = store();
  a.applyOps([alpha]);
  b.applyOps([beta]);
  a.applyOps([beta]);
  b.applyOps([alpha]);
  assert.deepEqual(a.collectionOps(), b.collectionOps());
  assert.deepEqual(a.listCollections().map((c) => c.name), b.listCollections().map((c) => c.name));
  a.close();
  b.close();
});

test("applying is refused whole when the log would pass the cap; nothing is written", () => {
  const s = store();
  const many = (d: string, n: number): Op[] => Array.from({ length: n }, (_, i) => ({ d, s: i + 1, t: i + 1, o: "add", c: U1, k: key(`${d}${i}`) }));
  assert.equal(s.applyOps(many(A, 30), { maxOps: 50 }).applied, 30);
  assert.throws(() => s.applyOps(many(B, 21), { maxOps: 50 }), /too-large|more than/);
  assert.equal(s.collectionOps().length, 30);
  s.close();
});
