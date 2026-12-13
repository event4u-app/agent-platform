// Roadmap Phase 3: the three clocks, `lifetime`, `settings`, the opening rules,
// warnings, labels that carry the deadlines, and enforcement after a restart.
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";

import { BUILT_IN, judgeLifetime } from "../src/lifetime.js";
import { parseManifest } from "../src/manifest.js";
import { setSetting } from "../src/settings.js";
import { warningsOf } from "../src/warnings.js";
import { cli, fixture, MANIFEST, START } from "./helpers.js";

const H = 3_600_000;
const M = 60_000;
const iso = (t: number): string => new Date(t).toISOString();
const AGENT = { CLAUDECODE: "1" };
const gatewayLabels = (f: ReturnType<typeof fixture>): Record<string, string> => (f.engine.containers.get("ae-shop-0-ae-gateway-1") as { labels: Record<string, string> }).labels;

test("lifetime reads the three clocks; --for sets the lifetime from now and the gateway carries the new deadline", async (t) => {
  const f = fixture(t);
  const clock = { t: START };
  assert.equal((await cli(f, ["up"], { clock })).code, 0);
  const read = (await cli(f, ["lifetime", "--json"], { clock })).json();
  assert.equal(read.id, "shop.main");
  assert.deepEqual(read.changed, []);
  assert.equal(read.clocks.lifetime.deadline, iso(START + 8 * H));
  assert.equal(read.clocks.lifetime.started, iso(START));
  assert.equal(read.clocks.retention.deadline, null, "retention waits for the stop");
  assert.equal(read.maximum, null);
  assert.equal(read.defaultLifetime, "8h");
  assert.equal(gatewayLabels(f)["dev.event4u.environment.lifetime-deadline"], iso(START + 8 * H));
  assert.equal(gatewayLabels(f)["dev.event4u.environment.retention"], "7d", "the values travel as labels too");
  clock.t += H;
  const r = await cli(f, ["lifetime", "--for", "2h", "--json"], { clock, tty: true });
  assert.equal(r.code, 0, r.stderr);
  const j = r.json();
  assert.deepEqual(j.changed, ["lifetime"]);
  assert.deepEqual([j.clocks.lifetime.value, j.clocks.lifetime.source, j.clocks.lifetime.deadline], ["2h", "flag", iso(START + 3 * H)]);
  assert.equal(j.relabelled, true);
  assert.deepEqual(f.engine.recreated, ["ae-shop-0-ae-gateway-1"], "only the gateway is recreated");
  assert.equal(gatewayLabels(f)["dev.event4u.environment.lifetime-deadline"], iso(START + 3 * H));
  assert.equal(gatewayLabels(f)["dev.event4u.environment.lifetime"], "2h");
  const human = await cli(f, ["lifetime"], { clock });
  assert.match(human.stdout, /lifetime\s+2h \(flag\), until /);
});

test("--extend moves the running deadline and keeps the value; a stopped environment has none to extend", async (t) => {
  const f = fixture(t);
  const clock = { t: START };
  await cli(f, ["up", "--for", "1h"], { clock });
  const j = (await cli(f, ["lifetime", "--extend", "30m", "--json"], { clock, tty: true })).json();
  assert.equal(j.clocks.lifetime.deadline, iso(START + H + 30 * M));
  assert.equal(j.clocks.lifetime.value, "1h", "the next start runs the value again");
  assert.equal(j.clocks.lifetime.extensions, 0, "a person's extension is not counted");
  await cli(f, ["stop"], { clock });
  const r = await cli(f, ["lifetime", "--extend", "1h", "--json"], { clock, tty: true });
  assert.equal(r.code, 2);
  assert.match(r.json().error.message, /not running/);
  assert.equal((await cli(f, ["lifetime", "--for", "1h", "--extend", "1h"], { clock })).code, 2, "--for and --extend together are a usage error");
  assert.equal((await cli(f, ["lifetime", "--extend", "never"], { clock })).code, 2, "--extend takes a duration");
});

