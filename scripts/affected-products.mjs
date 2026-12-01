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
// with no product (*.md at the root, anything under agents/) selects nothing;
// the platform job still runs for it. "Everything" means every product whose
// folder exists: one registered before its import is skipped with a note.
//
//   node scripts/affected-products.mjs --base <sha> --head <sha>
//   node scripts/affected-products.mjs --all
//       print the selection; with $GITHUB_OUTPUT set, also write
//       products=<json list> and <product>=true|false for each product.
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
export const CI_JOBS = { "agent-switch": "switch", "agent-nexus": "nexus", "agent-config": "config" };

const NO_PRODUCT = [/^[^/]+\.md$/, /^agents\//];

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

function report(selection, why) {
  const lines = [`Products selected: ${selection.length ? selection.join(", ") : "none"} (${why})`];
  console.log(lines[0]);
  if (process.env.GITHUB_OUTPUT) {
    const out = [`products=${JSON.stringify(selection)}`, ...Object.keys(PRODUCTS).map((n) => `${n}=${selection.includes(n)}`)];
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
  if (process.argv.includes("--all")) return report(all, "full run");
  if (!base || /^0+$/.test(base)) return report(all, "no base to compare with");
  const graph = declaredGraph();
  const mergeBase = git("merge-base", base, head).trim();
  const files = git("diff", "--name-only", mergeBase, head).split("\n").filter(Boolean);
  const affectedProjects = nxAffected(base, head);
  const { products, everything } = selectProducts({ files, graph, affectedProjects, available: all });
  const why = everything.length
    ? `shared or unowned: ${everything.slice(0, 5).join(", ")}${everything.length > 5 ? ", …" : ""}`
    : `${files.length} changed file(s); Nx affected: ${affectedProjects.join(", ") || "none"}`;
  report(products, why);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
