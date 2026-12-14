// Data and deadlines in sight (road-to-an-environment-that-says-what-it-runs Phase 4): where the data
// came from and when, the effective deadlines, and what survives a stop, a reset, a return to loopback
// and a removal.
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";

import { cli, type Clock, fixture, MANIFEST, START, TEMPLATE } from "./helpers.js";

const H = 3_600_000;

test("4.1: status names where the data came from, its class and when it was made; a reset makes it again", async (t) => {
  const f = fixture(t);
  f.engine.databases.add("shop_template");
  const clock: Clock = { t: START };
  assert.equal((await cli(f, ["up", "--json"], { clock })).code, 0);
  const st = (await cli(f, ["status", "shop.main", "--json"], { clock })).json().environment;
  assert.equal(st.template.source, "server-template");
  assert.equal(st.template.database, "shop_template");
  assert.equal(st.template.createdAt, new Date(START).toISOString());
  assert.match((await cli(f, ["status", "shop.main"], { clock })).stdout, /data {7}.*copied from the template database shop_template, created 2026-12-12T09:00:00\.000Z/);
  clock.t = START + H;
  assert.equal((await cli(f, ["up", "--json"], { clock })).code, 0);
  assert.equal((await cli(f, ["status", "shop.main", "--json"], { clock })).json().environment.template.createdAt, new Date(START).toISOString(), "a database that exists keeps the time it was made");
  clock.t = START + 2 * H;
  assert.equal((await cli(f, ["reset", "--json"], { clock, tty: true })).code, 0);
  assert.equal((await cli(f, ["status", "shop.main", "--json"], { clock })).json().environment.template.createdAt, new Date(START + 2 * H).toISOString(), "a reset makes the data again");
});

test("4.1: a seed that fails to build never falls back to the server's template (real data is never a fallback)", async (t) => {
  const f = fixture(t, MANIFEST.replace("  caches: [redis]\n", `  caches: [redis]\n${TEMPLATE}`));
  fs.mkdirSync(path.join(f.main, "database"));
  fs.writeFileSync(path.join(f.main, "database", "seed.sql"), "INSERT INTO users VALUES (1);\n");
  f.engine.databases.add("shop_template");
  f.engine.buildFails = true;
  const r = await cli(f, ["up", "--json"]);
  assert.notEqual(r.lines().at(-1).state, "ready");
  const st = (await cli(f, ["status", "shop.main", "--json"])).json().environment;
  assert.equal(st.state, "failed");
  assert.equal(f.engine.databases.has("ae_shop_0_main"), false, "no copy of the server's template stands in");
});

test("4.2: status shows the effective lifetime, retention and share deadlines with their source", async (t) => {
  const f = fixture(t);
  f.engine.databases.add("shop_template");
  const up = await cli(f, ["up", "--for", "3h", "--json"]);
  assert.equal(up.code, 0);
  const result = up.lines().at(-1);
  assert.equal(result.lifetime.deadline, new Date(START + 3 * H).toISOString());
  assert.deepEqual([result.retention.value, result.share.value], ["7d", "2h"]);
  assert.equal(result.verified, null);
  assert.equal(result.reachable.ok, true);
  assert.match((await cli(f, ["up"])).stdout, /lifetime 3h \(flag\); retention 7d \(built-in\) after it stops; share 2h \(built-in\)/);
  const text = (await cli(f, ["status", "shop.main"])).stdout;
  assert.match(text, new RegExp(`lifetime {3}3h \\(flag\\), stops ${new Date(START + 3 * H).toISOString().replace(/\./g, "\\.")}`));
  assert.match(text, /retention  7d \(built-in\) after it stops/);
  assert.match(text, /share {6}2h \(built-in\), not shared/);
});

test("4.2: what survives — stop keeps slot, address and data; start returns to them; unshare returns to loopback; remove keeps data unless --data", async (t) => {
  const f = fixture(t);
  f.engine.databases.add("shop_template");
  const clock: Clock = { t: START };
  assert.equal((await cli(f, ["up", "--json"], { clock })).code, 0);
  const before = (await cli(f, ["status", "shop.main", "--json"], { clock })).json().environment;

  assert.equal((await cli(f, ["stop", "--json"], { clock })).code, 0);
  const stopped = (await cli(f, ["status", "shop.main", "--json"], { clock })).json().environment;
  assert.equal(stopped.state, "stopped");
  assert.deepEqual([stopped.slot, stopped.port, stopped.url], [before.slot, before.port, before.url], "slot and address survive a stop");
  assert.ok(f.engine.databases.has("ae_shop_0_main"), "data survives a stop");
  assert.equal(stopped.clocks.retention.deadline, new Date(START + 7 * 24 * H).toISOString(), "a stop starts the retention clock");
  assert.match((await cli(f, ["status", "shop.main"], { clock })).stdout, /removed after /);

  assert.equal((await cli(f, ["start", "--json"], { clock })).code, 0);
  const again = (await cli(f, ["status", "shop.main", "--json"], { clock })).json().environment;
  assert.equal(again.url, before.url, "start returns to the same address");
  assert.equal(again.template.createdAt, before.template.createdAt, "and the same data");

  assert.equal((await cli(f, ["unshare", "--json"], { clock })).code, 0);
  const local = (await cli(f, ["status", "shop.main", "--json"], { clock })).json().environment;
  assert.deepEqual(local.bind, { address: "127.0.0.1", shared: false }, "unshare returns to loopback; the environment keeps running");
  assert.equal(local.state, again.state);

  assert.equal((await cli(f, ["remove", "--json"], { clock })).code, 0);
  assert.ok(f.engine.databases.has("ae_shop_0_main"), "remove without --data keeps the databases");
  assert.equal((await cli(f, ["remove", "--data", "--json"], { clock, tty: true })).code, 0);
  assert.equal(f.engine.databases.has("ae_shop_0_main"), false, "remove --data takes them");
});
