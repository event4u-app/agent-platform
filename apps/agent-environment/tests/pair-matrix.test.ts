// The matrix of road-to-two-environments-side-by-side 2.4 on the real engine,
// only with AE_DOCKER_TESTS=1: two environments of one project, A and B, from
// two worktrees, side by side. Project A carries the data, job, tree, switch,
// restart and removal rows; project B the dev server's connection to its API,
// the backing services (cache, queue, files, mail: compose.services.yaml) and
// the concurrent-login row (two logins in one browser context, cookies kept per
// host name as a browser keeps them, each environment naming its own session
// cookie by a mounted setting: untouched 3.2).
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";

import { listResources } from "../src/compose.js";
import { dockerRun } from "./helpers.js";
import { CookieJar, SKIP, addTree, aeHome, containerOf, eventually, execIn, git, http, materialize, pairTemp } from "./pair.js";

const MANIFEST_A = (project: string, repo: string): string => `version: 1
project: ${project}
repositories:
  app: { path: ${JSON.stringify(repo)}, main: true }
compose:
  repository: app
  files: [compose.yaml]
gateway:
  routes:
    - { path: /, service: web, port: 80 }
    - { path: /api/, service: api, port: 3000, strip: true }
env:
  api:
    values:
      PGRST_DB_URI: "postgres://authenticator:authenticator@db:5432/notes"
links:
  - { from: worker, to: db, probe: "pg_isready -h db -q", timeout: 180 }
switches:
  worker: { default: on, services: [worker] }
data: { class: synthetic }
lifetime: { lifetime: 30m }
checks:
  - { path: /, text: "notes-web" }
  - { path: /api/health, text: "notes-api" }
`;

const json = async (url: string): Promise<any> => JSON.parse((await http(url)).body);

