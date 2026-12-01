// Nx is only the task runner (D3): one project per product part, every edge
// declared, tags from the product registry, and a graph that cannot change
// without the snapshot changing with it.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";
import { PRODUCTS, presentProducts } from "../scripts/products.mjs";
import { ROOT, SNAPSHOT, UPDATE, declaredGraph, nxBinary, nxGraph, projectFiles, serialize, workspacePackages } from "../scripts/nx-graph.mjs";

const stale = (what) =>
  `${what} differs from tests/fixtures/nx-graph.json. If the change is intended, run \`${UPDATE}\` ` +
  "(after `pnpm install`) and commit the snapshot with it; otherwise undo the project.json change.";
const snapshot = () => fs.readFileSync(SNAPSHOT, "utf8");

test("nx.json keeps Nx a runner: no plugins, no cloud, base main", () => {
  const nx = JSON.parse(fs.readFileSync(path.join(ROOT, "nx.json"), "utf8"));
  assert.deepEqual(nx.plugins ?? [], []);
  assert.equal(nx.neverConnectToCloud, true);
  assert.equal(nx.nxCloudId ?? nx.nxCloudAccessToken, undefined);
  assert.equal(nx.release, undefined);
  assert.equal(nx.generators, undefined);
  assert.equal(nx.defaultBase, "main");
  assert.equal(nx.pluginsConfig?.["@nx/js"]?.analyzeSourceFiles, false, "edges come from project.json, never from imports");
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
  assert.match(pkg.devDependencies?.nx ?? "", /^\d+\.\d+\.\d+$/, "nx is pinned to an exact version");
});

test("every workspace package is an Nx project with its own project.json", () => {
  const projects = new Set(projectFiles());
  assert.deepEqual(workspacePackages().filter((dir) => !projects.has(dir)), []);
});

test("every test target is uncached, every cached target declares its outputs", () => {
  for (const dir of projectFiles()) {
    const p = JSON.parse(fs.readFileSync(path.join(ROOT, dir, "project.json"), "utf8"));
    for (const [name, t] of Object.entries(p.targets ?? {})) {
      if (name.includes("test")) assert.equal(t.cache, false, `${p.name}:${name} must stay uncached`);
      if (t.cache) assert.ok(t.inputs?.length && t.outputs?.length, `${p.name}:${name} caches without declared inputs and outputs`);
    }
  }
});

test("tags follow scripts/products.mjs", (t) => {
  const { projects } = declaredGraph();
  const { present, missing } = presentProducts(PRODUCTS, ROOT);
  if (missing.length) t.diagnostic(`not imported yet, no Nx project required: ${missing.join(", ")}`);
  const byProduct = new Map(Object.keys(present).map((name) => [name, []]));
  for (const [name, p] of Object.entries(projects)) {
    if (p.root.startsWith("packages/")) {
      // Shared code: no product, one scope, never an edge to a product.
      assert.deepEqual(p.tags, ["scope:shared"], `${name} under packages/ is tagged scope:shared only`);
      assert.deepEqual(p.dependsOn.filter((d) => !projects[d]?.root.startsWith("packages/")), [], `${name} depends on a product`);
      continue;
    }
    const products = p.tags.filter((t) => t.startsWith("product:")).map((t) => t.slice("product:".length));
    assert.equal(products.length, 1, `${name} needs exactly one product: tag`);
    assert.ok(byProduct.has(products[0]), `${name} names product ${products[0]}, which scripts/products.mjs does not know`);
    const dir = PRODUCTS[products[0]].dir;
    assert.ok(p.root === dir || p.root.startsWith(`${dir}/`), `${name} lives outside ${dir}`);
    assert.equal(p.tags.filter((t) => t.startsWith("part:")).length, 1, `${name} needs exactly one part: tag`);
    byProduct.get(products[0]).push(name);
  }
  for (const [product, names] of byProduct) assert.ok(names.length > 0, `product ${product} has no Nx project tagged product:${product}`);
});

