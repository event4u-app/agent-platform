// road-to-two-environments-side-by-side 1.2: setup, start, check and repair are four acts.
// A start cut off at reservation, during data initialisation or after it is opened again
// from its own record: same slot, no second reservation, no database copied twice, a copy
// that was cut off checked before it is trusted. One failed part is repaired by name while
// the others stay. Against the FakeEngine; a cut-off process is simulated in this process:
// the engine call never answers, and the operation and the locks then name a pid no
// process has, as they do when the process running a start is killed.
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";

import { cli, type Fixture, filesBelow, fixture, MANIFEST, type Result, START, TEMPLATE } from "./helpers.js";

const DEAD = 2147483646;
const ID = "shop.main";

/** Waits until the engine cut the start off, then leaves the home as a killed process leaves it. */
async function cutOff(f: Fixture, pending: Promise<unknown>): Promise<void> {
  let settled = false;
  void pending.then(
    () => (settled = true),
    () => (settled = true),
  );
  for (let i = 0; i < 5000 && !f.engine.cut && !settled; i++) await new Promise((r) => setImmediate(r));
  assert.ok(f.engine.cut, "the start reached the point it is cut off at");
  for (const file of filesBelow(f.home)) {
    if (file.endsWith(".lock")) fs.writeFileSync(file, `${DEAD} cut`);
    if (path.basename(path.dirname(file)) === "ops" && file.endsWith(".json")) {
      const op = JSON.parse(fs.readFileSync(file, "utf8")) as { state: string; pid: number };
      if (op.state === "running") fs.writeFileSync(file, `${JSON.stringify({ ...op, pid: DEAD }, null, 2)}\n`);
    }
  }
  f.engine.cutOff = null;
}

const stateOf = (f: Fixture): Record<string, any> => JSON.parse(fs.readFileSync(path.join(f.home, "environments", ID, "state.json"), "utf8"));
const slotsOf = (f: Fixture): { slot: number; env: string }[] => JSON.parse(fs.readFileSync(path.join(f.home, "slots.json"), "utf8")).slots;
const stepOf = (r: Result, step: string, status?: string): Record<string, any>[] => r.lines().filter((l) => l.event === "progress" && l.step === step && (!status || l.status === status));
const creates = (f: Fixture, db: string): number => f.engine.calls.filter((c) => c.args.some((a) => a.includes(`CREATE DATABASE`) && a.includes(db))).length;
const isSql = (needle: string) => (args: readonly string[]): boolean => args.some((a) => a.includes(needle));

const WITH_TEMPLATE = MANIFEST.replace("  caches: [redis]\n", `  caches: [redis]\n${TEMPLATE}`);
const MARIADB = WITH_TEMPLATE.replace("engine: postgres", "engine: mariadb");

function project(t: { after: (fn: () => void) => void }, manifest: string): Fixture {
  const f = fixture(t, manifest);
  fs.mkdirSync(path.join(f.main, "database"));
  fs.writeFileSync(path.join(f.main, "database", "seed.sql"), "INSERT INTO users VALUES (1);\n");
  return f;
}

test("1.2 cut off at reservation: the reopen takes the same slot, reserves nothing twice and says what it continues", async (t) => {
  const f = project(t, WITH_TEMPLATE);
  const first = cli(f, ["up", "--json"], {
    step: () => {
      f.engine.cut = true;
      throw new Error("cut off after the record was written");
    },
  });
  await first.catch(() => undefined);
  await cutOff(f, first);
  const cut = stateOf(f);
  assert.equal(cut.state, "starting");

  const again = await cli(f, ["up", "--json"]);
  assert.equal(again.code, 0, again.stdout + again.stderr);
  const rec = stateOf(f);
  assert.equal(rec.slot, cut.slot);
  assert.equal(rec.port, cut.port);
  assert.deepEqual(slotsOf(f).filter((s) => s.env === ID).length, 1, "one reservation");
  const resume = stepOf(again, "resume", "info");
  assert.equal(resume.length, 1, again.stdout);
  assert.match(resume[0]?.detail, new RegExp(`operation ${cut.op} was cut off after reserve`));
  assert.equal(rec.progress, undefined, "a finished start leaves no progress behind");
});

