// Fixture project B (tests/fixtures/project-b with project-b-shared checked out
// at modules/shared) on the real engine, only with AE_DOCKER_TESTS=1
// (road-to-two-environments-side-by-side 0.2–0.4): the shop starts under Agent
// Environment from worktrees of both repositories; the two defects reproduced
// in round -k are cases of it (the nested module came from the wrong tree, the
// alias on the shared network was lost), held since
// road-to-environments-that-leave-the-project-untouched 2.1 and 2.2 (the nested
// module's tree measured here first, side-by-side 2.1); a value pointing at a decoy main stack the test starts is refused, and the
// decoy is out of reach from the environment.
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as net from "node:net";
import * as path from "node:path";
import { test } from "node:test";

import { listResources } from "../src/compose.js";
import { dockerRun } from "./helpers.js";
import { SKIP, addTree, aeHome, containerOf, execIn, git, http, materialize, pairTemp } from "./pair.js";
import { describe as describeDiff, differences, fingerprint } from "./tree-fingerprint.js";

interface Shop {
  root: string;
  shop: string;
  shared: string;
  treeShop: string;
  treeShared: string;
  profile: string;
}

/**
 * The shop as a developer has it: the shared module cloned into modules/shared
 * (ignored by the shop), the local config copied from its example, and a tree
 * `a` in both repositories, each with its own marker.
 */
function checkout(t: { after: (fn: () => void) => void }, suffix: string): Shop {
  const root = pairTemp(t, "aepair-b-");
  const shop = materialize("project-b", path.join(root, "shop"));
  const shared = materialize("project-b-shared", path.join(shop, "modules", "shared"));
  fs.copyFileSync(path.join(shop, "config", "local.ini.example"), path.join(shop, "config", "local.ini"));
  const treeShop = addTree(shop, "a");
  const treeShared = addTree(shared, "a");
  fs.copyFileSync(path.join(shop, "config", "local.ini"), path.join(treeShop, "config", "local.ini"));
  fs.writeFileSync(path.join(treeShop, "php", "public", "marker.txt"), "tree a\n");
  git(treeShop, "commit", "-q", "-am", "marker of tree a");
  fs.writeFileSync(path.join(treeShared, "VERSION"), `shared tree a ${suffix}\n`);
  git(treeShared, "commit", "-q", "-am", "marker of tree a");
  const profile = path.join(root, "profile");
  fs.mkdirSync(profile);
  return { root, shop, shared, treeShop, treeShared, profile };
}

/** Whether nothing listens on 127.0.0.1:port and 0.0.0.0:port. */
function portFree(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.once("error", () => resolve(false));
    srv.listen(port, "0.0.0.0", () => srv.close(() => resolve(true)));
  });
}

function manifestB(project: string, s: Shop, network: string, extra = ""): string {
  return `version: 1
project: ${project}
repositories:
  app: { path: ${JSON.stringify(s.shop)}, main: true }
  shared: { path: ${JSON.stringify(s.shared)} }
compose:
  repository: app
  files: [compose.yaml]
  env:
    values: { SHOP_SHARED_NETWORK: "${network}" }
gateway:
  routes:
    - { path: /, service: node, port: 5173 }
    - { path: /php/, service: php, port: 8080, strip: true }
data: { class: synthetic }
lifetime: { lifetime: 30m }
${extra}`;
}

async function phpInfo(url: string): Promise<Record<string, any>> {
  for (let i = 0; i < 60; i++) {
    const r = await http(`${url}php/`).catch(() => null);
    if (r && r.status === 200) return JSON.parse(r.body) as Record<string, any>;
    await new Promise((res) => setTimeout(res, 1000));
  }
  throw new Error("the backend never answered through the gateway");
}

test("0.3 project B starts from worktrees of both repositories and answers through the gateway", { skip: SKIP, timeout: 1_200_000 }, async (t) => {
  const { suffix, portBase } = await dockerRun(1);
  const s = checkout(t, suffix);
  const project = `shop-${suffix}`;
  const id = `${project}.a`;
  const manifest = path.join(s.profile, "agent-environment.yml");
  fs.writeFileSync(manifest, manifestB(project, s, `pairtest-${suffix}`));
  const ae = aeHome(s.root, portBase);
  t.after(() => ae.purge(id));

  const before = { shop: fingerprint(s.shop, [s.shared]), shared: fingerprint(s.shared) };
  const up = await ae.run(["up", "--manifest", manifest, "--tree", "a", "--json"], s.treeShop);
  assert.equal(up.code, 0, up.out);
  assert.equal(up.result?.state, "ready", up.out);
  const url = up.result?.url as string;

  const page = await http(url);
  assert.equal(page.status, 200);
  assert.match(page.body, /<meta name="service" content="shop-node">/, "the dev server answers at /");
  const info = await phpInfo(url);
  assert.equal(info.service, "shop-php");
  assert.equal(info.marker, "tree a", "the backend runs from the shop's tree a");
  assert.equal(info.greeting, "hello from the example config", "the local config file reached the backend");

  const during = { shop: describeDiff(differences(before.shop, fingerprint(s.shop, [s.shared]))), shared: describeDiff(differences(before.shared, fingerprint(s.shared))) };
  await t.test("nothing in either checkout changed while it runs", () => {
    assert.deepEqual(during, { shop: "", shared: "" });
  });

  const rm = await ae.run(["remove", id, "--data", "--json"], s.treeShop);
  assert.equal(rm.code, 0, rm.out);
  assert.deepEqual(await listResources(ae.engine, { owned: true, id }), [], "remove --data leaves no labelled resource");
  const after = { shop: describeDiff(differences(before.shop, fingerprint(s.shop, [s.shared]))), shared: describeDiff(differences(before.shared, fingerprint(s.shared))) };
  await t.test("nothing in either checkout changed after remove --data", () => {
    assert.deepEqual(after, { shop: "", shared: "" });
  });
});

