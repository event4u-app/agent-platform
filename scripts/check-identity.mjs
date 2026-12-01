#!/usr/bin/env node
// Refuses a module that does not carry its own identifiers.
//
//   node scripts/check-identity.mjs [<module>] [--version X.Y.Z] [--root DIR]
//
// Without a module, every product is checked whose folder exists; a product
// registered before its import is skipped with a note. A Tauri product's app config
// must carry its identifiers too; a cli product has its package.json alone.
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

import { PRODUCTS, presentProducts, skippedNote } from "./products.mjs";

const argv = process.argv.slice(2);
const option = (name) => {
  const at = argv.indexOf(name);
  return at < 0 ? undefined : argv.splice(at, 2)[1];
};
const version = option("--version");
const root = option("--root") ?? path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const { present, missing } = presentProducts(PRODUCTS, root);
const modules = argv.length ? argv : Object.keys(present);
if (!argv.length && missing.length) console.log(skippedNote(missing, PRODUCTS));

const problems = [];
for (const module of modules) {
  const own = PRODUCTS[module];
  if (!own) {
    problems.push(`unknown module ${module}`);
    continue;
  }
  if (!(module in present)) {
    problems.push(`${module}: ${own.dir} does not exist`);
    continue;
  }
  const read = (file) => JSON.parse(fs.readFileSync(path.join(root, own.dir, file), "utf8"));
  const pkg = read("package.json");
  const expect = (what, actual, wanted) => {
    if (actual !== wanted) problems.push(`${module}: ${what} is ${actual}, expected ${wanted}`);
  };
  expect("package name", pkg.name, own.npm);
  if (version) expect("package version", pkg.version, version);
  if (own.kind === "tauri") {
    const tauri = read("gui/src-tauri/tauri.conf.json");
    expect("bundle identifier", tauri.identifier, own.bundleId);
    expect("product name", tauri.productName, own.productName);
    if (version) expect("app version", tauri.version, version);
  } else if (own.kind !== "cli") {
    problems.push(`${module}: unknown kind ${own.kind}`);
  }
}

if (problems.length) {
  console.error(problems.join("\n"));
  process.exit(1);
}
console.log(`identity ok: ${modules.join(", ")}`);
