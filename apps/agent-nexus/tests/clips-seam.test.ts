// Seam (clips contract, "Where it lives"; roadmap step 1.1): the clip code imports
// only Node built-ins, files inside src/clips/ and the vendored secret-guard, so a
// second host is a host, not an extraction.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

// Compiled to dist-test/tests; the sources sit beside dist-test.
const APP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const CLIPS = path.join(APP, "src", "clips");
const VENDOR = path.join(APP, "src", "vendor", "secret-guard");
// The folder-confinement helper: one file that imports only node: built-ins (checked below).
const PLAIN_DIR = path.join(APP, "src", "plain-dir.ts");

const SPEC = [
  /(?:^|[^\w$.])import\s+(?:type\s+)?[^"'`;()]*?\bfrom\s*["'`]([^"'`]+)["'`]/g,
  /(?:^|[^\w$.])import\s*["'`]([^"'`]+)["'`]/g,
  /(?:^|[^\w$.])export\s+(?:type\s+)?[^"'`;()]*?\bfrom\s*["'`]([^"'`]+)["'`]/g,
  /(?:^|[^\w$.])import\s*\(\s*["'`]([^"'`]+)["'`]/g,
  /(?:^|[^\w$.])import\s*\(\s*(?!["'`])([^)]*)\)/g,
  /(?:^|[^\w$.])require\s*\(\s*["'`]?([^"'`)]+)["'`]?\s*\)/g,
];

/** Every import specifier in `text` that leaves the seam; `dir` is the file's folder. */
function forbiddenImports(text: string, dir: string): string[] {
  const code = text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");
  const out: string[] = [];
  for (const re of SPEC) {
    for (const m of code.matchAll(re)) {
      const spec = m[1]!.trim();
      if (spec.startsWith("node:")) continue;
      if (spec.startsWith(".")) {
        const target = path.resolve(dir, spec);
        const inside = (root: string) => target === root || target.startsWith(root + path.sep);
        if (inside(CLIPS) || inside(VENDOR) || target.replace(/\.js$/, ".ts") === PLAIN_DIR) continue;
      }
      out.push(spec);
    }
  }
  return out;
}

function sources(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return sources(p);
    return e.name.endsWith(".ts") ? [p] : [];
  });
}

test("src/clips imports only node: built-ins, src/clips and the vendored secret-guard", () => {
  const files = sources(CLIPS);
  assert.ok(files.some((f) => f.endsWith("store.ts")), "the store lives in src/clips");
  const bad = files.flatMap((f) => forbiddenImports(fs.readFileSync(f, "utf8"), path.dirname(f)).map((s) => `${path.relative(APP, f)}: ${s}`));
  assert.deepEqual(bad, []);
});

test("the confinement helper the clips use imports only node: built-ins, so it stays inside the seam", () => {
  const importsOf = (file: string) => SPEC.flatMap((re) => [...fs.readFileSync(file, "utf8").matchAll(re)].map((m) => m[1]!.trim()));
  // src/plain-dir.ts is the re-export of the copy vendored from packages/app-support; the code is the copy.
  assert.deepEqual(importsOf(PLAIN_DIR), ["./vendor/app-support/plain-dir.js"]);
  const specs = importsOf(path.join(APP, "src", "vendor", "app-support", "plain-dir.ts"));
  assert.ok(specs.length > 0, "the scanner read its imports");
  assert.deepEqual(specs.filter((s) => !s.startsWith("node:")), []);
});

test("the seam scanner flags every import form that leaves the seam", () => {
  const dir = CLIPS;
  const flagged = (src: string) => forbiddenImports(src, dir);
  assert.deepEqual(flagged(`import { openDriverSync } from "../store/driver.js";`), ["../store/driver.js"]);
  assert.deepEqual(flagged(`import * as fs from "fs";`), ["fs"]);
  assert.deepEqual(flagged(`import "../profiles.js";`), ["../profiles.js"]);
  assert.deepEqual(flagged(`export { x } from "../hooks.js";`), ["../hooks.js"]);
  assert.deepEqual(flagged(`export * from "../hooks.js";`), ["../hooks.js"]);
  assert.deepEqual(flagged(`const m = await import("../daemon.js");`), ["../daemon.js"]);
  assert.deepEqual(flagged(`const m = await import(name);`), ["name"]);
  assert.deepEqual(flagged(`const m = require("child_process");`), ["child_process"]);
  assert.deepEqual(flagged(`import type { Driver } from "../store/driver.js";`), ["../store/driver.js"]);
  assert.deepEqual(flagged(`import { x } from "./sub/../../vendor/secret-guard/../../profiles.js";`), ["./sub/../../vendor/secret-guard/../../profiles.js"]);
});

test("the seam scanner lets the allowed imports through", () => {
  const ok = (src: string) => assert.deepEqual(forbiddenImports(src, CLIPS), [], src);
  ok(`import * as fs from "node:fs";`);
  ok(`import { ClipsDb } from "./db.js";`);
  ok(`import { guardWrite } from "../vendor/secret-guard/index.js";`);
  ok(`import { confineDir } from "../plain-dir.js";`);
  ok(`// import { x } from "../profiles.js";`);
  ok(`/* export * from "../hooks.js" */`);
});
