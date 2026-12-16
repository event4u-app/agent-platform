// The parts on their own: manifest, clocks, renderer, overlay, gateway, data strategies, caller.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";

import { callerFrom } from "../src/caller.js";
import { checkOverlay, overlay, retarget } from "../src/compose.js";
import { databaseName, mariadb, mysql, postgres } from "../src/data.js";
import { effectsView } from "../src/effects.js";
import { checkSwitchValue, gitChanges, planSelection, resolveSwitches } from "../src/selection.js";
import { dataClassOf } from "../src/template.js";
import { nginxConf, sortedRoutes } from "../src/gateway.js";
import { checkClockValue, deadlineOf, resolveClocks } from "../src/lifetime.js";
import { mainCheckoutOf, parseManifest, treeOf } from "../src/manifest.js";
import { forbiddenHost, parseDotenv, renderSpec, substitute } from "../src/render.js";
import { FakeEngine } from "./fake-engine.js";
import { MANIFEST, modelFor, SWITCHES, TEMPLATE, tempDir } from "./helpers.js";

const FILE = "/p/shop/agent-environment.yml";

test("the manifest: a valid one parses with defaults; an unknown key or another version is refused", () => {
  const m = parseManifest(MANIFEST, FILE);
  assert.equal(m.project, "shop");
  assert.deepEqual(m.repositories, { main: { path: "/p/shop", main: true, role: "required" } });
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
  const p = path.resolve("/x", "shop", ".worktrees", "feat-a", "src");
  assert.equal(treeOf(p), "feat-a");
  assert.equal(mainCheckoutOf(p), path.resolve("/x", "shop"));
  assert.equal(treeOf(path.resolve("/x", "shop")), "main");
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
  assert.deepEqual(f.engine.calls.map((c) => c.args[0]), ["info", "ps"], "nothing started; only the capacity reading and the look for a one-off container left running (two-environments 1.6) asked the engine");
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
  // Native paths: Compose reports bind sources in the host's own form.
  const r = (...xs: string[]) => path.resolve("/r", ...xs);
  const trees = { app: { main: r("shop"), dir: r("shop", ".worktrees", "feat") }, lib: { main: r("lib"), dir: r("lib") } };
  assert.equal(retarget(r("shop", "api"), trees), r("shop", ".worktrees", "feat", "api"));
  assert.equal(retarget(r("shop"), trees), r("shop", ".worktrees", "feat"));
  assert.equal(retarget(r("shop", ".worktrees", "other", "x"), trees), r("shop", ".worktrees", "other", "x"), "a path already in a tree stays");
  assert.equal(retarget(r("shopping", "x"), trees), r("shopping", "x"));
  assert.equal(retarget(r("lib", "x"), trees), r("lib", "x"));
  // Compose prints Windows paths with backslashes, a manifest's may carry forward slashes: both separators count, on every platform.
  const win = { app: { main: "C:\\r\\shop", dir: "C:\\r\\shop\\.worktrees\\feat" } };
  assert.equal(retarget("C:\\r\\shop\\api", win), "C:\\r\\shop\\.worktrees\\feat\\api");
  assert.equal(retarget("C:/r/shop/api", win), "C:\\r\\shop\\.worktrees\\feat/api");
  assert.equal(retarget("C:\\r\\shop\\.worktrees\\other\\x", win), "C:\\r\\shop\\.worktrees\\other\\x", "a path already in a tree stays");
  assert.equal(retarget("C:/r/shop/.worktrees/other/x", win), "C:/r/shop/.worktrees/other/x", "a path already in a tree stays, either separator");
  assert.equal(retarget("C:\\r\\shopping\\x", win), "C:\\r\\shopping\\x");
  // On macOS and Linux a backslash is a file-name character: /srv/shop\assets is a sibling of /srv/shop, not inside it.
  const posix = { app: { main: "/srv/shop", dir: "/srv/shop/.worktrees/feat" } };
  assert.equal(retarget("/srv/shop\\assets", posix), process.platform === "win32" ? "/srv/shop/.worktrees/feat\\assets" : "/srv/shop\\assets");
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
  const server = { engine: "postgres" as const, container: "pg", user: "postgres", passwordSecret: "PG", template: "tpl", copy: "server-side" as const };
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
  const mctx = { engine: m, server: { ...server, engine: "mysql" as const, container: "my", user: "root", copy: "dump" as const }, database: "ae_shop_0_main", password: null };
  assert.equal(await mysql.create(mctx), "dump");
  assert.deepEqual(m.calls.map((c) => c.args.slice(0, 3)), [["exec", "my", "mysql"], ["exec", "my", "sh"]]);
  assert.match(m.calls[1]?.args.at(-1) ?? "", /^mysqldump -u root --single-transaction --routines --triggers tpl \| mysql -u root ae_shop_0_main$/);
  await assert.rejects(postgres.create({ ...ctx, database: "x; DROP" }), /no safe name/);
});

