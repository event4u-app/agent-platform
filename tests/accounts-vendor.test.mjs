// Each product carries the shared account layer (keychain, credentials, locks, session pin)
// as a generated copy of packages/accounts (step 6.3, R5: bundled at build time,
// never a runtime dependency). The copy may differ from the package only in its
// header and import specifiers, and each product's src/<module>.ts stays a thin
// re-export of it, so nobody re-grows a second copy of credential code.
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { drift, TARGET, vendored, write } from "../packages/accounts/bin/vendor.mjs";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const CONSUMERS = ["apps/agent-nexus", "apps/agent-switch"];
const MODULES = ["agy-keychain", "credentials", "keychain", "locks", "session-pin"];

const read = (file) => fs.readFileSync(file, "utf8").replace(/\r\n/g, "\n");

test("every product's copy of the account layer matches the package", () => {
  for (const dir of CONSUMERS) assert.deepEqual(drift(path.join(ROOT, dir)), [], dir);
});

test("the package holds exactly the moved modules", () => {
  const files = fs.readdirSync(path.join(ROOT, "packages/accounts/src")).filter((f) => f.endsWith(".ts")).sort();
  assert.deepEqual(files, [...MODULES.map((m) => `${m}.ts`), "index.ts"].sort());
});

test("each product's src/<module>.ts is only the re-export of the copy", () => {
  for (const dir of CONSUMERS) {
    for (const m of MODULES) {
      const code = read(path.join(ROOT, dir, "src", `${m}.ts`))
        .split("\n")
        .filter((line) => line.trim() !== "" && !line.trim().startsWith("//"));
      assert.deepEqual(code, [`export * from "./vendor/accounts/${m}.js";`], `${dir}/src/${m}.ts`);
    }
  }
});

test("a hand edit, a missing file and an extra file in a copy are each drift", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vendor-"));
  write(dir);
  assert.deepEqual(drift(dir), []);
  const out = path.join(dir, TARGET);
  fs.appendFileSync(path.join(out, "keychain.ts"), "// edit\n");
  fs.rmSync(path.join(out, "locks.ts"));
  fs.writeFileSync(path.join(out, "extra.ts"), "");
  assert.deepEqual(drift(dir), ["extra.ts", "keychain.ts", "locks.ts"]);
});

test("the copy imports with .js specifiers, so tsc under Node16 resolution compiles it", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vendor-"));
  write(dir);
  for (const f of fs.readdirSync(path.join(dir, TARGET))) {
    const text = fs.readFileSync(path.join(dir, TARGET, f), "utf8");
    assert.doesNotMatch(text, /from\s+['"]\.\/[\w.-]+\.ts['"]/, f);
  }
  assert.match(fs.readFileSync(path.join(dir, TARGET, "credentials.ts"), "utf8"), /from "\.\/keychain\.js"/);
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
