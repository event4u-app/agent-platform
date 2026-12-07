// Each product's GUI carries the shared shapes as a generated copy of
// packages/protocol (the GUI imports it type-only). The copy may differ from the
// package only in its header and import specifiers.
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { drift, TARGET, vendored, write } from "../packages/protocol/bin/vendor.mjs";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const CONSUMERS = ["apps/agent-nexus", "apps/agent-switch"];

test("every product's copy of the shapes matches the package", () => {
  for (const dir of CONSUMERS) assert.deepEqual(drift(path.join(ROOT, dir)), [], dir);
});

test("a hand edit, a missing file and an extra file in a copy are each drift", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vendor-"));
  write(dir);
  assert.deepEqual(drift(dir), []);
  const out = path.join(dir, TARGET);
  fs.appendFileSync(path.join(out, "shapes.ts"), "// edit\n");
  fs.rmSync(path.join(out, "index.ts"));
  fs.writeFileSync(path.join(out, "extra.ts"), "");
  assert.deepEqual(drift(dir), ["extra.ts", "index.ts", "shapes.ts"]);
});

test("the copy imports with .js specifiers, so the GUI's bundler resolution compiles it", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vendor-"));
  write(dir);
  for (const f of fs.readdirSync(path.join(dir, TARGET))) {
    assert.doesNotMatch(fs.readFileSync(path.join(dir, TARGET, f), "utf8"), /from\s+['"]\.\/[\w.-]+\.ts['"]/, f);
  }
});

test("a copy checked out with CRLF line endings is not drift", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vendor-"));
  write(dir);
  const out = path.join(dir, TARGET);
  for (const f of fs.readdirSync(out)) fs.writeFileSync(path.join(out, f), fs.readFileSync(path.join(out, f), "utf8").replace(/\n/g, "\r\n"));
  assert.deepEqual(drift(dir), []);
});

test("a lazy import gets a .js specifier too, so the product's tsc accepts it", () => {
  const out = vendored('const m = await import("./lazy.ts");\nimport { a } from "./b.ts";\n');
  assert.match(out, /import\("\.\/lazy\.js"\)/);
  assert.match(out, /from "\.\/b\.js"/);
});