test("2.4 matrix on project A: data, jobs, trees, a switch, restart and removal stay in their own environment", { skip: SKIP, timeout: 1_800_000 }, async (t) => {
  const { suffix, portBase } = await dockerRun(2);
  const root = pairTemp(t, "aepair-m-");
  const repo = materialize("project-a", path.join(root, "notes"));
  const trees = { a: addTree(repo, "a"), b: addTree(repo, "b") };
  const profile = path.join(root, "profile");
  fs.mkdirSync(profile);
  const project = `notes-${suffix}`;
  const manifest = path.join(profile, "agent-environment.yml");
  fs.writeFileSync(manifest, MANIFEST_A(project, repo));
  const ae = aeHome(root, portBase);
  const ids = { a: `${project}.a`, b: `${project}.b` };
  t.after(async () => {
    await ae.purge(ids.a);
    await ae.purge(ids.b);
  });

  const urls: Record<"a" | "b", string> = { a: "", b: "" };
  for (const k of ["a", "b"] as const) {
    const up = await ae.run(["up", "--manifest", manifest, "--tree", k, "--json"], trees[k]);
    assert.equal(up.code, 0, up.out);
    assert.equal(up.result?.verified?.ok, true, `${k} is verified by the project's own checks: ${JSON.stringify(up.result?.verified)}`);
    urls[k] = up.result?.url as string;
  }
  assert.notEqual(urls.a, urls.b, "two addresses");

  await t.test("routes: both answer the frontend and the API", async () => {
    for (const k of ["a", "b"] as const) {
      assert.match((await http(urls[k])).body, /content="notes-web"/);
      assert.equal((await eventually(60, async () => (await http(`${urls[k]}api/health`)).status === 200)), true);
    }
  });

  await t.test("test data: a marker written in A is only in A, one written in B only in B", async () => {
    for (const k of ["a", "b"] as const) {
      const r = await http(`${urls[k]}api/notes`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ body: `marker-${k}-${suffix}` }) });
      assert.equal(r.status, 201, r.body);
    }
    const a = (await json(`${urls.a}api/notes`)).map((n: { body: string }) => n.body);
    const b = (await json(`${urls.b}api/notes`)).map((n: { body: string }) => n.body);
    assert.ok(a.includes(`marker-a-${suffix}`) && !a.includes(`marker-b-${suffix}`), JSON.stringify(a));
    assert.ok(b.includes(`marker-b-${suffix}`) && !b.includes(`marker-a-${suffix}`), JSON.stringify(b));
  });

  await t.test("a job queued in A runs once, by A's worker", async () => {
    const payload = `job-a-${suffix}`;
    assert.equal((await http(`${urls.a}api/jobs`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ payload }) })).status, 201);
    assert.ok(await eventually(60, async () => (await json(`${urls.a}api/jobs?payload=eq.${payload}`))[0]?.done_by != null), "the job ran");
    await new Promise((r) => setTimeout(r, 3000));
    const [job] = await json(`${urls.a}api/jobs?payload=eq.${payload}`);
    const workerA = await containerOf(ae.engine, ids.a, "worker");
    assert.equal(job.runs, 1, "exactly once");
    assert.ok(workerA.startsWith(job.done_by), `run by A's worker (${workerA}), not ${job.done_by}`);
    assert.deepEqual(await json(`${urls.b}api/jobs?payload=eq.${payload}`), [], "B never saw it");
  });

  await t.test("a change only in A's tree shows only in A: an edit, a delete and a rename", async () => {
    const site = path.join(trees.a, "web", "site");
    fs.writeFileSync(path.join(site, "index.html"), fs.readFileSync(path.join(site, "index.html"), "utf8").replace(">unchanged<", ">changed in a<"));
    fs.rmSync(path.join(site, "about.html"));
    fs.renameSync(path.join(site, "old.html"), path.join(site, "new.html"));
    assert.match((await http(urls.a)).body, /changed in a/);
    assert.match((await http(urls.b)).body, />unchanged</);
    assert.equal((await http(`${urls.a}about.html`)).status, 404);
    assert.equal((await http(`${urls.b}about.html`)).status, 200);
    assert.equal((await http(`${urls.a}old.html`)).status, 404);
    assert.equal((await http(`${urls.a}new.html`)).status, 200);
    assert.equal((await http(`${urls.b}old.html`)).status, 200);
    assert.equal((await http(`${urls.b}new.html`)).status, 404);
    git(trees.a, "checkout", "--", ".");
    git(trees.a, "clean", "-fdq");
  });

  await t.test("a switch off → on → off: A's worker stops and starts, B's keeps running", async () => {
    const running = async (id: string): Promise<boolean> => (await listResources(ae.engine, { owned: true, id })).some((r) => r.kind === "container" && r.labels["com.docker.compose.service"] === "worker" && r.state === "running");
    for (const state of ["off", "on", "off"]) {
      const r = await ae.run(["switch", ids.a, "worker", state, "--json"], trees.a);
      assert.equal(r.code, 0, r.out);
      assert.equal(await running(ids.a), state === "on", `A's worker after ${state}`);
      assert.equal(await running(ids.b), true, `B's worker after A's ${state}`);
    }
    assert.equal((await ae.run(["switch", ids.a, "worker", "on", "--json"], trees.a)).code, 0);
  });

  await t.test("restart: A stops and starts with its data; B answers throughout", async () => {
    assert.equal((await ae.run(["stop", ids.a, "--json"], trees.a)).code, 0);
    assert.equal((await http(`${urls.b}api/health`)).status, 200, "B while A is stopped");
    const start = await ae.run(["start", ids.a, "--json"], trees.a);
    assert.equal(start.code, 0, start.out);
    assert.ok(await eventually(60, async () => JSON.stringify(await json(`${urls.a}api/notes`)).includes(`marker-a-${suffix}`)));
  });

  await t.test("the frontend's connections: browser → web, browser → API, API → database, worker → database", async () => {
    for (const k of ["a", "b"] as const) {
      assert.equal((await http(urls[k])).status, 200, "browser → web");
      assert.equal((await http(`${urls[k]}api/notes`)).status, 200, "browser → API (API → database answers with rows)");
      const worker = await containerOf(ae.engine, ids[k], "worker");
      assert.equal((await execIn(ae.engine, worker, ["pg_isready", "-h", "db", "-q"])).code, 0, "worker → database");
    }
  });

  // road-to-environments-that-leave-the-project-untouched 3.3: a container outside every Compose project counts as a holder of its own.
  await t.test("a hand-started copy of B's API beside it is reported by the collision check", async () => {
    const net = (await listResources(ae.engine, { owned: true, id: ids.b })).find((r) => r.kind === "network")?.name as string;
    const copy = `pairhand-${suffix}`;
    // Removed here, not after the test: attached to B's network it would keep that network from being removed.
    const started = await ae.engine.run(["run", "-d", "--name", copy, "--network", net, "--network-alias", "api", "--label", `pairtest=${suffix}`, "nginx:1.27-alpine"]);
    assert.equal(started.code, 0, `the hand-started copy runs: ${started.stderr}`);
    try {
      const doctor = await ae.run(["doctor", "--json"], trees.b);
      const report = JSON.parse(doctor.out.slice(doctor.out.indexOf("{"))) as { findings?: unknown[] };
      // A finding of its own: the alias `api`, on B's network, from more than one Compose project.
      const named = (report.findings ?? []).filter((f) => /collision/i.test(JSON.stringify(f)) && JSON.stringify(f).includes('"api"') && JSON.stringify(f).includes(net));
      assert.equal(named.length, 1, "doctor names the alias api on B's network once");
    } finally {
      await ae.engine.run(["rm", "-f", started.stdout.trim()]);
    }
  });

  // The row "one deliberately wrong connection fails `verified`" is project A's two broken variants, with these
  // same checks, in pair-project-a.test.ts (same CI job): each ends `degraded` with `verified.ok: false`.

  await t.test("remove A while B runs: B keeps answering with its data, nothing of A is left", async () => {
    assert.equal((await ae.run(["remove", ids.a, "--data", "--json"], trees.a)).code, 0);
    assert.deepEqual(await listResources(ae.engine, { owned: true, id: ids.a }), []);
    assert.equal((await http(`${urls.b}api/health`)).status, 200);
    assert.match(JSON.stringify(await json(`${urls.b}api/notes`)), new RegExp(`marker-b-${suffix}`));
  });
  await ae.run(["remove", ids.b, "--data", "--json"], trees.b);
});

