// 6.3: the package shell (R5). Private, dependency-free, an Nx project tagged
// scope:shared, tested with node --test; the sources reach only node built-ins
// and each other, so the vendored copy compiles inside either product.
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const HERE = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const json = (f) => JSON.parse(fs.readFileSync(path.join(HERE, f), "utf8"));

test("package.json is private, with no dependencies of any kind", () => {
  const pkg = json("package.json");
  assert.equal(pkg.name, "@event4u/app-support");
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
  assert.equal(p.name, "packages-app-support");
  assert.equal(p.root, "packages/app-support");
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
