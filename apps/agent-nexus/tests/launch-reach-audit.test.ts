// road-to-projects-that-know-their-repositories 0.3 (J5 amended): where a
// launch's project and reach are stored. A column needs a schema raise, and a
// binary of today refuses a store whose user_version is higher than its own; a
// side table keyed by the launch id is additive, like `launches` itself, so an
// older binary opens the store and ignores the table. A launch row whose reach
// row never landed reads as "start checkout only".
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { Store, storeFile, STORE_SCHEMA_VERSION } from "../src/store/store.js";
import { openDriver, StoreUnavailable } from "../src/store/driver.js";

const probe = await openDriver(":memory:").then(
  (d) => (d.close(), null),
  (e) => (e instanceof StoreUnavailable ? e.message : (() => { throw e; })()),
);
const gate = { skip: probe ?? false };
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "asw-reach-"));

const SIDE_TABLE = "CREATE TABLE IF NOT EXISTS launch_reach (launch_id TEXT PRIMARY KEY, project_id TEXT, project_revision INTEGER, reach TEXT NOT NULL)";

test("a column migration raises the schema, and a binary of today then refuses the store", gate, async () => {
  const file = storeFile(tmp());
  (await Store.open(file, { schemaVersion: STORE_SCHEMA_VERSION + 1 })).close();
  await assert.rejects(Store.open(file), /has schema 2; this agent-nexus knows 1/);
});

test("a side table keyed by the launch id leaves the schema as it is: a binary of today opens the store and ignores it", gate, async () => {
  const file = storeFile(tmp());
  const s = await Store.open(file);
  s.db.exec(SIDE_TABLE);
  s.db.run("INSERT INTO launch_reach (launch_id, project_id, project_revision, reach) VALUES (?, ?, ?, ?)", "l-1", "p-1", 3, JSON.stringify(["/a", "/b"]));
  s.close();
  const again = await Store.open(file);
  assert.equal(again.db.get<{ user_version: number }>("PRAGMA user_version")!.user_version, STORE_SCHEMA_VERSION);
  assert.equal(again.db.get<{ n: number }>("SELECT count(*) AS n FROM launch_reach")!.n, 1);
  again.close();
});

test("crash between the launch row and its reach row: the launch stands, with no reach row (start checkout only)", gate, async () => {
  const file = storeFile(tmp());
  const s = await Store.open(file);
  s.db.exec(SIDE_TABLE);
  s.db.run("INSERT INTO launches (id, provider, account, origin, cwd, started_at) VALUES (?, ?, ?, ?, ?, ?)", "l-2", "claude", "work", "as-cli", "/a", "2026-12-07T10:00:00Z");
  s.close();
  const again = await Store.open(file);
  const row = again.db.get<{ cwd: string; reach: string | null }>("SELECT l.cwd, r.reach FROM launches l LEFT JOIN launch_reach r ON r.launch_id = l.id WHERE l.id = ?", "l-2")!;
  assert.deepEqual([row.cwd, row.reach], ["/a", null]);
  again.close();
});

test("one transaction for both rows: a failure after the first insert leaves neither", gate, async () => {
  const file = storeFile(tmp());
  const s = await Store.open(file);
  s.db.exec(SIDE_TABLE);
  s.db.exec("BEGIN IMMEDIATE");
  s.db.run("INSERT INTO launches (id, provider, account, origin, cwd, started_at) VALUES (?, ?, ?, ?, ?, ?)", "l-3", "claude", "work", "as-cli", "/a", "2026-12-07T10:00:00Z");
  assert.throws(() => s.db.run("INSERT INTO launch_reach (launch_id, reach) VALUES (?, ?)", "l-3", null));
  s.db.exec("ROLLBACK");
  assert.equal(s.db.get<{ n: number }>("SELECT count(*) AS n FROM launches WHERE id = 'l-3'")!.n, 0);
  s.close();
});
