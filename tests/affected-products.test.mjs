// CI by product (D4): which products a change selects, and the one result that
// stands for every job. scripts/affected-products.mjs is the rule; ci.yml calls it.
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { CI_JOBS, classify, selectProducts, verdict } from "../scripts/affected-products.mjs";
import { declaredGraph } from "../scripts/nx-graph.mjs";
import { PRODUCTS, presentProducts } from "../scripts/products.mjs";
import { THIRD } from "./fixtures/third-product.mjs";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const { present, missing } = presentProducts(PRODUCTS, ROOT);
/** What "everything" selects here: every product whose folder exists. */
const ALL = Object.keys(present).sort();
const graph = declaredGraph();
const select = (files, extra = {}) => selectProducts({ files, graph, available: ALL, ...extra }).products;

test("a change inside one product selects only that product", () => {
  assert.deepEqual(select(["apps/agent-switch/src/index.ts"]), ["agent-switch"]);
  assert.deepEqual(select(["apps/agent-switch/gui/src/App.tsx", "apps/agent-switch/starlight/src/content/docs/index.md"]), ["agent-switch"]);
  assert.deepEqual(select(["apps/agent-nexus/src/daemon.ts"]), ["agent-nexus"]);
  assert.deepEqual(select(["apps/agent-nexus/relay/src/main.rs"]), ["agent-nexus"]);
  assert.deepEqual(select(["apps/agent-switch/src/a.ts", "apps/agent-nexus/src/b.ts"]), ["agent-nexus", "agent-switch"]);
});

test("a product folder is matched as a folder, not as a name prefix", () => {
  assert.equal(classify("apps/agent-switcher/x.ts", graph), "all");
  assert.equal(classify("apps/agent-switch", graph), "all");
});

test("documentation at the root or under agents/ selects no product", () => {
  for (const file of ["README.md", "SECURITY.md", "agents/roadmaps/road-to-x.md", "agents/notes/anything.txt"]) {
    assert.equal(classify(file, graph), "none", file);
  }
  assert.deepEqual(select(["README.md", "agents/roadmaps/road-to-x.md"]), []);
});

test("root files, lockfile, workspace, Nx, workflows, scripts and root tests select everything", () => {
  for (const file of [
    "package.json",
    "pnpm-lock.yaml",
    "pnpm-workspace.yaml",
    "nx.json",
    ".node-version",
    "LICENSE",
    ".github/workflows/ci.yml",
    ".github/assets/banner/x.png",
    ".github/README.md",
    "scripts/products.mjs",
    "tests/contract/one-writer.test.mjs",
    "tests/fixtures/nx-graph.json",
  ]) {
    assert.equal(classify(file, graph), "all", file);
  }
  assert.deepEqual(select(["apps/agent-switch/src/a.ts", "pnpm-lock.yaml"]), ALL);
});

test("a path no product owns selects everything", () => {
  assert.equal(classify("apps/agent-unknown/src/x.ts", graph), "all");
  assert.equal(classify("somewhere/new/file.ts", graph), "all");
  assert.deepEqual(select(["somewhere/new/file.ts"]), ALL);
});

test("a package selects the products that depend on it, or everything when none is declared", () => {
  // The real theme package: both GUIs declare an edge to it, so a token change selects both products.
  assert.deepEqual(classify("packages/theme/tokens/event4u-agent-tokens.json", graph), ["agent-nexus", "agent-switch"]);
  assert.deepEqual(select(["packages/theme/tokens/event4u-agent-tokens.json"]), ["agent-nexus", "agent-switch"]);
  // The cases below start from the graph without the theme package and its edges.
  const bare = {
    projects: Object.fromEntries(
      Object.entries(graph.projects)
        .filter(([n]) => n !== "packages-theme")
        .map(([n, p]) => [n, { ...p, dependsOn: p.dependsOn.filter((d) => d !== "packages-theme") }]),
    ),
  };
  assert.equal(classify("packages/theme/src/tokens.json", bare), "all", "no project.json: no declared edge");
  const withTheme = {
    projects: {
      ...bare.projects,
      theme: { root: "packages/theme", tags: [], dependsOn: [] },
      "agent-nexus-gui": { ...bare.projects["agent-nexus-gui"], dependsOn: ["agent-nexus", "theme"] },
    },
  };
  assert.deepEqual(classify("packages/theme/src/tokens.json", withTheme), ["agent-nexus"], "edge from a GUI selects its product");
  const orphan = { projects: { ...bare.projects, lonely: { root: "packages/lonely", tags: [], dependsOn: [] } } };
  assert.equal(classify("packages/lonely/index.ts", orphan), "all", "a package nobody depends on yet");
  const chained = {
    projects: {
      ...bare.projects,
      base: { root: "packages/base", tags: [], dependsOn: [] },
      theme: { root: "packages/theme", tags: [], dependsOn: ["base"] },
      "agent-switch-gui": { ...bare.projects["agent-switch-gui"], dependsOn: ["theme"] },
    },
  };
  assert.deepEqual(classify("packages/base/x.ts", chained), ["agent-switch"], "edges are followed transitively");
});

