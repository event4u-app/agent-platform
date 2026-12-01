// Both generators write the files their former homes commit, byte for byte.
// The fixtures are those files as committed when this package took over:
//   nexus-as-tokens.css         agent-platform apps/agent-nexus/gui/design-tokens/as-tokens.css (removed with this package)
//   ac-tokens.css               agent-config src/ui/tokens.css               (agent-config 566cccf6, 2026-10-29)
//   ac-as-index-css-block.css   agent-config tokens/generated/as-index-css-block.css (same commit)
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { DEFAULT_SHADCN_HEADER, loadTokens, parseTokens, renderAc, renderShadcn, shadcnValues, TOKENS_FILE } from "../src/index.mjs";

const fixture = (name) => fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures", name), "utf8");
const doc = loadTokens();

// The leading comments those files carried; everything after them is generated.
const NEXUS_HEADER = [
  "/* GENERATED FILE — do not hand-edit. Regenerate with `node scripts/design-tokens.mjs`.",
  ` * Source: gui/design-tokens/event4u-agent-tokens.json (_version ${doc._version}),`,
  " * vendored from agent-config's tokens/event4u-agent-tokens.json. */",
];
const AC_BUILD_AS_HEADER = [
  "/* GENERATED FILE — do not hand-edit.",
  ` * Generated from event4u-agent-tokens.json (_version ${doc._version}) by`,
  " * tokens/build-as.mjs in agent-config.",
  " *",
  " * Paste this content over the two `:root` blocks in agent-switch's",
  " * gui/src/index.css — see tokens/README-as-wiring.md for the full wiring",
  " * contract. Never hand-edit gui/src/index.css's `:root` blocks directly;",
  " * regenerate here instead. */",
];

test("the shadcn generator writes Nexus' as-tokens.css byte-identical", () => {
  assert.equal(renderShadcn(doc, { header: NEXUS_HEADER }), fixture("nexus-as-tokens.css"));
});

test("the shadcn generator writes agent-config's build-as block byte-identical", () => {
  assert.equal(renderShadcn(doc, { header: AC_BUILD_AS_HEADER }), fixture("ac-as-index-css-block.css"));
});

test("the agent-config generator writes agent-config's src/ui/tokens.css byte-identical", () => {
  assert.equal(renderAc(doc), fixture("ac-tokens.css"));
});

test("the default header names this package and changes only the comment", () => {
  const out = renderShadcn(doc);
  assert.ok(out.startsWith(DEFAULT_SHADCN_HEADER.join("\n")));
  assert.equal(out.slice(out.indexOf(":root {")), fixture("nexus-as-tokens.css").slice(fixture("nexus-as-tokens.css").indexOf(":root {")));
});

test("a changed token changes both outputs", () => {
  const raw = JSON.parse(fs.readFileSync(TOKENS_FILE, "utf8"));
  for (const [theme, name] of [["dark", "accent"], ["light", "warning"], ["dark", "border"]]) {
    const changed = structuredClone(raw);
    changed.color[theme][name].$value = changed.color[theme][name].$value.startsWith("#") ? "#123456" : "rgba(1, 2, 3, 0.5)";
    const d = parseTokens(JSON.stringify(changed));
    assert.notEqual(renderShadcn(d), renderShadcn(doc), `${theme}.${name} did not reach the shadcn block`);
    if (name !== "border") assert.notEqual(renderAc(d), renderAc(doc), `${theme}.${name} did not reach the agent-config stylesheet`);
  }
});

test("shadcnValues lists every variable of the block, per theme", () => {
  const values = shadcnValues(doc);
  const css = renderShadcn(doc);
  for (const theme of ["dark", "light"]) {
    for (const [name, value] of Object.entries(values[theme])) assert.ok(css.includes(`  ${name}: ${value};`), `${theme} ${name}`);
  }
  assert.equal(values.dark["--radius"], "0.5rem");
  assert.equal(values.light["--radius"], undefined, "radius is theme-agnostic and set once, in the dark block");
});

test("a source without a version, a theme or radii is refused", () => {
  const raw = JSON.parse(fs.readFileSync(TOKENS_FILE, "utf8"));
  for (const drop of [(d) => delete d._version, (d) => delete d.color.light, (d) => delete d.radius]) {
    const d = structuredClone(raw);
    drop(d);
    assert.throws(() => parseTokens(JSON.stringify(d)));
  }
});
