// The guard every store writer passes (privacy roadmap 2.2-2.4, 2.7), checked
// against the shared fixture corpus: a person-facing write refuses, an
// automated one stores the redacted text, and a broken guard holds the write in
// quarantine until it works again.
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire, syncBuiltinESMExports } from "node:module";

import { cleanForStore, cleanJson, guardDir, onRearm, quarantineDir, quarantineState, readGuardHits, rearmGuard, refuseSecrets, refuseSecretsIn, setGuardForTests, StoreRefused } from "../src/store-guard.js";
import { guardWrite } from "../src/vendor/secret-guard/index.js";

const CORPUS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../../tests/fixtures/secrets");
const limits = new Set(fs.readFileSync(path.join(CORPUS, "limits.txt"), "utf8").split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("#")));
const read = (dir: string) =>
  fs.readdirSync(path.join(CORPUS, dir)).filter((f) => f.endsWith(".txt")).map((f) => ({ name: f.slice(0, -4), text: fs.readFileSync(path.join(CORPUS, dir, f), "utf8").split("{{cut}}").join("") }));
const found = read("found").filter((f) => !limits.has(f.name));
const clean = read("clean");

afterEach(() => {
  setGuardForTests(guardWrite);
  fs.rmSync(guardDir(), { recursive: true, force: true });
});

test("the corpus is reachable from the product's tests", () => {
  assert.ok(found.length >= 20 && clean.length >= 10, `${found.length} found, ${clean.length} clean`);
});

test("a person-facing write with a credential refuses, naming store and category but no byte of the value", () => {
  for (const f of found) {
    assert.throws(() => refuseSecrets("pools", f.text), (e: unknown) => {
      assert.ok(e instanceof StoreRefused, f.name);
      assert.match(e.message, /^write to pools refused: secret-found/);
      for (const token of f.text.split(/\s+/).filter((t) => t.length >= 12)) assert.ok(!e.message.includes(token), `${f.name} leaks into the message`);
      return true;
    });
  }
  for (const f of clean) assert.doesNotThrow(() => refuseSecrets("pools", f.text), f.name);
});

test("a structured person-facing value is checked string by string, keys included", () => {
  assert.throws(() => refuseSecretsIn("mappings", { remote: { url: found[0]!.text } }), StoreRefused);
  assert.throws(() => refuseSecretsIn("mappings", { [found[0]!.text]: 1 }), StoreRefused);
  assert.doesNotThrow(() => refuseSecretsIn("mappings", { remote: "github.com/acme/app" }));
});

test("an automated write stores redacted text the guard passes, counts the hit and keeps no value", () => {
  for (const f of found) {
    const out = cleanForStore("events", `x ${f.text} y`);
    assert.ok(out !== null, f.name);
    assert.equal(guardWrite("events", out).ok, true, f.name);
  }
  const hits = readGuardHits();
  assert.equal(hits.events?.count, found.length);
  const counter = fs.readFileSync(path.join(guardDir(), "hits.json"), "utf8");
  for (const f of found) assert.equal(guardWrite("hits", counter).ok, true, f.name);
  for (const f of clean) assert.equal(cleanForStore("events", f.text), f.text, f.name);
});

test("cleanJson redacts inside nested values and leaves clean values untouched", () => {
  const v = { title: `see ${found[0]!.text}`, n: 3, list: ["ok", found[1]!.text], nested: { ok: true } };
  const out = cleanJson("notifications", v);
  assert.ok(out);
  assert.equal(guardWrite("n", JSON.stringify(out)).ok, true);
  assert.equal(out.n, 3);
  assert.equal(out.list[0], "ok");
  assert.deepEqual(out.nested, { ok: true });
  const plain = { title: "build green", n: 1 };
  assert.equal(cleanJson("notifications", plain), plain);
});

test("a missing or broken guard refuses a person-facing write and says nothing was saved", () => {
  setGuardForTests(null);
  assert.throws(() => refuseSecrets("pools", "daily"), /guard-missing: the credential check is not working, so nothing was saved/);
  setGuardForTests(() => {
    throw new Error("boom");
  });
  assert.throws(() => refuseSecrets("pools", "daily"), /guard-failed/);
});

test("a broken guard holds an automated write in quarantine, never writes it, and re-arming replays clean entries and drops credentials", () => {
  const replayed: string[] = [];
  onRearm("activity", (t) => replayed.push(t));
  setGuardForTests(() => {
    throw new Error("boom");
  });
  assert.equal(cleanForStore("activity", "switched to work"), null);
  assert.equal(cleanForStore("activity", `token ${found[0]!.text}`), null);
  assert.equal(cleanJson("state", { a: 1 }), null);
  assert.deepEqual(quarantineState(), { stores: { activity: 2, state: 1 }, total: 3 });
  for (const f of fs.readdirSync(quarantineDir())) {
    const mode = fs.statSync(path.join(quarantineDir(), f)).mode & 0o777;
    if (process.platform !== "win32") assert.equal(mode, 0o600, f);
  }
  assert.deepEqual(rearmGuard(), { working: false, replayed: 0, refused: 0, superseded: 0, kept: 0 });
  assert.equal(quarantineState().total, 3, "still held while the guard fails");
  setGuardForTests(guardWrite);
  assert.deepEqual(rearmGuard(), { working: true, replayed: 1, refused: 1, superseded: 1, kept: 0 });
  assert.deepEqual(replayed, ["switched to work"]);
  assert.equal(quarantineState().total, 0);
});

