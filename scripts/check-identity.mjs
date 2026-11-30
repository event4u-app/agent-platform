#!/usr/bin/env node
// Refuses a module that does not carry its own identifiers.
//
//   node scripts/check-identity.mjs [<module>] [--version X.Y.Z] [--root DIR]
//
// Without a module, both are checked.
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

import { PRODUCTS } from "./products.mjs";

const argv = process.argv.slice(2);
const option = (name) => {
  const at = argv.indexOf(name);
  return at < 0 ? undefined : argv.splice(at, 2)[1];
};
const version = option("--version");
const root = option("--root") ?? path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const modules = argv.length ? argv : Object.keys(PRODUCTS);

const problems = [];
for (const module of modules) {
  const own = PRODUCTS[module];
  if (!own) {
    problems.push(`unknown module ${module}`);
    continue;
  }
  const read = (file) => JSON.parse(fs.readFileSync(path.join(root, "apps", module, file), "utf8"));
  const pkg = read("package.json");
  const tauri = read("gui/src-tauri/tauri.conf.json");
  const expect = (what, actual, wanted) => {
    if (actual !== wanted) problems.push(`${module}: ${what} is ${actual}, expected ${wanted}`);
  };
  expect("package name", pkg.name, own.npm);
  expect("bundle identifier", tauri.identifier, own.bundleId);
  expect("product name", tauri.productName, own.productName);
  if (version) {
    expect("package version", pkg.version, version);
    expect("app version", tauri.version, version);
  }
}

if (problems.length) {
  console.error(problems.join("\n"));
  process.exit(1);
}
console.log(`identity ok: ${modules.join(", ")}`);