test("1.2 cut off while a MariaDB copy runs: the reopen checks the copy, finds it not whole and makes it again with the reason", async (t) => {
  const f = project(t, MARIADB);
  f.engine.cutOff = { at: isSql("SET FOREIGN_KEY_CHECKS=0;") };
  const first = cli(f, ["up", "--json"]);
  await cutOff(f, first);
  const db = "ae_shop_0_main";
  assert.ok(f.engine.databases.has(db), "the database was created before the copy was cut off");
  assert.equal(f.engine.tables.get(db)?.size ?? 0, 0, "and holds nothing yet");
  assert.equal(stateOf(f).copying?.[0]?.database, db, "the record names the copy it began");

  const again = await cli(f, ["up", "--json"]);
  assert.equal(again.code, 0, again.stdout + again.stderr);
  assert.deepEqual(Object.fromEntries(f.engine.tables.get(db) ?? []), { plans: 5, users: 2 }, "the copy is whole now");
  const data = stepOf(again, "data", "done")[0]?.detail as string;
  assert.match(data, /made again: the copy from shop_template_[0-9a-f]{10} cut off by operation \S+ at \S+ is not whole/);
  assert.equal(stateOf(f).copying, undefined);
  assert.equal(f.engine.builds.length, 1, "the template was built once: the reopen found it finished");
});

test("1.2 cut off right after a MariaDB copy finished: the reopen checks it, keeps it and copies nothing twice", async (t) => {
  const f = project(t, MARIADB);
  f.engine.cutOff = { at: isSql("SET FOREIGN_KEY_CHECKS=0;"), after: true };
  const first = cli(f, ["up", "--json"]);
  await cutOff(f, first);
  const db = "ae_shop_0_main";
  assert.deepEqual(Object.fromEntries(f.engine.tables.get(db) ?? []), { plans: 5, users: 2 });
  f.engine.calls = [];

  const again = await cli(f, ["up", "--json"]);
  assert.equal(again.code, 0, again.stdout + again.stderr);
  assert.equal(creates(f, db), 0, "no second copy");
  assert.match(stepOf(again, "data", "done")[0]?.detail as string, /checked: the copy into ae_shop_0_main cut off by operation \S+ is whole \(2 table\(s\), 7 row\(s\)\); kept/);
  assert.equal(stateOf(f).copying, undefined);
});

test("1.2 a cut-off MariaDB copy with the template's row counts but other contents is not whole: made again", async (t) => {
  const f = project(t, MARIADB);
  f.engine.cutOff = { at: isSql("SET FOREIGN_KEY_CHECKS=0;"), after: true };
  const first = cli(f, ["up", "--json"]);
  await cutOff(f, first);
  const db = "ae_shop_0_main";
  // Same tables, same row counts, other rows in users.
  f.engine.contents.set(`${db}.users`, "other rows");

  const again = await cli(f, ["up", "--json"]);
  assert.equal(again.code, 0, again.stdout + again.stderr);
  assert.match(stepOf(again, "data", "done")[0]?.detail as string, /made again: the copy from shop_template_[0-9a-f]{10} cut off by operation \S+ at \S+ is not whole \(contents differ from shop_template_[0-9a-f]{10} in users\)/);
  assert.equal(f.engine.contents.has(`${db}.users`), false, "the copy made again holds the template's rows");
});

test("1.2 cut off while the template is built: the reopen drops the unfinished template and says why it builds it again", async (t) => {
  const f = project(t, WITH_TEMPLATE);
  f.engine.cutOff = { at: (a) => a[0] === "compose" && a.includes("run") };
  const first = cli(f, ["up", "--json"]);
  await cutOff(f, first);
  // The seed container the cut-off build began has ended too (one still running is 1.6, tests/left-running.test.ts).
  f.engine.endSeeds();
  const again = await cli(f, ["up", "--json"]);
  assert.equal(again.code, 0, again.stdout + again.stderr);
  assert.match(stepOf(again, "data", "done")[0]?.detail as string, /an earlier build of shop_template_[0-9a-f]{10} did not finish \(no record of it\); dropped it and built the template shop_template_[0-9a-f]{10} from the seed/);
});