test("the positive control: with the guard taken out of the path, the planted value would reach the store", () => {
  setGuardForTests((store) => ({ ok: true, store }));
  assert.equal(cleanForStore("events", found[0]!.text), found[0]!.text);
});

test("the other product's held entries are neither counted nor replayed nor removed here", () => {
  const other = path.join(guardDir(), "quarantine", "agent-other");
  fs.mkdirSync(other, { recursive: true });
  fs.writeFileSync(path.join(other, "activity.jsonl"), JSON.stringify({ at: "x", store: "activity", text: "theirs" }) + "\n");
  const replayed: string[] = [];
  onRearm("activity", (t) => replayed.push(t));
  assert.equal(quarantineState().total, 0);
  rearmGuard();
  assert.deepEqual(replayed, []);
  assert.ok(fs.existsSync(path.join(other, "activity.jsonl")));
});

test("an entry held while re-arming runs survives it, and a record the guard fails on again stays held", () => {
  const replayed: string[] = [];
  onRearm("activity", (t) => {
    replayed.push(t);
    if (t === "first") {
      setGuardForTests(() => {
        throw new Error("boom");
      });
      cleanForStore("activity", "late");
      setGuardForTests(guardWrite);
    }
  });
  setGuardForTests(null);
  cleanForStore("activity", "first");
  setGuardForTests(guardWrite);
  rearmGuard();
  assert.deepEqual(replayed, ["first"]);
  assert.equal(quarantineState().total, 1, "the entry held during re-arm is still there");

  fs.rmSync(guardDir(), { recursive: true, force: true });
  setGuardForTests(null);
  cleanForStore("activity", "flaky");
  cleanForStore("activity", "fine");
  setGuardForTests((store, text) => {
    if (text === "flaky") throw new Error("boom");
    return guardWrite(store, text);
  });
  const r = rearmGuard();
  assert.equal(r.replayed, 1);
  assert.equal(r.kept, 1);
  assert.equal(r.refused, 0);
  assert.equal(quarantineState().total, 1);
});

const held = (store: string, text: string) => JSON.stringify({ at: "x", store, text }) + "\n";
const goneP = (): number => spawnSync(process.execPath, ["-e", ""]).pid!;

test("a held file that cannot be read is left under its own name, and re-arming replays it once it can", (t) => {
  if (process.platform === "win32" || process.getuid?.() === 0) {
    t.skip("needs file modes that keep the owner out (POSIX, not root)");
    return;
  }
  const replayed: string[] = [];
  onRearm("activity", (x) => replayed.push(x));
  setGuardForTests(null);
  cleanForStore("activity", "kept");
  const file = path.join(quarantineDir(), "activity.jsonl");
  fs.chmodSync(file, 0);
  setGuardForTests(guardWrite);
  rearmGuard();
  assert.deepEqual(fs.readdirSync(quarantineDir()), ["activity.jsonl"], "not stranded under a draining name");
  fs.chmodSync(file, 0o600);
  assert.equal(quarantineState().total, 1);
  rearmGuard();
  assert.deepEqual(replayed, ["kept"]);
  assert.equal(quarantineState().total, 0);
});

test("a file a gone process left draining is counted and replayed; one a live process drains is counted and left to it", () => {
  const replayed: string[] = [];
  onRearm("activity", (x) => replayed.push(x));
  fs.mkdirSync(quarantineDir(), { recursive: true });
  fs.writeFileSync(path.join(quarantineDir(), `activity.jsonl.draining-${goneP()}`), held("activity", "left behind"));
  const live = `activity.jsonl.draining-${process.ppid}`;
  fs.writeFileSync(path.join(quarantineDir(), live), held("activity", "theirs now"));
  assert.deepEqual(quarantineState(), { stores: { activity: 2 }, total: 2 });
  assert.equal(rearmGuard().replayed, 1);
  assert.deepEqual(replayed, ["left behind"]);
  assert.deepEqual(fs.readdirSync(quarantineDir()), [live], "the live drain is not taken");
});

test("a held file at the size limit takes no more, so it never grows past what re-arming reads", () => {
  const LIMIT = 256 * 1024 * 1024;
  fs.mkdirSync(quarantineDir(), { recursive: true });
  const file = path.join(quarantineDir(), "activity.jsonl");
  fs.writeFileSync(file, "");
  fs.truncateSync(file, LIMIT - 4);
  setGuardForTests(null);
  assert.equal(cleanForStore("activity", "one more"), null, "still not written unguarded");
  assert.equal(fs.statSync(file).size, LIMIT - 4, "nothing appended past the limit");
});