test("a change under apps/agent-config selects agent-config, imported or not", () => {
  assert.deepEqual(classify("apps/agent-config/src/x.ts", graph), ["agent-config"]);
  assert.deepEqual(classify("apps/agent-config/agents/evidence/run.json", graph), ["agent-config"]);
  assert.deepEqual(selectProducts({ files: ["apps/agent-config/package.json"], graph, available: ["agent-switch", "agent-nexus"] }).products, ["agent-config"]);
});

test("everything means every product whose folder exists", () => {
  const two = ["agent-nexus", "agent-switch"];
  assert.deepEqual(selectProducts({ files: ["nx.json"], graph, available: two }).products, two);
  assert.deepEqual(selectProducts({ files: ["nx.json"], graph }).products, Object.keys(PRODUCTS).sort(), "without a list: the whole registry");
  for (const name of missing) assert.ok(!ALL.includes(name), `${name} has no folder here`);
});

test("projects Nx reports affected add their products", () => {
  assert.deepEqual(select(["README.md"], { affectedProjects: ["agent-nexus-gui"] }), ["agent-nexus"]);
  assert.deepEqual(select([], { affectedProjects: ["agent-switch", "agent-nexus-relay"] }), ["agent-nexus", "agent-switch"]);
});

test("a third product joins by its registry entry", () => {
  const products = { ...PRODUCTS, ...THIRD };
  const r = selectProducts({ files: ["apps/agent-fixture/src/x.ts"], graph, products });
  assert.deepEqual(r.products, ["agent-fixture"]);
  assert.deepEqual(selectProducts({ files: ["nx.json"], graph, products }).products, Object.keys(products).sort());
});

test("every product here has a CI job, and ci.yml gates each on the changes job", (t) => {
  if (missing.length) t.diagnostic(`not imported yet, no CI job required: ${missing.join(", ")}`);
  assert.deepEqual(Object.keys(CI_JOBS).filter((p) => p in present).sort(), ALL);
  const ci = fs.readFileSync(path.join(ROOT, ".github", "workflows", "ci.yml"), "utf8");
  for (const [product, job] of Object.entries(CI_JOBS)) {
    const block = "\n" + (ci.split(`\n  ${job}:\n`)[1]?.split(/\n {2}[a-z-]+:\n/)[0] ?? "");
    assert.match(block, /\n {4}needs: changes\n/, job);
    assert.ok(block.includes(`if: needs.changes.outputs.${product} == 'true'`), `${job} runs only when ${product} is selected`);
  }
});

const ok = { result: "success" };
const skipped = { result: "skipped" };
const failed = { result: "failure" };

test("the result is green when every selected job passed and only unselected products were skipped", () => {
  assert.deepEqual(verdict({ changes: ok, platform: ok, switch: ok, nexus: skipped }, ["agent-switch"]), []);
  assert.deepEqual(verdict({ changes: ok, platform: ok, switch: skipped, nexus: skipped }, []), []);
  assert.deepEqual(verdict({ changes: ok, platform: ok, switch: ok, nexus: ok }, ALL), []);
});

test("the result is red on a failed, cancelled or wrongly skipped job", () => {
  assert.deepEqual(verdict({ changes: ok, platform: ok, switch: ok, nexus: failed }, ALL), ["nexus: failure"]);
  assert.deepEqual(verdict({ changes: ok, platform: { result: "cancelled" }, switch: ok, nexus: skipped }, ["agent-switch"]), ["platform: cancelled"]);
  assert.deepEqual(verdict({ changes: ok, platform: ok, switch: ok, nexus: skipped }, ALL), ["nexus: skipped although agent-nexus was selected"]);
  assert.deepEqual(verdict({ changes: ok, platform: skipped, switch: ok, nexus: skipped }, ["agent-switch"]), ["platform: skipped"]);
});

test("a failed changes job selects everything, so its skipped products are red too", () => {
  assert.deepEqual(verdict({ changes: failed, platform: ok, switch: skipped, nexus: skipped }, null), [
    "changes: failure",
    "switch: skipped although agent-switch was selected",
    "nexus: skipped although agent-nexus was selected",
  ]);
});
