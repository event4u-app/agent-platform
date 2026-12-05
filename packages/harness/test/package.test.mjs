// 1.1: the package shell. Private, dependency-free, an Nx project tagged
// scope:shared, tested with node --test, named in the root README layout.
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const HERE = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const ROOT = path.join(HERE, "..", "..");
const json = (f) => JSON.parse(fs.readFileSync(path.join(HERE, f), "utf8"));

test("package.json is private, named by O7's proposal, with no dependencies of any kind", () => {
  const pkg = json("package.json");
  assert.equal(pkg.name, "@event4u/harness");
  assert.equal(pkg.private, true);
  assert.equal(pkg.type, "module");
  assert.equal(pkg.scripts?.test, "node --test test/*.test.mjs");
  for (const key of ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"]) {
    assert.equal(pkg[key], undefined, `${key} must not exist`);
  }
});

test("project.json makes it an Nx library tagged scope:shared with an uncached test target", () => {
  const p = json("project.json");
  assert.equal(p.name, "packages-harness");
  assert.equal(p.root, "packages/harness");
  assert.deepEqual(p.tags, ["scope:shared"]);
  assert.deepEqual(p.implicitDependencies, []);
  assert.equal(p.targets?.test?.cache, false);
});

test("the sources do no I/O: no node: imports, no process, no fetch", () => {
  const src = path.join(HERE, "src");
  for (const f of fs.readdirSync(src).filter((f) => f.endsWith(".ts"))) {
    const text = fs.readFileSync(path.join(src, f), "utf8");
    assert.doesNotMatch(text, /from\s+["']node:|require\(|\bprocess\.|\bfetch\(|\bimport\(/, f);
    assert.doesNotMatch(text, /from\s+["'](?!\.\/)/, `${f} imports something outside the package`);
  }
});

test("the root README's layout table names the package", () => {
  assert.match(fs.readFileSync(path.join(ROOT, "README.md"), "utf8"), /\| `packages\/harness\/` \|/);
});
