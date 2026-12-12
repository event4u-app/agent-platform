#!/usr/bin/env node
// Which products a change selects for CI (D4), and the one result for the run.
//
// A product is selected when a changed file lies in its folder, when a changed
// package is one of its declared Nx dependencies, or when Nx reports one of its
// projects affected. Inside a product nothing is narrowed: a selected product
// runs all of its checks. Everything is selected by a change to anything the
// products share or nobody owns: root files (package.json, pnpm-lock.yaml,
// pnpm-workspace.yaml, nx.json, ...), .github/, scripts/, tests/, a package no
// product declares an edge to, and any unknown path. Documentation that ships
// with no product (*.md at the root or under docs/, anything under agents/)
// selects nothing; the platform job still runs for it. The cross-product
// contract tests (tests/contract/) select the products they run in. "Everything"
// means every product whose folder exists: one registered before its import is
// skipped with a note.
//
// Platforms: macOS and Windows runners are few and queue; Linux runners do not.
// A pull request runs on Linux only unless it changes something that behaves
// differently per platform: Rust code (Tauri shell, relay) or its lockfile, a
// shell script, the toolchain or the workflows, or an added line of product
// code that touches paths, processes, line endings or services.
// fileURLToPath is the portable way to a path and does not count on its own. The Tauri
// shell's own tests and the relay also run on Linux, so a data-only change
// under src-tauri (the CLI allowlist and its cases) is checked there. A push to main, the nightly run and a manual run
// always use every platform, so a Linux-only PR is still checked everywhere
// before the night is over.
//
//   node scripts/affected-products.mjs --base <sha> --head <sha>
//   node scripts/affected-products.mjs --all
//       print the selection; with $GITHUB_OUTPUT set, also write
//       products=<json list>, <product>=true|false for each product, and
//       full-platforms=true|false.
//   NEEDS='<toJSON(needs)>' SELECTED='<json list>' node scripts/affected-products.mjs --verdict
//       exit 1 unless every job passed, a product job counting as passed when
//       skipped only if its product was not selected.
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

import { ROOT, declaredGraph, nxBinary } from "./nx-graph.mjs";
import { PRODUCTS, presentProducts, skippedNote } from "./products.mjs";

/** The ci.yml job that runs each product's checks. */
export const CI_JOBS = { "agent-switch": "switch", "agent-nexus": "nexus", "agent-space": "space", "agent-environment": "environment", "agent-config": "config" };