test("0.4 project B's reproduced defects: the nested module's tree and the alias on the shared network", { skip: SKIP, timeout: 1_200_000 }, async (t) => {
  const { suffix, portBase } = await dockerRun(1);
  const s = checkout(t, suffix);
  const project = `shop-${suffix}`;
  const id = `${project}.a`;
  const manifest = path.join(s.profile, "agent-environment.yml");
  fs.writeFileSync(manifest, manifestB(project, s, `pairtest-${suffix}`));
  const ae = aeHome(s.root, portBase);
  t.after(() => ae.purge(id));

  const up = await ae.run(["up", "--manifest", manifest, "--tree", "a", "--json"], s.treeShop);
  assert.equal(up.code, 0, up.out);
  const url = up.result?.url as string;
  const info = await phpInfo(url);
  const node = await containerOf(ae.engine, id, "node");
  const alias = await execIn(ae.engine, node, ["wget", "-q", "-T", "5", "-O-", "http://backend:8080/"]);
  const proxied = await http(`${url}api/`);

  // U5: modules/shared is the shared repository's own checkout; for tree a it must come from that repository's
  // tree a, never from the place below the shop's tree where the module is not checked out.
  await t.test("the nested module comes from its own repository's tree", () => {
    assert.equal(info.shared, `shared tree a ${suffix}`, `the backend saw ${JSON.stringify(info.shared)}`);
  });
  // U6: the shared network is external, so it is replaced; the frontend met the backend there under `backend`.
  await t.test("the frontend still reaches the backend by its alias", () => {
    assert.equal(alias.code, 0, alias.out);
    assert.equal(proxied.status, 200, proxied.body);
  });
  // The network the project expects outside its stack is never created or joined: the environment's own copy replaces it.
  await t.test("the external network's outside name does not exist on the engine", async () => {
    const outside = await ae.engine.run(["network", "inspect", `pairtest-${suffix}`]);
    assert.notEqual(outside.code, 0, outside.stdout);
  });
  await ae.run(["remove", id, "--data", "--json"], s.treeShop);
});

