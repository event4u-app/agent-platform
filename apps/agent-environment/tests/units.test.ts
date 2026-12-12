// The parts on their own: manifest, clocks, renderer, overlay, gateway, data strategies, caller.
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";

import { callerFrom } from "../src/caller.js";
import { checkOverlay, overlay, retarget } from "../src/compose.js";
import { databaseName, mysql, postgres } from "../src/data.js";
import { nginxConf, sortedRoutes } from "../src/gateway.js";
import { checkClockValue, deadlineOf, resolveClocks } from "../src/lifetime.js";
import { mainCheckoutOf, parseManifest, treeOf } from "../src/manifest.js";
import { forbiddenHost, parseDotenv, substitute } from "../src/render.js";
import { FakeEngine } from "./fake-engine.js";
import { MANIFEST, modelFor, tempDir } from "./helpers.js";

const FILE = "/p/shop/agent-environment.yml";

test("the manifest: a valid one parses with defaults; an unknown key or another version is refused", () => {
  const m = parseManifest(MANIFEST, FILE);
  assert.equal(m.project, "shop");
  assert.deepEqual(m.repositories, { main: { path: "/p/shop", main: true } });
  assert.equal(m.gateway.image, "nginx:alpine");
  assert.deepEqual(m.links[0]?.probe, ["wget", "-q", "-O-", "http://api:8080/health"]);
  assert.equal(m.data.server?.user, "postgres");
  assert.deepEqual(m.switches, {});
  assert.throws(() => parseManifest(MANIFEST.replace("version: 1", "version: 2"), FILE), /version: expected 1/);
  assert.throws(() => parseManifest(`${MANIFEST}colour: red\n`, FILE), /unknown key "colour"/);
  assert.throws(() => parseManifest(MANIFEST.replace("project: shop", "project: Shop!"), FILE), /project/);
  assert.throws(() => parseManifest(MANIFEST.replace("    - { path: /api/, service: api, port: 8080, strip: true }", "    - { path: /, service: api, port: 8080 }"), FILE), /routed twice/);
  assert.throws(() => parseManifest(MANIFEST.replace("    secrets: [STRIPE_KEY]", "    secrets: [STRIPE_KEY]\n    deliver: { file: .env.local }"), FILE), /a file delivery carries no secrets/);
  assert.throws(() => parseManifest(MANIFEST.replace("lifetime", "x") + "lifetime: { lifetime: soon }\n", FILE), /lifetime\.lifetime/);
  assert.throws(() => parseManifest("version: 1\nproject: a\nrepositories: { a: { path: . }, b: { path: ../b } }\ncompose: { files: [c.yml] }\ngateway: { routes: [ { path: /, service: w, port: 80 } ] }\n", FILE), /exactly one repository is main/);
  assert.throws(() => parseManifest("version: 1\nproject: a\ncompose: { files: [c.yml] }\ngateway: { routes: [ { path: /, service: w, port: 80 } ] }\nswitches: { gps: { default: maybe } }\n", FILE), /on or off/);
});

test("the tree of a folder and its main checkout come from .worktrees/<name>", () => {
  const p = path.join("/x", "shop", ".worktrees", "feat-a", "src");
  assert.equal(treeOf(p), "feat-a");
  assert.equal(mainCheckoutOf(p), path.join("/x", "shop"));
  assert.equal(treeOf(path.join("/x", "shop")), "main");
});

test("clocks resolve --for, then the manifest, then the setting, then the built-in", () => {
  const now = new Date("2026-12-12T09:00:00Z");
  const c = resolveClocks({ flag: {}, manifest: { retention: "3d" }, setting: { lifetime: "6h", retention: "9d", share: "1h" } }, now);
  assert.deepEqual([c.lifetime.value, c.lifetime.source], ["6h", "setting"]);
  assert.deepEqual([c.retention.value, c.retention.source], ["3d", "manifest"]);
  assert.equal(c.lifetime.deadline, "2026-12-12T15:00:00.000Z");
  assert.equal(c.retention.deadline, null, "retention starts when it stops");
  assert.deepEqual([resolveClocks({ flag: {}, manifest: {}, setting: {} }, now).share.value], ["2h"]);
  assert.equal(resolveClocks({ flag: { lifetime: "never" }, manifest: {}, setting: {} }, now).lifetime.deadline, null);
  assert.equal(deadlineOf("2026-12-24T18:00:00Z", now), "2026-12-24T18:00:00.000Z");
  assert.throws(() => checkClockValue("0h", "--for"), /duration/);
  assert.throws(() => checkClockValue("8 hours", "--for"), /duration/);
});

