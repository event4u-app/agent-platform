#!/usr/bin/env node
// Which test files a change selects inside each product suite, and which
// packages (CI by file). A selection may run more than it needs to, never
// less: whatever this script cannot see through imports runs everything, or at
// least every test that could reach code without an import.
//
// Suites, per product: `node` (apps/P, the files `node --test` discovers in
// dist-test after `tsc -p tsconfig.test.json`) and `gui` (apps/P/gui, the vitest
// include). For each suite a regex scan builds the import graph of its test
// files; every node test also imports the `--import` file of the test script,
// every gui test the vitest setupFiles.
//
// A test is reach-all when its import closure holds something imports cannot
// follow: a non-literal import()/require(), import.meta.glob, a Worker, fork(),
// process.execPath (in any file), an import that does not resolve, or, in a
// test-side file, a file-system read, a child process, a ?raw import, a relative
// `new URL(...)`, or a look at its own location. Reach-all tests run on any
// change inside the product folder.
//
// A suite runs everything on a change to shared tooling (root manifests and
// lockfile, scripts/, .github/, packages/, root tests/, any tsconfig, a
// vite/vitest config, a package.json or vendor/ folder in the product, the
// --import or setup file), to anything outside the product that is not
// documentation, and to a product file that is not code of either suite's graph
// (a fixture, a JSON file, a Rust file, a deleted file). A configuration this
// script does not recognise also runs everything.
//
//   node scripts/select-tests.mjs --base <sha> --head <sha>
//   node scripts/select-tests.mjs --all
//       print the selection; with $GITHUB_OUTPUT set, write
//       tests={"agent-nexus":{"node":…,"gui":…},"agent-switch":{…},"packages":…}
//       where each value is "all", "none" or a sorted list (test paths as the
//       suite's runner takes them, or packages/<name> folders).
//   SELECTION='<json>' node scripts/select-tests.mjs --run <node|gui|packages> [--product <P>] [--dry-run]
//       run that suite with its selection (default "all"); exit code = the run's.
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

import { ROOT, declaredGraph } from "./nx-graph.mjs";
import { PRODUCTS } from "./products.mjs";

/** The products whose suites this script selects within. */
export const SUITE_PRODUCTS = ["agent-nexus", "agent-switch"];

