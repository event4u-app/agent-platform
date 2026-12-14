// Phases 6 and 7 end to end against the FakeEngine: switches on a running
// environment, the dependency graph, dependencies per tree, the template built
// from the seed, the copy per environment, reset, effects and the data class.
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";

import { cli, type Fixture, fixture, MANIFEST, START, SWITCHES, TEMPLATE } from "./helpers.js";

const COMPOSE = `services:
  web: { image: nginx:alpine, depends_on: [api] }
  api: { image: busybox, depends_on: [gps], volumes: ["./vendor:/app/vendor"] }
  gps: { image: busybox }
  worker: { image: busybox }
  vite: { image: node:22, volumes: ["./node_modules:/app/node_modules"] }
  redis: { image: redis:7 }
  mailpit: { image: axllent/mailpit }
  catcher: { image: busybox }
  db: { image: postgres:16 }
`;

const svc = (image: string, extra: Record<string, unknown> = {}): Record<string, unknown> => ({ image, networks: { default: null }, ...extra });

function model(dir: string): Record<string, any> {
  return {
    name: "shop",
    networks: { default: { name: "shop_default" } },
    services: {
      web: svc("nginx:alpine", { depends_on: { api: { condition: "service_started", required: true } } }),
      api: svc("busybox", { depends_on: { gps: { condition: "service_started", required: true } }, volumes: [{ type: "bind", source: path.join(dir, "vendor"), target: "/app/vendor" }] }),
      gps: svc("busybox"),
      worker: svc("busybox"),
      vite: svc("node:22", { volumes: [{ type: "bind", source: path.join(dir, "node_modules"), target: "/app/node_modules" }] }),
      redis: svc("redis:7"),
      mailpit: svc("axllent/mailpit"),
      catcher: svc("busybox"),
      db: svc("postgres:16"),
    },
  };
}

const PHASE67 = `${MANIFEST.replace("  caches: [redis]\n", `  caches: [redis]\n${TEMPLATE}`)}${SWITCHES}`;

function project(t: { after: (fn: () => void) => void }, manifest = PHASE67): Fixture {
  const f = fixture(t, manifest);
  fs.writeFileSync(path.join(f.main, "compose.yml"), COMPOSE);
  fs.mkdirSync(path.join(f.main, "database"));
  fs.writeFileSync(path.join(f.main, "database", "seed.sql"), "INSERT INTO users VALUES (1);\n");
  f.engine.model = model(f.main);
  return f;
}

const overlayOf = (f: Fixture, id: string): Record<string, any> => JSON.parse(fs.readFileSync(path.join(f.home, "environments", id, "compose.overlay.json"), "utf8"));
const renderedOf = (f: Fixture, id: string, service: string): string => fs.readFileSync(path.join(f.home, "environments", id, "env", `${service}.env`), "utf8");