test("the renderer: placeholders, dotenv, and the forbidden-host guard", () => {
  assert.deepEqual(parseDotenv("# c\nexport A=1\nB=\"x y\"\nC='z' \nD=v # note\n"), { A: "1", B: "x y", C: "z", D: "v" });
  assert.equal(substitute("{{env.url}}api", { "env.url": "http://127.0.0.1:47100/" }, "w"), "http://127.0.0.1:47100/api");
  assert.throws(() => substitute("{{env.nope}}", { "env.url": "" }, "env.api.values.X"), /no placeholder \{\{env\.nope\}\}/);
  assert.equal(forbiddenHost("http://127.0.0.1:47100/", 47100, []), null);
  assert.match(forbiddenHost("http://localhost:8080/api", 47100, []) ?? "", /viewer's own machine/);
  assert.match(forbiddenHost("http://host.docker.internal:5432", 47100, []) ?? "", /host alias/);
  assert.match(forbiddenHost("https://api.shop.example.com/v1", 47100, ["shop.example.com"]) ?? "", /forbids/);
  assert.equal(forbiddenHost("redis://localhost:6379", 47100, []), null, "only browser-facing addresses on loopback");
  assert.equal(forbiddenHost("https://notshop.example.community", 47100, ["shop.example.com"]), null);
});

test("a rendered value that points at another machine's stack stops the start and names the key", async (t) => {
  const { cli, fixture } = await import("./helpers.js");
  const f = fixture(t, MANIFEST.replace('APP_URL: "{{env.url}}"', 'APP_URL: "http://localhost:3000"'));
  const r = await cli(f, ["up", "--json"]);
  assert.equal(r.code, 1);
  assert.match(r.lines().at(-1).reason, /render: env\.api: APP_URL points at localhost:3000/);
  assert.equal(f.engine.calls.length, 0, "nothing started");
});

test("a missing secret key is refused by name; the value is never in a message", async (t) => {
  const { cli, fixture } = await import("./helpers.js");
  const f = fixture(t, MANIFEST.replace("secrets: [STRIPE_KEY]", "secrets: [STRIPE_KEY, MAIL_PASSWORD]"));
  const r = await cli(f, ["up", "--json"]);
  assert.match(r.lines().at(-1).reason, /the secret MAIL_PASSWORD is not set in .*\.env/);
});

test("the overlay check finds a published port, a fixed name, a missing label and an external network", () => {
  const bad = { services: { a: { ports: ["1:1"], container_name: "x", labels: {} } }, networks: { n: { external: true } }, volumes: { v: {} } };
  assert.deepEqual(checkOverlay(bad, "shop.main"), ["service a still publishes a port", "service a still has a fixed container name", "service a carries no ownership label", "network n is external", "volume v carries no ownership label"]);
});

test("bind sources and build contexts under a main checkout move to that repository's tree", () => {
  const trees = { app: { main: "/r/shop", dir: "/r/shop/.worktrees/feat" }, lib: { main: "/r/lib", dir: "/r/lib" } };
  assert.equal(retarget("/r/shop/api", trees), "/r/shop/.worktrees/feat/api");
  assert.equal(retarget("/r/shop", trees), "/r/shop/.worktrees/feat");
  assert.equal(retarget("/r/shop/.worktrees/other/x", trees), "/r/shop/.worktrees/other/x", "a path already in a tree stays");
  assert.equal(retarget("/r/shopping/x", trees), "/r/shopping/x");
  assert.equal(retarget("/r/lib/x", trees), "/r/lib/x");
});

test("the overlay refuses network_mode: host and a route to a service Compose does not have", () => {
  const m = parseManifest(MANIFEST, FILE);
  const base = { manifest: m, composeProject: "ae-shop-0", labels: { "dev.event4u.environment.id": "shop.main" }, envFiles: {}, envKeys: {}, trees: {}, gatewayConf: "/h/c", binding: { address: "127.0.0.1", port: 47100, shared: false } };
  const model = modelFor("/p/shop");
  model.services.web.network_mode = "host";
  assert.throws(() => overlay(model, base), /network_mode: host/);
  const m2 = parseManifest(MANIFEST.replace("service: web, port: 80", "service: www, port: 80"), FILE);
  assert.throws(() => overlay(modelFor("/p/shop"), { ...base, manifest: m2 }), /goes to www/);
});

test("the gateway routes the longest path first and strips only where asked", () => {
  const routes = [
    { path: "/", service: "web", port: 80, strip: false },
    { path: "/api/v2/", service: "api2", port: 80, strip: false },
    { path: "/api/", service: "api", port: 8080, strip: true },
  ];
  assert.deepEqual(sortedRoutes(routes).map((r) => r.path), ["/api/v2/", "/api/", "/"]);
  const conf = nginxConf(routes);
  assert.match(conf, /resolver 127\.0\.0\.11/);
  assert.equal((conf.match(/rewrite /g) ?? []).length, 1);
  assert.match(conf, /set \$upstream http:\/\/api:8080;/);
});

test("the database strategies: postgres from a template, mysql by dump and restore, the password only in the engine's environment", async () => {
  const e = new FakeEngine({});
  const server = { engine: "postgres" as const, container: "pg", user: "postgres", passwordSecret: "PG", template: "tpl" };
  const ctx = { engine: e, server, database: databaseName("my-shop", 3, "main"), password: "devpw" };
  assert.equal(ctx.database, "ae_my_shop_3_main");
  assert.equal(await postgres.exists(ctx), false);
  await postgres.create(ctx);
  assert.equal(await postgres.exists(ctx), true);
  const create = e.calls.find((c) => c.args.at(-1)?.startsWith("CREATE DATABASE"));
  assert.deepEqual(create?.args.slice(0, 4), ["exec", "-e", "PGPASSWORD", "pg"]);
  assert.equal(create?.args.at(-1), 'CREATE DATABASE "ae_my_shop_3_main" TEMPLATE "tpl"');
  assert.deepEqual(create?.env, { PGPASSWORD: "devpw" });
  for (const c of e.calls) assert.ok(!c.args.includes("devpw"));
  await postgres.drop(ctx);
  assert.equal(await postgres.exists(ctx), false);

  const m = new FakeEngine({});
  const mctx = { engine: m, server: { ...server, engine: "mysql" as const, container: "my", user: "root" }, database: "ae_shop_0_main", password: null };
  await mysql.create(mctx);
  assert.deepEqual(m.calls.map((c) => c.args.slice(0, 3)), [["exec", "my", "mysql"], ["exec", "my", "sh"]]);
  assert.match(m.calls[1]?.args.at(-1) ?? "", /^mysqldump -u root --single-transaction --routines --triggers tpl \| mysql -u root ae_shop_0_main$/);
  await assert.rejects(postgres.create({ ...ctx, database: "x; DROP" }), /no safe name/);
});

test("a person is a terminal with no agent marker", () => {
  assert.equal(callerFrom({}, true).person, true);
  assert.equal(callerFrom({}, false).person, false);
  for (const k of ["CLAUDECODE", "CODEX_THREAD_ID", "AGENT_SWITCH_HOST_PANE"]) assert.equal(callerFrom({ [k]: "1" }, true).person, false, k);
});

test("a file delivery is written into the tree, refused over a foreign file, and an edited one survives remove", async (t) => {
  const { cli, fixture } = await import("./helpers.js");
  const manifest = MANIFEST.replace("    secrets: [STRIPE_KEY]\n", "").concat("").replace("env:\n  api:", "env:\n  web:\n    values: { BASE: \"{{env.url}}\" }\n    deliver: { file: web.env.local }\n  api:");
  const f = fixture(t, manifest);
  assert.equal((await cli(f, ["up"])).code, 0);
  const file = path.join(f.main, "web.env.local");
  assert.match(fs.readFileSync(file, "utf8"), /^# agent-environment shop\.main: generated/);
  fs.appendFileSync(file, "MINE=1\n");
  const r = (await cli(f, ["remove", "--json"])).json();
  assert.deepEqual(r.kept.files, [file]);
  assert.ok(fs.existsSync(file));
  const g = fixture(t, manifest);
  fs.writeFileSync(path.join(g.main, "web.env.local"), "HANDWRITTEN=1\n");
  const up = await cli(g, ["up", "--json"]);
  assert.match(up.lines().at(-1).reason, /exists and was not written by this environment/);
  assert.equal(fs.readFileSync(path.join(g.main, "web.env.local"), "utf8"), "HANDWRITTEN=1\n");
});

test("an operation event whose text looks like a secret is stored as a withheld notice; a guarded store refuses with exit 4", async (t) => {
  const { appendEvent, readEvents } = await import("../src/ops.js");
  const { writeGuarded } = await import("../src/home.js");
  const { SECRET } = await import("./helpers.js");
  const home = path.join(tempDir(t), "home");
  const env = { EVENT4U_ENVIRONMENT_HOME: home };
  appendEvent(env, { op: "op-20261212090000-abcdef", at: "x", step: "start", status: "failed", detail: `docker said ${SECRET}` });
  const [e] = readEvents(env, "op-20261212090000-abcdef").events;
  assert.equal(e?.detail, "(withheld: the text looked like it holds a secret)");
  assert.ok(!fs.readFileSync(path.join(home, "ops", "op-20261212090000-abcdef.events.jsonl"), "utf8").includes(SECRET));
  assert.throws(() => writeGuarded("environment.state", path.join(home, "x.json"), `{"k":"${SECRET}"}`), (err: any) => err.exit === 4);
  assert.equal(fs.existsSync(path.join(home, "x.json")), false);
});
