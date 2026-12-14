// Roadmap 3.3 and 3.4 (road-to-environments-that-leave-the-project-untouched): doctor reads the
// engine's networks and names an alias that more than one Compose project answers to (U-D2), and
// a Compose project started by hand in an environment's tree (one writer per project).
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";

import { cli, fixture, START } from "./helpers.js";

const P = "com.docker.compose.project";
const S = "com.docker.compose.service";
const W = "com.docker.compose.project.working_dir";

function put(f: ReturnType<typeof fixture>, name: string, project: string, service: string, nets: Record<string, string[]>, extra: Record<string, string> = {}): void {
  f.engine.containers.set(name, { name, service, state: "running", labels: { [P]: project, [S]: service, ...extra }, project, nets });
  for (const n of Object.keys(nets)) if (!f.engine.networks.has(n)) f.engine.networks.set(n, { labels: {}, project: "" });
}

const rows = async (f: ReturnType<typeof fixture>, kind: string): Promise<any[]> => ((await cli(f, ["doctor", "--json"])).json().findings as any[]).filter((x) => x.check === kind);

test("3.3: one alias on one network from two Compose projects is a collision, with project, service and network", async (t) => {
  const f = fixture(t);
  put(f, "a-db-1", "alpha", "db", { shared: ["db", "a-db-1"] });
  put(f, "b-db-1", "beta", "db", { shared: ["db", "b-db-1"] });
  const r = await rows(f, "alias-collision");
  assert.equal(r.length, 1);
  assert.match(r[0].detail, /db/);
  assert.match(r[0].detail, /alpha/);
  assert.match(r[0].detail, /beta/);
  assert.match(r[0].detail, /shared/);
  assert.equal(f.engine.count((a) => ["rm", "stop", "up", "connect", "disconnect"].includes(a[0] === "compose" ? "up" : a[0] === "network" ? (a[1] as string) : a[0] as string)), 0, "doctor writes nothing");
});

test("3.3: replicas of one Compose project with the same alias are no collision (U7)", async (t) => {
  const f = fixture(t);
  put(f, "a-db-1", "alpha", "db", { shared: ["db"] });
  put(f, "a-db-2", "alpha", "db", { shared: ["db"] });
  assert.deepEqual(await rows(f, "alias-collision"), []);
});

test("3.3: the same service name on different networks is no collision", async (t) => {
  const f = fixture(t);
  put(f, "a-db-1", "alpha", "db", { alpha_default: ["db"] });
  put(f, "b-db-1", "beta", "db", { beta_default: ["db"] });
  assert.deepEqual(await rows(f, "alias-collision"), []);
});

test("3.3: doctor.collisions: false in the manifest switches the check off", async (t) => {
  const f = fixture(t);
  put(f, "a-db-1", "alpha", "db", { shared: ["db"] });
  put(f, "b-db-1", "beta", "db", { shared: ["db"] });
  const file = path.join(f.main, "agent-environment.yml");
  const manifest = fs.existsSync(file) ? file : (fs.readdirSync(f.main).map((n) => path.join(f.main, n)).find((n) => /\.ya?ml$/.test(n) && /project:/.test(fs.readFileSync(n, "utf8"))) as string);
  fs.writeFileSync(manifest, `${fs.readFileSync(manifest, "utf8")}\ndoctor:\n  collisions: false\n`);
  assert.deepEqual(await rows(f, "alias-collision"), []);
});

