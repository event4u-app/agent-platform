// CI by file: which test files a change selects inside each product suite, and which packages. The rule is
// scripts/select-tests.mjs; a selection may run more than needed, never less.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { buildGraph, nodeTestName, reachAll, scanText, selectPackages, selectSuite, testFiles, viteTestConfig } from "../scripts/select-tests.mjs";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPT = path.join(ROOT, "scripts", "select-tests.mjs");
const P = "apps/p";

const VITE = `import { defineConfig } from "vite";
export default defineConfig({
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  test: {
    environment: "jsdom",
    include: ["src/**/*.test.ts", "src/**/*.test.tsx"],
    setupFiles: ["src/i18n/test-setup.ts"],
  },
});
`;

const FIXTURE = {
  "package.json": "{}\n",
  [`${P}/package.json`]: JSON.stringify({
    scripts: { test: "tsc -p tsconfig.test.json && node ../../scripts/test-isolated.mjs --cwd dist-test -- node --import ./tests/isolate-state.js --test" },
  }),
  [`${P}/tsconfig.json`]: JSON.stringify({ compilerOptions: { strict: true } }),
  [`${P}/README.md`]: "# p\n",
  [`${P}/tsconfig.test.json`]: JSON.stringify({
    extends: "./tsconfig.json",
    compilerOptions: { rootDir: ".", outDir: "dist-test" },
    include: ["src", "tests"],
    exclude: ["tests/fixtures"],
  }),
  [`${P}/src/a.ts`]: "export const a = 1;\n",
  [`${P}/src/b.ts`]: 'import { a } from "./a.js";\nexport const b = a;\n',
  [`${P}/src/c.ts`]: "export const c = 3;\n",
  [`${P}/src/d.ts`]: "export const d = 4;\n",
  [`${P}/src/data.json`]: "{}\n",
  [`${P}/src/loader.ts`]: 'import data from "./data.json" with { type: "json" };\nexport default data;\n',
  [`${P}/src/spawner.ts`]: 'import { spawn } from "node:child_process";\nexport const run = () => spawn(process.execPath, ["x"]);\n',
  [`${P}/tests/isolate-state.ts`]: 'import * as fs from "node:fs";\nfs.mkdtempSync("x");\n',
  [`${P}/tests/helpers.ts`]: "export const h = 1;\n",
  [`${P}/tests/b.test.ts`]: 'import { b } from "../src/b.js";\nimport { h } from "./helpers.js";\n',
  [`${P}/tests/c.test.ts`]: 'import { c } from "../src/c.js";\r\n',
  [`${P}/tests/e.test.mts`]: 'import { c } from "../src/c.js";\nimport data from "../src/loader.js";\n',
  [`${P}/tests/reads.test.ts`]: 'import * as fs from "node:fs";\nfs.readFileSync("x");\n',
  [`${P}/tests/runs.test.ts`]: 'import { run } from "../src/spawner.js";\nrun();\n',
  [`${P}/tests/dyn.test.ts`]: "const name = process.env.X;\nawait import(name);\n",
  [`${P}/tests/missing.test.ts`]: 'import { x } from "../src/gone.js";\n',
  [`${P}/tests/fixtures/f.ts`]: "export const f = 1;\n",
  [`${P}/tests/fixtures/sample.txt`]: "x\n",
  [`${P}/vendor/v.ts`]: "export const v = 1;\n",
  [`${P}/gui/package.json`]: "{}\n",
  [`${P}/gui/vite.config.ts`]: VITE,
  [`${P}/gui/src/index.css`]: "body {}\n",
  [`${P}/gui/src/i18n/index.ts`]: "export const t = (k: string) => k;\n",
  [`${P}/gui/src/i18n/test-setup.ts`]: 'import { t } from "./index";\nt("x");\n',
  [`${P}/gui/src/lib/x.ts`]: "export const x = 1;\n",
  [`${P}/gui/src/lib/y.tsx`]: 'import { x } from "@/lib/x";\nexport const y = x;\n',
  [`${P}/gui/src/lib/x.test.ts`]: 'import { x } from "./x.js";\n',
  [`${P}/gui/src/lib/y.test.tsx`]: 'import "./y";\n',
  [`${P}/gui/src/theme.test.ts`]: 'import css from "./index.css?raw";\n',
};

