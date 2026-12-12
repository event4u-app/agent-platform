// The database per environment on the real engine, only with AE_DOCKER_TESTS=1:
// a MariaDB 11 server of its own (the engine Galawork runs), a template built by
// a one-off seed container, two environments with their own copy, a reset, and
// nothing left after remove --data. It touches only what it created: its server
// container by name, and resources carrying its environments' labels.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";

import { main, realDeps } from "../src/cli.js";
import { listResources } from "../src/compose.js";
import { DockerEngine } from "../src/engine.js";
import { tempDir } from "./helpers.js";

const ON = process.env.AE_DOCKER_TESTS === "1";
const IMAGE = "mariadb:11";

const COMPOSE = `services:
  app:
    image: busybox
    command: ["httpd", "-f", "-p", "8080", "-h", "/www"]
    volumes: ["./www:/www:ro"]
  seed:
    image: ${IMAGE}
    entrypoint: ["sh", "-c"]
    command: ["exit 0"]
`;

const manifest = (server: string): string => `version: 1
project: aedb
compose:
  files: [compose.yml]
gateway:
  routes:
    - { path: /, service: app, port: 8080 }
env:
  seed:
    values: { DB_HOST: "{{db.main.host}}" }
data:
  server: { engine: mariadb, container: ${server}, template: aedb_tpl }
  databases: [ { name: main } ]
  template:
    inputs: [seed]
    build:
      service: seed
      command: ["mariadb --skip-ssl -h \\"$DB_HOST\\" -u root \\"$DB_DATABASE\\" -e \\"CREATE TABLE t (id INT PRIMARY KEY, v VARCHAR(10)); INSERT INTO t VALUES (1, 'a'), (2, 'b')\\""]
      database_key: DB_DATABASE
lifetime: { lifetime: 30m }
`;

test("a database per environment on MariaDB 11: built template, server-side copies, reset, nothing left", { skip: !ON && "set AE_DOCKER_TESTS=1 to run against the container engine", timeout: 900_000 }, async (t) => {
  const engine = new DockerEngine();
  const server = `aetest-maria-${randomBytes(3).toString("hex")}`;
  const ids = ["aedb.main", "aedb.two"];
  t.after(async () => {
    for (const id of ids) for (const r of await listResources(engine, { owned: true, id })) await engine.run(r.kind === "container" ? ["rm", "-f", r.id] : [r.kind, "rm", r.name]);
    await engine.run(["rm", "-f", "-v", server]);
  });

  const started = await engine.run(["run", "-d", "--name", server, "--label", "dev.event4u.environment.test=docker-data", "-e", "MARIADB_ALLOW_EMPTY_ROOT_PASSWORD=1", IMAGE], { timeoutMs: 600_000 });
  assert.equal(started.code, 0, started.stderr);
  const sql = async (q: string): Promise<string> => {
    const r = await engine.run(["exec", server, "mariadb", "-u", "root", "-N", "-B", "-e", q]);
    assert.equal(r.code, 0, r.stderr);
    return r.stdout.trim();
  };
  for (let i = 0; ; i++) {
    // Over TCP: the image's first-run init answers on its socket with networking off.
    if ((await engine.run(["exec", server, "mariadb", "--protocol=tcp", "-h", "127.0.0.1", "-u", "root", "-e", "SELECT 1"])).code === 0) break;
    assert.ok(i < 120, "the server answers within two minutes");
    await new Promise((r) => setTimeout(r, 1000));
  }

  const root = tempDir(t, "aedockerdb-");
  const project = path.join(root, "aedb");
  fs.mkdirSync(path.join(project, ".git"), { recursive: true });
  fs.mkdirSync(path.join(project, "www"));
  fs.mkdirSync(path.join(project, "seed"));
  fs.writeFileSync(path.join(project, "www", "index.html"), "app ok\n");
  fs.writeFileSync(path.join(project, "seed", "rows.sql"), "two rows\n");
  fs.writeFileSync(path.join(project, "compose.yml"), COMPOSE);
  fs.writeFileSync(path.join(project, "agent-environment.yml"), manifest(server));
  const home = path.join(root, "home");
  fs.mkdirSync(home);
  const port = 47_800 + Math.floor(Math.random() * 90);
  fs.writeFileSync(path.join(home, "settings.json"), JSON.stringify({ "ports.base": port }));
  const env = { EVENT4U_ENVIRONMENT_HOME: home, HOME: root };
  let out = "";
  const io = { env, tty: true, out: (s: string) => (out += s), err: (s: string) => (out += s) };
  const deps = { ...realDeps(io), cwd: project };
  const run = async (args: string[]): Promise<number> => {
    out = "";
    return main(args, io, deps);
  };

  assert.equal(await run(["up", "--json"]), 0, out);
  const first = JSON.parse(out.trim().split("\n").at(-1) as string);
  assert.equal(first.state, "ready", out);
  assert.equal(await run(["status", "aedb.main", "--json"]), 0);
  const rec = JSON.parse(out).environment;
  assert.match(rec.template.database, /^aedb_tpl_[0-9a-f]{10}$/);
  assert.equal(rec.template.copy, "server-side", "MariaDB copies table by table on the server");
  assert.equal(rec.dataClass, "synthetic");
  assert.equal(await sql("SELECT COUNT(*) FROM ae_aedb_0_main.t"), "2");

  assert.equal(await run(["up", "--tree", "two", "--json"]), 0, out);
  assert.equal(await sql("SELECT COUNT(*) FROM ae_aedb_1_main.t"), "2");
  assert.equal(await sql(`SELECT COUNT(*) FROM information_schema.schemata WHERE schema_name LIKE 'aedb\\_tpl\\_%'`), "1", "the second environment copied the same template");

  await sql("INSERT INTO ae_aedb_0_main.t VALUES (3, 'c')");
  assert.equal(await sql("SELECT COUNT(*) FROM ae_aedb_0_main.t"), "3");
  assert.equal(await sql("SELECT COUNT(*) FROM ae_aedb_1_main.t"), "2", "no crossing between environments");
  assert.equal(await sql(`SELECT COUNT(*) FROM ${rec.template.database}.t`), "2", "the template is untouched");

  assert.equal(await run(["reset", "aedb.main", "--json"]), 0, out);
  assert.equal(await sql("SELECT COUNT(*) FROM ae_aedb_0_main.t"), "2", "reset gives a fresh copy of the template");

  assert.equal(await run(["remove", "aedb.two", "--data", "--json"]), 0, out);
  assert.equal(await run(["remove", "aedb.main", "--data", "--json"]), 0, out);
  assert.equal(await sql("SELECT COUNT(*) FROM information_schema.schemata WHERE schema_name LIKE 'ae\\_aedb\\_%' OR schema_name LIKE 'aedb\\_tpl\\_%'"), "0", "databases and templates are gone");
  for (const id of ids) assert.deepEqual(await listResources(engine, { owned: true, id }), []);
});
