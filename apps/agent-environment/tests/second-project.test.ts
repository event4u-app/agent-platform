// Roadmap 9.1 on the real container engine, only with AE_DOCKER_TESTS=1: an
// unrelated single-repository Compose project (tests/fixtures/second-project, a
// Python visit counter and Redis, written with fixed names and host ports) runs
// after init with no change to its Compose file. On a machine with one private
// network address it is then shared (roadmap 8, AC-5): without the credential
// the address answers 401, with it 200, Redis answers nowhere, and after the
// share's deadline the address answers nothing. Touches only resources carrying
// its own environment's label.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as net from "node:net";
import * as path from "node:path";
import { test } from "node:test";

import { callerFrom } from "../src/caller.js";
import { main, realDeps } from "../src/cli.js";
import { listResources } from "../src/compose.js";
import { DockerEngine } from "../src/engine.js";
import { chooseAddress } from "../src/share.js";
import * as os from "node:os";
import { APP_DIR, dockerRun, filesBelow, tempDir } from "./helpers.js";

const ON = process.env.AE_DOCKER_TESTS === "1";
const FIXTURE = path.join(APP_DIR, "tests", "fixtures", "second-project");

function copy(from: string, to: string): void {
  fs.mkdirSync(to, { recursive: true });
  for (const e of fs.readdirSync(from, { withFileTypes: true })) {
    const a = path.join(from, e.name);
    const b = path.join(to, e.name);
    if (e.isDirectory()) copy(a, b);
    else fs.copyFileSync(a, b);
  }
}

const sha = (file: string): string => createHash("sha256").update(fs.readFileSync(file)).digest("hex");

/** Whether anything accepts a TCP connection at host:port within a second. */
function answers(host: string, port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const s = net.connect({ host, port, timeout: 1000 });
    s.once("connect", () => (s.destroy(), resolve(true)));
    s.once("timeout", () => (s.destroy(), resolve(false)));
    s.once("error", () => resolve(false));
  });
}

