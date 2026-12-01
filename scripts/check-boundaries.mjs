#!/usr/bin/env node
// Fails when Agent Switch reaches into another module: by a relative path that
// leaves apps/agent-switch/ or by another product's package name. Shared code
// under packages/ is allowed. Shared code itself reaches into no product: a
// package under packages/ may not name a product's package or a path under apps/.
//
//   node scripts/check-boundaries.mjs [--root DIR]
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

import { PRODUCTS } from "./products.mjs";

const at = process.argv.indexOf("--root");
const root = at >= 0 ? process.argv[at + 1] : path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const MODULE = "agent-switch";
const home = path.join(root, "apps", MODULE);
const shared = path.join(root, "packages");
const others = Object.entries(PRODUCTS).filter(([m]) => m !== MODULE);

// The install check finds the other product by its package name, and the
// bridge (with its test) runs the Nexus CLI it finds by that name, so these
// files may name it as data; an import from it still fails.
const NAMES_OTHERS = new Set([path.join("src", "other-product.ts"), path.join("src", "nexus-bridge.ts"), path.join("tests", "nexus-bridge.test.ts")]);

const SKIP = new Set(["node_modules", "dist", "dist-test", "target", ".astro", "agents"]);
const SOURCE = /\.(ts|tsx|js|jsx|mjs|cjs|css|rs)$|(^|\/)(package|tsconfig[^/]*|tauri[^/]*)\.json$|(^|\/)Cargo\.toml$/;
/** Quoted strings: import specifiers, include paths, config references. */
const QUOTED = /["'`]([^"'`\n]+)["'`]/g;

function walk(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return SKIP.has(e.name) ? [] : walk(p);
    return SOURCE.test(p.split(path.sep).join("/")) ? [p] : [];
  });
}

const inside = (child, parent) => child === parent || child.startsWith(parent + path.sep);

if (!fs.existsSync(path.join(home, "src"))) {
  console.error(`no sources under ${path.relative(root, home)}`);
  process.exit(1);
}

const problems = [];
for (const file of walk(home)) {
  const text = fs.readFileSync(file, "utf8");
  const mayName = NAMES_OTHERS.has(path.relative(home, file));
  if (mayName) {
    for (const [, p] of others) {
      if (new RegExp(`(\\bfrom|\\bimport|\\brequire)\\s*\\(?\\s*["'\`]${p.npm.replace(/[/.]/g, "\\$&")}["'\`]`).test(text)) problems.push(`${path.relative(root, file).split(path.sep).join("/")}: ${p.npm}`);
    }
  }
  for (const [, value] of text.matchAll(QUOTED)) {
    const byName = others.find(([, p]) => (value === p.npm && !mayName) || value.startsWith(`${p.npm}/`));
    const target = value.startsWith("..") ? path.resolve(path.dirname(file), value) : null;
    const escapes = target && !inside(target, home) && !inside(target, shared) && others.some(([m]) => target.split(path.sep).includes(m));
    if (byName || escapes) problems.push(`${path.relative(root, file).split(path.sep).join("/")}: ${value}`);
  }
}

// agent-config is a product here from the cutover on (roadmap 6.2); its name is refused already.
const PRODUCT_NAMES = [...Object.values(PRODUCTS).map((p) => p.npm), "@event4u/agent-config"];
const apps = path.join(root, "apps");
const sharedProblems = [];
for (const file of fs.existsSync(shared) ? walk(shared) : []) {
  for (const [, value] of fs.readFileSync(file, "utf8").matchAll(QUOTED)) {
    const byName = PRODUCT_NAMES.some((n) => value === n || value.startsWith(`${n}/`));
    const target = value.startsWith("..") ? path.resolve(path.dirname(file), value) : null;
    const escapes = target && !inside(target, shared) && inside(target, apps);
    if (byName || escapes) sharedProblems.push(`${path.relative(root, file).split(path.sep).join("/")}: ${value}`);
  }
}

if (problems.length) console.error(`Agent Switch reaches into another module:\n  ${problems.join("\n  ")}`);
if (sharedProblems.length) console.error(`A shared package reaches into a product:\n  ${sharedProblems.join("\n  ")}`);
if (problems.length || sharedProblems.length) process.exit(1);
console.log("boundaries ok: agent-switch stands alone, packages/ names no product");
