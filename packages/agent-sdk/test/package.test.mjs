// 3.0 / 5.4: the package shell. Private, dependency-free, an Nx project tagged
// scope:shared, tested with node --test, named in the root README layout; its
// sources import only each other and node: (the spawn runner only).
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { drift, TARGET, write } from "../bin/vendor.mjs";

const HERE = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const ROOT = path.join(HERE, "..", "..");
const json = (f) => JSON.parse(fs.readFileSync(path.join(HERE, f), "utf8"));

test("package.json is private, named by OQ-S3's answer, with no dependencies of any kind", () => {
  const pkg = json("package.json");
  assert.equal(pkg.name, "@event4u/agent-sdk");
  assert.equal(pkg.private, true);
  assert.equal(pkg.type, "module");
  assert.deepEqual(pkg.exports, { ".": "./src/index.ts" });
  assert.equal(pkg.scripts?.test, "node --test test/*.test.mjs");
  for (const key of ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"]) {
    assert.equal(pkg[key], undefined, `${key} must not exist`);
  }
});

test("project.json makes it an Nx library tagged scope:shared with an uncached test target", () => {
  const p = json("project.json");
  assert.equal(p.name, "packages-agent-sdk");
  assert.equal(p.root, "packages/agent-sdk");
  assert.deepEqual(p.tags, ["scope:shared"]);
  assert.deepEqual(p.implicitDependencies, []);
  assert.equal(p.targets?.test?.cache, false);
});

test("the sources import only each other; only spawn.ts touches node: and process", () => {
  const src = path.join(HERE, "src");
  for (const f of fs.readdirSync(src).filter((f) => f.endsWith(".ts"))) {
    const text = fs.readFileSync(path.join(src, f), "utf8");
    assert.doesNotMatch(text, /require\(|\bfetch\(|\bimport\(/, f);
    const outside = [...text.matchAll(/from\s+["']([^"']+)["']/g)].map((m) => m[1]).filter((s) => !s.startsWith("./"));
    // spawn.ts spawns, and on Windows finds the program on PATH (fs, path).
    if (f === "spawn.ts") assert.deepEqual(outside, ["node:child_process", "node:fs", "node:path"]);
    else {
      assert.deepEqual(outside, [], `${f} imports something outside the package`);
      assert.doesNotMatch(text, /\bprocess\./, f);
    }
  }
});

test("the vendor script writes a copy with .js specifiers, and a hand edit or an extra file is drift", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agent-sdk-vendor-"));
  write(dir);
  assert.deepEqual(drift(dir), []);
  const out = path.join(dir, TARGET);
  assert.match(fs.readFileSync(path.join(out, "client.ts"), "utf8"), /from "\.\/reader\.js"/);
  assert.doesNotMatch(fs.readFileSync(path.join(out, "index.ts"), "utf8"), /\.ts'/);
  fs.appendFileSync(path.join(out, "reader.ts"), "// edit\n");
  fs.writeFileSync(path.join(out, "extra.ts"), "");
  assert.deepEqual(drift(dir), ["extra.ts", "reader.ts"]);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("the root README's layout table names the package", () => {
  assert.match(fs.readFileSync(path.join(ROOT, "README.md"), "utf8"), /\| `packages\/agent-sdk\/` \|/);
});
