// The guard every store writer passes (privacy roadmap 2.2-2.4, 2.7), checked
// against the shared fixture corpus: a person-facing write refuses, an
// automated one stores the redacted text, and a broken guard holds the write in
// quarantine until it works again.
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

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
