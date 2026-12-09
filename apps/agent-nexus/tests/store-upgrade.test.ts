import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { Store, storeBackupFile, storeFile, STORE_SCHEMA_VERSION } from "../src/store/store.js";
import { openDriver, StoreUnavailable } from "../src/store/driver.js";

const probe = await openDriver(":memory:").then(
  (d) => (d.close(), null),
  (e) => (e instanceof StoreUnavailable ? e.message : (() => { throw e; })()),
);
const gate = { skip: probe ?? false };

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "asw-up-"));
const version = async (file: string) => {
  const d = await openDriver(file);
  try {
    return d.get<{ user_version: number }>("PRAGMA user_version")!.user_version;
  } finally {
    d.close();
  }
};
const named = async (file: string) => {
  const d = await openDriver(file);
  try {
    return d.all<{ key: string; name: string }>("SELECT key, name FROM library ORDER BY key").map((r) => ({ key: r.key, name: r.name }));
  } finally {
    d.close();
  }
};

/** A store at schema `v` holding a fact nothing can rebuild: a name a person gave a session. */
async function storeAt(v: number): Promise<string> {
  const file = storeFile(tmp());
  const s = await Store.open(file);
  s.db.run("INSERT INTO library (key, name, updated_at) VALUES (?, ?, ?)", "claude/work/s1", "Release notes", "2026-12-07T10:00:00Z");
  s.db.exec(`PRAGMA user_version = ${v}`);
  s.close();
  return file;
}

// The contract (road-to-views-that-are-told 3.2): `launches` and `library` hold
// what no event can bring back, so no schema raise happens on the only copy.
test("raising the schema copies the store first: the copy keeps the old version and every row", gate, async () => {
  const from = STORE_SCHEMA_VERSION;
  const to = STORE_SCHEMA_VERSION + 1; // the branch that sets the version to 2
  const file = await storeAt(from);
  const s = await Store.open(file, { schemaVersion: to });
  s.close();
  const bak = storeBackupFile(file, from);
  assert.equal(bak, `${file}.v${from}.bak`);
  assert.ok(fs.existsSync(bak), "the copy exists before the version was raised");
  assert.equal(await version(bak), from, "the copy is the store as it was");
  assert.deepEqual(await named(bak), [{ key: "claude/work/s1", name: "Release notes" }]);
  assert.equal(await version(file), to);
  if (process.platform !== "win32") assert.equal(fs.statSync(bak).mode & 0o777, 0o600, "the copy is as private as the store");

  // Made once: a later open neither rewrites nor deletes it.
  // The clock passes the copy's stamp first: Windows ticks about every 15.6 ms, so a rewrite inside the
  // copy's own tick would keep the same mtime and this check would pass whatever the open did.
  const before = fs.statSync(bak).mtimeMs;
  for (const t0 = Date.now(); Date.now() <= before + 50 && Date.now() - t0 < 1000; ) {}
  (await Store.open(file, { schemaVersion: to })).close();
  assert.equal(fs.statSync(bak).mtimeMs, before);
});

test("the real constant: a store one version behind STORE_SCHEMA_VERSION is copied before Store.open raises it", gate, async () => {
  const file = await storeAt(STORE_SCHEMA_VERSION - 1);
  (await Store.open(file)).close();
  assert.equal(await version(file), STORE_SCHEMA_VERSION);
  assert.equal(await version(storeBackupFile(file, STORE_SCHEMA_VERSION - 1)), STORE_SCHEMA_VERSION - 1);
  assert.deepEqual(await named(storeBackupFile(file, STORE_SCHEMA_VERSION - 1)), [{ key: "claude/work/s1", name: "Release notes" }]);
});

test("no copy, no raise: when the copy cannot be written the store stays at its version", gate, async () => {
  const from = STORE_SCHEMA_VERSION;
  const file = await storeAt(from);
  fs.mkdirSync(storeBackupFile(file, from)); // something is in the way
  fs.writeFileSync(path.join(storeBackupFile(file, from), "x"), "");
  // The directory counts as "copy already made" only if it is a store; it is not.
  await assert.rejects(Store.open(file, { schemaVersion: from + 1 }), /copy/);
  assert.equal(await version(file), from);
});

test("a new store and a store already at the version are not copied", gate, async () => {
  const fresh = storeFile(tmp());
  (await Store.open(fresh)).close();
  (await Store.open(fresh)).close();
  const left = fs.readdirSync(path.dirname(fresh)).filter((n) => n.endsWith(".bak"));
  assert.deepEqual(left, []);
});
