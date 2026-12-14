// One environment on the real container engine, only with AE_DOCKER_TESTS=1:
// two tiny public services go up, are probed ready, answer through the gateway
// on 127.0.0.1, and remove --data leaves no labelled resource. It touches only
// resources carrying its own environment's label.
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";

import { main } from "../src/cli.js";
import { callerFrom } from "../src/caller.js";
import { listResources } from "../src/compose.js";
import { DockerEngine } from "../src/engine.js";
import { realDeps } from "../src/cli.js";
import { dockerRun, filesBelow, tempDir } from "./helpers.js";

const ON = process.env.AE_DOCKER_TESTS === "1";

const COMPOSE = `services:
  web:
    image: nginx:alpine
    container_name: aetest-fixed-name
    ports: ["18080:80"]
  api:
    image: busybox
    command: ["httpd", "-f", "-p", "8080", "-h", "/www"]
    volumes: ["./www:/www:ro"]
`;

const manifest = (project: string): string => `version: 1
project: ${project}
compose:
  files: [compose.yml]
gateway:
  routes:
    - { path: /, service: web, port: 80 }
    - { path: /api/, service: api, port: 8080, strip: true }
links:
  - { from: web, to: api, probe: "wget -q -O- http://api:8080/", timeout: 60 }
lifetime: { lifetime: 30m }
`;

test("a real environment: up, ready, answers through the gateway, gone after remove --data", { skip: !ON && "set AE_DOCKER_TESTS=1 to run against the container engine", timeout: 600_000 }, async (t) => {
  const root = tempDir(t, "aedocker-");
  const { suffix, portBase: port } = await dockerRun();
  const name = `aetest-${suffix}`;
  const ID = `${name}.main`;
  const project = path.join(root, name);
  fs.mkdirSync(path.join(project, ".git"), { recursive: true });
  fs.mkdirSync(path.join(project, "www"));
  fs.writeFileSync(path.join(project, "www", "index.html"), "api ok\n");
  fs.writeFileSync(path.join(project, "compose.yml"), COMPOSE);
  fs.writeFileSync(path.join(project, "agent-environment.yml"), manifest(name));
  const home = path.join(root, "home");
  fs.mkdirSync(home);
  fs.writeFileSync(path.join(home, "settings.json"), JSON.stringify({ "ports.base": port }));
  const env = { EVENT4U_ENVIRONMENT_HOME: home, HOME: root };
  const engine = new DockerEngine();
  let out = "";
  const io = { env, tty: true, out: (s: string) => (out += s), err: (s: string) => (out += s) };
  const real = realDeps(io);
  // The supervisor is tested as a process of its own (supervisor.test.ts); here it would outlive the run.
  // The test plays the person (the run itself may sit under an agent program); the caller rule has its own tests.
  const deps = { ...real, cwd: project, caller: callerFrom({}, { agent: null }), spawnDetached: (args: string[]) => (args[0] === "__supervise" ? null : real.spawnDetached(args)) };
  const run = async (args: string[]): Promise<number> => {
    out = "";
    return main(args, io, deps);
  };
  t.after(async () => {
    // Only what carries this run's label, whatever the test reached.
    for (const r of await listResources(engine, { owned: true, id: ID })) {
      await engine.run(r.kind === "container" ? ["rm", "-f", "-v", r.id] : [r.kind, "rm", r.name]);
    }
  });

  const up = await run(["up", "--json"]);
  const lines = out.split("\n").filter(Boolean).map((l) => JSON.parse(l));
  assert.equal(up, 0, out);
  const result = lines.at(-1);
  assert.equal(result.state, "ready");
  assert.equal(result.url, `http://127.0.0.1:${port}/`);
  assert.deepEqual(result.links.map((l: any) => [l.from, l.to, l.ok]), [["web", "api", true], ["this machine", "gateway", true]]);

  const api = await fetch(`http://127.0.0.1:${port}/api/`);
  assert.equal(api.status, 200);
  assert.equal(await api.text(), "api ok\n");
  const web = await fetch(`http://127.0.0.1:${port}/`);
  assert.equal(web.status, 200);
  assert.match(await web.text(), /nginx/i);

  const owned = await listResources(engine, { owned: true, id: ID });
  const containers = owned.filter((r) => r.kind === "container").map((r) => r.name).sort();
  assert.deepEqual(containers, [`ae-${name}-0-ae-gateway-1`, `ae-${name}-0-api-1`, `ae-${name}-0-web-1`], "no fixed container name, every container labelled");
  const ps = await engine.run(["ps", "--filter", `label=dev.event4u.environment.id=${ID}`, "--format", "{{.Ports}}"]);
  const published = ps.stdout.split("\n").filter((l) => l.includes("->"));
  assert.equal(published.length, 1, `only the gateway publishes: ${ps.stdout}`);
  assert.match(published[0] as string, new RegExp(`^127\\.0\\.0\\.1:${port}->80/tcp$`));

  // A lifetime change recreates the gateway alone with the new deadline; a lost state is rebuilt from it.
  const gatewayLabel = async (): Promise<string> => (await engine.run(["inspect", "--format", '{{index .Config.Labels "dev.event4u.environment.lifetime-deadline"}}', `ae-${name}-0-ae-gateway-1`])).stdout.trim();
  const before = await gatewayLabel();
  assert.equal(await run(["lifetime", "--extend", "30m", "--json"]), 0, out);
  const extended = JSON.parse(out).clocks.lifetime.deadline;
  assert.equal(await gatewayLabel(), extended);
  assert.notEqual(extended, before);
  assert.equal((await fetch(`http://127.0.0.1:${port}/api/`)).status, 200, "the gateway answers again");
  fs.rmSync(path.join(home, "environments", ID), { recursive: true });
  assert.equal(await run(["sweep", "--json"]), 0, out);
  assert.deepEqual(JSON.parse(out).rebuilt, [ID]);
  assert.equal(await run(["status", ID, "--json"]), 0, out);
  const rebuilt = JSON.parse(out).environment;
  assert.deepEqual([rebuilt.port, rebuilt.clocks.lifetime.deadline, rebuilt.state], [port, extended, "degraded"], "port from the gateway's published port, deadline from its labels");

  assert.equal(await run(["remove", "--data", "--json"]), 0, out);
  assert.deepEqual(await listResources(engine, { owned: true, id: ID }), []);
  // The home's own files stay: its settings, the slot table and the capacity log every start writes (road-to-an-environment-that-says-what-it-runs 3.5).
  assert.deepEqual(filesBelow(home).map((f) => path.basename(f)).sort(), ["capacity-shadow.jsonl", "settings.json", "slots.json"]);
});
