// Fixture project A (tests/fixtures/project-a) on the real engine, only with
// AE_DOCKER_TESTS=1 (road-to-two-environments-side-by-side 0.1, 0.3, 1.1):
// the notes app starts under Agent Environment from a linked worktree with no
// change to any of its files, its database sets itself up once and keeps its
// data over a second start, and the two broken variants are told apart from the
// working one by the driver's own check. The fingerprint (tree-fingerprint.ts)
// of the checkout, its worktree and the shared git directory is the same before
// the start, while it runs and after `remove --data`.
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";

import { listResources } from "../src/compose.js";
import { dockerRun } from "./helpers.js";
import { SKIP, addTree, aeHome, http, materialize, pairTemp } from "./pair.js";
import { describe as describeDiff, differences, fingerprint } from "./tree-fingerprint.js";

/**
 * The driver's manifest for project A; nothing of it is in the fixture. Its checks name what only the right
 * service prints: the frontend's own marker at `/`, the API's health row behind `/api/`.
 */
function manifestA(project: string, repo: string, files: readonly string[] = ["compose.yaml"]): string {
  return `version: 1
project: ${project}
repositories:
  app: { path: ${JSON.stringify(repo)}, main: true }
compose:
  repository: app
  files: [${files.join(", ")}]
gateway:
  routes:
    - { path: /, service: web, port: 80 }
    - { path: /api/, service: api, port: 3000, strip: true }
# The Compose file carries the API's connection string with its password; the overlay store never
# holds a credential, so the key is named here and its value reaches only the rendered env file
# (fault F1 on the reading page).
env:
  api:
    values:
      PGRST_DB_URI: "postgres://authenticator:authenticator@db:5432/notes"
links:
  - { from: worker, to: db, probe: "pg_isready -h db -q", timeout: 180 }
data: { class: synthetic }
lifetime: { lifetime: 30m }
${CHECKS_A}`;
}

const CHECKS_A = `checks:
  - { path: /, text: "notes-web" }
  - { path: /api/health, text: "notes-api" }
`;

/** The driver's check of project A's API: the health row of the notes API. */
async function apiHealth(url: string): Promise<{ ok: boolean; status: number; setupRuns: number | null; detail: string }> {
  for (let i = 0; i < 60; i++) {
    const r = await http(`${url}api/health`).catch(() => null);
    if (r && r.status !== 502 && r.status !== 503) {
      let row: Record<string, unknown> | undefined;
      try {
        row = (JSON.parse(r.body) as Record<string, unknown>[])[0];
      } catch {
        row = undefined;
      }
      const ok = r.status === 200 && row?.service === "notes-api";
      return { ok, status: r.status, setupRuns: typeof row?.setup_runs === "number" ? row.setup_runs : null, detail: r.body.slice(0, 120) };
    }
    await new Promise((res) => setTimeout(res, 1000));
  }
  return { ok: false, status: 0, setupRuns: null, detail: "no answer" };
}

function setUp(t: { after: (fn: () => void) => void }): { root: string; repo: string; tree: string; profile: string } {
  const root = pairTemp(t, "aepair-a-");
  const repo = materialize("project-a", path.join(root, "notes"));
  const tree = addTree(repo, "a");
  const profile = path.join(root, "profile");
  fs.mkdirSync(profile);
  return { root, repo, tree, profile };
}

test("0.3 project A starts from a worktree, answers, and leaves the checkout as it was", { skip: SKIP, timeout: 900_000 }, async (t) => {
  const { suffix, portBase } = await dockerRun(1);
  const { root, repo, tree, profile } = setUp(t);
  const project = `notes-${suffix}`;
  const id = `${project}.a`;
  const manifest = path.join(profile, "agent-environment.yml");
  fs.writeFileSync(manifest, manifestA(project, repo));
  const ae = aeHome(root, portBase);
  t.after(() => ae.purge(id));

  const before = fingerprint(repo);
  const up = await ae.run(["up", "--manifest", manifest, "--tree", "a", "--json"], tree);
  assert.equal(up.code, 0, up.out);
  assert.equal(up.result?.state, "ready", up.out);
  assert.equal(up.result?.verified?.ok, true, `both checks pass on the working project: ${JSON.stringify(up.result?.verified)}`);
  const url = up.result?.url as string;

  const health = await apiHealth(url);
  assert.ok(health.ok, `the API answers its own health row through the gateway: ${health.status} ${health.detail}`);
  assert.equal(health.setupRuns, 1, "the database set itself up exactly once");
  const page = await http(url);
  assert.equal(page.status, 200);
  assert.match(page.body, /<meta name="service" content="notes-web">/);

  assert.equal(describeDiff(differences(before, fingerprint(repo))), "", "nothing in the checkout, its worktree or the git directory changed while it runs");

  const rm = await ae.run(["remove", id, "--data", "--json"], tree);
  assert.equal(rm.code, 0, rm.out);
  assert.equal(describeDiff(differences(before, fingerprint(repo))), "", "nothing changed after remove --data");
  assert.deepEqual(await listResources(ae.engine, { owned: true, id }), [], "remove --data leaves no labelled resource");
});

