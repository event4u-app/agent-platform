#!/usr/bin/env node
// Fails when a product reaches into another one, or shared code under
// packages/ reaches into any product: by a relative path that lands in another
// product's folder or by another product's package name. Products may use
// packages/. Every product in scripts/products.mjs is checked; sources are
// TypeScript and JavaScript, stylesheets (@import, url()), Rust (include!,
// include_str!, #[path]) and the package, tsconfig, Tauri and Cargo manifests.
// A registered product whose folder does not exist yet is skipped with a note.
//
// Keep-out rule: nothing links outside this repository. A relative reference
// that resolves outside the repository root fails, and so does a module
// specifier in a TypeScript or JavaScript source (import, export ... from,
// dynamic import(), require()) naming a package that is neither a Node builtin,
// nor a workspace package, nor the package itself, nor declared in the nearest
// package.json (dependencies, devDependencies, peerDependencies,
// optionalDependencies) between the file and its product or package folder, or in
// that folder's own package.json (a GUI script may use what its product declares).
// A relative path counts as inside when it lands inside the repository from the
// source file or from its compiled place under <product>/dist-test.
// Not held to it: a product imported from another repository (agent-config,
// until its cutover), and, for the declaration half only, files under a
// `fixtures` folder and an import written inside a string (a static import
// counts only where it starts a line).
// Paid server code, if ever, lives in another repository and is reached over a
// documented protocol, never linked.
//
//   node scripts/check-boundaries.mjs [--root DIR]
import * as fs from "node:fs";
import { builtinModules } from "node:module";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

import { PRODUCTS, presentProducts, skippedNote } from "./products.mjs";

const at = process.argv.indexOf("--root");
const root = fs.realpathSync.native(at >= 0 ? path.resolve(process.argv[at + 1]) : path.join(path.dirname(fileURLToPath(import.meta.url)), ".."));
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