test("a person: no agent marker and no agent program among the parents; an unreadable table is an agent", () => {
  assert.equal(callerFrom({}, { agent: null }).person, true, "no marker, no agent parent: a person, terminal or not");
  assert.equal(callerFrom({}, null).person, false, "an unreadable process table fails closed");
  assert.match(callerFrom({}, { agent: "claude" }).why, /an agent program \(claude\) is among this process's parents/);
  for (const k of ["CLAUDECODE", "CODEX_THREAD_ID", "CODEX_SANDBOX", "AGENT_SWITCH_HOST_PANE"]) assert.equal(callerFrom({ [k]: "1" }, { agent: null }).person, false, k);
});

test("a file delivery for a host tool is written into the tree where git ignores it, refused over a foreign file, and an edited one survives remove", async (t) => {
  const { cli, fixture, realGit } = await import("./helpers.js");
  // web has no bind mount that holds the path, so the file is for a host-side tool (untouched 1.2).
  const manifest = MANIFEST.replace("    secrets: [STRIPE_KEY]\n", "").concat("").replace("env:\n  api:", "env:\n  web:\n    values: { BASE: \"{{env.url}}\" }\n    deliver: { file: web.env.local }\n  api:");
  const f = fixture(t, manifest);
  realGit(f.main, ["web.env.local"]);
  assert.equal((await cli(f, ["up"])).code, 0);
  const file = path.join(f.main, "web.env.local");
  assert.match(fs.readFileSync(file, "utf8"), /^# agent-environment shop\.main: generated/);
  fs.appendFileSync(file, "MINE=1\n");
  const r = (await cli(f, ["remove", "--json"])).json();
  assert.deepEqual(r.kept.files, [file]);
  assert.ok(fs.existsSync(file));
  const g = fixture(t, manifest);
  realGit(g.main, ["web.env.local"]);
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

test("mariadb copies table by table on the server; views, routines or triggers fall back to the dump", async () => {
  const e = new FakeEngine({});
  e.databases.add("tpl");
  e.tables.set("tpl", new Map([["users", 2], ["orders", 7]]));
  const server = { engine: "mariadb" as const, container: "maria", user: "root", passwordSecret: null, template: "tpl", copy: "server-side" as const };
  const ctx = { engine: e, server, database: "ae_shop_0_main", password: null };
  assert.equal(await mariadb.create(ctx), "server-side");
  assert.deepEqual([...(e.tables.get("ae_shop_0_main") ?? [])].sort(), [["orders", 7], ["users", 2]]);
  const batch = e.calls.find((c) => (c.args.at(-1) ?? "").startsWith("SET FOREIGN_KEY_CHECKS=0;"));
  assert.deepEqual(batch?.args.slice(0, 3), ["exec", "maria", "mariadb"], "MariaDB 11 has no mysql binary; the client is mariadb");
  assert.match(batch?.args.at(-1) ?? "", /CREATE TABLE `ae_shop_0_main`\.`orders` LIKE `tpl`\.`orders`; INSERT INTO `ae_shop_0_main`\.`orders` SELECT \* FROM `tpl`\.`orders`;/);

  e.extras.set("tpl", 1);
  const other = { ...ctx, database: "ae_shop_1_main" };
  assert.equal(await mariadb.create(other), "dump");
  assert.match(e.calls.at(-1)?.args.at(-1) ?? "", /^mariadb-dump -u root --single-transaction --routines --triggers tpl \| mariadb -u root ae_shop_1_main$/);
  assert.equal(e.tables.get("ae_shop_1_main")?.get("orders"), 7);

  e.extras.delete("tpl");
  e.tables.get("tpl")?.set("we`ird", 1);
  assert.equal(await mariadb.create({ ...ctx, database: "ae_shop_2_main" }), "dump", "a table name the batch cannot quote goes through the dump");
  assert.throws(() => parseManifest(MANIFEST.replace("template: shop_template }", "template: shop_template, copy: dump }"), FILE), /copy is for mysql and mariadb/);
});

test("the manifest reads switches with a meaning per dependent part, stacks, dev servers, dependencies and effects", () => {
  const m = parseManifest(`${MANIFEST}${SWITCHES}`, FILE);
  assert.deepEqual(m.switches.worker, { kind: "switch", default: "off", values: ["on", "off"], services: ["worker"], meanings: { off: {}, on: {} }, containers: [], requires: [], repository: null, paths: [] });
  assert.equal(m.switches.gps?.kind, "stack");
  assert.deepEqual(m.switches.gps?.values, ["off", "shared", "own"]);
  assert.deepEqual(m.switches.gps?.meanings.off, { api: { GPS_URL: "" } });
  assert.deepEqual(m.switches.gps?.containers, ["gps-main"]);
  assert.equal(m.switches.assets?.kind, "dev");
  assert.deepEqual(m.switches.assets?.paths, ["resources/js", "package.json"]);
  assert.deepEqual(m.dependencies, { vite: { manager: "npm", path: "/app/node_modules" } });
  assert.deepEqual(m.effects.queues, { servers: ["redis"], prefix: { api: ["REDIS_PREFIX"] } });
  assert.deepEqual(m.effects.outbound.keys, { api: { PAY_URL: "catcher", HOOK_URL: "block" } });
  assert.throws(() => parseManifest(`${MANIFEST}switches: { gps: { off: { GPS_URL: "" } } }\n`, FILE), /the values one dependent part sees/);
  assert.throws(() => parseManifest(`${MANIFEST}switches: { a: { services: [x] }, b: { services: [x] } }\n`, FILE), /x is also switched by a/);
  assert.throws(() => parseManifest(`${MANIFEST}switches: { a: { requires: [nope] } }\n`, FILE), /no switch or dev server nope/);
  assert.throws(() => parseManifest(`${MANIFEST}queues: { servers: [api] }\n`, FILE), /not in data\.caches/);
  assert.throws(() => parseManifest(`${MANIFEST}dependencies: { api: { manager: bun, path: /x } }\n`, FILE), /npm, pnpm, yarn, composer/);
});

const SELECTION_SERVICES = {
  web: { depends_on: ["api"] },
  api: { depends_on: { gps: { condition: "service_started" } } },
  gps: {},
  worker: {},
  vite: {},
  redis: {},
};

test("the dependency graph leaves out what is off, drops an edge only where the switch says what the dependent sees, and refuses the rest", () => {
  const m = parseManifest(`${MANIFEST}${SWITCHES}`, FILE);
  const off = planSelection(m, SELECTION_SERVICES, { worker: "off", gps: "off", assets: "built" });
  assert.deepEqual(off.leftOut, ["gps", "vite", "worker"]);
  assert.deepEqual(off.dropped, [{ from: "api", to: "gps", switch: "gps" }]);
  assert.deepEqual(off.meanings, { api: { GPS_URL: "" } });
  const shared = planSelection(m, SELECTION_SERVICES, { worker: "off", gps: "shared", assets: "built" });
  assert.deepEqual(shared.joins, ["gps-main"]);
  assert.deepEqual(shared.meanings.api, { GPS_URL: "http://gps-main:8080" });
  assert.deepEqual(planSelection(m, SELECTION_SERVICES, { worker: "on", gps: "own", assets: "watch" }).leftOut, []);

  const noMeaning = parseManifest(`${MANIFEST}switches: { gps: { services: [gps] } }\n`, FILE);
  assert.throws(() => planSelection(noMeaning, SELECTION_SERVICES, { gps: "off" }), (e: any) => e.exit === 2 && /api depends on gps \(Compose\), which gps leaves out while it is off, and gps does not say what api sees then \(switches\.gps\.off\.api\)/.test(e.message));
  const needs = parseManifest(`${MANIFEST}switches: { worker: { services: [worker], requires: [mail] }, mail: { services: [redis] } }\n`, FILE);
  assert.throws(() => planSelection(needs, SELECTION_SERVICES, { worker: "on", mail: "off" }), /worker is on and needs mail, which is off; switch mail on first, or worker off/);
  const missing = parseManifest(`${MANIFEST}switches: { x: { services: [nothere] } }\n`, FILE);
  assert.throws(() => planSelection(missing, SELECTION_SERVICES, {}), /x switches nothere, which the Compose files do not have/);
  const noEntry = parseManifest(MANIFEST.replace("    - { path: /api/, service: api, port: 8080, strip: true }\n", "").replace("service: web, port: 80", "service: gps, port: 80") + "switches: { gps: { services: [gps], off: { api: { GPS_URL: \"\" } } } }\n", FILE);
  assert.throws(() => planSelection(noEntry, SELECTION_SERVICES, { gps: "off" }), /no entry/);
  assert.throws(() => checkSwitchValue(m, "gps", "on"), /gps is off, shared, own/);
  const seeder = parseManifest(`${MANIFEST.replace("  caches: [redis]\n", `  caches: [redis]\n${TEMPLATE.replace("service: api", "service: worker")}`)}switches: { worker: { services: [worker] } }\n`, FILE);
  assert.throws(() => planSelection(seeder, SELECTION_SERVICES, { worker: "off" }), /the template is built by worker, which worker leaves out while it is off/);
});

test("a dev server watches only when the tree changed its front-end paths against the main checkout", (t) => {
  const root = tempDir(t);
  const main = path.join(root, "web");
  const g = (cwd: string, ...a: string[]): string => execFileSync("git", a, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  fs.mkdirSync(path.join(main, "resources", "js"), { recursive: true });
  fs.mkdirSync(path.join(main, "app"));
  fs.writeFileSync(path.join(main, "resources", "js", "app.js"), "1\n");
  fs.writeFileSync(path.join(main, "app", "a.php"), "1\n");
  g(main, "init", "-q", "-b", "main");
  g(main, "-c", "user.email=t@example.com", "-c", "user.name=t", "add", ".");
  g(main, "-c", "user.email=t@example.com", "-c", "user.name=t", "commit", "-q", "-m", "one");
  const tree = path.join(main, ".worktrees", "feat");
  g(main, "worktree", "add", "-q", "-b", "feat", tree);
  assert.equal(gitChanges(tree, main, ["resources/js"]).changed, false);
  fs.writeFileSync(path.join(tree, "app", "a.php"), "2\n");
  assert.equal(gitChanges(tree, main, ["resources/js"]).changed, false, "a back-end change keeps built assets");
  fs.writeFileSync(path.join(tree, "resources", "js", "new.js"), "x\n");
  const c = gitChanges(tree, main, ["resources/js"]);
  assert.equal(c.changed, true, "an untracked front-end file counts");
  assert.match(c.detail, /resources\/js\/new\.js/);
  assert.equal(gitChanges(path.join(root, "nowhere"), main, ["resources/js"]).changed, false);
  // 5.5f: the read takes no lock in the tree's git directory. A front-end file whose only change is a newer mtime leaves
  // the stale index as it is and counts as no change; a tracked front-end edit counts.
  fs.rmSync(path.join(tree, "resources", "js", "new.js"));
  const later = new Date(Date.now() + 120_000);
  fs.utimesSync(path.join(tree, "resources", "js", "app.js"), later, later);
  const index = g(tree, "rev-parse", "--path-format=absolute", "--git-path", "index").trim();
  const before = `${fs.statSync(index).mtimeMs}:${fs.readFileSync(index).toString("base64")}`;
  assert.equal(gitChanges(tree, main, ["resources/js"]).changed, false, "a newer mtime alone is no change");
  assert.equal(`${fs.statSync(index).mtimeMs}:${fs.readFileSync(index).toString("base64")}`, before, "the read rewrote the tree's index");
  fs.writeFileSync(path.join(tree, "resources", "js", "app.js"), "2\n");
  const edited = gitChanges(tree, main, ["resources/js"]);
  assert.equal(edited.changed, true, "a tracked front-end edit counts");
  assert.match(edited.detail, /resources\/js\/app\.js/);

  const m = parseManifest(`${MANIFEST}${SWITCHES}`.replace("repository: main", "repository: main"), FILE);
  const resolved = resolveSwitches(m, null, { main: { dir: "/p/shop/.worktrees/feat" } }, {}, () => ({ changed: true, detail: "changed" }));
  assert.deepEqual(resolved.values, { worker: "off", gps: "off", assets: "watch" });
  assert.equal(resolved.sources.assets?.source, "changes");
  const onMain = resolveSwitches(m, null, { main: { dir: "/p/shop" } }, {}, () => ({ changed: true, detail: "x" }));
  assert.equal(onMain.values.assets, "built", "the main checkout always runs built assets");
  const kept = resolveSwitches(m, { values: { assets: "built", gps: "own" }, sources: { assets: { source: "hand", detail: "" }, gps: { source: "hand", detail: "" } } }, { main: { dir: "/p/shop/.worktrees/feat" } }, {}, () => ({ changed: true, detail: "x" }));
  assert.deepEqual([kept.values.assets, kept.values.gps], ["built", "own"], "a value set by hand stays");
});

test("dependencies per tree: an own volume, a shared cache per manager, and never the main checkout's installed ones", (t) => {
  const root = tempDir(t);
  const main = path.join(root, "shop");
  const tree = path.join(main, ".worktrees", "feat");
  fs.mkdirSync(path.join(main, "node_modules"), { recursive: true });
  fs.mkdirSync(tree, { recursive: true });
  const m = parseManifest(`${MANIFEST}dependencies: { api: { manager: pnpm, path: /app/node_modules } }\n`, path.join(main, "agent-environment.yml"));
  const model = modelFor(main);
  model.services.api.volumes.push({ type: "bind", source: path.join(main, "node_modules"), target: "/app/node_modules" });
  const ov = overlay(model, { manifest: m, composeProject: "ae-shop-0", labels: { "dev.event4u.environment.id": "shop.feat" }, envFiles: {}, envKeys: {}, trees: { main: { main, dir: tree } }, gatewayConf: "/h/gw.conf", binding: { address: "127.0.0.1", port: 47100, shared: false } });
  const vols = ov.services.api.volumes.map((v: any) => [v.type, v.source, v.target]);
  assert.ok(vols.some((v: string[]) => v[0] === "volume" && v[1] === "deps-api" && v[2] === "/app/node_modules"), "the environment's own install volume replaces the bind");
  assert.ok(vols.some((v: string[]) => v[1] === "ae-cache-pnpm" && v[2] === "/ae-cache/pnpm"));
  assert.ok(!vols.some((v: string[]) => v[0] === "bind" && /node_modules/.test(v[1])));
  assert.equal(ov.services.api.environment.npm_config_store_dir, "/ae-cache/pnpm");
  assert.deepEqual(ov.volumes["ae-cache-pnpm"], { external: true, name: "ae-cache-pnpm" });
  assert.equal(ov.volumes["deps-api"].labels["dev.event4u.environment.id"], "shop.feat");
  assert.deepEqual(checkOverlay(ov, "shop.feat").filter((p) => /volume/.test(p)), [], "the cache is external, the own volume labelled");

  // A tree whose node_modules is a symlink to the main checkout's: refused with the way out.
  if (process.platform !== "win32") {
    fs.symlinkSync(path.join(main, "node_modules"), path.join(tree, "node_modules"));
    const plain = parseManifest(MANIFEST, path.join(main, "agent-environment.yml"));
    const bad = modelFor(main);
    bad.services.api.volumes.push({ type: "bind", source: path.join(main, "node_modules"), target: "/app/node_modules" });
    assert.throws(
      () => overlay(bad, { manifest: plain, composeProject: "ae-shop-0", labels: {}, envFiles: {}, envKeys: {}, trees: { main: { main, dir: tree } }, gatewayConf: "/h/gw.conf", binding: { address: "127.0.0.1", port: 47100, shared: false } }),
      (e: any) => e.exit === 2 && /api would mount .*node_modules, the main checkout's installed dependencies, at \/app\/node_modules; .*declare dependencies\.<service>/.test(e.message),
    );
  }
});

test("effects: queue keys get the environment's prefix, mail its catcher or the off values, outbound keys a catcher or nothing", () => {
  const m = parseManifest(`${MANIFEST}${SWITCHES}`, FILE);
  const ctx = { manifest: m, coords: { id: "shop.main", project: "shop", tree: "main", slot: 3, port: 47103, url: "http://127.0.0.1:47103/", composeProject: "ae-shop-3" }, databases: [], switches: {}, trees: {} };
  const spec = { ...m.env.api!, secrets: [] };
  const r = renderSpec({ ...spec, template: null, values: { PAY_URL: "https://pay.example.com", MAIL_HOST: "smtp.example.com" } }, ctx, "env.api", "api");
  assert.equal(r.values.REDIS_PREFIX, "ae_shop_3_");
  assert.equal(r.values.MAIL_HOST, "mailpit");
  assert.equal(r.values.MAIL_PORT, "1025");
  assert.equal(r.values.PAY_URL, "http://catcher:8080/", "an outbound key goes to the catcher, whatever the template said");
  assert.equal(r.values.HOOK_URL, "", "a blocked one is empty");
  const off = parseManifest(`${MANIFEST}mail: { catcher: off, off: { api: { MAIL_MAILER: log } } }\noutbound: { keys: { api: { PAY_URL: catcher } } }\n`, FILE);
  const r2 = renderSpec({ ...spec, template: null, values: { PAY_URL: "https://pay.example.com" } }, { ...ctx, manifest: off }, "env.api", "api");
  assert.equal(r2.values.MAIL_MAILER, "log");
  assert.equal(r2.values.PAY_URL, "", "catcher without a catcher is blocked");
  assert.deepEqual(effectsView(off), { queuePrefixKeys: 0, mail: "off", outbound: [{ key: "api.PAY_URL", to: "blocked" }] });
});

test("the data class comes from the data source; real is the guess for a template made by hand", () => {
  assert.deepEqual(dataClassOf(parseManifest(MANIFEST, FILE)).class, "real");
  assert.deepEqual(dataClassOf(parseManifest(`${MANIFEST.replace("  caches: [redis]\n", `  caches: [redis]\n${TEMPLATE}`)}`, FILE)).class, "synthetic");
  assert.deepEqual(dataClassOf(parseManifest(MANIFEST.replace("  caches: [redis]\n", "  caches: [redis]\n  class: synthetic\n"), FILE)).source, "the manifest's data.class");
  assert.deepEqual(dataClassOf(parseManifest("version: 1\nproject: a\ncompose: { files: [c.yml] }\ngateway: { routes: [ { path: /, service: w, port: 80 } ] }\n", FILE)).class, "synthetic");
});