const form = (fields: Record<string, string>): RequestInit => ({ method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(fields).toString() });

test("2.4 matrix on project B: the dev server, cache, queue, files and mail stay in their own environment; two logins in one browser context, logout in A leaves B", { skip: SKIP, timeout: 1_800_000 }, async (t) => {
  const { suffix, portBase } = await dockerRun(2);
  const root = pairTemp(t, "aepair-l-");
  const shop = materialize("project-b", path.join(root, "shop"));
  const shared = materialize("project-b-shared", path.join(shop, "modules", "shared"));
  fs.copyFileSync(path.join(shop, "config", "local.ini.example"), path.join(shop, "config", "local.ini"));
  const trees = { a: addTree(shop, "a"), b: addTree(shop, "b") };
  // The shared module is a required repository, so each environment's tree exists in it as well, as in pair-project-b.
  for (const k of ["a", "b"] as const) addTree(shared, k);
  for (const k of ["a", "b"] as const) fs.copyFileSync(path.join(shop, "config", "local.ini"), path.join(trees[k], "config", "local.ini"));
  // Each tree's backend says which tree it runs from, so an answer names the environment it came from.
  for (const k of ["a", "b"] as const) fs.writeFileSync(path.join(trees[k], "php", "public", "marker.txt"), `tree ${k}\n`);
  const profile = path.join(root, "profile");
  fs.mkdirSync(profile);
  const project = `shop-${suffix}`;
  const manifest = path.join(profile, "agent-environment.yml");
  fs.writeFileSync(
    manifest,
    `version: 1
project: ${project}
repositories:
  app: { path: ${JSON.stringify(shop)}, main: true }
  shared: { path: ${JSON.stringify(shared)} }
compose:
  repository: app
  files: [compose.yaml, compose.services.yaml]
  env:
    values: { SHOP_SHARED_NETWORK: "pairtest-${suffix}" }
gateway:
  routes:
    - { path: /, service: node, port: 5173 }
    - { path: /php/, service: php, port: 8080, strip: true }
mounts:
  php:
    - target: /usr/local/etc/php/conf.d/zz-agent-environment-session.ini
      text: "session.name = {{env.prefix}}_sess\\nsession.use_strict_mode = 1\\n"
data: { class: synthetic }
lifetime: { lifetime: 30m }
`,
  );
  const ae = aeHome(root, portBase);
  const ids = { a: `${project}.a`, b: `${project}.b` };
  t.after(async () => {
    await ae.purge(ids.a);
    await ae.purge(ids.b);
  });
  const urls: Record<"a" | "b", string> = { a: "", b: "" };
  for (const k of ["a", "b"] as const) {
    const up = await ae.run(["up", "--manifest", manifest, "--tree", k, "--json"], trees[k]);
    assert.equal(up.code, 0, up.out);
    urls[k] = up.result?.url as string;
  }
  assert.ok(await eventually(60, async () => (await http(`${urls.a}php/`)).status === 200 && (await http(`${urls.b}php/`)).status === 200));

  await t.test("dev server → API: each environment's dev server reaches its own backend", async () => {
    for (const k of ["a", "b"] as const) {
      const r = await http(`${urls[k]}api/`);
      assert.equal(r.status, 200, r.body);
      assert.equal(JSON.parse(r.body).marker, `tree ${k}`, `${k}'s dev server answered from ${r.body}`);
    }
  });

  await t.test("API → cache: one key cached in both holds each environment's own value", async () => {
    for (const k of ["a", "b"] as const) assert.equal((await http(`${urls[k]}php/cache.php`, form({ key: "matrix", value: `cache-${k}-${suffix}` }))).status, 201);
    for (const k of ["a", "b"] as const) assert.equal((await json(`${urls[k]}php/cache.php?key=matrix`)).value, `cache-${k}-${suffix}`);
  });

  await t.test("API → queue → worker: a job queued in A runs once, by A's worker; B's queue never has it", async () => {
    const payload = `job-a-${suffix}`;
    assert.equal((await http(`${urls.a}php/jobs.php`, form({ payload }))).status, 201);
    assert.ok(await eventually(60, async () => (await json(`${urls.a}php/jobs.php?payload=${payload}`)).runs >= 1), "the job ran");
    await new Promise((r) => setTimeout(r, 3000));
    const job = await json(`${urls.a}php/jobs.php?payload=${payload}`);
    const workerA = await containerOf(ae.engine, ids.a, "worker");
    assert.equal(job.runs, 1, "exactly once");
    assert.ok(workerA.startsWith(job.done_by) || job.done_by.startsWith(workerA), `run by A's worker (${workerA}), not ${job.done_by}`);
    assert.deepEqual(await json(`${urls.b}php/jobs.php?payload=${payload}`), { payload, runs: 0, done_by: null }, "B never saw it");
  });

  await t.test("API → files: a file uploaded in A is only in A's volume, one uploaded in B only in B's", async () => {
    for (const k of ["a", "b"] as const) assert.equal((await http(`${urls[k]}php/files.php`, form({ name: `upload-${k}.txt`, body: k }))).status, 201);
    for (const k of ["a", "b"] as const) {
      const other = k === "a" ? "b" : "a";
      const files = (await json(`${urls[k]}php/files.php`)).files as string[];
      assert.ok(files.includes(`upload-${k}.txt`) && !files.includes(`upload-${other}.txt`), `${k}: ${JSON.stringify(files)}`);
    }
  });

  await t.test("API → mail: a mail sent from A reaches only A's mail catcher", async () => {
    for (const k of ["a", "b"] as const) assert.equal((await http(`${urls[k]}php/mail.php`, form({ to: "customer@example.com", subject: `mail-${k}-${suffix}` }))).status, 201);
    for (const k of ["a", "b"] as const) {
      const other = k === "a" ? "b" : "a";
      assert.ok(await eventually(30, async () => ((await json(`${urls[k]}php/mail.php`)).subjects as string[]).includes(`mail-${k}-${suffix}`)), `${k}'s mail arrived`);
      assert.ok(!((await json(`${urls[k]}php/mail.php`)).subjects as string[]).includes(`mail-${other}-${suffix}`), `${other}'s mail is not in ${k}'s catcher`);
    }
  });

  // browser → web → login: the logins go through each environment's dev server, which passes /api/ on to its backend.
  const browser = new CookieJar();
  const who = async (k: "a" | "b"): Promise<string | null> => JSON.parse((await browser.fetch(`${urls[k]}api/`)).body).user;
  await browser.fetch(`${urls.a}api/login.php?user=alice`);
  await browser.fetch(`${urls.b}api/login.php?user=bob`);
  const whoA = await who("a");
  const whoB = await who("b");
  // Both environments sit on one host name and differ only in port, and a browser keeps cookies per host name. With
  // PHP's default PHPSESSID the second login replaces the first; the mounted setting gives each environment a
  // session cookie of its own name (`<env.prefix>_sess`), so both are kept side by side.
  await t.test("both logins hold at the same time", () => {
    const [ua, ub] = [new URL(urls.a), new URL(urls.b)];
    assert.equal(ua.hostname, ub.hostname, "one host name");
    assert.notEqual(ua.port, ub.port, "two ports");
    assert.deepEqual({ a: whoA, b: whoB }, { a: "alice", b: "bob" });
    const held = browser.namesByHost();
    const sessions = (held[ua.hostname] ?? []).filter((n) => n.endsWith("_sess"));
    const prefix = `ae_${project.replace(/-/g, "_")}_`;
    assert.equal(sessions.length, 2, `one session cookie per environment on ${ua.hostname}: ${JSON.stringify(held)}`);
    for (const n of sessions) assert.match(n, new RegExp(`^${prefix}\\d+_sess$`), n);
  });
  await browser.fetch(`${urls.a}api/logout.php`);
  const afterLogout = { a: await who("a"), b: await who("b") };
  // Alice was logged in in A and Bob in B; her logout ended her session alone.
  await t.test("logout in A leaves B logged in", () => {
    assert.deepEqual({ before: { a: whoA, b: whoB }, after: afterLogout }, { before: { a: "alice", b: "bob" }, after: { a: null, b: "bob" } });
  });
  // Separate browser contexts (one per environment) are the control: each environment's sessions are its own.
  const jarA = new CookieJar();
  const jarB = new CookieJar();
  await jarA.fetch(`${urls.a}php/login.php?user=carol`);
  await jarB.fetch(`${urls.b}php/login.php?user=dave`);
  assert.equal(JSON.parse((await jarA.fetch(`${urls.a}php/`)).body).user, "carol", "A's own context is logged in");
  await jarA.fetch(`${urls.a}php/logout.php`);
  assert.equal(JSON.parse((await jarA.fetch(`${urls.a}php/`)).body).user, null, "A's logout ended A's session");
  assert.equal(JSON.parse((await jarB.fetch(`${urls.b}php/`)).body).user, "dave", "with a context each, logout in A leaves B");
  for (const k of ["a", "b"] as const) await ae.run(["remove", ids[k], "--data", "--json"], trees[k]);
});
