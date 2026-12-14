// One environment from start to gone, against the FakeEngine.
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";

import { cli, filesBelow, fixture, mkTree, SECRET, START } from "./helpers.js";

test("up prints an operation id first, then progress lines, and ends ready", async (t) => {
  const f = fixture(t);
  f.engine.databases.add("shop_template");
  const r = await cli(f, ["up", "--json"]);
  assert.equal(r.code, 0, r.stderr + r.stdout);
  const lines = r.lines();
  assert.equal(lines[0].event, "accepted");
  assert.match(lines[0].op, /^op-\d{14}-[0-9a-f]{6}$/);
  assert.equal(lines[0].env, "shop.main");
  assert.equal(lines[0].joined, false);
  assert.ok(lines.every((l) => l.contract === 2));
  const steps = lines.filter((l) => l.event === "progress" && l.status === "done").map((l) => l.step);
  assert.deepEqual(steps, ["render", "model", "create", "data", "start", "probe"]);
  const result = lines.at(-1);
  assert.equal(result.event, "result");
  assert.equal(result.state, "ready");
  assert.equal(result.url, "http://127.0.0.1:47100/");
  assert.equal(result.lifetime.value, "8h");
  assert.equal(result.lifetime.source, "built-in");
  assert.equal(result.lifetime.deadline, new Date(START + 8 * 3_600_000).toISOString());
  assert.ok(f.engine.databases.has("ae_shop_0_main"), "the database was made from the template");
});

test("the overlay is the only model the engine starts: isolated, labelled, gateway on loopback", async (t) => {
  const f = fixture(t);
  assert.equal((await cli(f, ["up"])).code, 0);
  const ov = JSON.parse(fs.readFileSync(path.join(f.home, "environments", "shop.main", "compose.overlay.json"), "utf8"));
  assert.equal(ov.name, "ae-shop-0");
  assert.deepEqual(Object.keys(ov.services).sort(), ["ae-gateway", "api", "redis", "web"], "db is replaced by the shared server");
  assert.equal(ov.services.web.container_name, undefined);
  assert.equal(ov.services.web.ports, undefined);
  assert.deepEqual(ov.services.api.depends_on, {}, "the dependency on the replaced db is gone");
  assert.equal(ov.networks.shared.external, undefined, "the external network becomes the environment's own (untouched 2.2)");
  assert.equal(ov.networks.shared.labels["dev.event4u.environment.id"], "shop.main");
  assert.deepEqual(Object.keys(ov.services.api.networks).sort(), ["default", "shared"]);
  for (const s of Object.values(ov.services) as any[]) {
    assert.equal(s.restart, "no");
    assert.equal(s.labels["dev.event4u.environment.id"], "shop.main");
  }
  assert.equal(ov.networks.default.name, undefined, "a project-named network is renamed by the compose project");
  assert.equal(ov.networks.default.labels["dev.event4u.environment.slot"], "0");
  assert.equal(ov.volumes.data.labels["dev.event4u.environment.id"], "shop.main");
  assert.deepEqual(ov.services["ae-gateway"].ports, [{ mode: "ingress", host_ip: "127.0.0.1", target: 80, published: "47100", protocol: "tcp" }]);
  assert.equal(ov.services.api.environment.APP_URL, undefined, "a rendered key leaves the service's own environment");
  assert.equal(ov.services.api.environment.KEEP_ME, "1");
  assert.match(ov.services.api.env_file[0].path, /env[\\/]api\.env$/);
  const conf = fs.readFileSync(path.join(f.home, "environments", "shop.main", "gateway", "default.conf"), "utf8");
  assert.ok(conf.indexOf("location /api/") < conf.indexOf("location / "), "the longer path comes first");
  assert.match(conf, /rewrite \^\/api\/\?\(\.\*\)\$ \/\$1 break;/);
  const rendered = fs.readFileSync(path.join(f.home, "environments", "shop.main", "env", "api.env"), "utf8");
  assert.match(rendered, /^APP_URL='http:\/\/127\.0\.0\.1:47100\/'$/m);
  assert.match(rendered, /^DB_HOST='shared-pg'$/m);
  assert.match(rendered, /^DB_DATABASE='ae_shop_0_main'$/m);
  assert.match(rendered, /^LOG_LEVEL='debug'$/m);
  const connects = f.engine.calls.filter((c) => c.args[0] === "network" && c.args[1] === "connect").map((c) => c.args.slice(2));
  assert.deepEqual(connects, [["ae-shop-0_default", "shared-pg"], ["ae-shop-0_shared", "shared-pg"]], "the shared server joins each of the environment's networks");
});

