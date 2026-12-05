// Roadmap road-to-one-harness-under-every-product, D3 and step 1.9: no product
// ships its own classifier. Every copy of the harness classifies the parity
// corpus (packages/harness/test/fixtures/classifier-corpus.tsv) exactly as the
// package does.
//
// agent-config carries its own copy until road-to-agent-config-in-the-platform
// 6.2; it lives, once written, at AC_COPY below (the package's sources with
// `.js` import specifiers, as in AC's other _lib files). Until then the AC
// comparison is skipped with that reason; the comparator itself is tested here
// against planted differences on either side.
import assert from "node:assert/strict";
import * as fs from "node:fs";
import { registerHooks } from "node:module";
import * as path from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import { loadCorpus } from "../packages/harness/test/fixtures/corpus.mjs";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const AC_COPY = path.join(ROOT, "apps/agent-config/src/scripts/_lib/harness/index.ts");
const NEXUS_COPY = path.join(ROOT, "apps/agent-nexus/src/vendor/harness/index.ts");

// Both copies import `./x.js` for a `./x.ts` file; resolve those, for imports from the copies only.
const copyDirs = [AC_COPY, NEXUS_COPY].map((f) => pathToFileURL(path.dirname(f) + path.sep).href);
registerHooks({
  resolve(specifier, context, next) {
    if (copyDirs.some((d) => context.parentURL?.startsWith(d)) && specifier.startsWith("./") && specifier.endsWith(".js")) {
      const ts = new URL(specifier.replace(/\.js$/, ".ts"), context.parentURL);
      if (fs.existsSync(fileURLToPath(ts))) return next(ts.href, context);
    }
    return next(specifier, context);
  },
});

const pkg = await import(pathToFileURL(path.join(ROOT, "packages/harness/src/index.ts")).href);
const corpus = loadCorpus();

/** The corpus lines on which two classifiers disagree, in class, effects, target or reasons. */
function parityDiff(a, b, cases = corpus) {
  return cases
    .filter((k) => JSON.stringify(a(k.action, k.context)) !== JSON.stringify(b(k.action, k.context)))
    .map((k) => `line ${k.line}: ${k.action.tool} ${JSON.stringify(k.action.input)}`);
}

test("the parity corpus is the 200+ call classifier corpus", () => {
  assert.ok(corpus.length >= 200, `only ${corpus.length}`);
});

test("a planted difference on either side turns the comparison red", () => {
  const target = corpus.find((k) => k.expect === "R");
  const planted = (action, ctx) => {
    const r = pkg.classify(action, ctx);
    return action === target.action ? { ...r, class: "B" } : r;
  };
  assert.deepEqual(parityDiff(pkg.classify, pkg.classify), []);
  assert.deepEqual(parityDiff(planted, pkg.classify), [`line ${target.line}: ${target.action.tool} ${JSON.stringify(target.action.input)}`]);
  assert.deepEqual(parityDiff(pkg.classify, planted), [`line ${target.line}: ${target.action.tool} ${JSON.stringify(target.action.input)}`]);
});

test("Agent Nexus' bundled copy classifies the corpus identically", async () => {
  const nexus = await import(pathToFileURL(NEXUS_COPY).href);
  assert.deepEqual(parityDiff(nexus.classify, pkg.classify), []);
});

test(
  "agent-config's copy classifies the corpus identically",
  { skip: fs.existsSync(AC_COPY) ? false : `not applicable until AC 6.2: agent-config carries no harness copy yet (expected at ${path.relative(ROOT, AC_COPY)})` },
  async () => {
    const ac = await import(pathToFileURL(AC_COPY).href);
    assert.deepEqual(parityDiff(ac.classify, pkg.classify), []);
  },
);
