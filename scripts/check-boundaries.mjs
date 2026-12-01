#!/usr/bin/env node
// Fails when a product reaches into another one, or shared code under
// packages/ reaches into any product: by a relative path that lands in another
// product's folder or by another product's package name. Products may use
// packages/. Every product in scripts/products.mjs is checked; sources are
// TypeScript and JavaScript, stylesheets (@import, url()), Rust (include!,
// include_str!, #[path]) and the package, tsconfig, Tauri and Cargo manifests.
// A registered product whose folder does not exist yet is skipped with a note.
//
//   node scripts/check-boundaries.mjs [--root DIR]
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

import { PRODUCTS, presentProducts, skippedNote } from "./products.mjs";

const at = process.argv.indexOf("--root");
const root = at >= 0 ? process.argv[at + 1] : path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const shared = path.join(root, "packages");
const { present, missing } = presentProducts(PRODUCTS, root);
const products = Object.entries(present).map(([module, p]) => ({ module, ...p, home: path.join(root, p.dir) }));
if (missing.length) console.log(skippedNote(missing, PRODUCTS));

const SKIP = new Set(["node_modules", "dist", "dist-test", "target", ".astro", "agents"]);
const SOURCE = /\.(ts|tsx|js|jsx|mjs|cjs|css|rs)$|(^|\/)(package|tsconfig[^/]*|tauri[^/]*)\.json$|(^|\/)Cargo\.toml$/;
/** Quoted strings: import specifiers, include paths, config references. */
const QUOTED = /["'`]([^"'`\n]+)["'`]/g;
/** Unquoted stylesheet references: url(../x.png). */
const CSS_URL = /url\(\s*([^"'`)\s][^)\s]*)\s*\)/g;

function walk(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return SKIP.has(e.name) ? [] : walk(p);
    return SOURCE.test(p.split(path.sep).join("/")) ? [p] : [];
  });
}

const inside = (child, parent) => child === parent || child.startsWith(parent + path.sep);
const shown = (file) => path.relative(root, file).split(path.sep).join("/");
const escape = (s) => s.replace(/[/.]/g, "\\$&");

/**
 * The references in `file` that reach into one of `others`. `home` is the
 * folder the file may reach anywhere in; `mayName` lets it name another
 * product's bare package name as data, though never import it.
 */
function reaches(file, home, others, mayName) {
  const text = fs.readFileSync(file, "utf8");
  const found = [];
  if (mayName) {
    for (const p of others) {
      if (new RegExp(`(\\bfrom|\\bimport|\\brequire)\\s*\\(?\\s*["'\`]${escape(p.npm)}["'\`]`).test(text)) found.push(p.npm);
    }
  }
  const values = [...text.matchAll(QUOTED)].map((m) => m[1]);
  if (file.endsWith(".css")) values.push(...[...text.matchAll(CSS_URL)].map((m) => m[1]));
  for (const value of values) {
    const byName = others.some((p) => (value === p.npm && !mayName) || value.startsWith(`${p.npm}/`));
    const target = /^\.\.?(\/|\\|$)/.test(value) ? path.resolve(path.dirname(file), value) : null;
    const escapes =
      target &&
      !inside(target, home) &&
      (others.some((p) => inside(target, p.home)) ||
        (!inside(target, shared) && others.some((p) => target.split(path.sep).includes(path.basename(p.dir)))));
    if (byName || escapes) found.push(value);
  }
  return found;
}

const problems = [];
for (const product of products) {
  if (!fs.existsSync(path.join(product.home, "src"))) {
    problems.push(`${product.dir}: no sources under ${product.dir}/src`);
    continue;
  }
  const others = products.filter((p) => p !== product);
  const mayName = new Set((product.mayNameOthers ?? []).map((f) => path.join(product.home, f)));
  for (const file of walk(product.home)) {
    for (const value of reaches(file, product.home, others, mayName.has(file))) problems.push(`${shown(file)}: ${value}`);
  }
}
// agent-config becomes a product here at the cutover (roadmap 6.2); shared code
// may not name it already. Shared code reaches into nothing under apps/ either,
// a folder no product registers yet included.
const AGENT_CONFIG = { module: "agent-config", npm: "@event4u/agent-config", dir: "apps/agent-config", home: path.join(root, "apps", "agent-config") };
const sharedOthers = products.some((p) => p.npm === AGENT_CONFIG.npm) ? products : [...products, AGENT_CONFIG];
const apps = path.join(root, "apps");
for (const file of walk(shared)) {
  const found = new Set(reaches(file, shared, sharedOthers, false));
  for (const [, value] of fs.readFileSync(file, "utf8").matchAll(QUOTED)) {
    if (/^\.\.?(\/|\\|$)/.test(value) && inside(path.resolve(path.dirname(file), value), apps)) found.add(value);
  }
  for (const value of found) problems.push(`${shown(file)}: ${value}`);
}

if (problems.length) {
  console.error(`a product or shared package reaches into another product:\n  ${problems.join("\n  ")}`);
  process.exit(1);
}
console.log(`boundaries ok: ${products.map((p) => p.module).join(", ")} stand alone; packages/ reaches into none`);