const MODULE_FILE = /\.(ts|tsx|js|jsx|mjs|cjs)$/;
/** `from "x"`, `import "x"`, `import("x")`, `require("x")`; not a word inside a string, not a method call, no spaces in the specifier. */
const SPECIFIER = /^[ \t]*(?:import|export)\b[^;'"`]*?\bfrom\s*["']([^"'`\s,${}]+)["']|^[ \t]*import\s*["']([^"'`\s,${}]+)["']|(?<![\w.$"'`])(?:import\s*\(\s*|require\s*\(\s*)["']([^"'`\s,${}]+)["']/gm;
/** A module name npm could publish: `name`, `name/sub`, `@scope/name/sub`; an alias such as `@/x` or a regex fragment is not one. */
const PACKAGE_SPEC = /^(@[a-z0-9~._-]+\/)?[a-z0-9~._-]+(\/[^\s]*)?$/;
const DEP_FIELDS = ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"];
const BUILTINS = new Set(builtinModules);

const readJson = (file) => {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
};

/** Names of the workspace packages, as pnpm-workspace.yaml lists them: every app, its gui and starlight folders, and every package (agent-config joins at the cutover). */
function workspaceNames() {
  const names = new Set();
  const add = (dir) => {
    const name = readJson(path.join(dir, "package.json"))?.name;
    if (name) names.add(name);
    if (name && inside(dir, path.join(root, "apps"))) APP_PACKAGES.add(name);
  };
  const dirs = (dir) => (fs.existsSync(dir) ? fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => path.join(dir, e.name)) : []);
  for (const app of dirs(path.join(root, "apps"))) {
    if (path.basename(app) === "agent-config") continue;
    add(app);
    for (const sub of ["gui", "starlight"]) add(path.join(app, sub));
  }
  for (const pkg of dirs(shared)) add(pkg);
  return names;
}
/** Workspace packages that live under apps/ (a product, its GUI, its docs site): shared code names none of them. */
const APP_PACKAGES = new Set();
const WORKSPACE = workspaceNames();

/** The package.json nearest to `file`, looking no higher than `home`. */
function nearestManifest(file, home) {
  for (let dir = path.dirname(file); inside(dir, home); dir = path.dirname(dir)) {
    const manifest = path.join(dir, "package.json");
    if (fs.existsSync(manifest)) return manifest;
  }
  return path.join(home, "package.json");
}

/** The real path of `p` when it exists, so a link inside the repository to a folder outside is judged where it points; else `p`. */
function real(p) {
  try {
    return fs.realpathSync.native(p);
  } catch {
    return p;
  }
}

/** `@a/b/sub` is `@a/b`, `x/sub` is `x`. */
const bareName = (spec) => spec.split("/").slice(0, spec.startsWith("@") ? 2 : 1).join("/");

/** The keep-out violations in `file`, as value -> reason. `home` is its product or the shared folder. */
function keepsOut(file, home) {
  const text = fs.readFileSync(file, "utf8");
  const found = new Map();
  const values = [...text.matchAll(QUOTED)].map((m) => m[1]);
  if (file.endsWith(".css")) values.push(...[...text.matchAll(CSS_URL)].map((m) => m[1]));
  // Tests run compiled from <product>/dist-test, one folder deeper than their source, so a path in a test written for that depth counts too.
  const rel = path.relative(home, path.dirname(file));
  const compiled = rel.split(path.sep).includes("tests") ? path.join(home, "dist-test", rel) : null;
  for (const raw of values) {
    // A manifest's `file:`/`link:` dependency is a path too; a source's `\\` is one separator.
    const value = raw.replace(/^(file|link):/, "").replace(/\\\\/g, "\\").split("\\").join("/");
    if (!/^\.\.?(\/|$)/.test(value)) continue;
    const lands = (from) => inside(real(path.resolve(from, value)), root);
    if (!lands(path.dirname(file)) && !(compiled && lands(compiled))) found.set(raw, "outside the repository");
  }
  if (!MODULE_FILE.test(file)) return found;
  const manifest = nearestManifest(file, home);
  const declared = [readJson(manifest), readJson(path.join(home, "package.json"))].filter(Boolean);
  if (path.relative(home, file).split(path.sep).includes("fixtures")) return found;
  for (const m of text.matchAll(SPECIFIER)) {
    const spec = m[1] ?? m[2] ?? m[3];
    if (/^(\.|\/|[a-z][a-z0-9+.-]*:)/i.test(spec) && !spec.startsWith("node:")) continue;
    if (!PACKAGE_SPEC.test(spec)) continue;
    const name = bareName(spec);
    if (spec.startsWith("node:") || BUILTINS.has(spec) || BUILTINS.has(name) && spec === name || WORKSPACE.has(name)) continue;
    if (declared.some((d) => d.name === name || DEP_FIELDS.some((f) => d[f] && Object.hasOwn(d[f], name)))) continue;
    found.set(spec, `not declared in ${shown(manifest)} or the workspace`);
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
    const found = new Set(reaches(file, product.home, others, mayName.has(file)));
    for (const value of found) problems.push(`${shown(file)}: ${value}`);
    // An imported product is written in its own repository until its cutover (agent-config: roadmap 6.2); the keep-out rule starts there.
    if (product.importedFrom) continue;
    for (const [value, why] of keepsOut(file, product.home)) if (!found.has(value)) problems.push(`${shown(file)}: ${value} (${why})`);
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
    if ([...APP_PACKAGES].some((n) => value === n || value.startsWith(`${n}/`))) found.add(value);
  }
  for (const value of found) problems.push(`${shown(file)}: ${value}`);
  for (const [value, why] of keepsOut(file, shared)) if (!found.has(value)) problems.push(`${shown(file)}: ${value} (${why})`);
}

if (problems.length) {
  console.error(`a product or shared package reaches into another product or outside the repository:\n  ${problems.join("\n  ")}`);
  process.exit(1);
}
console.log(`boundaries ok: ${products.map((p) => p.module).join(", ")} stand alone; packages/ reaches into none`);