test("--keep and --share-for set their clocks; a running retention restarts from now; points in time are accepted", async (t) => {
  const f = fixture(t);
  const clock = { t: START };
  await cli(f, ["up"], { clock });
  const running = (await cli(f, ["lifetime", "--keep", "3d", "--share-for", "1h", "--json"], { clock })).json();
  assert.deepEqual(running.changed, ["retention", "share"]);
  assert.deepEqual([running.clocks.retention.value, running.clocks.retention.deadline], ["3d", null], "retention runs only once stopped");
  assert.deepEqual([running.clocks.share.value, running.clocks.share.deadline], ["1h", null], "the share clock runs only while shared");
  await cli(f, ["stop"], { clock });
  assert.equal((await cli(f, ["status", "shop.main", "--json"], { clock })).json().environment.clocks.retention.deadline, iso(START + 3 * 86_400_000));
  const at = iso(START + 2 * 86_400_000);
  const stopped = (await cli(f, ["lifetime", "--keep", at, "--json"], { clock })).json();
  assert.equal(stopped.clocks.retention.deadline, at);
  const start = await cli(f, ["start", "--json"], { clock });
  assert.equal(start.code, 0);
  const until = iso(START + 5 * H);
  assert.equal((await cli(f, ["lifetime", "--for", until, "--json"], { clock })).json().clocks.lifetime.deadline, until);
  assert.equal((await cli(f, ["lifetime", "--for", "2026-13-45T00:00:00Z"], { clock })).code, 2, "an impossible time is a usage error");
});

