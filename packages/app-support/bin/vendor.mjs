#!/usr/bin/env node
// Writes the shared app modules into a product's source trees (step 6.3, R5: bundled at build time, never a runtime dependency),
// because the products are built with plain tsc and publish only dist/: a
// workspace dependency would not reach the tarball. Two targets: the product's
// CLI tree gets every module, the product's GUI tree (a browser bundle that must
// never import node:) gets only release-notes. Each copy differs from src/ only
// in its import specifiers (.ts -> .js, for Node16 resolution) and a header
// line; `--check` fails when a copy drifted, and tests/app-support-vendor.test.mjs
// runs it for every consumer. Same shape as packages/accounts/bin/vendor.mjs.
//
//   node packages/app-support/bin/vendor.mjs <product dir> [--check]
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

export const SRC = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "src");
/** Where each copy lands, and which source files it holds (null = every .ts file). */
export const TARGETS = [
  { dir: path.join("src", "vendor", "app-support"), only: null },
  { dir: path.join("gui", "src", "vendor", "app-support"), only: ["release-notes.ts"], gui: true },
];

/** The targets a product has: a CLI-only product (no gui/ folder, like Agent Space) gets no GUI copy. */
export const targetsOf = (dir) => TARGETS.filter((t) => !t.gui || fs.existsSync(path.join(dir, "gui")));
export const HEADER = "// Generated from packages/app-support by its bin/vendor.mjs. Do not edit; change the package and re-run.\n";

/** Git may check files out with CRLF (core.autocrlf on Windows); drift compares content, not line endings. */
const lf = (text) => text.replace(/\r\n/g, "\n");

/** The vendored text of one source file. */
export const vendored = (text) => HEADER + lf(text).replace(/((?:from\s+|import\(\s*)['"]\.\/[\w.-]+)\.ts(['"])/g, "$1.js$2");

/** Every file one target holds, as [name, expected text]. */
export const expected = (target) =>
  fs
    .readdirSync(SRC)
    .filter((f) => f.endsWith(".ts") && (!target.only || target.only.includes(f)))
    .sort()
    .map((f) => [f, vendored(fs.readFileSync(path.join(SRC, f), "utf8"))]);

/** Names of files in `dir`'s copies that are missing, extra or different, prefixed with the target. */
export function drift(dir) {
  const bad = [];
  for (const target of targetsOf(dir)) {
    const out = path.join(dir, target.dir);
    const want = new Map(expected(target));
    const have = fs.existsSync(out) ? fs.readdirSync(out).filter((f) => f.endsWith(".ts")) : [];
    const wrong = [...want].filter(([f, t]) => !fs.existsSync(path.join(out, f)) || lf(fs.readFileSync(path.join(out, f), "utf8")) !== t).map(([f]) => f);
    for (const f of [...wrong, ...have.filter((f) => !want.has(f))].sort()) bad.push(`${target.dir.split(path.sep).join("/")}/${f}`);
  }
  return bad;
}

export function write(dir) {
  for (const target of targetsOf(dir)) {
    const out = path.join(dir, target.dir);
    fs.rmSync(out, { recursive: true, force: true });
    fs.mkdirSync(out, { recursive: true });
    for (const [f, t] of expected(target)) fs.writeFileSync(path.join(out, f), t);
  }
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
      console.error(`${dir} differs from packages/app-support: ${bad.join(", ")} (re-run bin/vendor.mjs)`);
      process.exit(1);
    }
    console.log(`${dir} matches packages/app-support`);
  } else {
    write(dir);
    console.log(`wrote ${targetsOf(dir).map((t) => path.join(dir, t.dir)).join(" and ")}`);
  }
}
