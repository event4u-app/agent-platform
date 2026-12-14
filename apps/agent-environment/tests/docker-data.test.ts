// The database per environment on the real engine, only with AE_DOCKER_TESTS=1:
// a MariaDB 11 server of its own (the engine the consumer project runs), a template built by
// a one-off seed container, two environments with their own copy, a reset, and
// nothing left after remove --data. It touches only what it created: its server
// container by name, and resources carrying its environments' labels.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";

import { callerFrom } from "../src/caller.js";
import { main, realDeps } from "../src/cli.js";
import { listResources } from "../src/compose.js";
import { DockerEngine } from "../src/engine.js";
import { databaseName, mariadb } from "../src/data.js";
import { type DataServer, loadManifest } from "../src/manifest.js";
import { dockerRun, tempDir } from "./helpers.js";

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

const manifest = (project: string, server: string): string => `version: 1
project: ${project}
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
  const { suffix, portBase: port } = await dockerRun(2);
  const name = `aedb-${suffix}`;
  const ids = [`${name}.main`, `${name}.two`];
  const [db0, db1] = [databaseName(name, 0, "main"), databaseName(name, 1, "main")];
  t.after(async () => {
    // The server first: a network it is still joined to cannot be removed. Containers with -v: no anonymous volume stays.
    await engine.run(["rm", "-f", "-v", server]);
    for (const id of ids) for (const r of await listResources(engine, { owned: true, id })) await engine.run(r.kind === "container" ? ["rm", "-f", "-v", r.id] : [r.kind, "rm", r.name]);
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
  const project = path.join(root, name);
  fs.mkdirSync(path.join(project, ".git"), { recursive: true });
  fs.mkdirSync(path.join(project, "www"));
  fs.mkdirSync(path.join(project, "seed"));
  fs.writeFileSync(path.join(project, "www", "index.html"), "app ok\n");
  fs.writeFileSync(path.join(project, "seed", "rows.sql"), "two rows\n");
  fs.writeFileSync(path.join(project, "compose.yml"), COMPOSE);
  fs.writeFileSync(path.join(project, "agent-environment.yml"), manifest(name, server));
  // The second environment's tree: a required repository without its tree never starts.
  for (const d of ["www", "seed"]) fs.cpSync(path.join(project, d), path.join(project, ".worktrees", "two", d), { recursive: true });
  const home = path.join(root, "home");
  fs.mkdirSync(home);
  fs.writeFileSync(path.join(home, "settings.json"), JSON.stringify({ "ports.base": port }));
  const env = { EVENT4U_ENVIRONMENT_HOME: home, HOME: root };
  let out = "";
  const io = { env, tty: true, out: (s: string) => (out += s), err: (s: string) => (out += s) };
  // The test plays the person (the run itself may sit under an agent program); the caller rule has its own tests.
  const real = realDeps(io);
  // The supervisor is tested as a process of its own (supervisor.test.ts); here it would outlive the run.
  const deps = { ...real, cwd: project, caller: callerFrom({}, { agent: null }), spawnDetached: (args: string[]) => (args[0] === "__supervise" ? null : real.spawnDetached(args)) };
  const run = async (args: string[]): Promise<number> => {
    out = "";
    return main(args, io, deps);
  };

  assert.equal(await run(["up", "--json"]), 0, out);
  const first = JSON.parse(out.trim().split("\n").at(-1) as string);
  assert.equal(first.state, "ready", out);
  assert.equal(await run(["status", ids[0], "--json"]), 0);
  const rec = JSON.parse(out).environment;
  assert.match(rec.template.database, /^aedb_tpl_[0-9a-f]{10}$/);
  assert.equal(rec.template.copy, "server-side", "MariaDB copies table by table on the server");
  assert.equal(rec.dataClass, "synthetic");
  assert.equal(await sql(`SELECT COUNT(*) FROM ${db0}.t`), "2");

  assert.equal(await run(["up", "--tree", "two", "--json"]), 0, out);
  assert.equal(await sql(`SELECT COUNT(*) FROM ${db1}.t`), "2");
  assert.equal(await sql(`SELECT COUNT(*) FROM information_schema.schemata WHERE schema_name LIKE 'aedb\\_tpl\\_%'`), "1", "the second environment copied the same template");

  await sql(`INSERT INTO ${db0}.t VALUES (3, 'c')`);
  assert.equal(await sql(`SELECT COUNT(*) FROM ${db0}.t`), "3");
  assert.equal(await sql(`SELECT COUNT(*) FROM ${db1}.t`), "2", "no crossing between environments");
  assert.equal(await sql(`SELECT COUNT(*) FROM ${rec.template.database}.t`), "2", "the template is untouched");

  assert.equal(await run(["reset", ids[0], "--json"]), 0, out);
  assert.equal(await sql(`SELECT COUNT(*) FROM ${db0}.t`), "2", "reset gives a fresh copy of the template");

  // Two-environments 1.2: the check a cut-off copy gets before it is trusted, against the real server.
  const dataServer = loadManifest(path.join(project, "agent-environment.yml")).data.server as DataServer;
  const ctx = { engine, server: dataServer, database: db1, template: rec.template.database as string, password: null };
  assert.deepEqual(await mariadb.whole(ctx), { whole: true, detail: "1 table(s), 2 row(s)" }, "a whole copy is whole");
  await sql(`UPDATE ${db1}.t SET v = 'changed' WHERE id = 1`);
  assert.deepEqual(await mariadb.whole(ctx), { whole: false, detail: `contents differ from ${rec.template.database} in t` }, "same count, other rows: not whole");
  await sql(`DELETE FROM ${db1}.t WHERE id = 1`);
  assert.deepEqual(await mariadb.whole(ctx), { whole: false, detail: `rows differ from ${rec.template.database} in t` });

  assert.equal(await run(["remove", ids[1], "--data", "--json"]), 0, out);
  assert.equal(await run(["remove", ids[0], "--data", "--json"]), 0, out);
  assert.equal(await sql(`SELECT COUNT(*) FROM information_schema.schemata WHERE schema_name IN ('${db0}', '${db1}') OR schema_name LIKE 'aedb\\_tpl\\_%'`), "0", "databases and templates are gone");
  for (const id of ids) assert.deepEqual(await listResources(engine, { owned: true, id }), []);
});