test("the declared graph equals the snapshot", () => {
  assert.equal(serialize(declaredGraph()), snapshot(), stale("The graph declared in project.json files"));
});

test("Nx computes the snapshot graph", { skip: nxBinary() ? false : "nx is not installed (pnpm install)" }, () => {
  assert.equal(serialize(nxGraph()), snapshot(), stale("The graph `nx graph` computes"));
});

// agent-config (D2): beside the pnpm workspace with its own npm lockfile, an Nx
// project whose targets run its own scripts in its folder, and none of the
// project.json fixtures it carries counted as a project here.

const CONFIG_PROJECT = path.join(ROOT, "scripts", "import", "agent-config.project.json");

test("agent-config stays outside the pnpm workspace, and only its own project.json is an Nx project", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "nx-ws-"));
  for (const file of ["pnpm-workspace.yaml", ".nxignore"]) fs.copyFileSync(path.join(ROOT, file), path.join(root, file));
  const plant = {
    "apps/agent-switch/package.json": "{}",
    "apps/agent-switch/project.json": "{}",
    "apps/agent-config/package.json": "{}",
    "apps/agent-config/project.json": "{}",
    "apps/agent-config/site/package.json": "{}",
    "apps/agent-config/tests/fixtures/stack/mono-nx/packages/ui/package.json": "{}",
    "apps/agent-config/tests/fixtures/stack/mono-nx/packages/ui/project.json": "{}",
  };
  for (const [file, text] of Object.entries(plant)) {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), text);
  }
  assert.deepEqual(workspacePackages(root), ["apps/agent-switch"]);
  assert.deepEqual(projectFiles(root), ["apps/agent-config", "apps/agent-switch"]);
});

test("agent-config's Nx project runs its own npm scripts in its folder, uncached, after npm ci", () => {
  const p = JSON.parse(fs.readFileSync(CONFIG_PROJECT, "utf8"));
  const dir = PRODUCTS["agent-config"].dir;
  assert.equal(p.name, "agent-config");
  assert.equal(p.root, dir);
  assert.deepEqual(p.tags, ["product:agent-config", "part:cli"]);
  const commands = { install: "npm ci", build: "npm run build", test: "npm run test:ts", typecheck: "npm run typecheck" };
  assert.deepEqual(Object.keys(p.targets).sort(), Object.keys(commands).sort());
  for (const [name, command] of Object.entries(commands)) {
    const t = p.targets[name];
    assert.equal(t.executor, "nx:run-commands", name);
    assert.deepEqual(t.options, { command, cwd: dir }, name);
    assert.equal(t.cache, false, name);
    if (name !== "install") assert.deepEqual(t.dependsOn, ["install"], name);
  }
});

test("sync-line places agent-config's project.json from scripts/import/", async () => {
  const { LINES } = await import("../scripts/sync-line.mjs");
  const line = LINES.find((l) => l.id === "config");
  assert.equal(line.dir, PRODUCTS["agent-config"].dir);
  assert.deepEqual(line.overlay, { "project.json": path.relative(ROOT, CONFIG_PROJECT).split(path.sep).join("/") });
});

test("a changed token marks the theme package and both GUIs affected", { skip: nxBinary() ? false : "nx is not installed (pnpm install)" }, () => {
  const r = spawnSync(nxBinary(), ["show", "projects", "--affected", "--files=packages/theme/tokens/event4u-agent-tokens.json", "--json"], {
    cwd: ROOT,
    encoding: "utf8",
    shell: process.platform === "win32",
    env: { ...process.env, NX_DAEMON: "false", NX_NO_CLOUD: "true", NX_TUI: "false" },
  });
  assert.equal(r.status, 0, r.stderr);
  const affected = JSON.parse(r.stdout);
  for (const name of ["packages-theme", "agent-switch-gui", "agent-nexus-gui"]) assert.ok(affected.includes(name), `${name} is not affected: ${affected.join(", ")}`);
});