test("up leaves out what is switched off, says what the others see, and builds the template once from the seed", async (t) => {
  const f = project(t);
  const r = await cli(f, ["up", "--json"]);
  assert.equal(r.code, 0, r.stderr + r.stdout);
  const ov = overlayOf(f, "shop.main");
  assert.deepEqual(Object.keys(ov.services).sort(), ["ae-gateway", "api", "catcher", "mailpit", "redis", "web"], "gps, worker and the dev server are left out; db is the shared server");
  assert.deepEqual(ov.services.api.depends_on, {}, "the edge to gps is dropped because gps says what api sees while it is off");
  const api = renderedOf(f, "shop.main", "api");
  assert.match(api, /^GPS_URL=''$/m);
  assert.match(api, /^REDIS_PREFIX='ae_shop_0_'$/m);
  assert.match(api, /^MAIL_HOST='mailpit'$/m);
  assert.match(api, /^MAIL_PORT='1025'$/m);
  assert.match(api, /^PAY_URL='http:\/\/catcher:8080\/'$/m);
  assert.match(api, /^HOOK_URL=''$/m);

  assert.equal(f.engine.builds.length, 1, "one template build");
  const tpl = f.engine.builds[0] as string;
  assert.match(tpl, /^shop_template_[0-9a-f]{10}$/);
  assert.deepEqual([...(f.engine.tables.get("ae_shop_0_main") ?? [])].sort(), [["plans", 5], ["users", 2]], "the environment's database is a copy of the built template");
  const run = f.engine.calls.find((c) => c.args.includes("run"));
  assert.deepEqual(run?.args.slice(-9), ["run", "--rm", "--no-deps", "-T", "-e", `DB_DATABASE=${tpl}`, "api", "seed", "--fresh"], "the build runs a one-off container of the environment's own model");
  assert.ok(run?.args.includes("ae-shop-0"));

  const s = (await cli(f, ["status", "shop.main", "--json"])).json().environment;
  assert.equal(s.dataClass, "synthetic");
  assert.match(s.dataClassSource, /seed/);
  assert.deepEqual(s.switches, { worker: "off", gps: "off", assets: "built" });
  assert.equal(s.switchSources.assets.detail, "main runs from its main checkout; built assets");
  assert.deepEqual(s.template, { database: tpl, key: s.template.key, copy: "template", createdAt: s.template.createdAt, source: "seed" });
  assert.equal(f.engine.volumes.get("ae-cache-npm")?.labels["dev.event4u.environment.cache"], "npm", "the shared npm cache exists, labelled as a cache");

  // A tree is a copy of the checkout: the same seed keys the same template.
  const copyTree = (name: string): void => {
    for (const e of fs.readdirSync(f.main)) if (e !== ".worktrees") fs.cpSync(path.join(f.main, e), path.join(f.main, ".worktrees", name, e), { recursive: true });
  };
  copyTree("feat");
  assert.equal((await cli(f, ["up", "--tree", "feat"])).code, 0);
  assert.equal(f.engine.builds.length, 1, "a second environment copies the same template");
  fs.writeFileSync(path.join(f.main, "database", "seed.sql"), "INSERT INTO users VALUES (2);\n");
  copyTree("other");
  assert.equal((await cli(f, ["up", "--tree", "other"])).code, 0);
  assert.equal(f.engine.builds.length, 2, "a changed seed builds a new template");
  assert.notEqual(f.engine.builds[1], tpl);
  const store = JSON.parse(fs.readFileSync(path.join(f.home, "templates", "shop.json"), "utf8"));
  assert.deepEqual(store.templates.map((e: any) => e.database), [f.engine.builds[1], tpl]);
});

test("a failed template build leaves no template behind and fails the data step", async (t) => {
  const f = project(t);
  f.engine.buildFails = true;
  const r = await cli(f, ["up", "--json"]);
  assert.equal(r.code, 1);
  assert.match(r.lines().at(-1).reason, /^data: building the template shop_template_[0-9a-f]{10} with api failed/);
  assert.deepEqual([...f.engine.databases].filter((d) => d.startsWith("shop_template_")), []);
});

