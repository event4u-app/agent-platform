// Nx is only the task runner (D3): one project per product part, every edge
// declared, tags from the product registry, and a graph that cannot change
// without the snapshot changing with it.
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";
import { PRODUCTS } from "../scripts/products.mjs";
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

test("tags follow scripts/products.mjs", () => {
  const { projects } = declaredGraph();
  const byProduct = new Map(Object.keys(PRODUCTS).map((name) => [name, []]));
  for (const [name, p] of Object.entries(projects)) {
    const products = p.tags.filter((t) => t.startsWith("product:")).map((t) => t.slice("product:".length));
    assert.equal(products.length, 1, `${name} needs exactly one product: tag`);
    assert.ok(byProduct.has(products[0]), `${name} names product ${products[0]}, which scripts/products.mjs does not know`);
    assert.ok(p.root === `apps/${products[0]}` || p.root.startsWith(`apps/${products[0]}/`), `${name} lives outside apps/${products[0]}`);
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