test("no secret value reaches the state, the operation records, the overlay or the output", async (t) => {
  const f = fixture(t);
  const r = await cli(f, ["up", "--json"]);
  assert.equal(r.code, 0);
  assert.ok(!r.stdout.includes(SECRET) && !r.stderr.includes(SECRET));
  const withSecret = filesBelow(f.home).filter((file) => fs.readFileSync(file, "utf8").includes(SECRET));
  assert.deepEqual(withSecret.map((p) => path.relative(f.home, p)), [path.join("environments", "shop.main", "env", "api.env")], "only the rendered env file holds it");
  const state = JSON.parse(fs.readFileSync(path.join(f.home, "environments", "shop.main", "state.json"), "utf8"));
  assert.deepEqual(state.secretKeys, ["STRIPE_KEY"], "the state names the key");
  if (process.platform !== "win32") assert.equal(fs.statSync(path.join(f.home, "environments", "shop.main", "env", "api.env")).mode & 0o777, 0o600);
  for (const c of f.engine.calls) assert.ok(!c.args.join(" ").includes(SECRET), "no engine argument carries it");
});

test("status, url and logs; stop keeps slot, data and address; start brings it back", async (t) => {
  const f = fixture(t);
  assert.equal((await cli(f, ["up"])).code, 0);
  const st = (await cli(f, ["status", "--json"])).json();
  assert.equal(st.environments.length, 1);
  assert.equal(st.environments[0].clocks.lifetime.deadline, new Date(START + 8 * 3_600_000).toISOString(), "the deadline is in status");
  const one = (await cli(f, ["status", "shop.main", "--services", "--json"])).json().environment;
  assert.ok(one.services.some((s: any) => s.service === "ae-gateway" && s.state === "running"));
  assert.deepEqual(one.links.map((l: any) => [l.from, l.to, l.ok]), [["web", "api", true], ["this machine", "gateway", true]]);
  assert.equal((await cli(f, ["url"])).stdout, "http://127.0.0.1:47100/\n");
  assert.match((await cli(f, ["logs", "shop.main", "web", "--tail", "5"])).stdout, /GET \/ 200/);
  const stop = (await cli(f, ["stop", "--json"])).json();
  assert.equal(stop.state, "stopped");
  assert.equal(stop.retentionDeadline, new Date(START + 7 * 86_400_000).toISOString());
  assert.ok([...f.engine.containers.values()].every((c) => c.state === "exited"));
  assert.ok(f.engine.databases.has("ae_shop_0_main"));
  const start = await cli(f, ["start", "shop.main", "--json"]);
  assert.equal(start.code, 0, start.stdout);
  const s = (await cli(f, ["status", "shop.main", "--json"])).json().environment;
  assert.equal(s.state, "ready");
  assert.equal(s.url, "http://127.0.0.1:47100/", "same address");
  assert.equal(s.clocks.retention.deadline, null, "retention stops when it runs again");
});