test("a line appended while a re-arm claims the held file stays in the claimed file and is replayed, not cut out of it", () => {
  // road-to-a-confined-store-that-loses-no-line 1.1: the claim (a rename inside the quarantine folder) lands between
  // the append's write and its check after it.
  const replayed: string[] = [];
  onRearm("activity", (x) => replayed.push(x));
  setGuardForTests(null);
  assert.equal(cleanForStore("activity", "first"), null);
  const nodeFs = createRequire(import.meta.url)("node:fs") as typeof fs;
  const real = nodeFs.writeSync;
  const claimed = path.join(quarantineDir(), `activity.jsonl.draining-${goneP()}`);
  let done = false;
  (nodeFs as { writeSync: unknown }).writeSync = function (this: unknown, ...a: unknown[]) {
    const r = (real as (...x: unknown[]) => number).apply(this, a);
    if (!done && Buffer.isBuffer(a[1]) && a[1].toString().includes("second")) {
      done = true;
      nodeFs.renameSync(path.join(quarantineDir(), "activity.jsonl"), claimed);
    }
    return r;
  };
  syncBuiltinESMExports();
  try {
    assert.equal(cleanForStore("activity", "second"), null);
  } finally {
    nodeFs.writeSync = real;
    syncBuiltinESMExports();
  }
  assert.ok(done, "the claim ran between the write and the check");
  assert.equal(fs.readFileSync(claimed, "utf8").split("\n").filter(Boolean).length, 2, "both lines are in the claimed file");
  setGuardForTests(guardWrite);
  assert.equal(rearmGuard().replayed, 2);
  assert.deepEqual(replayed, ["first", "second"]);
  assert.equal(quarantineState().total, 0);
});

test("a re-arm stopped between the two renames of its claim: the next count and re-arm find the held lines, also when the name was taken", () => {
  // road-to-a-confined-store-that-loses-no-line 2.1: a claim is two renames (to an aside name, then to the draining
  // name), and a process that stops between them leaves the held file under the aside name.
  const replayed: string[] = [];
  onRearm("activity", (x) => replayed.push(x));
  const stopClaim = () => {
    const nodeFs = createRequire(import.meta.url)("node:fs") as typeof fs;
    const real = nodeFs.renameSync;
    let calls = 0;
    (nodeFs as { renameSync: unknown }).renameSync = function (this: unknown, ...a: unknown[]) {
      if (++calls > 1) throw Object.assign(new Error("stopped"), { code: "ESTOPPED" });
      return (real as (...x: unknown[]) => void).apply(this, a);
    };
    syncBuiltinESMExports();
    try {
      rearmGuard();
    } finally {
      nodeFs.renameSync = real;
      syncBuiltinESMExports();
    }
    assert.ok(fs.readdirSync(quarantineDir()).some((n) => n.endsWith(".aside")), "the claim stopped between its renames");
  };
  setGuardForTests(null);
  assert.equal(cleanForStore("activity", "one"), null);
  setGuardForTests(guardWrite);
  stopClaim();
  assert.deepEqual(quarantineState(), { stores: { activity: 1 }, total: 1 }, "counted after the stop");
  assert.deepEqual(fs.readdirSync(quarantineDir()), ["activity.jsonl"], "put back under its name");

  stopClaim();
  setGuardForTests(null);
  assert.equal(cleanForStore("activity", "two"), null, "held meanwhile, under the name the aside had");
  setGuardForTests(guardWrite);
  assert.deepEqual(quarantineState(), { stores: { activity: 2 }, total: 2 }, "both counted; neither overwritten");
  assert.equal(rearmGuard().replayed, 2);
  assert.deepEqual(replayed.sort(), ["one", "two"]);
  assert.equal(quarantineState().total, 0);
  assert.deepEqual(fs.readdirSync(quarantineDir()), []);
});

test("held lines another sweep is putting back right now (both names one file) are counted and replayed once", () => {
  const replayed: string[] = [];
  onRearm("activity", (x) => replayed.push(x));
  fs.mkdirSync(quarantineDir(), { recursive: true });
  const file = path.join(quarantineDir(), "activity.jsonl");
  fs.writeFileSync(file, held("activity", "once"));
  const aside = `.activity.jsonl.${goneP()}-0123456789abcdef.aside`;
  fs.linkSync(file, path.join(quarantineDir(), aside));
  // This sweep cannot finish the put-back itself: the aside name stays, as while the other sweep is between its steps.
  const nodeFs = createRequire(import.meta.url)("node:fs") as typeof fs;
  const real = nodeFs.unlinkSync;
  nodeFs.unlinkSync = () => {
    throw Object.assign(new Error("busy"), { code: "EBUSY" });
  };
  syncBuiltinESMExports();
  try {
    assert.deepEqual(quarantineState(), { stores: { activity: 1 }, total: 1 });
    assert.equal(rearmGuard().replayed, 1);
  } finally {
    nodeFs.unlinkSync = real;
    syncBuiltinESMExports();
  }
  assert.deepEqual(replayed, ["once"]);
});