function makeRepo(files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "select-tests-"));
  for (const [rel, text] of Object.entries(files)) {
    const abs = path.join(root, ...rel.split("/"));
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, text);
  }
  return root;
}

const fixtureRoot = makeRepo(FIXTURE);
test.after(() => fs.rmSync(fixtureRoot, { recursive: true, force: true }));
const nodeGraph = buildGraph(fixtureRoot, P, "node");
const guiGraph = buildGraph(fixtureRoot, P, "gui");
const node = (files) => selectSuite({ files, graph: nodeGraph, sibling: guiGraph }).selection;
const gui = (files) => selectSuite({ files, graph: guiGraph, sibling: nodeGraph }).selection;
const REACH_NODE = ["tests/dyn.test.js", "tests/missing.test.js", "tests/reads.test.js", "tests/runs.test.js"];

test("node tests are the compiled names node --test discovers, gui tests the vitest include", () => {
  assert.deepEqual(
    testFiles(fixtureRoot, P, "node").map((t) => t.arg),
    ["tests/b.test.js", "tests/c.test.js", "tests/dyn.test.js", "tests/e.test.mjs", "tests/missing.test.js", "tests/reads.test.js", "tests/runs.test.js"],
  );
  assert.deepEqual(
    testFiles(fixtureRoot, P, "gui").map((t) => t.arg),
    ["src/lib/x.test.ts", "src/lib/y.test.tsx", "src/theme.test.ts"],
  );
});

test("reach-all: fs read in a test, process.execPath anywhere, non-literal import, unresolvable import, ?raw import", () => {
  assert.deepEqual(Object.keys(reachAll(nodeGraph)).sort(), REACH_NODE);
  assert.match(reachAll(nodeGraph)["tests/missing.test.js"], /unresolvable/);
  assert.match(reachAll(nodeGraph)["tests/runs.test.js"], /execPath/);
  assert.deepEqual(Object.keys(reachAll(guiGraph)), ["src/theme.test.ts"]);
});

test("a load is literal only when its specifier is a constant", () => {
  const literal = (text) => scanText(text).any.length === 0;
  assert.ok(literal('await import("bun:sqlite" as string);'));
  assert.ok(literal("await import(`./a.js`);"));
  assert.ok(literal('const m = require("./a.js");'));
  assert.ok(!literal("await import(name as string);"));
  assert.ok(!literal('await import("./a" + x);'));
  assert.ok(!literal("await import(`./${x}.js`);"));
  assert.ok(!literal("require.resolve(dir);"));
  assert.deepEqual(scanText('await import("bun:sqlite" as string);').specs.map((s) => s.spec), ["bun:sqlite"]);
});

test("a src change selects exactly its transitive importers plus the reach-all tests", () => {
  assert.deepEqual(node([`${P}/src/a.ts`]), ["tests/b.test.js", ...REACH_NODE].sort());
  assert.deepEqual(node([`${P}/src/c.ts`]), ["tests/c.test.js", "tests/e.test.mjs", ...REACH_NODE].sort());
  assert.deepEqual(node([`${P}/tests/helpers.ts`]), ["tests/b.test.js", ...REACH_NODE].sort());
  assert.deepEqual(node([`${P}/src/loader.ts`]), ["tests/e.test.mjs", ...REACH_NODE].sort());
  assert.deepEqual(gui([`${P}/gui/src/lib/x.ts`]), ["src/lib/x.test.ts", "src/lib/y.test.tsx", "src/theme.test.ts"]);
  assert.deepEqual(gui([`${P}/gui/src/lib/y.tsx`]), ["src/lib/y.test.tsx", "src/theme.test.ts"]);
});

test("a code file no test imports still runs the reach-all tests", () => {
  assert.deepEqual(node([`${P}/src/d.ts`]), REACH_NODE);
});

test("the other suite's code selects only this suite's reach-all tests", () => {
  assert.deepEqual(node([`${P}/gui/src/lib/x.ts`]), REACH_NODE);
  assert.deepEqual(gui([`${P}/src/a.ts`]), ["src/theme.test.ts"]);
});

