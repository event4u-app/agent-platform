// Roadmap 3.3 and 3.4 (road-to-environments-that-leave-the-project-untouched): doctor reads the
// engine's networks and names an alias that more than one Compose project answers to (U-D2), and
// a Compose project started by hand in an environment's tree (one writer per project).
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";

import { cli, fixture } from "./helpers.js";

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
