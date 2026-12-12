// 3.9 (OQ-RA6 = 2): the package shell. Private, dependency-free, an Nx project
// tagged scope:shared, tested with node --test; the sources reach only node
// built-ins and each other, so the vendored copy compiles inside Nexus and a
// package such as packages/harness-seats can import it by relative path.
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const HERE = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const json = (f) => JSON.parse(fs.readFileSync(path.join(HERE, f), "utf8"));

test("package.json is private, with no dependencies of any kind", () => {
  const pkg = json("package.json");
  assert.equal(pkg.name, "@event4u/capacity");
  assert.equal(pkg.private, true);
  assert.equal(pkg.type, "module");
  assert.equal(pkg.exports?.["."], "./src/index.ts");
  assert.equal(pkg.scripts?.test, "node --test test/*.test.mjs");
  for (const key of ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"]) {
    assert.equal(pkg[key], undefined, `${key} must not exist`);
  }
});

test("project.json makes it an Nx library tagged scope:shared with an uncached test target", () => {
  const p = json("project.json");
  assert.equal(p.name, "packages-capacity");
  assert.equal(p.root, "packages/capacity");
  assert.deepEqual(p.tags, ["scope:shared"]);
  assert.deepEqual(p.implicitDependencies, []);
  assert.equal(p.targets?.test?.cache, false);
});

test("the sources import only node built-ins and each other, with .ts specifiers", () => {
  const src = path.join(HERE, "src");
  for (const f of fs.readdirSync(src).filter((f) => f.endsWith(".ts"))) {
    const text = fs.readFileSync(path.join(src, f), "utf8");
    for (const m of text.matchAll(/from\s+["']([^"']+)["']/g)) {
      assert.match(m[1], /^(node:[\w/]+|\.\/[\w.-]+\.ts)$/, `${f} imports ${m[1]}`);
    }
  }
});

test("the package holds the sampler, the verdict, the pure settings and the verdict file", () => {
  const files = fs.readdirSync(path.join(HERE, "src")).filter((f) => f.endsWith(".ts")).sort();
  assert.deepEqual(files, ["hold.ts", "index.ts", "probe.ts", "sample.ts", "settings.ts", "verdict-file.ts", "verdict.ts"]);
});