test("every shared-tooling path runs all of both suites", () => {
  for (const file of [
    "package.json",
    "pnpm-lock.yaml",
    "pnpm-workspace.yaml",
    ".node-version",
    "nx.json",
    "tsconfig.base.json",
    "scripts/select-tests.mjs",
    ".github/workflows/ci.yml",
    "packages/theme/src/index.mjs",
    "tests/select-tests.test.mjs",
    `${P}/package.json`,
    `${P}/gui/package.json`,
    `${P}/tsconfig.test.json`,
    `${P}/gui/tsconfig.json`,
    `${P}/gui/vite.config.ts`,
    `${P}/gui/vitest.config.mts`,
    `${P}/vendor/v.ts`,
    `${P}/src/vendor/lib.ts`,
    `${P}/tests/isolate-state.ts`,
    `${P}/gui/src/i18n/test-setup.ts`,
  ]) {
    assert.equal(node([file]), "all", `node: ${file}`);
    assert.equal(gui([file]), "all", `gui: ${file}`);
  }
});

test("a file outside the product that is not a no-product doc runs everything", () => {
  for (const file of ["apps/q/src/x.ts", "LICENSE", "docs/contracts/schema.json", "apps/p2/x.ts"]) {
    assert.equal(node([file]), "all", file);
    assert.equal(gui([file]), "all", file);
  }
});

test("a non-code product file, or a code file in no graph, runs everything", () => {
  for (const file of [
    `${P}/src/data.json`,
    `${P}/docs/guide.md`,
    `${P}/tests/fixtures/f.ts`,
    `${P}/tests/fixtures/sample.txt`,
    `${P}/gui/src/index.css`,
    `${P}/gui/src-tauri/src/main.rs`,
    `${P}/scripts/build.mjs`,
    `${P}/src/deleted-since.ts`,
  ]) {
    assert.equal(node([file]), "all", `node: ${file}`);
    assert.equal(gui([file]), "all", `gui: ${file}`);
  }
});

test("the product's own notes (agents/, top-level *.md) select only the reach-all tests", () => {
  for (const file of [`${P}/README.md`, `${P}/agents/roadmaps/road-to-x.md`, `${P}/agents/notes.json`]) {
    assert.deepEqual(node([file]), REACH_NODE, `node: ${file}`);
    assert.deepEqual(gui([file]), ["src/theme.test.ts"], `gui: ${file}`);
  }
  assert.deepEqual(node([`${P}/agents/roadmaps/road-to-x.md`, `${P}/src/a.ts`]), ["tests/b.test.js", ...REACH_NODE].sort());
});

