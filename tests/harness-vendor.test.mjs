// Roadmap road-to-one-harness-under-every-product, D3 and step 1.9: Agent Nexus
// carries the harness as a generated copy of packages/harness (its build is
// plain tsc and its tarball is dist/ only). The copy may differ from the package
// only in its header and import specifiers. Switch takes nothing (D3), and
// neither tarball gains a `dependencies` key.
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { drift, TARGET, write } from "../packages/harness/bin/vendor.mjs";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const CONSUMERS = ["apps/agent-nexus"];
const NOT_CONSUMERS = ["apps/agent-switch"];

test("Agent Nexus' copy of the harness matches the package", () => {
  for (const dir of CONSUMERS) assert.deepEqual(drift(path.join(ROOT, dir)), [], dir);
});

test("Agent Switch carries no copy of the harness (D3)", () => {
  for (const dir of NOT_CONSUMERS) assert.equal(fs.existsSync(path.join(ROOT, dir, TARGET)), false, dir);
});

test("neither product's package.json has a dependencies key", () => {
  for (const dir of [...CONSUMERS, ...NOT_CONSUMERS]) {
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, dir, "package.json"), "utf8"));
    assert.equal(pkg.dependencies, undefined, `${dir}/package.json`);
  }
});

test("a hand edit, a missing file and an extra file in a copy are each drift", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "harness-vendor-"));
  write(dir);
  assert.deepEqual(drift(dir), []);
  const out = path.join(dir, TARGET);
  fs.appendFileSync(path.join(out, "gate.ts"), "// edit\n");
  fs.rmSync(path.join(out, "index.ts"));
  fs.writeFileSync(path.join(out, "extra.ts"), "");
  assert.deepEqual(drift(dir), ["extra.ts", "gate.ts", "index.ts"]);
});

test("the copy imports with .js specifiers, so tsc under Node16 resolution compiles it", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "harness-vendor-"));
  write(dir);
  const files = fs.readdirSync(path.join(dir, TARGET));
  assert.ok(files.includes("classify.ts") && files.includes("index.ts"));
  for (const f of files) assert.doesNotMatch(fs.readFileSync(path.join(dir, TARGET, f), "utf8"), /from\s+['"]\.\/[\w.-]+\.ts['"]/, f);
});

test("a copy checked out with CRLF line endings is not drift", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "harness-vendor-"));
  write(dir);
  const out = path.join(dir, TARGET);
  for (const f of fs.readdirSync(out)) fs.writeFileSync(path.join(out, f), fs.readFileSync(path.join(out, f), "utf8").replace(/\n/g, "\r\n"));
  assert.deepEqual(drift(dir), []);
});