test("1.2 cut off after data initialisation: the reopen keeps the databases and the template as they are and says where it continues", async (t) => {
  const f = project(t, WITH_TEMPLATE);
  f.engine.cutOff = { at: (a) => a[0] === "compose" && a.includes("up") && a.includes("-d") };
  const first = cli(f, ["up", "--json"]);
  await cutOff(f, first);
  const cut = stateOf(f);
  assert.equal(cut.databases.length, 1);
  const made = cut.template.createdAt;
  f.engine.calls = [];

  const again = await cli(f, ["up", "--json"]);
  assert.equal(again.code, 0, again.stdout + again.stderr);
  assert.equal(creates(f, "ae_shop_0_main"), 0, "no re-seed");
  assert.equal(f.engine.builds.length, 1, "the template is not built again");
  assert.equal(stateOf(f).template.createdAt, made, "the data keeps the time it was made");
  assert.match(stepOf(again, "data", "done")[0]?.detail as string, /databases exist already/);
  assert.match(stepOf(again, "resume", "info")[0]?.detail as string, new RegExp(`operation ${cut.op} was cut off after reserve, render, model, create, data`));
});

test("1.2 repair recreates one part by name; the others, the data and the slot stay", async (t) => {
  const f = project(t, MANIFEST);
  f.engine.probeFails.add("web");
  const up = await cli(f, ["up", "--json"]);
  assert.equal(up.lines().at(-1).state, "degraded");
  const before = stateOf(f);
  f.engine.probeFails.clear();
  f.engine.calls = [];
  f.engine.recreated = [];

  const r = await cli(f, ["repair", ID, "web", "--json"]);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  const j = r.json();
  assert.equal(j.service, "web");
  assert.deepEqual(j.recreated, ["web"]);
  assert.equal(j.state, "ready");
  assert.equal(f.engine.recreated.length, 1);
  assert.match(f.engine.recreated[0] as string, /-web-1$/);
  const ups = f.engine.calls.filter((c) => c.args[0] === "compose" && c.args.includes("up"));
  assert.equal(ups.length, 1);
  assert.ok(ups[0]?.args.includes("--no-deps") && ups[0]?.args.includes("--force-recreate") && ups[0]?.args.at(-1) === "web", ups[0]?.args.join(" "));
  assert.equal(creates(f, "ae_shop_0_main"), 0, "no data step");
  const after = stateOf(f);
  assert.equal(after.slot, before.slot);
  assert.deepEqual(after.databases, before.databases);
  assert.equal(after.state, "ready");

  // The person's text names what stayed.
  const human = await cli(f, ["repair", "api"]);
  assert.equal(human.code, 0, human.stderr);
  assert.match(human.stdout, /shop\.main: recreated api; the other parts, the data and the volumes stayed\n {2}state ready/);
});

test("1.2 repair refuses a part the environment does not run, and an environment that is stopped", async (t) => {
  const f = project(t, MANIFEST);
  await cli(f, ["up", "--json"]);
  const unknown = await cli(f, ["repair", "nope", "--json"]);
  assert.equal(unknown.code, 2);
  assert.match(unknown.json().error.message, /shop\.main runs no part nope; its parts: ae-gateway, api, redis, web/);
  await cli(f, ["stop"]);
  const stopped = await cli(f, ["repair", "web", "--json"]);
  assert.equal(stopped.code, 2);
  assert.match(stopped.json().error.message, /shop\.main is stopped; repair works on a running environment \(agent-environment start shop\.main starts it\)/);
});