const CODE = /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/;
const NO_PRODUCT = [/^[^/]+\.md$/, /^docs\/.*\.md$/, /^agents\//];
const ROOT_SHARED = /^(package\.json|pnpm-lock\.yaml|pnpm-workspace\.yaml|\.node-version|nx\.json|tsconfig[^/]*\.json)$|^(scripts|\.github|packages|tests)\//;
/** A product's own notes: no product source finds them from its own location
 *  (tests/select-tests.test.mjs checks that), so only a test that reads files
 *  itself can see them, and every such test is reach-all. */
const PRODUCT_NOTES = /^(agents\/|[^/]+\.md$)/;
const PRODUCT_SHARED = /(^|\/)(package\.json|tsconfig[^/]*\.json|(vite|vitest)\.config\.[^/]+)$|(^|\/)vendor\//;
const VITEST_INCLUDE = ["src/**/*.test.ts", "src/**/*.test.tsx"];
const GUI_TEST = /\.test\.tsx?$/;

const inside = (file, dir) => file.startsWith(`${dir}/`);
const read = (root, rel) => fs.readFileSync(path.join(root, ...rel.split("/")), "utf8").replace(/^﻿/, "");

/**
 * Whether `node --test`, run with no file arguments, picks up this path
 * (relative to its working folder, posix): its default patterns are
 * `**\/{test,test/**\/*,test-*,*[._-]test}.{js,mjs,cjs}`, outside node_modules.
 */
export function nodeTestName(rel) {
  const parts = rel.split("/");
  if (parts.includes("node_modules")) return false;
  const m = /^(.*)\.(js|mjs|cjs)$/.exec(parts.at(-1));
  if (!m) return false;
  const stem = m[1];
  return stem === "test" || stem.startsWith("test-") || /[._-]test$/.test(stem) || parts.slice(0, -1).includes("test");
}

/** The vitest `include` and `setupFiles` of a vite.config.ts; throws on any shape it does not know. */
export function viteTestConfig(text) {
  const block = /\btest:\s*\{/.exec(text);
  if (!block) throw new Error("vite.config: no `test:` block");
  const after = text.slice(block.index);
  const literalArray = (key) => {
    const at = after.search(new RegExp(`\\b${key}:`));
    if (at < 0) throw new Error(`vite.config: no test.${key}`);
    const m = new RegExp(`^${key}:\\s*(\\[[^\\]\\n]*\\])`).exec(after.slice(at));
    if (!m) throw new Error(`vite.config: test.${key} is not a literal list`);
    let list;
    try {
      list = JSON.parse(m[1].replace(/,\s*\]$/, "]"));
    } catch {
      throw new Error(`vite.config: test.${key} is not a list of plain strings: ${m[1]}`);
    }
    if (!Array.isArray(list) || !list.length || list.some((s) => typeof s !== "string")) throw new Error(`vite.config: test.${key} is empty or not strings`);
    return list;
  };
  const include = literalArray("include");
  if (JSON.stringify(include) !== JSON.stringify(VITEST_INCLUDE)) {
    throw new Error(`vite.config: test.include is ${JSON.stringify(include)}, this script knows only ${JSON.stringify(VITEST_INCLUDE)}`);
  }
  return { include, setupFiles: literalArray("setupFiles") };
}

function readJson(root, rel) {
  try {
    return JSON.parse(read(root, rel));
  } catch (e) {
    throw new Error(`${rel}: ${e.message}`);
  }
}

/** Files below `dir` (repo-relative posix), skipping node_modules and `skip` folders. */
function walk(root, dir, skip = new Set()) {
  const out = [];
  let entries;
  try {
    entries = fs.readdirSync(path.join(root, ...dir.split("/")), { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    const rel = `${dir}/${e.name}`;
    if (e.name === "node_modules" || skip.has(rel)) continue;
    if (e.isDirectory()) out.push(...walk(root, rel, skip));
    else if (e.isFile()) out.push(rel);
  }
  return out;
}

/** Exact-case file lookup, the same on every platform. */
function fileIndex(root) {
  const dirs = new Map();
  return (rel) => {
    const slash = rel.lastIndexOf("/");
    const dir = rel.slice(0, slash);
    if (!dirs.has(dir)) {
      let names = new Set();
      try {
        names = new Set(
          fs
            .readdirSync(path.join(root, ...dir.split("/")), { withFileTypes: true })
            .filter((e) => e.isFile())
            .map((e) => e.name),
        );
      } catch {
        /* a folder that does not exist holds no file */
      }
      dirs.set(dir, names);
    }
    return dirs.get(dir).has(rel.slice(slash + 1));
  };
}

/** How a suite is laid out: where its code is, its test files, and what every test also loads. */
function suiteLayout(root, product, suite) {
  if (suite === "node") {
    const base = product;
    const conf = readJson(root, `${base}/tsconfig.test.json`);
    const extended = conf.extends ? readJson(root, path.posix.join(base, conf.extends)) : {};
    const options = { ...(extended.compilerOptions ?? {}), ...(conf.compilerOptions ?? {}) };
    if (options.rootDir !== "." || options.outDir !== "dist-test") throw new Error(`${base}/tsconfig.test.json: expected rootDir "." and outDir "dist-test"`);
    const include = conf.include ?? extended.include;
    const exclude = conf.exclude ?? (conf.include ? [] : (extended.exclude ?? []));
    const plain = (d) => typeof d === "string" && /^[\w.-]+(\/[\w.-]+)*$/.test(d) && !d.split("/").includes("..");
    if (!Array.isArray(include) || !include.length || !include.every(plain) || !exclude.every(plain)) {
      throw new Error(`${base}/tsconfig.test.json: include/exclude must be plain folders`);
    }
    const pkg = readJson(root, `${base}/package.json`);
    const script = pkg.scripts?.test ?? "";
    if (!/--cwd dist-test\b/.test(script) || !/\bnode\b.*--test\b/.test(script)) throw new Error(`${base}/package.json: test script is not the dist-test node --test runner`);
    const imports = [...script.matchAll(/--import[=\s]+(\S+)/g)].map((m) => m[1]);
    const exists = fileIndex(root);
    const implicit = imports.map((imp) => {
      const src = path.posix.join(base, imp).replace(/\.js$/, ".ts").replace(/\.mjs$/, ".mts");
      if (!exists(src)) throw new Error(`${base}: --import ${imp} has no source ${src}`);
      return src;
    });
    const js = options.allowJs === true;
    const compiled = (rel) => {
      const r = rel.slice(base.length + 1);
      if (/\.d\.[cm]?ts$/.test(r)) return null;
      if (/\.tsx$/.test(r)) return r.replace(/\.tsx$/, options.jsx === "preserve" ? ".jsx" : ".js");
      if (/\.ts$/.test(r)) return r.replace(/\.ts$/, ".js");
      if (/\.mts$/.test(r)) return r.replace(/\.mts$/, ".mjs");
      if (/\.cts$/.test(r)) return r.replace(/\.cts$/, ".cjs");
      return js && /\.(js|mjs|cjs)$/.test(r) ? r : null;
    };
    const skip = new Set(exclude.map((d) => `${base}/${d}`));
    const scope = include.flatMap((d) => walk(root, `${base}/${d}`, skip)).filter((f) => CODE.test(f));
    const tests = scope
      .map((file) => ({ file, arg: compiled(file) }))
      .filter((t) => t.arg && nodeTestName(t.arg))
      .sort((a, b) => (a.arg < b.arg ? -1 : 1));
    const testSet = new Set(tests.map((t) => t.file));
    return { base, scope, tests, implicit, alias: null, testSide: (f) => testSet.has(f) || inside(f, `${base}/tests`) };
  }
  if (suite === "gui") {
    const base = `${product}/gui`;
    for (const name of fs.readdirSync(path.join(root, ...base.split("/")))) {
      if (/^vitest\.(config|workspace)\./.test(name)) throw new Error(`${base}/${name}: a vitest config besides vite.config.ts`);
    }
    const configText = read(root, `${base}/vite.config.ts`);
    const { setupFiles } = viteTestConfig(configText);
    const exists = fileIndex(root);
    const implicit = setupFiles.map((s) => {
      const src = path.posix.join(base, s);
      if (!exists(src)) throw new Error(`${base}: setup file ${s} does not exist`);
      return src;
    });
    // What the config itself loads shapes every test (environment, plugins):
    // it counts as test tooling, so its change runs the whole suite.
    for (const { spec, kind } of scanText(configText).specs) {
      if (kind === "url" || !spec.startsWith(".")) continue; // a URL names the alias folder, not a load
      const target = resolveSpec(`${base}/vite.config.ts`, spec, null, exists);
      if (!target || target === "bare") throw new Error(`${base}/vite.config.ts: cannot resolve ${spec}`);
      implicit.push(target);
    }
    const scope = walk(root, `${base}/src`).filter((f) => CODE.test(f));
    const tests = scope
      .filter((f) => GUI_TEST.test(f))
      .map((file) => ({ file, arg: file.slice(base.length + 1) }))
      .sort((a, b) => (a.arg < b.arg ? -1 : 1));
    const testSet = new Set(tests.map((t) => t.file));
    const testSide = (f) => {
      const parts = f.slice(base.length + 1).split("/");
      const name = parts.at(-1);
      return testSet.has(f) || /\.test\./.test(name) || /^test-(setup|utils)/.test(name) || parts.includes("__tests__") || parts.slice(0, -1).includes("test");
    };
    return { base, scope, tests, implicit, alias: `${base}/src`, testSide };
  }
  throw new Error(`unknown suite: ${suite}`);
}

const ANY = [
  [/\bimport\.meta\.glob\b/, "import.meta.glob"],
  [/\bnew\s+Worker\s*\(/, "new Worker("],
  [/\bfork\s*\(/, "fork("],
  [/\bprocess\.execPath\b/, "process.execPath"],
];
const SIDE = [
  [/\b(readFileSync|readFile|readdirSync|readdir|existsSync|statSync|lstatSync|createReadStream|opendirSync|opendir|globSync|accessSync)\b|\b(stat|lstat|access|glob)\s*\(/, "file-system read"],
  [/\b(spawn|spawnSync|execSync|execFile|execFileSync|child_process)\b|(?<![.\w$])exec\s*\(/, "child process"],
  [/\bnew\s+URL\s*\(\s*['"`]\.\.?\//, "relative new URL("],
  [/\bimport\.meta\.(url|dirname|filename)\b|\b__dirname\b|\b__filename\b|\bprocess\.cwd\s*\(/, "its own location"],
];

/** Literal module specifiers, non-literal loads, and the flags of one file's text. */
export function scanText(text) {
  const specs = [];
  const add = (spec, kind = "import") => specs.push({ spec, kind: spec.includes("?raw") ? "raw" : kind });
  // Comments may stand between the keyword and the specifier.
  const gap = String.raw`(?:\s|/\*[\s\S]*?\*/|//[^\n]*\n)*`;
  for (const m of text.matchAll(new RegExp(String.raw`\bfrom${gap}(['"])([^'"\n]+)\1`, "g"))) add(m[2]);
  for (const m of text.matchAll(new RegExp(String.raw`(?:^|[;\s}])import${gap}(['"])([^'"\n]+)\1`, "g"))) add(m[2]);
  for (const m of text.matchAll(/\bnew\s+URL\s*\(\s*(['"`])([^'"`\n]+)\1\s*,\s*import\.meta\.url/g)) if (!m[2].includes("${")) add(m[2], "url");
  for (const m of text.matchAll(/\bvi\s*\.\s*(?:mock|doMock|unmock|doUnmock|importActual|importMock)\s*\(\s*(['"`])([^'"`\n]+)\1/g)) if (!m[2].includes("${")) add(m[2]);
  const any = [];
  for (const m of text.matchAll(new RegExp(String.raw`(?<![.\w$])(import|require(?:\.resolve)?)\s*\(${gap}`, "g"))) {
    const rest = text.slice(m.index + m[0].length);
    // `import("x" as string)` keeps a constant specifier from the type checker; it is still literal.
    const lit = /^(['"])([^'"\n]*)\1(?:\s+as\s+[\w.]+)?\s*[),]/.exec(rest) ?? /^(`)([^`]*)`(?:\s+as\s+[\w.]+)?\s*[),]/.exec(rest);
    if (lit && !lit[2].includes("${")) add(lit[2]);
    else any.push(`non-literal ${m[1]}(`);
  }
  // An import or export statement whose `from` the patterns above cannot follow
  // to a quoted specifier: never silent, the file is read as reaching anything.
  const clause = String.raw`(?:^|[;\n}])\s*(?:import|export)\s+(?:type\s+)?(?:[\w$]+\s*,?\s*)?(?:\{[^}]*\}|\*(?:\s+as\s+[\w$]+)?)?\s*from\b`;
  for (const m of text.matchAll(new RegExp(clause, "g"))) {
    if (!new RegExp(String.raw`^${gap}['"]`).test(text.slice(m.index + m[0].length))) any.push("unread import form");
  }
  for (const [re, why] of ANY) if (re.test(text)) any.push(why);
  const side = [];
  for (const [re, why] of SIDE) if (re.test(text)) side.push(why);
  return { specs, any, side };
}

/** The repo-relative file a specifier names: a path, "bare" (a package), or null when it does not resolve. */
function resolveSpec(from, spec, alias, exists) {
  const s = spec.replace(/[?#].*$/, "");
  let target;
  if (s.startsWith("./") || s.startsWith("../") || s === "." || s === "..") target = path.posix.join(path.posix.dirname(from), s);
  else if (alias && (s === "@" || s.startsWith("@/"))) target = path.posix.join(alias, s.slice(2));
  else return "bare";
  if (target.startsWith("../") || target === "..") return null;
  const tries = [];
  const ext = /\.[^./]+$/.exec(target)?.[0];
  if (ext === ".js") tries.push(target.replace(/\.js$/, ".ts"), target.replace(/\.js$/, ".tsx"), target);
  else if (ext === ".jsx") tries.push(target.replace(/\.jsx$/, ".tsx"), target);
  else if (ext === ".mjs") tries.push(target.replace(/\.mjs$/, ".mts"), target);
  else if (ext === ".cjs") tries.push(target.replace(/\.cjs$/, ".cts"), target);
  else tries.push(target);
  if (!ext || !CODE.test(target)) {
    for (const e of [".ts", ".tsx", ".js", ".mjs", ".jsx"]) tries.push(target + e);
    for (const e of [".ts", ".tsx", ".js", ".mjs"]) tries.push(`${target}/index${e}`);
  }
  return tries.find(exists) ?? null;
}

/**
 * The import graph of one suite. Nodes: repo-relative posix paths. `edges`
 * maps a scanned file to what it imports; `closures` maps a test file to every
 * file it loads (itself included).
 */
export function buildGraph(root, product, suite) {
  const start = performance.now();
  const layout = suiteLayout(root, product, suite);
  const exists = fileIndex(root);
  const edges = new Map();
  const unresolved = new Map();
  const flags = new Map();
  const nodes = new Set([...layout.scope, ...layout.implicit]);
  const queue = [...nodes];
  while (queue.length) {
    const file = queue.pop();
    if (edges.has(file) || !CODE.test(file)) continue;
    let text;
    try {
      text = read(root, file);
    } catch {
      unresolved.set(file, ["(unreadable)"]);
      edges.set(file, []);
      continue;
    }
    const { specs, any, side } = scanText(text);
    const deps = [];
    const raw = [];
    for (const { spec, kind } of specs) {
      const to = resolveSpec(file, spec, layout.alias, exists);
      if (to === "bare") continue;
      if (to === null) {
        (unresolved.get(file) ?? unresolved.set(file, []).get(file)).push(spec);
        continue;
      }
      if (kind === "raw") raw.push(`?raw import ${spec}`);
      deps.push(to);
      if (!nodes.has(to)) {
        nodes.add(to);
        queue.push(to);
      }
    }
    edges.set(file, [...new Set(deps)]);
    flags.set(file, { any, side: [...side, ...raw] });
  }
  const closures = new Map();
  for (const t of layout.tests) {
    const seen = new Set();
    const stack = [t.file, ...layout.implicit];
    while (stack.length) {
      const f = stack.pop();
      if (seen.has(f)) continue;
      seen.add(f);
      for (const d of edges.get(f) ?? []) stack.push(d);
    }
    closures.set(t.file, seen);
  }
  return { product, suite, base: layout.base, nodes, edges, unresolved, flags, tests: layout.tests, implicit: layout.implicit, testSide: layout.testSide, closures, ms: Math.round(performance.now() - start) };
}

/** Reach-all tests of a graph: runner argument -> the first reason found. */
export function reachAll(graph) {
  if (graph.reach) return graph.reach;
  const reach = {};
  for (const t of graph.tests) {
    for (const f of [...graph.closures.get(t.file)].sort()) {
      const why =
        (graph.unresolved.get(f) && `unresolvable import "${graph.unresolved.get(f)[0]}" in ${f}`) ||
        (graph.flags.get(f)?.any[0] && `${graph.flags.get(f).any[0]} in ${f}`) ||
        (graph.testSide(f) && graph.flags.get(f)?.side[0] && `${graph.flags.get(f).side[0]} in ${f}`);
      if (why) {
        reach[t.arg] = why;
        break;
      }
    }
  }
  graph.reach = reach;
  return reach;
}

/**
 * The selection of one suite for the changed files: { selection: "all" | "none"
 * | sorted runner arguments, why }. `sibling` is the product's other suite.
 */
export function selectSuite({ files, graph, sibling = null, full = false }) {
  if (full) return { selection: "all", why: "full run" };
  const { product } = graph;
  const implicit = new Set([...graph.implicit, ...(sibling?.implicit ?? [])]);
  const selected = new Set();
  let productChanged = false;
  for (const file of files) {
    if (ROOT_SHARED.test(file)) return { selection: "all", why: `shared tooling: ${file}` };
    if (!inside(file, product)) {
      if (NO_PRODUCT.some((re) => re.test(file))) continue;
      return { selection: "all", why: `outside ${product}: ${file}` };
    }
    if (PRODUCT_SHARED.test(file.slice(product.length + 1)) || implicit.has(file)) return { selection: "all", why: `shared tooling: ${file}` };
    productChanged = true;
    if (PRODUCT_NOTES.test(file.slice(product.length + 1))) continue;
    if (CODE.test(file) && graph.nodes.has(file)) {
      for (const t of graph.tests) if (graph.closures.get(t.file).has(file)) selected.add(t.arg);
    } else if (!(CODE.test(file) && sibling?.nodes.has(file))) {
      return { selection: "all", why: `not code of a test graph: ${file}` };
    }
  }
  if (productChanged) for (const arg of Object.keys(reachAll(graph))) selected.add(arg);
  if (!selected.size) return { selection: "none", why: productChanged ? "no test loads the changed files" : "no file of the product changed" };
  return { selection: [...selected].sort(), why: `${files.length} changed file(s)` };
}

/**
 * The packages to test: { selection: "all" | "none" | sorted packages/<name>
 * folders, why }. `graph` is the declared Nx graph (scripts/nx-graph.mjs).
 */
export function selectPackages({ files, graph, full = false, products = PRODUCTS }) {
  if (full) return { selection: "all", why: "full run" };
  const packages = Object.entries(graph.projects).filter(([, p]) => inside(p.root, "packages"));
  const changed = new Set();
  for (const file of files) {
    if (NO_PRODUCT.some((re) => re.test(file))) continue;
    if (Object.values(products).some((p) => inside(file, p.dir))) continue;
    if (!inside(file, "packages")) return { selection: "all", why: `shared or unowned: ${file}` };
    const owner = packages.filter(([, p]) => inside(file, p.root)).sort(([, a], [, b]) => b.root.length - a.root.length)[0];
    if (!owner) return { selection: "all", why: `in no known package: ${file}` };
    changed.add(owner[0]);
  }
  const selected = new Set(changed);
  let frontier = [...changed];
  while (frontier.length) {
    const next = [];
    for (const [name, p] of packages) {
      if (!selected.has(name) && p.dependsOn.some((d) => frontier.includes(d))) {
        selected.add(name);
        next.push(name);
      }
    }
    frontier = next;
  }
  if (!selected.size) return { selection: "none", why: "no package changed" };
  return { selection: [...selected].map((n) => graph.projects[n].root).sort(), why: `changed: ${[...changed].sort().join(", ")}` };
}

/** The test files of one suite: { file: repo-relative source, arg: what its runner takes }, sorted by arg. */
export function testFiles(root, product, suite) {
  return suiteLayout(root, product, suite).tests;
}

function git(...args) {
  const r = spawnSync("git", args, { cwd: ROOT, encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")} failed:\n${r.error?.message ?? r.stderr}`);
  return r.stdout;
}

function arg(name) {
  const i = process.argv.indexOf(name);
  return i >= 0 ? (process.argv[i + 1] ?? "") : undefined;
}

const describe = (s) => (s.selection === "all" ? `all (${s.why})` : s.selection === "none" ? `none (${s.why})` : `${s.selection.length} (${s.why})`);

function selectMode() {
  const full = process.argv.includes("--all");
  const base = arg("--base");
  const head = arg("--head") || "HEAD";
  let files = [];
  let fullWhy = full ? "full run" : null;
  if (!full && (!base || /^0+$/.test(base))) fullWhy = "no base to compare with";
  if (!fullWhy) {
    const mergeBase = git("merge-base", base, head).trim();
    files = git("diff", "-z", "--name-only", "--no-renames", mergeBase, head).split("\0").filter(Boolean);
  }
  const result = {};
  const lines = [fullWhy ? `Tests by file: everything (${fullWhy})` : `Tests by file: ${files.length} changed file(s)`];
  for (const name of SUITE_PRODUCTS) {
    const dir = PRODUCTS[name].dir;
    result[name] = {};
    const graphs = {};
    for (const suite of ["node", "gui"]) {
      if (fullWhy) continue;
      try {
        graphs[suite] = buildGraph(ROOT, dir, suite);
      } catch (e) {
        graphs[suite] = e;
      }
    }
    for (const suite of ["node", "gui"]) {
      let s;
      const g = graphs[suite];
      const other = graphs[suite === "node" ? "gui" : "node"];
      if (fullWhy) s = { selection: "all", why: fullWhy };
      else if (g instanceof Error) s = { selection: "all", why: `cannot read the suite: ${g.message.split("\n")[0]}` };
      else s = selectSuite({ files, graph: g, sibling: other instanceof Error ? null : other });
      result[name][suite] = s.selection;
      const text = Array.isArray(s.selection)
        ? `${s.selection.length}/${g.tests.length} test files (${s.why}; ${Object.keys(reachAll(g)).length} reach-all; graph ${g.ms} ms)`
        : describe(s);
      lines.push(`  ${name} ${suite}: ${text}`);
    }
  }
  let pk;
  try {
    pk = fullWhy ? { selection: "all", why: fullWhy } : selectPackages({ files, graph: declaredGraph(ROOT) });
  } catch (e) {
    pk = { selection: "all", why: `cannot read the package graph: ${e.message.split("\n")[0]}` };
  }
  result.packages = pk.selection;
  lines.push(`  packages: ${Array.isArray(pk.selection) ? `${pk.selection.join(", ")} (${pk.why})` : describe(pk)}`);
  console.log(lines.join("\n"));
  if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `tests=${JSON.stringify(result)}\n`);
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, ["```", ...lines, "```", ""].join("\n"));
}

/** The selection a run receives, or "all" with a note when it is not one this script wrote. */
function parseSelection(raw, suite) {
  if (raw === undefined || raw === "") return "all";
  let value;
  try {
    value = JSON.parse(raw);
  } catch {
    value = undefined;
  }
  if (value === "all" || value === "none") return value;
  const item = suite === "packages" ? /^packages\/[\w.-]+$/ : /^[\w@+][\w@.+-]*(\/[\w@+][\w@.+-]*)*$/;
  if (Array.isArray(value) && value.length && value.every((v) => typeof v === "string" && item.test(v) && !v.split("/").includes(".."))) return value;
  console.log(`selection not understood (${String(raw).slice(0, 80)}): running all`);
  return "all";
}

/** Over this the command line may not fit a Windows shell (8191 characters). */
const MAX_ARGS = 6000;

function runMode() {
  const suite = arg("--run");
  const dry = process.argv.includes("--dry-run");
  let selection = parseSelection(process.env.SELECTION, suite);
  if (!["node", "gui", "packages"].includes(suite)) {
    console.error(`--run takes node, gui or packages, not ${suite}`);
    return 2;
  }
  const product = arg("--product");
  if (suite !== "packages" && !SUITE_PRODUCTS.includes(product)) {
    console.error(`--product takes ${SUITE_PRODUCTS.join(" or ")}, not ${product}`);
    return 2;
  }
  const label = suite === "packages" ? "packages" : `${product} ${suite}`;
  if (selection === "none") {
    console.log(`${label}: nothing to run (no file this suite loads changed)`);
    return 0;
  }
  if (Array.isArray(selection) && selection.join(" ").length > MAX_ARGS) {
    console.log(`${label}: ${selection.length} selected files make too long a command line: running all`);
    selection = "all";
  }
  const dir = suite === "packages" ? "." : suite === "node" ? PRODUCTS[product].dir : `${PRODUCTS[product].dir}/gui`;
  // JUNIT_OUT (the nightly run): a JUnit report beside the console output, read
  // by scripts/selection-misses.mjs. The path is absolute; the tests run elsewhere.
  const junit = process.env.JUNIT_OUT ? path.resolve(process.env.JUNIT_OUT) : "";
  if (junit && !dry) fs.mkdirSync(path.dirname(junit), { recursive: true });
  const nodeReport = junit ? ["--test-reporter=spec", "--test-reporter-destination=stdout", "--test-reporter=junit", `--test-reporter-destination=${junit}`] : [];
  const guiReport = junit ? ["--reporter=default", "--reporter=junit", `--outputFile.junit=${junit}`] : [];
  const runs =
    suite === "node"
      ? [["test", ...nodeReport, ...(selection === "all" ? [] : selection)]]
      : suite === "gui"
        ? [selection === "all" && !junit ? ["test"] : ["exec", "vitest", "run", ...guiReport, ...(selection === "all" ? [] : selection)]]
        : selection === "all"
          ? [["--filter", "./packages/*", "--if-present", "run", "test"]]
          : selection.map((p) => ["--filter", `./${p}`, "--if-present", "run", "test"]);
  let status = 0;
  for (const args of runs) {
    const shown = ["pnpm", ...args.map((a) => (/[*\s]/.test(a) ? `"${a}"` : a))].join(" ");
    console.log(`in ${dir}: ${shown}`);
    if (dry) continue;
    const r = spawnSync("pnpm", args, { cwd: path.join(ROOT, ...dir.split("/")), stdio: "inherit", shell: process.platform === "win32" });
    if (r.error) console.error(`pnpm did not start: ${r.error.message}`);
    const code = r.error ? 1 : (r.status ?? 1);
    if (code !== 0 && status === 0) status = code;
  }
  return status;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.includes("--run")) process.exit(runMode());
  selectMode();
}