test("switch on a running environment recreates only the parts whose values changed", async (t) => {
  const f = project(t);
  assert.equal((await cli(f, ["up"])).code, 0);

  let r = await cli(f, ["switch", "gps", "shared", "--json"]);
  assert.equal(r.code, 0, r.stderr);
  let j = r.json();
  assert.deepEqual([j.was, j.value, j.applied, j.restarted, j.started, j.stopped, j.state], ["off", "shared", true, ["api"], [], [], "ready"]);
  assert.match(renderedOf(f, "shop.main", "api"), /^GPS_URL='http:\/\/gps-main:8080'$/m);
  assert.ok(f.engine.calls.some((c) => c.args.join(" ") === "network connect ae-shop-0_default gps-main"), "the main stack's gps joins the environment's network");

  f.engine.recreated = [];
  r = await cli(f, ["switch", "shop.main", "worker", "on", "--json"]);
  j = r.json();
  assert.deepEqual([j.restarted, j.started, j.stopped], [[], ["worker"], []], "a part nobody reads values of starts; nothing else restarts");
  assert.deepEqual(f.engine.recreated, []);
  assert.ok(f.engine.containers.has("ae-shop-0-worker-1"));

  r = await cli(f, ["switch", "worker", "off", "--json"]);
  assert.deepEqual(r.json().stopped, ["worker"]);
  assert.ok(!f.engine.containers.has("ae-shop-0-worker-1"));

  r = await cli(f, ["switch", "gps", "own", "--json"]);
  j = r.json();
  assert.deepEqual([j.restarted, j.started], [["api"], ["gps"]]);
  assert.ok(f.engine.calls.some((c) => c.args.join(" ") === "network disconnect -f ae-shop-0_default gps-main"), "shared → own leaves the main stack's network");
  assert.ok("gps" in overlayOf(f, "shop.main").services.api.depends_on, "own runs gps here, so the Compose dependency stays");

  const s = (await cli(f, ["status", "shop.main", "--json"])).json().environment;
  assert.equal(s.switches.gps, "own");
  assert.equal(s.switchSources.gps.source, "hand");

  assert.equal((await cli(f, ["stop"])).code, 0);
  r = await cli(f, ["switch", "worker", "on", "--json"]);
  assert.deepEqual([r.json().applied, r.json().state], [false, "stopped"], "a stopped environment keeps the value for its next start");
  assert.equal((await cli(f, ["start", "shop.main"])).code, 0);
  assert.ok("worker" in overlayOf(f, "shop.main").services);
  assert.equal((await cli(f, ["switch", "gps", "on"])).code, 2, "a value the switch does not have is refused");
  assert.equal((await cli(f, ["switch", "nope", "on"])).code, 2);
});

test("an impossible selection is refused with its reason, before anything changes", async (t) => {
  const f = project(t, `${PHASE67}`.replace('    off: { api: { GPS_URL: "" } }\n', ""));
  let r = await cli(f, ["plan", "--json"]);
  assert.equal(r.code, 2);
  assert.match(r.json().error.message, /api depends on gps \(Compose\), which gps leaves out while it is off, and gps does not say what api sees then/);
  r = await cli(f, ["plan", "--switch", "gps=own", "--json"]);
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(r.json().plan.leftOut, ["vite", "worker"]);
  assert.deepEqual(r.json().plan.switches.find((x: any) => x.name === "gps"), { name: "gps", kind: "stack", value: "own", values: ["off", "shared", "own"], source: "hand", detail: "set with --switch" });
  assert.equal(r.json().plan.dataClass, "synthetic");
  assert.equal(f.engine.calls.length, 0, "plan runs nothing");

  assert.equal((await cli(f, ["up", "--switch", "gps=own"])).code, 0);
  r = await cli(f, ["switch", "gps", "off", "--json"]);
  assert.equal(r.code, 2);
  assert.deepEqual(r.json().error.reasons, ["api depends on gps (Compose), which gps leaves out while it is off, and gps does not say what api sees then (switches.gps.off.api); switch gps own, or add it"]);
  assert.equal((await cli(f, ["status", "shop.main", "--json"])).json().environment.switches.gps, "own", "nothing changed");
});