test("3.4: a Compose project started by hand in an environment's tree is reported; one Agent Environment started is not", async (t) => {
  const f = fixture(t);
  assert.equal((await cli(f, ["up", "--json"])).code, 0);
  const sf = path.join(f.home, "environments", "shop.main", "state.json");
  const rec = JSON.parse(fs.readFileSync(sf, "utf8"));
  for (const t of Object.values(rec.trees as Record<string, { source: string }>)) t.source = "tree";
  fs.writeFileSync(sf, JSON.stringify(rec));
  const tree = f.main;
  put(f, "hand-web-1", "byhand", "web", {}, { [W]: tree });
  put(f, "elsewhere-web-1", "elsewhere", "web", {}, { [W]: path.join(f.root, "somewhere-else") });
  const j = (await cli(f, ["doctor", "--json"])).json();
  const r = (j.findings as any[]).filter((x) => x.check === "foreign-writer");
  assert.equal(r.length, 1);
  assert.match(r[0].detail, /byhand/);
  assert.equal(r.some((x) => /elsewhere/.test(x.detail)), false, "a project outside every tree is not a finding");
  put(f, "own-web-1", "shop-main", "web", {}, { [W]: tree, "dev.event4u.environment.id": "shop.main" });
  assert.equal((await rows(f, "foreign-writer")).some((x) => /shop-main/.test(x.detail)), false, "an AE-started project is not a finding");
});

test("3.3: a collision carries its alias, network, projects, services and the environments among its holders", async (t) => {
  const f = fixture(t);
  put(f, "ae-shop-1-api-1", "ae-shop-1", "api", { shared: ["api"] }, { "dev.event4u.environment.id": "shop.main" });
  put(f, "other-api-1", "other", "api", { shared: ["api"] });
  const r = await rows(f, "alias-collision");
  assert.equal(r.length, 1);
  assert.equal(r[0].alias, "api");
  assert.equal(r[0].network, "shared");
  assert.deepEqual(r[0].projects, ["ae-shop-1", "other"]);
  assert.deepEqual(r[0].services, ["api"]);
  assert.deepEqual(r[0].environments, ["shop.main"]);
});

test("3.3: a container outside every Compose project that answers to the alias is a holder of its own", async (t) => {
  const f = fixture(t);
  put(f, "b-api-1", "beta", "api", { shared: ["api"] });
  f.engine.containers.set("pairhand", { name: "pairhand", service: "", state: "running", labels: { pairtest: "x" }, project: "", nets: { shared: ["api"] } } as any);
  const r = await rows(f, "alias-collision");
  assert.equal(r.length, 1, "the hand-started copy and beta's api collide");
  assert.equal(r[0].alias, "api");
  assert.deepEqual(r[0].projects, ["beta", "container pairhand"]);
  // Alone, a plain container is no collision.
  f.engine.containers.delete("b-api-1");
  assert.deepEqual(await rows(f, "alias-collision"), []);
});

test("3.3: doctor --collisions reads only the collision check and says whether it is on", async (t) => {
  const f = fixture(t);
  put(f, "a-db-1", "alpha", "db", { shared: ["db"] });
  put(f, "b-db-1", "beta", "db", { shared: ["db"] });
  const on = (await cli(f, ["doctor", "--collisions", "--json"])).json();
  assert.equal(on.collisions, "on");
  assert.deepEqual((on.findings as any[]).map((x) => x.check), ["alias-collision"]);
  assert.equal(f.engine.count((a) => a[0] === "ps" || a[0] === "volume"), 0, "no other engine reading");
  const file = path.join(f.main, "agent-environment.yml");
  const manifest = fs.existsSync(file) ? file : (fs.readdirSync(f.main).map((n) => path.join(f.main, n)).find((n) => /\.ya?ml$/.test(n) && /project:/.test(fs.readFileSync(n, "utf8"))) as string);
  fs.writeFileSync(manifest, `${fs.readFileSync(manifest, "utf8")}\ndoctor:\n  collisions: false\n`);
  const off = (await cli(f, ["doctor", "--collisions", "--json"])).json();
  assert.equal(off.collisions, "off");
  assert.deepEqual(off.findings, []);
});