test("9.1: a second project runs after init with no change to its Compose file; shared, it asks for access and ends on time", { skip: !ON && "set AE_DOCKER_TESTS=1 to run against the container engine", timeout: 900_000 }, async (t) => {
  const root = tempDir(t, "aesecond-");
  const { suffix, portBase: port } = await dockerRun();
  // init names the project after the folder: a suffix of this run keeps concurrent runs apart.
  const name = `counter-${suffix}`;
  const ID = `${name}.main`;
  const project = path.join(root, name);
  copy(FIXTURE, project);
  fs.mkdirSync(path.join(project, ".git"));
  const composeFile = path.join(project, "compose.yaml");
  const before = sha(composeFile);
  const home = path.join(root, "home");
  fs.mkdirSync(home);
  fs.writeFileSync(path.join(home, "settings.json"), JSON.stringify({ "ports.base": port }));
  const env = { EVENT4U_ENVIRONMENT_HOME: home, HOME: root, USER: "tester" };
  const engine = new DockerEngine();
  let out = "";
  let offset = 0;
  const io = { env, tty: true, out: (s: string) => (out += s), err: (s: string) => (out += s) };
  // The real-data prompt is answered here; every other dependency is the real one.
  const real = realDeps(io);
  // The supervisor is tested as a process of its own (supervisor.test.ts); here it would outlive the run.
  // The test plays the person (the run itself may sit under an agent program); the caller rule has its own tests.
  const deps = { ...real, cwd: project, caller: callerFrom({}, { agent: null }), now: () => new Date(Date.now() + offset), confirm: async () => ID, spawnDetached: (args: string[]) => (args[0] === "__supervise" ? null : real.spawnDetached(args)) };
  const run = async (args: string[]): Promise<number> => {
    out = "";
    return main(args, io, deps);
  };
  t.after(async () => {
    for (const r of await listResources(engine, { owned: true, id: ID })) await engine.run(r.kind === "container" ? ["rm", "-f", "-v", r.id] : [r.kind, "rm", r.name]);
  });

  assert.equal(await run(["init", "--json"]), 0, out);
  assert.equal(JSON.parse(out).file, path.join(project, "agent-environment.yml"));

  assert.equal(await run(["up", "--json"]), 0, out);
  const result = out.split("\n").filter(Boolean).map((l) => JSON.parse(l)).at(-1);
  assert.equal(result.state, "ready", out);
  const first = await fetch(`http://127.0.0.1:${port}/`);
  assert.equal(first.status, 200);
  const visits = (text: string): number => Number(/^visits (\d+) /.exec(text)?.[1]);
  const text = await first.text();
  assert.match(text, new RegExp(`^visits \\d+ at http://127\\.0\\.0\\.1:${port}/\n$`), "web reaches its own redis and reads its rendered APP_URL");
  const n = visits(text);
  assert.equal(visits(await (await fetch(`http://127.0.0.1:${port}/`)).text()), n + 1);
  const names = (await listResources(engine, { owned: true, id: ID })).filter((r) => r.kind === "container").map((r) => r.name).sort();
  assert.deepEqual(names, [`ae-${name}-0-ae-gateway-1`, `ae-${name}-0-redis-1`, `ae-${name}-0-web-1`], "the fixed names are gone");

  // 9.2: what init could not decide is a doctor row.
  assert.equal(await run(["doctor", "--json"]), 1, out);
  const doc = JSON.parse(out);
  assert.deepEqual(doc.undecided.map((r: any) => r.check).sort(), ["data-class", "no-links"]);
  assert.ok(doc.findings.some((f: any) => f.check === "fixed-container-name"));

  let chosen: { address: string } | null = null;
  try {
    chosen = chooseAddress(os.networkInterfaces(), undefined);
  } catch {
    t.diagnostic("no single private network address on this machine: the share half is skipped");
  }
  if (chosen) {
    const addr = chosen.address;
    assert.equal(await run(["share", "--for", "30m", "--json"]), 0, out);
    const share = JSON.parse(out);
    assert.equal(share.url, `http://${addr}:${port}/`);
    assert.equal(share.dataClass, "real", "init declares no data class: it counts as real");
    const open = await fetch(share.url);
    assert.equal(open.status, 401, "unauthenticated → 401");
    assert.match(open.headers.get("www-authenticate") ?? "", new RegExp(`^Basic realm="agent-environment ${name}\\.main"`));
    const wrong = await fetch(share.url, { headers: { authorization: `Basic ${Buffer.from("ae:not-the-password").toString("base64")}` } });
    assert.equal(wrong.status, 401);
    const right = await fetch(share.url, { headers: { authorization: `Basic ${Buffer.from(`ae:${share.password}`).toString("base64")}` } });
    assert.equal(right.status, 200);
    assert.equal(visits(await right.text()), n + 2);
    assert.equal((await fetch(`http://127.0.0.1:${port}/`)).status, 200, "the person's own loopback asks nothing");
    assert.equal(await answers(addr, 6379), false, "redis answers nowhere on the network");
    const ps = await engine.run(["ps", "--filter", `label=dev.event4u.environment.id=${ID}`, "--format", "{{.Names}} {{.Ports}}"]);
    const publishing = ps.stdout.split("\n").filter((l) => l.includes("->"));
    assert.deepEqual(publishing.map((l) => l.split(" ")[0]), [`ae-${name}-0-ae-gateway-1`], ps.stdout);

    offset = 31 * 60_000;
    assert.equal(await run(["status", "--json"]), 0, out);
    assert.match(out, /unshared — the share ran out/);
    assert.equal(await answers(addr, port), false, "past the deadline the address answers nothing");
    assert.equal((await fetch(`http://127.0.0.1:${port}/`)).status, 200, "loopback stays");
    offset = 0;
  }

  assert.equal(await run(["remove", "--data", "--json"]), 0, out);
  assert.deepEqual(await listResources(engine, { owned: true, id: ID }), []);
  assert.deepEqual(filesBelow(home).map((f) => path.basename(f)).sort(), ["settings.json", "slots.json"]);
  assert.equal(sha(composeFile), before, "the project's Compose file was never changed");
});