// The rule above holds only while no product source finds those notes from its own
// location: then a test can read them only through a file read of its own (reach-all).
test("no product source locates its own agents/ folder or top-level *.md from its own location", () => {
  const offenders = [];
  for (const product of ["apps/agent-nexus", "apps/agent-switch"]) {
    for (const dir of ["src", "gui/src"]) {
      const walk = (d) => {
        for (const e of fs.readdirSync(d, { withFileTypes: true })) {
          const f = path.join(d, e.name);
          if (e.isDirectory()) walk(f);
          else if (/\.(ts|tsx|mts|js|mjs)$/.test(e.name) && !/\.test\./.test(e.name)) {
            const lines = fs.readFileSync(f, "utf8").split(/\r?\n/);
            lines.forEach((l, i) => {
              if (/import\.meta\.(url|dirname|filename)|__dirname|__filename/.test(l) && /["'`][^"'`]*(agents|\.md)\b/.test(l)) offenders.push(`${path.relative(ROOT, f)}:${i + 1}`);
            });
          }
        }
      };
      walk(path.join(ROOT, product, dir));
    }
  }
  assert.deepEqual(offenders, []);
});

test("documentation outside every product selects nothing; an empty diff selects nothing", () => {
  assert.equal(node(["README.md", "docs/contracts/mcp.md", "agents/roadmaps/road-to-x.md"]), "none");
  assert.equal(gui([]), "none");
  assert.deepEqual(node(["README.md", `${P}/src/c.ts`]), ["tests/c.test.js", "tests/e.test.mjs", ...REACH_NODE].sort());
});

test("a full run selects all", () => {
  assert.equal(selectSuite({ files: [`${P}/src/c.ts`], graph: nodeGraph, sibling: guiGraph, full: true }).selection, "all");
});

test("an unknown vitest include or setup shape refuses, so the run falls back to all", () => {
  assert.deepEqual(viteTestConfig(VITE), { include: ["src/**/*.test.ts", "src/**/*.test.tsx"], setupFiles: ["src/i18n/test-setup.ts"] });
  assert.throws(() => viteTestConfig(VITE.replace('"src/**/*.test.tsx"]', '"src/**/*.test.tsx", "tests/**/*.ts"]')));
  assert.throws(() => viteTestConfig(VITE.replace("include: [", "include: process.env.X ? [] : [")));
  assert.throws(() => viteTestConfig(VITE.replace(/\s*setupFiles:.*\n/, "\n")));
  const root = makeRepo({ ...FIXTURE, [`${P}/gui/vite.config.ts`]: VITE.replace("src/**/*.test.ts\"", "src/**/*.spec.ts\"") });
  try {
    assert.throws(() => buildGraph(root, P, "gui"));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("the node test-name rule matches node's default discovery patterns", () => {
  const names = {
    "test.js": true,
    "test.mjs": true,
    "test-a.js": true,
    "a.test.js": true,
    "a-test.cjs": true,
    "a_test.mjs": true,
    "test/a.js": true,
    "x/test/b.mjs": true,
    "x/test/deep/c.cjs": true,
    "tests/a.js": false,
    "a.tests.js": false,
    "atest.js": false,
    "contest.js": false,
    "testing.js": false,
    "a.spec.js": false,
    "test.json": false,
    "x/a.test.cjs": true,
    "node_modules/a.test.js": false,
    "x/node_modules/test/a.js": false,
  };
  for (const [name, want] of Object.entries(names)) assert.equal(nodeTestName(name), want, name);
  // The same list, run through node --test itself (no compiler needed).
  const root = makeRepo({
    "package.json": '{ "type": "commonjs" }\n',
    ...Object.fromEntries(
      Object.keys(names).map((n) => [
        n,
        n.endsWith(".mjs")
          ? `import { test } from "node:test";\ntest(${JSON.stringify(`RAN ${n}`)}, () => {});\n`
          : `require("node:test").test(${JSON.stringify(`RAN ${n}`)}, () => {});\n`,
      ]),
    ),
  });
  try {
    const env = { ...process.env };
    delete env.NODE_TEST_CONTEXT;
    const r = spawnSync(process.execPath, ["--test", "--test-reporter=tap"], { cwd: root, env, encoding: "utf8", timeout: 60_000 });
    const ran = [...r.stdout.matchAll(/ok \d+ - RAN (\S+)/g)].map((m) => m[1]).sort();
    assert.deepEqual(ran, Object.keys(names).filter((n) => names[n]).sort(), r.stdout + r.stderr);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("packages: the changed package and the packages that depend on it", () => {
  const graph = {
    projects: {
      "pkg-a": { root: "packages/a", tags: [], dependsOn: [] },
      "pkg-b": { root: "packages/b", tags: [], dependsOn: ["pkg-a"] },
      "pkg-c": { root: "packages/c", tags: [], dependsOn: ["pkg-b"] },
      "pkg-d": { root: "packages/d", tags: [], dependsOn: [] },
      nexus: { root: "apps/agent-nexus", tags: [], dependsOn: ["pkg-a"] },
    },
  };
  const sel = (files, full = false) => selectPackages({ files, graph, full }).selection;
  assert.deepEqual(sel(["packages/a/src/x.mjs"]), ["packages/a", "packages/b", "packages/c"]);
  assert.deepEqual(sel(["packages/c/test/x.test.mjs", "packages/d/package.json"]), ["packages/c", "packages/d"]);
  assert.equal(sel(["apps/agent-nexus/src/x.ts", "README.md"]), "none");
  assert.equal(sel([]), "none");
  for (const file of ["pnpm-lock.yaml", "package.json", "scripts/x.mjs", ".github/workflows/ci.yml", "tests/x.test.mjs", "packages/README.md", "packages/unknown/x.mjs", "tsconfig.base.json"]) {
    assert.equal(sel([file]), "all", file);
  }
  assert.equal(sel(["packages/a/x.mjs"], true), "all");
});

// The real products, read only.
for (const product of ["apps/agent-nexus", "apps/agent-switch"]) {
  const walk = (dir, keep, skip = () => false) => {
    const out = [];
    for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
      const rel = `${dir}/${e.name}`;
      if (e.name === "node_modules" || skip(rel)) continue;
      if (e.isDirectory()) out.push(...walk(rel, keep, skip));
      else if (keep(e.name)) out.push(rel);
    }
    return out;
  };

  test(`${product}: both suites build fast and list every test file`, () => {
    for (const suite of ["node", "gui"]) {
      const g = buildGraph(ROOT, product, suite);
      assert.ok(g.ms < 10_000, `${suite} graph took ${g.ms} ms`);
      const expected =
        suite === "node"
          ? walk(`${product}/src`, (n) => n.endsWith(".test.ts")).concat(
              walk(`${product}/tests`, (n) => n.endsWith(".test.ts"), (rel) => product.endsWith("nexus") && rel === `${product}/tests/fixtures`),
            )
          : walk(`${product}/gui/src`, (n) => /\.test\.tsx?$/.test(n));
      assert.deepEqual(g.tests.map((t) => t.file).sort(), expected.sort(), suite);
      const reach = Object.keys(reachAll(g)).length;
      assert.ok(reach < g.tests.length, `${suite}: every test is reach-all (${reach})`);
      console.log(`# ${product} ${suite}: graph ${g.ms} ms, ${g.nodes.size} files, ${g.tests.length} tests, ${reach} reach-all (${Math.round((100 * reach) / g.tests.length)}%)`);
    }
  });

  test(`${product}: the vitest include and setup are the shape this script reads`, () => {
    const text = fs.readFileSync(path.join(ROOT, product, "gui", "vite.config.ts"), "utf8");
    assert.deepEqual(viteTestConfig(text), { include: ["src/**/*.test.ts", "src/**/*.test.tsx"], setupFiles: ["src/i18n/test-setup.ts"] });
  });
}

test("apps/agent-nexus: a change to git-facts selects its direct and transitive importers", () => {
  const g = buildGraph(ROOT, "apps/agent-nexus", "node");
  const sibling = buildGraph(ROOT, "apps/agent-nexus", "gui");
  const sel = selectSuite({ files: ["apps/agent-nexus/src/git-facts.ts"], graph: g, sibling }).selection;
  assert.ok(Array.isArray(sel), String(sel));
  assert.ok(sel.includes("tests/git-facts.test.js"));
  const importers = [...g.edges].filter(([, deps]) => deps.includes("apps/agent-nexus/src/git-facts.ts")).map(([f]) => f);
  for (const t of g.tests) {
    if (importers.includes(t.file)) assert.ok(sel.includes(t.arg), t.arg);
  }
  assert.ok(sel.length < g.tests.length);
});

const cli = (args, env = {}) =>
  spawnSync(process.execPath, [SCRIPT, ...args], { cwd: ROOT, encoding: "utf8", env: { ...process.env, GITHUB_OUTPUT: "", GITHUB_STEP_SUMMARY: "", ...env } });

test("--run --dry-run prints the command for a selection, and 'none' runs nothing", () => {
  let r = cli(["--run", "node", "--product", "agent-nexus", "--dry-run"], { SELECTION: '["tests/a.test.js","tests/b.test.js"]' });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /pnpm test tests\/a\.test\.js tests\/b\.test\.js/);
  r = cli(["--run", "gui", "--product", "agent-nexus", "--dry-run"], { SELECTION: '["src/x.test.ts"]' });
  assert.match(r.stdout, /pnpm exec vitest run src\/x\.test\.ts/);
  r = cli(["--run", "gui", "--product", "agent-switch", "--dry-run"], { SELECTION: '"all"' });
  assert.match(r.stdout, /pnpm test$/m);
  r = cli(["--run", "packages", "--dry-run"], { SELECTION: '["packages/theme"]' });
  assert.match(r.stdout, /pnpm --filter \.\/packages\/theme --if-present run test/);
  r = cli(["--run", "node", "--product", "agent-nexus", "--dry-run"], { SELECTION: '"none"' });
  assert.equal(r.status, 0);
  assert.match(r.stdout, /nothing to run/);
});

test("--run falls back to all on a malformed selection", () => {
  for (const bad of ["not json", '["--inspect"]', "{}", '[1]', '["../x.test.js"]']) {
    const r = cli(["--run", "node", "--product", "agent-nexus", "--dry-run"], { SELECTION: bad });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /pnpm test$/m, bad);
  }
  const r = cli(["--run", "node", "--product", "no-such", "--dry-run"]);
  assert.notEqual(r.status, 0);
});

test("--all writes all for every suite to GITHUB_OUTPUT", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "select-tests-out-"));
  try {
    const out = path.join(dir, "out");
    const r = cli(["--all"], { GITHUB_OUTPUT: out });
    assert.equal(r.status, 0, r.stderr);
    const line = fs.readFileSync(out, "utf8").split(/\r?\n/).find((l) => l.startsWith("tests="));
    assert.deepEqual(JSON.parse(line.slice("tests=".length)), {
      "agent-nexus": { node: "all", gui: "all" },
      "agent-switch": { node: "all", gui: "all" },
      packages: "all",
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("JUNIT_OUT adds a JUnit report beside the console output, for a selection and for all", () => {
  const out = path.join(os.tmpdir(), "night", "nexus-node.xml");
  // The dry run quotes an argument with a space (a temp folder such as C:\\Users\\Jane Doe\\…).
  const q = (a) => (/[*\s]/.test(a) ? `"${a}"` : a);
  let r = cli(["--run", "node", "--product", "agent-nexus", "--dry-run"], { SELECTION: '["tests/a.test.js"]', JUNIT_OUT: out });
  assert.equal(r.status, 0, r.stderr);
  assert.ok(r.stdout.includes(`pnpm test --test-reporter=spec --test-reporter-destination=stdout --test-reporter=junit ${q(`--test-reporter-destination=${out}`)} tests/a.test.js`), r.stdout);
  r = cli(["--run", "node", "--product", "agent-nexus", "--dry-run"], { SELECTION: '"all"', JUNIT_OUT: out });
  assert.ok(r.stdout.includes(`pnpm test --test-reporter=spec --test-reporter-destination=stdout --test-reporter=junit ${q(`--test-reporter-destination=${out}`)}\n`), r.stdout);
  r = cli(["--run", "gui", "--product", "agent-switch", "--dry-run"], { SELECTION: '"all"', JUNIT_OUT: out });
  assert.ok(r.stdout.includes(`pnpm exec vitest run --reporter=default --reporter=junit ${q(`--outputFile.junit=${out}`)}\n`), r.stdout);
  r = cli(["--run", "gui", "--product", "agent-switch", "--dry-run"], { SELECTION: '"all"' });
  assert.match(r.stdout, /pnpm test$/m);
});

test("a comment between the keyword and the specifier still yields the import, and an unread form is never silent", () => {
  const specs = (text) => scanText(text).specs.map((s) => s.spec);
  assert.deepEqual(specs('import { f } from /* annotation */ "./f.js";'), ["./f.js"]);
  assert.deepEqual(specs('import { f } from // why\n  "./f.js";'), ["./f.js"]);
  assert.deepEqual(specs('export * from /* a */ /* b */ "./g.js";'), ["./g.js"]);
  assert.deepEqual(specs('import /* side effect */ "./h.js";'), ["./h.js"]);
  assert.deepEqual(specs('await import(/* webpackChunk */ "./i.js");'), ["./i.js"]);
  // A `from` that the scanner cannot follow to a specifier makes the file reach-all.
  assert.ok(scanText('import { f } from\n  SOMETHING_ODD "./f.js";').any.some((w) => /unread import/.test(w)));
  for (const ok of [
    'import React, { useState } from "react";',
    'import {\n  a,\n  b,\n} from "./ab.js";',
    'import * as ns from "./ns.js";',
    'export type { T } from "./t.js";',
    "export function rename(from: string, to: string) {}",
    "/** Distinct from a real swap. */",
  ]) assert.deepEqual(scanText(ok).any, [], ok);
});

test("a file the vite config imports is test tooling: its change runs every gui test", () => {
  const root = makeRepo({
    ...FIXTURE,
    [`${P}/gui/vite.config.ts`]: `import "./src/test-environment.ts";\n${VITE}`,
    [`${P}/gui/src/test-environment.ts`]: "export const env = 1;\n",
  });
  const g = buildGraph(root, P, "gui");
  const n = buildGraph(root, P, "node");
  assert.equal(selectSuite({ files: [`${P}/gui/src/test-environment.ts`], graph: g, sibling: n }).selection, "all");
});