// 1.4 (found on the real engine, tests/cut-real-engine.test.ts): the network's labels carry the lifetime's deadline, so
// Compose makes the network again on every start; the database server joined to it by the start before would keep it in
// use. Every start lets the server leave before Compose creates, and the data step joins it again.
test("1.4 a second start lets the database server leave the networks before Compose creates them, and joins it again after", async (t) => {
  const f = project(t, MANIFEST);
  assert.equal((await cli(f, ["up", "--json"])).code, 0);
  assert.equal((await cli(f, ["stop"])).code, 0);
  f.engine.calls = [];
  // A minute later: the lifetime's deadline, one of the network's labels, is another.
  const start = await cli(f, ["start", "--json"], { clock: { t: START + 60_000 } });
  assert.equal(start.code, 0, start.stdout + start.stderr);
  const at = (p: (a: readonly string[]) => boolean): number => f.engine.calls.findIndex((c) => p(c.args));
  const leave = at((a) => a[0] === "network" && a[1] === "disconnect" && a.at(-1) === "shared-pg");
  const create = at((a) => a[0] === "compose" && a.includes("up") && a.includes("--no-start"));
  const join = f.engine.calls.findIndex((c, i) => i > create && c.args[0] === "network" && c.args[1] === "connect" && c.args.at(-1) === "shared-pg");
  assert.ok(leave >= 0 && leave < create, `the server leaves before Compose creates (leave ${leave}, create ${create})`);
  assert.ok(join > create, `and joins again after (join ${join})`);
});

test("1.4 a create that fails after the database server left lets exactly what left join again", async (t) => {
  const f = project(t, MANIFEST);
  assert.equal((await cli(f, ["up", "--json"])).code, 0);
  const real = f.engine.run.bind(f.engine);
  f.engine.run = async (a, o) => (a[0] === "compose" && a.includes("--no-start") ? { code: 1, stdout: "", stderr: "pull access denied" } : real(a, o));
  f.engine.calls = [];
  const again = await cli(f, ["up", "--json"], { clock: { t: START + 60_000 } });
  assert.equal(again.lines().at(-1).state, "failed", again.stdout);
  const net = (verb: string): string[] => f.engine.calls.filter((c) => c.args[0] === "network" && c.args[1] === verb && c.args.at(-1) === "shared-pg").map((c) => c.args.at(-2) as string);
  assert.ok(net("disconnect").length > 0, "it left before the create");
  assert.deepEqual(net("connect"), net("disconnect"), "and joined every network it left again");
});

test("1.4 a server the record names leaves too: a manifest that names another server since the last start does not strand it", async (t) => {
  const f = project(t, MANIFEST);
  assert.equal((await cli(f, ["up", "--json"])).code, 0);
  assert.equal((await cli(f, ["stop"])).code, 0);
  const file = path.join(f.main, "agent-environment.yml");
  fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace("container: shared-pg", "container: other-pg"));
  f.engine.calls = [];
  await cli(f, ["start", "--json"], { clock: { t: START + 60_000 } });
  const create = f.engine.calls.findIndex((c) => c.args[0] === "compose" && c.args.includes("--no-start"));
  const leave = f.engine.calls.findIndex((c) => c.args[0] === "network" && c.args[1] === "disconnect" && c.args.at(-1) === "shared-pg");
  assert.ok(leave >= 0 && leave < create, `the recorded server shared-pg leaves before Compose creates (leave ${leave}, create ${create})`);
});

test("1.4 an up whose networks Compose keeps (same labels) takes the database server off none of them", async (t) => {
  const f = project(t, MANIFEST);
  assert.equal((await cli(f, ["up", "--json"])).code, 0);
  f.engine.calls = [];
  // The same moment: the same deadline, the same labels, so Compose keeps the network and its endpoints.
  assert.equal((await cli(f, ["up", "--json"])).code, 0);
  assert.deepEqual(f.engine.calls.filter((c) => c.args[0] === "network" && c.args[1] === "disconnect").map((c) => c.args.join(" ")), [], "nothing left a network");
});

test("1.4 a network of that name another stack owns is not touched: the server stays on it", async (t) => {
  const f = project(t, MANIFEST);
  // Made by hand, no environment's labels: Compose refuses it; the server's clients on it keep their connection.
  f.engine.networks.set("ae-shop-0_default", { labels: { "made.by": "hand" }, project: "" });
  f.engine.calls = [];
  await cli(f, ["up", "--json"]);
  const off = f.engine.calls.filter((c) => c.args.join(" ") === "network disconnect -f ae-shop-0_default shared-pg");
  assert.deepEqual(off, [], "nothing left a network the environment does not own");
});