test("reset is a person's act and gives the databases a fresh copy of the template", async (t) => {
  const f = project(t);
  assert.equal((await cli(f, ["up"])).code, 0);
  f.engine.tables.get("ae_shop_0_main")?.set("scratch", 99);
  const agent = await cli(f, ["reset", "--json"], { env: { CLAUDECODE: "1" }, tty: true });
  assert.equal(agent.code, 2);
  assert.match(agent.json().error.message, /reset .* is a person's act; this runs inside an agent session \(CLAUDECODE is set\)/);
  assert.ok(f.engine.tables.get("ae_shop_0_main")?.has("scratch"), "the refusal changed nothing");
  const r = await cli(f, ["reset", "--json"], { tty: true });
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(r.json().databases.map((d: any) => [d.database, d.copy]), [["ae_shop_0_main", "template"]]);
  assert.equal(r.json().template.built, false);
  assert.deepEqual([...(f.engine.tables.get("ae_shop_0_main") ?? [])].sort(), [["plans", 5], ["users", 2]]);

  const del = await cli(f, ["remove", "--data", "--json"], { tty: true });
  assert.equal(del.code, 0, del.stderr);
  assert.ok(del.json().removed.databases.some((d: string) => d.startsWith("shop_template_")), "the project's last environment takes its built templates with it");
  assert.deepEqual([...f.engine.databases].filter((d) => d.startsWith("shop_template_")), []);
  assert.equal(fs.existsSync(path.join(f.home, "templates", "shop.json")), false);
});

test("the data class of a hand-made template is real; caches are listed and removable; doctor names dependency mounts and a missing catcher", async (t) => {
  const f = project(t, `${MANIFEST}outbound: { keys: { api: { PAY_URL: catcher } } }\n`);
  f.engine.databases.add("shop_template");
  f.engine.model = model(f.main);
  for (const s of ["gps", "worker", "vite", "mailpit", "catcher"]) delete f.engine.model.services[s];
  f.engine.model.services.api.depends_on = {};
  fs.writeFileSync(path.join(f.main, "compose.yml"), COMPOSE.replace("depends_on: [gps], ", ""));
  assert.equal((await cli(f, ["up"])).code, 0);
  const s = (await cli(f, ["status", "shop.main", "--json"])).json().environment;
  assert.equal(s.dataClass, "real");
  assert.match(renderedOf(f, "shop.main", "api"), /^PAY_URL=''$/m, "a catcher key without a catcher is blocked");

  f.engine.volumes.set("ae-cache-composer", { labels: { "dev.event4u.environment.cache": "composer" }, project: "" });
  const d = (await cli(f, ["doctor", "--json"])).json();
  const checks = d.findings.map((x: any) => `${x.check}: ${x.detail}`);
  assert.ok(checks.some((c: string) => /^dependency-mount: api mounts installed dependencies from the host \(\.\/vendor\)/.test(c)), checks.join("\n"));
  assert.ok(checks.some((c: string) => /^outbound-without-catcher: outbound\.keys\.api\.PAY_URL/.test(c)));

  assert.ok(!d.notOwned.some((x: any) => x.name === "ae-cache-composer"));
  let c = (await cli(f, ["caches", "--json"])).json();
  assert.deepEqual(c.caches, [{ volume: "ae-cache-composer", manager: "composer" }]);
  c = (await cli(f, ["caches", "--remove", "--json"])).json();
  assert.deepEqual(c.removed, ["ae-cache-composer"]);
  assert.equal(f.engine.volumes.has("ae-cache-composer"), false);
});

// Two-environments 1.4: a main-stack join is on the record before it joins, so a start that stops between the two
// (cut off, or a join that failed) still names it, and the next start lets it leave before Compose creates.
test("a main-stack join is recorded before it joins; the next start lets it leave before Compose creates", async (t) => {
  const f = project(t);
  const real = f.engine.run.bind(f.engine);
  f.engine.run = async (a, o) => (a[0] === "network" && a[1] === "connect" && a.at(-1) === "gps-main" ? { code: 1, stdout: "", stderr: "joined, then the answer was lost" } : real(a, o));
  const first = await cli(f, ["up", "--switch", "gps=shared", "--json"]);
  assert.equal(first.lines().at(-1).state, "failed", first.stdout);
  const rec = JSON.parse(fs.readFileSync(path.join(f.home, "environments", "shop.main", "state.json"), "utf8"));
  assert.deepEqual(rec.joined, ["gps-main"], "the record names the join it began");

  f.engine.run = real;
  f.engine.calls = [];
  assert.equal((await cli(f, ["up", "--json"], { clock: { t: START + 60_000 } })).code, 0);
  const at = (p: (a: readonly string[]) => boolean): number => f.engine.calls.findIndex((c) => p(c.args));
  const leave = at((a) => a.join(" ") === "network disconnect -f ae-shop-0_default gps-main");
  const create = at((a) => a[0] === "compose" && a.includes("--no-start"));
  assert.ok(leave >= 0 && leave < create, `gps-main leaves before Compose creates (leave ${leave}, create ${create})`);
});