test("1.1 project A: the first start sets the database up once; later starts on the same volume keep its data", { skip: SKIP, timeout: 900_000 }, async (t) => {
  const { suffix, portBase } = await dockerRun(1);
  const { root, repo, tree, profile } = setUp(t);
  const project = `notes-${suffix}`;
  const id = `${project}.a`;
  const manifest = path.join(profile, "agent-environment.yml");
  fs.writeFileSync(manifest, manifestA(project, repo));
  const ae = aeHome(root, portBase);
  t.after(() => ae.purge(id));

  const up = await ae.run(["up", "--manifest", manifest, "--tree", "a", "--json"], tree);
  assert.equal(up.code, 0, up.out);
  const url = up.result?.url as string;
  assert.equal((await apiHealth(url)).setupRuns, 1, "empty volume: setup ran once");
  const marker = `first-start-${suffix}`;
  const post = await http(`${url}api/notes`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ body: marker }) });
  assert.equal(post.status, 201, post.body);

  // A second start on the existing volume: stop, then start.
  assert.equal((await ae.run(["stop", id, "--json"], tree)).code, 0);
  const start = await ae.run(["start", id, "--json"], tree);
  assert.equal(start.code, 0, start.out);
  assert.equal(start.result?.state, "ready", start.out);
  assert.equal((await apiHealth(url)).setupRuns, 1, "the second start did not run the setup again");
  assert.match((await http(`${url}api/notes`)).body, new RegExp(marker), "the data written before is there");

  // remove keeps the data: the next up comes back to the same volume.
  assert.equal((await ae.run(["remove", id, "--json"], tree)).code, 0);
  const again = await ae.run(["up", "--manifest", manifest, "--tree", "a", "--json"], tree);
  assert.equal(again.code, 0, again.out);
  assert.equal((await apiHealth(again.result?.url as string)).setupRuns, 1, "up after remove reuses the volume without a second setup");
  assert.match((await http(`${again.result?.url as string}api/notes`)).body, new RegExp(marker));

  assert.equal((await ae.run(["remove", id, "--data", "--json"], tree)).code, 0);
});

test("1.2 project A: repair recreates one part by name; the others and the data stay, the setup does not run again", { skip: SKIP, timeout: 900_000 }, async (t) => {
  const { suffix, portBase } = await dockerRun(1);
  const { root, repo, tree, profile } = setUp(t);
  const project = `notes-${suffix}`;
  const id = `${project}.a`;
  const manifest = path.join(profile, "agent-environment.yml");
  fs.writeFileSync(manifest, manifestA(project, repo));
  const ae = aeHome(root, portBase);
  t.after(() => ae.purge(id));

  const up = await ae.run(["up", "--manifest", manifest, "--tree", "a", "--json"], tree);
  assert.equal(up.code, 0, up.out);
  const url = up.result?.url as string;
  assert.equal((await apiHealth(url)).setupRuns, 1);
  const marker = `before-repair-${suffix}`;
  assert.equal((await http(`${url}api/notes`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ body: marker }) })).status, 201);
  const ids = async (): Promise<Map<string, string>> => new Map((await listResources(ae.engine, { owned: true, id })).filter((r) => r.kind === "container").map((r) => [r.name, r.id]));
  const before = await ids();

  const r = await ae.run(["repair", id, "api", "--json"], tree);
  assert.equal(r.code, 0, r.out);
  const after = await ids();
  const changed = [...before].filter(([name, cid]) => after.get(name) !== cid).map(([name]) => name);
  assert.equal(changed.length, 1, `one container was recreated: ${changed.join(", ")}`);
  assert.match(changed[0] as string, /-api-1$/);
  const health = await apiHealth(url);
  assert.ok(health.ok, `${health.status} ${health.detail}`);
  assert.equal(health.setupRuns, 1, "the database did not set itself up again");
  assert.match((await http(`${url}api/notes`)).body, new RegExp(marker), "the data written before the repair is there");
  assert.equal((await ae.run(["remove", id, "--data", "--json"], tree)).code, 0);
});

for (const variant of [
  { file: "compose.variant-404.yaml", name: "404 at the expected path" },
  { file: "compose.variant-wrong-service.yaml", name: "200 from the wrong service" },
]) {
  test(`0.1 project A's broken variant (${variant.name}) fails the driver's check`, { skip: SKIP, timeout: 900_000 }, async (t) => {
    const { suffix, portBase } = await dockerRun(1);
    const { root, repo, tree, profile } = setUp(t);
    const project = `notes-${suffix}`;
    const id = `${project}.a`;
    const manifest = path.join(profile, "agent-environment.yml");
    fs.writeFileSync(manifest, manifestA(project, repo, ["compose.yaml", variant.file]));
    const ae = aeHome(root, portBase);
    t.after(() => ae.purge(id));

    const up = await ae.run(["up", "--manifest", manifest, "--tree", "a", "--json"], tree);
    const url = up.result?.url as string;
    const health = await apiHealth(url);
    assert.equal(health.ok, false, `the variant is wrong where the driver looks: ${health.status} ${health.detail}`);
    assert.equal(health.status, variant.file.includes("404") ? 404 : 200);

    // The gateway probe takes any answer below 500 (src/probe.ts fetchProbe), so the variant is reachable; the
    // required check on the API's health row is what tells it apart (road-to-an-environment-that-says-what-it-runs 2.2):
    // the 404 fails on its status, the frontend's 200 on the missing `notes-api` marker.
    await t.test("Agent Environment reports the variant as not verified", () => {
      assert.equal(up.result?.state, "degraded", up.out);
      assert.equal(up.result?.reachable?.ok, true, `reachable, yet not verified: ${JSON.stringify(up.result?.reachable)}`);
      assert.equal(up.result?.verified?.ok, false, `verified ${JSON.stringify(up.result?.verified)}`);
      const api = (up.result?.verified?.checks as { path: string; ok: boolean }[] | undefined)?.find((c) => c.path === "/api/health");
      assert.equal(api?.ok, false, "the API's check is the one that failed");
    });
    await ae.run(["remove", id, "--data", "--json"], tree);
  });
}