test("remove keeps data and slot; remove --data by a person leaves nothing behind", async (t) => {
  const f = fixture(t);
  f.engine.foreign();
  assert.equal((await cli(f, ["up"])).code, 0);
  const kept = (await cli(f, ["remove", "--json"])).json();
  assert.equal(kept.data, false);
  assert.equal(kept.kept.slot, 0);
  assert.deepEqual(kept.kept.databases, ["ae_shop_0_main"]);
  assert.ok(f.engine.owned().volumes.length > 0, "volumes stay");
  assert.equal(f.engine.owned().containers.length, 0);
  assert.equal((await cli(f, ["status", "shop.main", "--json"])).json().environment.state, "parked");

  const refusedAgent = await cli(f, ["remove", "--data", "--json"], { tty: true, env: { CLAUDECODE: "1" } });
  assert.equal(refusedAgent.code, 2);
  assert.match(refusedAgent.json().error.message, /person's act.*CLAUDECODE/);
  const refusedPipe = await cli(f, ["remove", "--data"]);
  assert.equal(refusedPipe.code, 2);

  assert.equal((await cli(f, ["up"])).code, 0, "a parked environment starts again on its slot");
  const gone = (await cli(f, ["remove", "--data", "--json"], { tty: true })).json();
  assert.equal(gone.removed.slot, 0);
  assert.deepEqual(gone.removed.databases, ["ae_shop_0_main"]);
  assert.deepEqual(f.engine.owned(), { containers: [], volumes: [], networks: [] });
  assert.ok(!f.engine.databases.has("ae_shop_0_main"));
  assert.ok(f.engine.containers.has("someone-else") && f.engine.volumes.has("other_data"), "nothing it does not own was touched");
  // The home's own stores stay: the slot table and the capacity shadow log (3.5), both removed with the home.
  assert.deepEqual(filesBelow(f.home).map((p) => path.relative(f.home, p)).sort(), ["capacity-shadow.jsonl", "slots.json"]);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(f.home, "slots.json"), "utf8")).slots, []);
  assert.equal((await cli(f, ["status", "--json"])).json().environments.length, 0);
});

test("a broken link leaves the environment degraded and names the edge", async (t) => {
  const f = fixture(t);
  f.engine.probeFails.add("web");
  const r = await cli(f, ["up", "--json"]);
  assert.equal(r.code, 1);
  const res = r.lines().at(-1);
  assert.equal(res.state, "degraded");
  assert.match(res.reason, /web → api/);
  assert.equal(res.opState, "failed");
});

test("a second up for the same environment joins the running one", async (t) => {
  const f = fixture(t);
  let release!: () => void;
  f.engine.holdUp = new Promise((r) => (release = r));
  const first = cli(f, ["up", "--json"]);
  while (f.engine.count((a) => a.includes("up") && a.includes("-d")) === 0) await new Promise((r) => setImmediate(r));
  const second = cli(f, ["up", "--json"]);
  await new Promise((r) => setTimeout(r, 50));
  release();
  const [a, b] = await Promise.all([first, second]);
  assert.equal(a.code, 0, a.stderr);
  assert.equal(b.code, 0, b.stderr);
  assert.equal(b.lines()[0].joined, true);
  assert.equal(b.lines()[0].op, a.lines()[0].op);
  assert.equal(f.engine.count((x) => x[0] === "compose" && x.includes("up") && x.includes("-d")), 1, "one start, not two");
  assert.ok(b.lines().some((l) => l.event === "progress" && l.step === "probe"), "the joiner sees the progress");
});

test("up --detach returns after the operation id; the worker's pid owns the operation", async (t) => {
  const f = fixture(t);
  const r = await cli(f, ["up", "--detach", "--json"]);
  assert.equal(r.code, 0);
  const l = r.lines();
  assert.equal(l.length, 1);
  const op = JSON.parse(fs.readFileSync(path.join(f.home, "ops", `${l[0].op}.json`), "utf8"));
  assert.equal(op.pid, 2147483646);
  assert.deepEqual(f.engine.calls.map((c) => c.args[0]), ["info"], "nothing ran in the caller but the capacity reading");
});

test("an operation whose process is gone is failed by the next call", async (t) => {
  const f = fixture(t);
  await cli(f, ["up", "--detach"]);
  const st = await cli(f, ["status", "--json"]);
  assert.match(st.stderr, /failed-op/);
  assert.equal(st.json().environments[0].state, "failed");
  const again = await cli(f, ["up", "--json"]);
  assert.equal(again.code, 0, "a new up runs after a dead one");
  assert.equal(again.lines()[0].joined, false);
});

test("eight environments take eight slots and ports; names never collide", async (t) => {
  const f = fixture(t);
  const ports = new Set<number>();
  mkTree(f, ...Array.from({ length: 8 }, (_, i) => `t${i}`));
  for (let i = 0; i < 8; i++) {
    const r = await cli(f, ["up", "--tree", `t${i}`, "--json"]);
    assert.equal(r.code, 0, r.stderr);
    ports.add(Number(new URL(r.lines().at(-1).url).port));
  }
  assert.equal(ports.size, 8);
  const projects = new Set([...f.engine.containers.values()].map((c) => c.project));
  assert.equal(projects.size, 8);
  assert.equal(f.engine.databases.size, 8);
});

