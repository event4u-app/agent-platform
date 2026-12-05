// Roadmap road-to-privacy-that-holds-in-every-product, D4 and step 2.1: one
// engine. packages/secret-guard is a port of agent-config's secret_detector and
// egress_rules; until agent-config's cutover (road-to-agent-config-in-the-platform
// 6.2) agent-config's copy is the writer, so this test runs BOTH over every file
// of the shared corpus tests/fixtures/secrets/ and fails on any difference in
// findings. It also pins the sources: equal except the one import specifier
// (`.js` in agent-config, which runs through a bundler; `.ts` here, so Node runs
// the package without a build).
import assert from "node:assert/strict";
import * as fs from "node:fs";
import { registerHooks } from "node:module";
import * as path from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import { CUT, FOUND_DIR, loadCorpus } from "./fixtures/secrets/corpus.mjs";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const AC_LIB = path.join(ROOT, "apps/agent-config/src/scripts/_lib");
const PKG_SRC = path.join(ROOT, "packages/secret-guard/src");
const FILES = ["secret_detector.ts", "egress_rules.ts"];
const SPECIFIER = { ac: "from './egress_rules.js'", pkg: "from './egress_rules.ts'" };

// agent-config's sources import `./x.js` for a `./x.ts` file. Resolve those to
// the .ts file, for imports from agent-config's _lib only.
const acLibUrl = pathToFileURL(AC_LIB + path.sep).href;
registerHooks({
  resolve(specifier, context, next) {
    if (context.parentURL?.startsWith(acLibUrl) && specifier.startsWith("./") && specifier.endsWith(".js")) {
      const ts = new URL(specifier.replace(/\.js$/, ".ts"), context.parentURL);
      if (fs.existsSync(fileURLToPath(ts))) return next(ts.href, context);
    }
    return next(specifier, context);
  },
});

const ac = await import(pathToFileURL(path.join(AC_LIB, "secret_detector.ts")).href);
const pkg = await import(pathToFileURL(path.join(PKG_SRC, "secret_detector.ts")).href);
const corpus = loadCorpus();

/** Throws "differ" when the two scanners disagree on any corpus file, with or without a path hint. */
function compareScanners(scanA, scanB, fixtures) {
  for (const f of fixtures) {
    for (const opts of [{}, { path: `${f.name}.env.example` }]) {
      const a = scanA(f.text, opts);
      const b = scanB(f.text, opts);
      assert.deepEqual(b, a, `${f.expect}/${f.name} ${JSON.stringify(opts)}: agent-config and packages/secret-guard differ`);
    }
  }
}

test("the corpus is read", () => {
  assert.ok(corpus.length >= 30, `only ${corpus.length} fixtures`);
  assert.ok(corpus.some((f) => ac.scanText(f.text).length > 0), "agent-config's scanner found nothing at all");
});

test("agent-config's detector and packages/secret-guard report the same findings on every corpus file", () => {
  compareScanners(ac.scanText, pkg.scanText, corpus);
});

test("the package sources equal agent-config's, except the import specifier", () => {
  for (const file of FILES) {
    const acText = fs.readFileSync(path.join(AC_LIB, file), "utf8");
    const pkgText = fs.readFileSync(path.join(PKG_SRC, file), "utf8");
    assert.equal(pkgText.split(SPECIFIER.pkg).join(SPECIFIER.ac), acText, `${file}: agent-config and packages/secret-guard differ`);
  }
});

test("sensitivity: a dropped, an added or a changed finding is a difference", () => {
  const planted = [
    (r) => r.slice(1),
    (r) => [...r, { rule: "planted", kind: "planted", line: 1, column: 1, masked: "p…", confidence: "high" }],
    (r) => r.map((f, i) => (i === 0 ? { ...f, confidence: "low" } : f)),
  ];
  for (const change of planted) {
    const drifted = (text, opts) => {
      const r = pkg.scanText(text, opts);
      return r.length > 0 ? change(r) : r;
    };
    assert.throws(() => compareScanners(ac.scanText, drifted, corpus), /differ/);
  }
});

const GENERIC = new Set(["db-connection-uri", "generic-assignment", "entropy"]);

test("no corpus file holds a vendor-shaped credential in one piece (push protection)", () => {
  // Rows that carry a vendor prefix, and the JWT and PEM shapes, are what a Git
  // host's push protection reads; DB URLs and assignments of synthetic values are not.
  for (const f of fs.readdirSync(FOUND_DIR)) {
    const raw = fs.readFileSync(path.join(FOUND_DIR, f), "utf8");
    const whole = pkg.scanText(raw).filter((x) => x.confidence === "high" && !GENERIC.has(x.rule));
    assert.deepEqual(whole.map((x) => x.rule), [], `found/${f}: split the credential with ${CUT}`);
  }
});