const NO_PRODUCT = [/^[^/]+\.md$/, /^docs\/.*\.md$/, /^agents\//];

/** Shared paths that select a fixed set of products rather than everything. */
const SHARED_BY = [{ re: /^tests\/contract\//, products: ["agent-nexus", "agent-switch"] }];

/** Paths whose change needs every platform, whatever the lines say. */
const PLATFORM_PATHS = [
  /^(package\.json|pnpm-lock\.yaml|pnpm-workspace\.yaml|\.node-version)$/,
  /^\.github\/(workflows|actions)\//,
  /^scripts\/(test-isolated|products)\.mjs$/,
  /^apps\/[^/]+\/package\.json$/,
  /(^|\/)Cargo\.(toml|lock)$/,
  /\.(rs|ps1|cmd|bat|sh)$/,
];

/** Product code whose added lines are read for platform-sensitive calls. Tests
 *  and scripts are not: a temporary folder in a test is boilerplate, and a test
 *  that breaks on one platform still turns the push to main red. */
const PLATFORM_CODE = /^(apps\/(agent-nexus|agent-switch|agent-space|agent-environment)|packages)\/.*\.(ts|tsx|mts|cts|js|mjs|cjs)$/;
const NOT_PRODUCT_CODE = /(^|\/)(tests?|__tests__|scripts|bin)\/|\.(test|spec)\.[cm]?[jt]sx?$/;

/** A changed line that touches paths, processes, line endings, the home folder or services. */
export const PLATFORM_LINE =
  /process\.platform|os\.(platform|EOL|homedir|tmpdir)\b|["']win32["']|\bpath\.(sep|delimiter|win32|posix)\b|realpath|\\r\\n|\bspawn(Sync)?\(|(?<!\.)\bexec(Sync)?\(|\bexecFile(Sync)?\(|\bshell:|homedir\(|tmpdir\(|chmod|symlink|launchctl|launchd|systemd|SIGTERM|SIGKILL|killSignal/;

/** An import names a call; the lines that use it are what count. */
const IMPORT_LINE = /^\s*(import\b|export\s+\{[^}]*\}\s+from\b|\}\s+from\s)/;

/**
 * Whether a change needs macOS and Windows: `files` changed, `lines` maps a
 * changed code file to its added lines.
 */
export function needsAllPlatforms(files, lines = {}) {
  const byPath = files.find((f) => PLATFORM_PATHS.some((re) => re.test(f)));
  if (byPath) return { full: true, why: `platform-sensitive path: ${byPath}` };
  for (const file of files) {
    if (!PLATFORM_CODE.test(file) || NOT_PRODUCT_CODE.test(file)) continue;
    const hit = (lines[file] ?? []).find((l) => !IMPORT_LINE.test(l) && PLATFORM_LINE.test(l));
    if (hit) return { full: true, why: `platform-sensitive line in ${file}: ${hit.trim().slice(0, 80)}` };
  }
  return { full: false, why: "no platform-sensitive change: Linux only" };
}

const inside = (file, dir) => file.startsWith(`${dir}/`);

/** Products whose projects depend on `name`, following edges transitively. */
function dependentProducts(name, graph) {
  const seen = new Set([name]);
  const products = new Set();
  let frontier = [name];
  while (frontier.length) {
    const next = [];
    for (const [other, p] of Object.entries(graph.projects)) {
      if (seen.has(other) || !p.dependsOn.some((d) => frontier.includes(d))) continue;
      seen.add(other);
      next.push(other);
      for (const t of p.tags) if (t.startsWith("product:")) products.add(t.slice("product:".length));
    }
    frontier = next;
  }
  return [...products].sort();
}

/** "none", "all", or the products one changed file selects. */
export function classify(file, graph, products = PRODUCTS) {
  if (NO_PRODUCT.some((re) => re.test(file))) return "none";
  for (const [name, p] of Object.entries(products)) if (inside(file, p.dir)) return [name];
  const shared = SHARED_BY.find((s) => s.re.test(file));
  if (shared) return shared.products.filter((n) => n in products);
  if (file.startsWith("packages/")) {
    const owner = Object.entries(graph.projects)
      .filter(([, p]) => p.root.startsWith("packages/") && inside(file, p.root))
      .sort(([, a], [, b]) => b.root.length - a.root.length)[0];
    if (!owner) return "all";
    const selected = dependentProducts(owner[0], graph).filter((n) => n in products);
    return selected.length ? selected : "all";
  }
  return "all";
}

/** `available`: the products "everything" stands for (default: all of `products`). */
export function selectProducts({ files, graph, products = PRODUCTS, affectedProjects = [], available = Object.keys(products) }) {
  const all = [...available].sort();
  const selected = new Set();
  const everything = [];
  for (const file of files) {
    const c = classify(file, graph, products);
    if (c === "all") everything.push(file);
    else if (c !== "none") c.forEach((n) => selected.add(n));
  }
  for (const name of affectedProjects) {
    for (const t of graph.projects[name]?.tags ?? []) {
      const product = t.startsWith("product:") ? t.slice("product:".length) : null;
      if (product && product in products) selected.add(product);
    }
  }
  if (everything.length) return { products: [...new Set([...all, ...selected])].sort(), everything };
  // A change inside a product's folder selects it even before the folder exists
  // on the base: that change is what brings it.
  return { products: [...selected].sort(), everything };
}

/** The failures that make the run red; empty means green. `selected` null = everything. */
export function verdict(needs, selected, products = PRODUCTS) {
  const chosen = new Set(selected ?? Object.keys(products));
  const productOf = Object.fromEntries(Object.entries(CI_JOBS).map(([p, j]) => [j, p]));
  const failures = [];
  for (const [job, { result }] of Object.entries(needs)) {
    if (result === "success") continue;
    const product = productOf[job];
    if (result === "skipped" && product && !chosen.has(product)) continue;
    if (result === "skipped" && product) failures.push(`${job}: skipped although ${product} was selected`);
    else failures.push(`${job}: ${result}`);
  }
  return failures;
}

function git(...args) {
  // An import adds tens of thousands of paths: more than the 1 MiB default buffer.
  const r = spawnSync("git", args, { cwd: ROOT, encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")} failed:\n${r.error?.message ?? r.stderr}`);
  return r.stdout;
}

function nxAffected(base, head) {
  const bin = nxBinary();
  if (!bin) throw new Error("nx is not installed: run `pnpm install` first");
  const r = spawnSync(bin, ["show", "projects", "--affected", `--base=${base}`, `--head=${head}`, "--json"], {
    cwd: ROOT,
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
    shell: process.platform === "win32",
    env: { ...process.env, NX_DAEMON: "false", NX_NO_CLOUD: "true", NX_TUI: "false" },
  });
  if (r.status !== 0) throw new Error(`nx show projects --affected failed:\n${r.stdout}\n${r.stderr}`);
  return JSON.parse(r.stdout);
}

function arg(name) {
  const i = process.argv.indexOf(name);
  return i >= 0 ? (process.argv[i + 1] ?? "") : undefined;
}

/** The added lines of each changed code file, without the + marker. A removed
 *  line alone does not make a change platform-sensitive; an edited one shows
 *  up as added too. */
function changedLines(mergeBase, head, files) {
  const code = files.filter((f) => PLATFORM_CODE.test(f) && !NOT_PRODUCT_CODE.test(f));
  if (!code.length) return {};
  const lines = {};
  let file = null;
  for (const line of git("diff", "-U0", mergeBase, head, "--", ...code).split("\n")) {
    if (line.startsWith("+++ ")) file = line.startsWith("+++ b/") ? line.slice(6) : null;
    else if (file && line.startsWith("+")) (lines[file] ??= []).push(line.slice(1));
  }
  return lines;
}

function report(selection, why, platforms) {
  const lines = [
    `Products selected: ${selection.length ? selection.join(", ") : "none"} (${why})`,
    `Platforms: ${platforms.full ? "macOS, Linux, Windows" : "Linux"} (${platforms.why})`,
  ];
  console.log(lines.join("\n"));
  if (process.env.GITHUB_OUTPUT) {
    const out = [
      `products=${JSON.stringify(selection)}`,
      ...Object.keys(PRODUCTS).map((n) => `${n}=${selection.includes(n)}`),
      `full-platforms=${platforms.full}`,
    ];
    fs.appendFileSync(process.env.GITHUB_OUTPUT, out.join("\n") + "\n");
  }
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, lines.join("\n") + "\n");
}

function main() {
  if (process.argv.includes("--verdict")) {
    const needs = JSON.parse(process.env.NEEDS || "{}");
    const selected = process.env.SELECTED ? JSON.parse(process.env.SELECTED) : null;
    const failures = verdict(needs, selected);
    for (const [job, { result }] of Object.entries(needs)) console.log(`${job}: ${result}`);
    if (failures.length) {
      console.error(`Platform result: red\n  ${failures.join("\n  ")}`);
      process.exit(1);
    }
    console.log("Platform result: green");
    return;
  }
  const { present, missing } = presentProducts(PRODUCTS, ROOT);
  if (missing.length) console.log(skippedNote(missing, PRODUCTS));
  const all = Object.keys(present).sort();
  const base = arg("--base");
  const head = arg("--head") || "HEAD";
  const every = { full: true, why: "full run" };
  if (process.argv.includes("--all")) return report(all, "full run", every);
  if (!base || /^0+$/.test(base)) return report(all, "no base to compare with", { full: true, why: "no base to compare with" });
  const graph = declaredGraph();
  const mergeBase = git("merge-base", base, head).trim();
  const files = git("diff", "--name-only", "--no-renames", mergeBase, head).split("\n").filter(Boolean);
  const affectedProjects = nxAffected(base, head);
  const { products, everything } = selectProducts({ files, graph, affectedProjects, available: all });
  const why = everything.length
    ? `shared or unowned: ${everything.slice(0, 5).join(", ")}${everything.length > 5 ? ", …" : ""}`
    : `${files.length} changed file(s); Nx affected: ${affectedProjects.join(", ") || "none"}`;
  // A push to main is checked on every platform, whatever it changed.
  const platforms = process.argv.includes("--all-platforms")
    ? { full: true, why: "push to main" }
    : needsAllPlatforms(files, changedLines(mergeBase, head, files));
  report(products, why, platforms);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