test("the lifetime: --for, the manifest, then the built-in; never is a person's act", async (t) => {
  const f = fixture(t);
  mkTree(f, "x");
  const four = (await cli(f, ["up", "--for", "4h", "--json"])).lines().at(-1);
  assert.equal(four.lifetime.value, "4h");
  assert.equal(four.lifetime.source, "flag");
  const bad = await cli(f, ["up", "--for", "soon"]);
  assert.equal(bad.code, 2);
  const agent = await cli(f, ["up", "--tree", "x", "--for", "never", "--json"], { env: { CODEX_THREAD_ID: "t" }, tty: true });
  assert.equal(agent.code, 2);
  assert.match(agent.json().error.message, /a lifetime of never is a person's act/);
  const person = (await cli(f, ["up", "--tree", "x", "--for", "never", "--json"], { tty: true })).lines().at(-1);
  assert.equal(person.lifetime.deadline, null);
  const g = fixture(t, fs.readFileSync(path.join(f.main, "agent-environment.yml"), "utf8") + "lifetime: { lifetime: 2h }\n");
  const m = (await cli(g, ["up", "--json"])).lines().at(-1);
  assert.equal(m.lifetime.source, "manifest");
  assert.equal(m.lifetime.value, "2h");
});

test("sweep stops what is past its lifetime and removes what is past its retention", async (t) => {
  const f = fixture(t);
  const clock = { t: START };
  assert.equal((await cli(f, ["up", "--for", "1h"], { clock })).code, 0);
  clock.t += 2 * 3_600_000;
  const st = await cli(f, ["status", "--json"], { clock });
  assert.match(st.stderr, /sweep: shop\.main: stopped/);
  const rec = st.json().environments[0];
  assert.equal(rec.state, "stopped");
  assert.match(rec.reason, /lifetime ran out/);
  assert.ok(f.engine.databases.has("ae_shop_0_main"), "data stays");
  clock.t += 8 * 86_400_000;
  const after = await cli(f, ["sweep", "--json"], { clock });
  assert.deepEqual(after.json().actions.map((a: any) => a.action), ["removed"]);
  assert.deepEqual(f.engine.owned(), { containers: [], volumes: [], networks: [] });
  assert.ok(!f.engine.databases.has("ae_shop_0_main"));
  assert.equal((await cli(f, ["status", "--json"], { clock })).json().environments.length, 0);
});

test("sweep calls the engine only when a deadline passed; status asks it once what runs, --read-only not at all", async (t) => {
  const f = fixture(t);
  await cli(f, ["up"]);
  const before = f.engine.calls.length;
  await cli(f, ["url"]);
  await cli(f, ["status", "--read-only"]);
  assert.equal(f.engine.calls.length, before);
  await cli(f, ["status"]);
  assert.deepEqual(f.engine.calls.slice(before).map((c) => c.args.slice(0, 2)), [["ps", "-a"]], "one container listing");
});

test("an engine that does not answer exits 5 and leaves the environment failed with the step", async (t) => {
  const f = fixture(t);
  f.engine.down = true;
  const r = await cli(f, ["up", "--json"]);
  assert.equal(r.code, 1);
  assert.match(r.lines().at(-1).reason, /^model: the container engine does not answer/);
  assert.equal((await cli(f, ["stop", "--json"])).code, 0, "nothing was created, so stopping needs no engine");
  const s = await cli(f, ["sweep", "--json"]);
  assert.equal(s.code, 5);
  assert.equal(s.json().error.exit, 5);
});

test("with no Nexus installed every command works and nothing outside the home is written", async (t) => {
  const f = fixture(t);
  const before = new Set(filesBelow(f.root).filter((p) => !p.startsWith(f.home)));
  for (const args of [["plan"], ["up"], ["status"], ["url"], ["logs"], ["stop"], ["start"], ["doctor"], ["sweep"], ["remove"]]) {
    const r = await cli(f, args);
    assert.ok(r.code === 0 || (args[0] === "doctor" && r.code === 1), `${args.join(" ")}: ${r.stderr}`);
  }
  assert.ok(!fs.existsSync(path.join(f.root, ".event4u", "nexus")));
  const after = filesBelow(f.root).filter((p) => !p.startsWith(f.home));
  assert.deepEqual(after.filter((p) => !before.has(p)), []);
});
