#!/usr/bin/env node
// Writes the agent SDK into a product's source tree (bundled at build time, not
// published; road-to-one-session-behind-every-door 3.0), because the products are
// built with plain tsc and publish only dist/: a workspace dependency would not
// reach the tarball. The copy differs from src/ only in its import specifiers
// (.ts -> .js, for Node16 resolution) and a header line; `--check` fails when a
// copy drifted. No product takes the copy yet: `nexus chat` (5.3) is the first.
// Same shape as packages/harness/bin/vendor.mjs.
//
//   node packages/agent-sdk/bin/vendor.mjs <product dir> [--check]
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

export const SRC = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "src");
export const TARGET = path.join("src", "vendor", "agent-sdk");
export const HEADER = "// Generated from packages/agent-sdk by its bin/vendor.mjs. Do not edit; change the package and re-run.\n";

/** Git may check files out with CRLF (core.autocrlf on Windows); drift compares content, not line endings. */
const lf = (text) => text.replace(/\r\n/g, "\n");

/** The vendored text of one source file. */
export const vendored = (text) => HEADER + lf(text).replace(/(from\s+['"]\.\/[\w.-]+)\.ts(['"])/g, "$1.js$2");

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
      console.error(`${path.join(dir, TARGET)} differs from packages/agent-sdk: ${bad.join(", ")} (re-run bin/vendor.mjs)`);
      process.exit(1);
    }
    console.log(`${path.join(dir, TARGET)} matches packages/agent-sdk`);
  } else {
    write(dir);
    console.log(`wrote ${path.join(dir, TARGET)}`);
  }
}