test("3.3: doctor --collisions is a read: a due sweep does not run, nothing past its lifetime is stopped", async (t) => {
  const f = fixture(t);
  const clock = { t: START };
  assert.equal((await cli(f, ["up", "--for", "1h"], { clock })).code, 0);
  clock.t += 2 * 3_600_000;
  const before = f.engine.calls.length;
  assert.equal((await cli(f, ["doctor", "--collisions", "--json"], { clock })).json().collisions, "on");
  assert.equal(f.engine.calls.slice(before).filter((c) => c.args.includes("stop") || c.args.includes("down") || c.args.includes("rm")).length, 0);
  assert.equal((await cli(f, ["status", "--read-only", "--json"], { clock })).json().environments[0].state, "ready", "past its lifetime, yet the read stopped nothing");
});

test("3.3: doctor --collisions says when the engine could not be read, never a clean result", async (t) => {
  for (const failing of ["ls", "inspect-network", "inspect"] as const) {
    const f = fixture(t);
    put(f, "a-db-1", "alpha", "db", { shared: ["db"] });
    put(f, "b-db-1", "beta", "db", { shared: ["db"] });
    const real = f.engine.run.bind(f.engine);
    (f.engine as any).run = async (args: string[], ...rest: unknown[]) => {
      const hit = failing === "ls" ? args[0] === "network" && args[1] === "ls" : failing === "inspect-network" ? args[0] === "network" && args[1] === "inspect" : args[0] === "inspect";
      return hit ? { code: 1, stdout: "", stderr: "permission denied while trying to connect to the docker API" } : (real as any)(args, ...rest);
    };
    const r = await cli(f, ["doctor", "--collisions", "--json"]);
    const j = r.json();
    assert.notEqual(r.code, 0, failing);
    assert.equal(j.ok, false, failing);
    assert.match(String(j.engine), /permission denied|could not/, failing);
  }
});

test("3.3: engine output doctor cannot parse is an engine failure, never a clean result", async (t) => {
  for (const failing of ["ls", "inspect-network", "inspect"] as const) {
    const f = fixture(t);
    put(f, "a-db-1", "alpha", "db", { shared: ["db"] });
    put(f, "b-db-1", "beta", "db", { shared: ["db"] });
    const real = f.engine.run.bind(f.engine);
    (f.engine as any).run = async (args: string[], ...rest: unknown[]) => {
      const hit = failing === "ls" ? args[0] === "network" && args[1] === "ls" : failing === "inspect-network" ? args[0] === "network" && args[1] === "inspect" : args[0] === "inspect";
      return hit ? { code: 0, stdout: "WARNING: something {not json", stderr: "" } : (real as any)(args, ...rest);
    };
    const r = await cli(f, ["doctor", "--collisions", "--json"]);
    assert.equal(r.json().ok, false, failing);
    assert.match(String(r.json().engine), /could not/, failing);
  }
});

test("3.3: an inspect answer of the wrong shape is an engine failure; an empty engine stays a clean result", async (t) => {
  for (const failing of ["inspect-network", "inspect"] as const) {
    const f = fixture(t);
    put(f, "a-db-1", "alpha", "db", { shared: ["db"] });
    put(f, "b-db-1", "beta", "db", { shared: ["db"] });
    const real = f.engine.run.bind(f.engine);
    (f.engine as any).run = async (args: string[], ...rest: unknown[]) => {
      const hit = failing === "inspect-network" ? args[0] === "network" && args[1] === "inspect" : args[0] === "inspect";
      return hit ? { code: 0, stdout: "[{}]", stderr: "" } : (real as any)(args, ...rest);
    };
    const j = (await cli(f, ["doctor", "--collisions", "--json"])).json();
    assert.equal(j.ok, false, failing);
    assert.match(String(j.engine), /could not/, failing);
  }
  // No container on any network: clean, and no container is inspected.
  const f = fixture(t);
  f.engine.networks.set("lonely", { labels: {}, project: "" });
  const before = f.engine.calls.length;
  const j = (await cli(f, ["doctor", "--collisions", "--json"])).json();
  assert.equal(j.ok, true);
  assert.equal(j.engine, null);
  assert.deepEqual(j.findings, []);
  assert.equal(f.engine.calls.slice(before).filter((c) => c.args[0] === "inspect").length, 0);
});