test("opening rules without a maximum: an agent shortens freely, extends once by at most the default, never sets never", async (t) => {
  const f = fixture(t);
  const clock = { t: START };
  await cli(f, ["up", "--for", "2h"], { clock });
  const tooLong = await cli(f, ["lifetime", "--extend", "9h", "--json"], { clock, env: AGENT });
  assert.equal(tooLong.code, 2);
  assert.match(tooLong.json().error.message, /at most the default lifetime \(8h\)/);
  const once = (await cli(f, ["lifetime", "--extend", "1h", "--json"], { clock, env: AGENT })).json();
  assert.equal(once.clocks.lifetime.deadline, iso(START + 3 * H));
  assert.equal(once.clocks.lifetime.extensions, 1);
  const twice = await cli(f, ["lifetime", "--extend", "1h", "--json"], { clock, env: AGENT });
  assert.equal(twice.code, 2);
  assert.match(twice.json().error.message, /extends a lifetime once/);
  assert.equal(twice.json().error.needs, "person");
  assert.equal((await cli(f, ["lifetime", "--for", "30m", "--json"], { clock, env: AGENT })).code, 0, "shortening is open to every caller");
  for (const flag of ["--for", "--keep", "--share-for"]) {
    const r = await cli(f, ["lifetime", flag, "never", "--json"], { clock, env: AGENT });
    assert.equal(r.code, 2, flag);
    assert.match(r.json().error.message, /never is a person's act/);
  }
  assert.equal((await cli(f, ["lifetime", "--extend", "20h", "--json"], { clock, tty: true })).code, 0, "a person extends as far as they like");
  assert.equal((await cli(f, ["lifetime", "--for", "never", "--json"], { clock, tty: true })).json().clocks.lifetime.deadline, null);
});

test("opening rules with a maximum: an agent goes up to it, a person past it; defaults are cut to it", async (t) => {
  const f = fixture(t, MANIFEST + "lifetime: { lifetime: 2h, maximum: 4h }\n");
  const clock = { t: START };
  const agentUp = await cli(f, ["up", "--for", "5h", "--json"], { clock, env: AGENT });
  assert.equal(agentUp.code, 2);
  assert.match(agentUp.json().error.message, /past the project's maximum \(4h/);
  assert.equal((await cli(f, ["up"], { clock, env: AGENT })).code, 0);
  for (const _ of [1, 2]) assert.equal((await cli(f, ["lifetime", "--extend", "1h"], { clock, env: AGENT })).code, 0, "within the maximum an agent extends as often as it fits");
  const past = await cli(f, ["lifetime", "--extend", "1m", "--json"], { clock, env: AGENT });
  assert.equal(past.code, 2);
  assert.equal(past.json().error.maximum, "4h");
  const j = (await cli(f, ["lifetime", "--extend", "1h", "--json"], { clock, tty: true })).json();
  assert.equal(j.clocks.lifetime.deadline, iso(START + 5 * H), "a person goes past it");
  assert.equal(j.maximum, "4h");

  const g = fixture(t, MANIFEST + "lifetime: { maximum: 3h }\n");
  await cli(g, ["settings", "set", "clock.lifetime", "8h"], { clock });
  const p = (await cli(g, ["plan", "--json"], { clock })).json().plan;
  assert.deepEqual([p.clocks.lifetime.value, p.clocks.lifetime.source, p.maximum], ["3h", "manifest", "3h"], "a longer setting is cut to the maximum");
  assert.throws(() => parseManifest(MANIFEST + "lifetime: { lifetime: 5h, maximum: 4h }\n", "/x/agent-environment.yml"), /longer than lifetime\.maximum/);
  assert.throws(() => parseManifest(MANIFEST + "lifetime: { maximum: never }\n", "/x/agent-environment.yml"), /lifetime\.maximum/);
});

test("judgeLifetime: the rules as a function", () => {
  const now = new Date(START);
  const agent = { person: false, why: "an agent" };
  const rules = { maximum: null, defaultLifetime: BUILT_IN.lifetime };
  const run = { started: iso(START), current: iso(START + H), extensions: 0 };
  assert.deepEqual(judgeLifetime(agent, rules, run, iso(START + 2 * H), now), { extension: true });
  assert.deepEqual(judgeLifetime(agent, rules, run, iso(START + 30 * M), now), { extension: false });
  assert.deepEqual(judgeLifetime({ person: true, why: "" }, rules, run, null, now), { extension: false });
  assert.throws(() => judgeLifetime(agent, rules, run, null, now), /never is a person's act/);
});

test("settings: defaults with their source, set and unset; a change never touches a running environment", async (t) => {
  const f = fixture(t);
  const clock = { t: START };
  const list = (await cli(f, ["settings", "--json"], { clock })).json().settings;
  assert.deepEqual(
    list.map((r: any) => [r.key, r.value, r.source]),
    [
      ["clock.lifetime", "8h", "built-in"],
      ["clock.retention", "7d", "built-in"],
      ["clock.share", "2h", "built-in"],
      ["clock.warning", "15m", "built-in"],
      ["ports.base", "47100", "built-in"],
      ["slots.max", "64", "built-in"],
      ["machine.default", "local", "built-in"],
    ],
  );
  assert.equal(fs.existsSync(f.home), false, "reading the settings writes nothing");
  await cli(f, ["up"], { clock });
  const set = await cli(f, ["settings", "set", "clock.lifetime", "2h", "--json"], { clock });
  assert.equal(set.code, 0, set.stderr);
  assert.deepEqual(set.json().setting, { key: "clock.lifetime", value: "2h", source: "setting", describe: list[0].describe });
  assert.equal((await cli(f, ["settings", "get", "clock.lifetime"], { clock })).stdout, "2h\n");
  const file = path.join(f.home, "settings.json");
  assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), { "clock.lifetime": "2h" });
  if (process.platform !== "win32") assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.equal((await cli(f, ["status", "shop.main", "--json"], { clock })).json().environment.clocks.lifetime.deadline, iso(START + 8 * H), "the running one keeps 8h");
  const p = (await cli(f, ["plan", "--tree", "other", "--json"], { clock })).json().plan;
  assert.deepEqual([p.clocks.lifetime.value, p.clocks.lifetime.source], ["2h", "setting"], "a new one takes the setting");
  assert.equal((await cli(f, ["settings", "set", "ports.base", "50000"], { clock })).code, 0);
  assert.equal((await cli(f, ["status", "shop.main", "--json"], { clock })).json().environment.port, 47100, "and keeps its port");
  assert.equal((await cli(f, ["settings", "unset", "clock.lifetime", "--json"], { clock })).json().setting.source, "built-in");
  for (const bad of [["set", "clock.lifetime", "soon"], ["set", "clock.warning", "never"], ["set", "ports.base", "80"], ["set", "nope", "1"], ["get"], ["delete", "clock.share"]]) {
    assert.equal((await cli(f, ["settings", ...bad], { clock })).code, 2, bad.join(" "));
  }
  const never = await cli(f, ["settings", "set", "clock.retention", "never", "--json"], { clock, env: AGENT });
  assert.equal(never.code, 2);
  assert.match(never.json().error.message, /person's act/);
  assert.equal((await cli(f, ["settings", "set", "clock.retention", "never"], { clock, tty: true })).code, 0);
});

test("settings: the writer passes the secret guard", async (t) => {
  const f = fixture(t);
  const env = { EVENT4U_ENVIRONMENT_HOME: f.home };
  const refuse = (store: string) => ({ ok: false as const, store, reason: "secret-found" as const, findings: [] });
  await assert.rejects(setSetting(env, "clock.share", "1h", { person: true, why: "" }, refuse), (e: any) => e.exit === 4);
  assert.equal(fs.existsSync(path.join(f.home, "settings.json")), false);
});

test("warnings: a line in status --json within the lead before each running clock; the lead is a setting", async (t) => {
  const f = fixture(t);
  const clock = { t: START };
  await cli(f, ["up", "--for", "1h"], { clock });
  clock.t += 40 * M;
  assert.deepEqual((await cli(f, ["status", "--json"], { clock })).json().warnings, []);
  clock.t += 10 * M;
  const s = (await cli(f, ["status", "--json"], { clock })).json();
  assert.equal(s.warnings.length, 1);
  assert.deepEqual([s.warnings[0].env, s.warnings[0].clock, s.warnings[0].minutes], ["shop.main", "lifetime", 10]);
  assert.match(s.warnings[0].message, /shop\.main stops in 10 min .*lifetime shop\.main --extend 1h/);
  assert.equal((await cli(f, ["status", "shop.main", "--json"], { clock })).json().warnings.length, 1);
  assert.match((await cli(f, ["status"], { clock })).stdout, /^warning: shop\.main stops in 10 min/m);
  await cli(f, ["settings", "set", "clock.warning", "5m"], { clock });
  assert.deepEqual((await cli(f, ["status", "--json"], { clock })).json().warnings, []);
  const rec = (await cli(f, ["status", "shop.main", "--json"], { clock })).json().environment;
  const stopped = { ...rec, state: "stopped", clocks: { ...rec.clocks, lifetime: { ...rec.clocks.lifetime, deadline: null }, retention: { ...rec.clocks.retention, deadline: iso(clock.t + 5 * M) } } };
  assert.match(warningsOf([stopped], new Date(clock.t), "15m")[0]?.message ?? "", /is removed with its data in 5 min/);
  assert.deepEqual(warningsOf([{ ...rec, clocks: { ...rec.clocks, share: { value: "2h", source: "built-in", deadline: iso(clock.t + M) } } }], new Date(clock.t), "15m").map((w) => w.clock), ["lifetime"], "an unshared environment has no share warning");
});

test("status --surface records an open surface; it does not go with --read-only", async (t) => {
  const f = fixture(t);
  assert.equal((await cli(f, ["status", "--json", "--surface", "nexus"])).code, 0);
  const seen = JSON.parse(fs.readFileSync(path.join(f.home, "surfaces.json"), "utf8"));
  assert.deepEqual(Object.keys(seen), ["nexus"]);
  assert.equal((await cli(f, ["status", "--surface", "Nexus Window"])).code, 2);
  assert.equal((await cli(f, ["status", "--surface", "nexus", "--read-only"])).code, 2);
});

test("labels carry the deadlines; sweep rebuilds a lost state file from them, newest gateway labels first", async (t) => {
  const f = fixture(t);
  f.engine.databases.add("shop_template");
  const clock = { t: START };
  await cli(f, ["up", "--for", "2h"], { clock });
  await cli(f, ["lifetime", "--extend", "1h"], { clock, tty: true });
  const web = (f.engine.containers.get("ae-shop-0-web-1") as { labels: Record<string, string> }).labels;
  assert.equal(web["dev.event4u.environment.lifetime-deadline"], iso(START + 2 * H), "the other services keep the start's labels until their next start");
  assert.equal(web["dev.event4u.environment.manifest"], path.join(f.main, "agent-environment.yml"));
  fs.rmSync(path.join(f.home, "environments", "shop.main"), { recursive: true });
  const s = (await cli(f, ["sweep", "--json"], { clock })).json();
  assert.deepEqual(s.rebuilt, ["shop.main"]);
  const rec = (await cli(f, ["status", "shop.main", "--json"], { clock })).json().environment;
  assert.equal(rec.state, "degraded");
  assert.match(rec.reason, /rebuilt from the engine's labels/);
  assert.deepEqual([rec.slot, rec.port, rec.composeProject, rec.url], [0, 47100, "ae-shop-0", "http://127.0.0.1:47100/"]);
  assert.deepEqual([rec.clocks.lifetime.value, rec.clocks.lifetime.source, rec.clocks.lifetime.deadline], ["2h", "labels", iso(START + 3 * H)]);
  assert.equal(rec.clocks.retention.value, "7d");
  assert.deepEqual(rec.databases.map((d: any) => d.database), ["ae_shop_0_main"]);
  assert.equal(rec.bind.shared, false);
  assert.ok(rec.rebuilt);
  clock.t += 4 * H;
  const stop = await cli(f, ["status", "--json"], { clock });
  assert.match(stop.stderr, /sweep: shop\.main: stopped/);
  assert.deepEqual([...f.engine.containers.values()].filter((c) => c.state === "running"), [], "a rebuilt record without its overlay stops what carries its label");
});

test("after a restart of the machine or the engine the next call enforces what ran out; containers do not restart on their own", async (t) => {
  const f = fixture(t);
  f.engine.databases.add("shop_template");
  const clock = { t: START };
  await cli(f, ["up", "--for", "1h"], { clock });
  const ov = JSON.parse(fs.readFileSync(path.join(f.home, "environments", "shop.main", "compose.overlay.json"), "utf8"));
  for (const s of Object.values(ov.services) as any[]) assert.equal(s.restart, "no", "an engine restart leaves every part down");
  // The machine slept past the deadline and the engine restarted: everything exited.
  for (const c of f.engine.containers.values()) c.state = "exited";
  clock.t += 3 * H;
  const r = await cli(f, ["status", "shop.main", "--json"], { clock });
  assert.match(r.stderr, /shop\.main: stopped — lifetime ran out/);
  const rec = r.json().environment;
  assert.equal(rec.state, "stopped");
  assert.equal(rec.clocks.retention.deadline, iso(START + 3 * H + 7 * 86_400_000), "the retention runs from when it was enforced");

  // A state file lost as well: rebuilt as stopped, the retention from the lifetime's deadline, then removed after it.
  const g = fixture(t);
  g.engine.databases.add("shop_template");
  const c2 = { t: START };
  await cli(g, ["up", "--for", "1h"], { clock: c2 });
  for (const c of g.engine.containers.values()) c.state = "exited";
  fs.rmSync(path.join(g.home, "environments", "shop.main"), { recursive: true });
  c2.t += 2 * H;
  const s = (await cli(g, ["sweep", "--json"], { clock: c2 })).json();
  assert.deepEqual(s.rebuilt, ["shop.main"]);
  const lost = (await cli(g, ["status", "shop.main", "--json"], { clock: c2 })).json().environment;
  assert.equal(lost.state, "stopped");
  assert.equal(lost.clocks.retention.deadline, iso(START + H + 7 * 86_400_000));
  c2.t += 7 * 86_400_000;
  const gone = (await cli(g, ["sweep", "--json"], { clock: c2 })).json();
  assert.deepEqual(gone.actions.map((a: any) => a.action), ["removed"]);
  assert.deepEqual(g.engine.owned(), { containers: [], volumes: [], networks: [] });
  assert.ok(!g.engine.databases.has("ae_shop_0_main"), "its database went with it");
});

test("the engine decides what runs: an engine restart before the lifetime leaves the record stopped, not ready; a part down makes it degraded", async (t) => {
  const f = fixture(t);
  f.engine.databases.add("shop_template");
  const clock = { t: START };
  assert.equal((await cli(f, ["up", "--for", "8h"], { clock })).code, 0);
  clock.t += H;
  // The engine restarted: every part exited (restart: "no"), the lifetime still runs.
  for (const c of f.engine.containers.values()) c.state = "exited";
  const ro = (await cli(f, ["status", "shop.main", "--json", "--read-only"], { clock })).json().environment;
  assert.equal(ro.state, "ready", "a reviewer's read changes nothing");
  const r = await cli(f, ["status", "shop.main", "--json"], { clock });
  assert.match(r.stderr, /shop\.main: stopped — its containers were not running/);
  const rec = r.json().environment;
  assert.equal(rec.state, "stopped");
  assert.match(rec.reason, /the engine or the machine restarted/);
  assert.equal(rec.clocks.retention.deadline, iso(START + H + 7 * 86_400_000), "the retention runs as after a stop");
  assert.equal(rec.clocks.lifetime.deadline, null);

  // Started again, then one part goes down: degraded, named; sweep does the same.
  assert.equal((await cli(f, ["start"], { clock })).code, 0);
  (f.engine.containers.get("ae-shop-0-web-1") as { state: string }).state = "exited";
  const s = (await cli(f, ["sweep", "--json"], { clock })).json();
  assert.deepEqual(s.actions.map((a: any) => [a.env, a.action]), [["shop.main", "degraded"]]);
  const d = (await cli(f, ["status", "shop.main", "--json"], { clock })).json().environment;
  assert.deepEqual([d.state, d.reason], ["degraded", "not running: ae-shop-0-web-1; agent-environment up shop.main starts them again"]);
});

test("status with an engine that does not answer still answers from the state", async (t) => {
  const f = fixture(t);
  f.engine.databases.add("shop_template");
  assert.equal((await cli(f, ["up"])).code, 0);
  f.engine.down = true;
  const r = await cli(f, ["status", "shop.main", "--json"]);
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.json().environment.state, "ready");
});
