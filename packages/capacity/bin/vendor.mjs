#!/usr/bin/env node
// Writes the capacity readers into a product's source tree (spawn roadmap 3.9, R5: bundled at build time, never a runtime dependency),
// because the products are built with plain tsc and publish only dist/: a
// workspace dependency would not reach the tarball. The copy differs from src/
// only in its import specifiers (.ts -> .js, for Node16 resolution) and a header
// line; `--check` fails when a copy drifted, and tests/capacity-vendor.test.mjs
// runs it for every consumer. Same shape as packages/agent-core/bin/vendor.mjs.
//
//   node packages/capacity/bin/vendor.mjs <product dir> [--check]
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

export const SRC = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "src");
export const TARGET = path.join("src", "vendor", "capacity");
export const HEADER = "// Generated from packages/capacity by its bin/vendor.mjs. Do not edit; change the package and re-run.\n";

/** Git may check files out with CRLF (core.autocrlf on Windows); drift compares content, not line endings. */
const lf = (text) => text.replace(/\r\n/g, "\n");

/** The vendored text of one source file. */
export const vendored = (text) => HEADER + lf(text).replace(/((?:from\s+|import\(\s*)['"]\.\/[\w.-]+)\.ts(['"])/g, "$1.js$2");

/** Every file the copy holds, as [name, expected text]. */
export const expected = () =>
  fs
    .readdirSync(SRC)
    .filter((f) => f.endsWith(".ts"))
    .sort()
    .map((f) => [f, vendored(fs.readFileSync(path.join(SRC, f), "utf8"))]);

/** Names of files in `dir`'s copy that are missing, extra or different. */
export function drift(dir) {
  const out = path.join(dir, TARGET);
  const want = new Map(expected());
  const have = fs.existsSync(out) ? fs.readdirSync(out).filter((f) => f.endsWith(".ts")) : [];
  const bad = [...want].filter(([f, t]) => !fs.existsSync(path.join(out, f)) || lf(fs.readFileSync(path.join(out, f), "utf8")) !== t).map(([f]) => f);
  return [...bad, ...have.filter((f) => !want.has(f))].sort();
}

export function write(dir) {
  const out = path.join(dir, TARGET);
  fs.rmSync(out, { recursive: true, force: true });
  fs.mkdirSync(out, { recursive: true });
  for (const [f, t] of expected()) fs.writeFileSync(path.join(out, f), t);
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const dir = process.argv[2];
  if (!dir || !fs.existsSync(path.join(dir, "package.json"))) {
    console.error("usage: vendor.mjs <product dir> [--check]");
    process.exit(2);
  }
  if (process.argv.includes("--check")) {
    const bad = drift(dir);
    if (bad.length) {
      console.error(`${path.join(dir, TARGET)} differs from packages/capacity: ${bad.join(", ")} (re-run bin/vendor.mjs)`);
      process.exit(1);
    }
    console.log(`${path.join(dir, TARGET)} matches packages/capacity`);
  } else {
    write(dir);
    console.log(`wrote ${path.join(dir, TARGET)}`);
  }
}