test("0.4 a value pointing at a decoy main stack is refused; the decoy is out of the environment's reach", { skip: SKIP, timeout: 1_200_000 }, async (t) => {
  const { suffix, portBase } = await dockerRun(1);
  const s = checkout(t, suffix);
  const ae = aeHome(s.root, portBase);
  const network = `pairtest-${suffix}`;
  const decoy = `pairdecoy-${suffix}`;
  const taken = await ae.engine.run(["ps", "-a", "-q", "--filter", "name=^shop-php$"]);
  if (taken.stdout.trim()) {
    t.skip("a container named shop-php exists on this engine; the decoy needs the project's fixed name");
    return;
  }
  if (!(await portFree(8081))) {
    t.skip("port 8081 is taken on this machine; the decoy publishes the project's fixed port");
    return;
  }
  // The shared test network and the main stack's backend, started as the project starts itself.
  assert.equal((await ae.engine.run(["network", "create", "--label", `pairtest=${suffix}`, network])).code, 0);
  t.after(async () => {
    // Everything of the decoy's Compose project, found by its label (the temporary checkout may be gone by now).
    const label = `label=com.docker.compose.project=${decoy}`;
    for (const c of (await ae.engine.run(["ps", "-a", "-q", "--filter", label])).stdout.split(/\s+/).filter(Boolean)) await ae.engine.run(["rm", "-f", "-v", c]);
    for (const n of (await ae.engine.run(["network", "ls", "-q", "--filter", label])).stdout.split(/\s+/).filter(Boolean)) await ae.engine.run(["network", "rm", n]);
    await ae.engine.run(["image", "rm", `${decoy}-php`]);
    await ae.engine.run(["network", "rm", network]);
    const left = `${(await ae.engine.run(["ps", "-a", "-q", "--filter", label])).stdout}${(await ae.engine.run(["network", "ls", "-q", "--filter", `name=^${network}$`])).stdout}`.trim();
    assert.equal(left, "", "the decoy and its network are gone");
  });
  const started = await ae.engine.run(["compose", "-p", decoy, "-f", path.join(s.shop, "compose.yaml"), "up", "-d", "--build", "--no-deps", "php"], { env: { SHOP_SHARED_NETWORK: network }, timeoutMs: 900_000 });
  assert.equal(started.code, 0, started.stderr);

  // A rendered value naming the main stack's host is refused before anything starts.
  const forbiddenId = `shop-${suffix}.a`;
  t.after(() => ae.purge(forbiddenId));
  const refusedManifest = path.join(s.profile, "refused.yml");
  fs.writeFileSync(refusedManifest, manifestB(`shop-${suffix}`, s, network, "forbidden_hosts: [shop-php]\nenv:\n  node:\n    values: { BACKEND_URL: \"http://shop-php:8080\" }\n"));
  const refused = await ae.run(["up", "--manifest", refusedManifest, "--tree", "a", "--json"], s.treeShop);
  assert.notEqual(refused.code, 0, refused.out);
  assert.match(refused.out, /BACKEND_URL points at shop-php, a host the manifest forbids/);
  const leftover = (await listResources(ae.engine, { owned: true, id: forbiddenId })).filter((r) => r.kind === "container");
  assert.deepEqual(leftover, [], "nothing was started for the refused value");
  await ae.run(["remove", forbiddenId, "--data", "--json"], s.treeShop);

  // Started normally, the environment cannot reach the decoy: not by its name, not by its address.
  const manifest = path.join(s.profile, "agent-environment.yml");
  fs.writeFileSync(manifest, manifestB(`shop-${suffix}`, s, network));
  const up = await ae.run(["up", "--manifest", manifest, "--tree", "a", "--json"], s.treeShop);
  assert.equal(up.code, 0, up.out);
  const node = await containerOf(ae.engine, forbiddenId, "node");
  const decoyIp = (await ae.engine.run(["inspect", "-f", `{{(index .NetworkSettings.Networks "${network}").IPAddress}}`, "shop-php"])).stdout.trim();
  assert.match(decoyIp, /^\d+\.\d+\.\d+\.\d+$/, "the decoy has an address on the shared test network");
  // The control: from the shared test network the decoy answers by name, alias and address, so a failure from the
  // environment below is the environment's separation and not a decoy that does not answer at all.
  const control = await ae.engine.run(["run", "--rm", "--network", network, "busybox:1.36", "sh", "-c", `wget -q -T 5 -O- http://shop-php:8080/ && wget -q -T 5 -O- http://backend:8080/ && wget -q -T 5 -O- http://${decoyIp}:8080/`], { timeoutMs: 120_000 });
  assert.equal(control.code, 0, `the decoy answers on its own network: ${control.stderr}`);
  assert.match(control.stdout, /"service":"shop-php"/);
  // Names: the environment's resolver answers for its own service, and has no answer for the decoy's name or
  // alias (ENOTFOUND on one engine, EAI_AGAIN where the embedded DNS forwards an unknown name upstream).
  const lookup = (name: string): Promise<{ code: number; out: string }> =>
    execIn(ae.engine, node, ["node", "-e", `require("node:dns").lookup(${JSON.stringify(name)}, (e, a) => { console.log(e ? e.code : a); process.exit(e ? 3 : 0); })`]);
  const own = await lookup("node");
  assert.equal(own.code, 0, `the environment resolves its own service: ${own.out}`);
  const decoyName = await lookup("shop-php");
  assert.equal(decoyName.code, 3, `the decoy's container name resolves from the environment: ${decoyName.out}`);
  assert.match(decoyName.out, /^(ENOTFOUND|EAI_AGAIN|ENODATA)$/);
  // `backend` is the environment's own alias once untouched 2.2 keeps it; it must never be the decoy's.
  const alias = await lookup("backend");
  assert.ok(alias.code === 3 || alias.out !== decoyIp, `backend resolves to the decoy: ${alias.out}`);
  const byAddress = await execIn(ae.engine, node, ["wget", "-q", "-T", "3", "-O-", `http://${decoyIp}:8080/`]);
  // Separate bridge networks are isolated by the engine on Linux. A desktop engine (measured: OrbStack on macOS)
  // routes between them, so there a network of its own keeps names apart but not addresses: a named limit on the
  // reading page (finding F4), held as a todo where the engine does not run natively.
  await t.test("the decoy does not answer at its address", process.platform === "linux" ? {} : { todo: "named limit F4: a desktop engine routes between bridge networks" }, () => {
    assert.notEqual(byAddress.code, 0, `the decoy answered at its address: ${byAddress.out}`);
  });
  await ae.run(["remove", forbiddenId, "--data", "--json"], s.treeShop);
});
