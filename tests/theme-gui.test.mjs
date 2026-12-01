// Both GUIs take their shadcn token block from packages/theme at build time
// (the Vite plugin puts it in front of gui/src/index.css). A GUI keeps its own
// value only where it differs from the token source, so its rendering stays as
// it was: the effective value of every variable, per theme, equals the snapshot
// taken before the switch (tests/fixtures/gui-shadcn-values.json).
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { loadTokens, renderShadcn, shadcnValues } from "../packages/theme/src/index.mjs";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const GUIS = ["agent-switch", "agent-nexus"];
const SNAPSHOT = JSON.parse(fs.readFileSync(path.join(ROOT, "tests", "fixtures", "gui-shadcn-values.json"), "utf8"));

/** The custom properties of the top-level `:root` and `:root[data-theme="light"]` blocks, in order. */
function rootBlocks(css) {
  const blocks = [];
  const text = css.replace(/\/\*[\s\S]*?\*\//g, "");
  for (const m of text.matchAll(/(?<=^|[};])\s*(:root(?:\[data-theme="light"\])?)\s*\{([^}]*)\}/g)) {
    const vars = {};
    for (const v of m[2].matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) vars[v[1]] = v[2].trim();
    blocks.push({ light: m[1] !== ":root", vars });
  }
  return blocks;
}

/** What the browser resolves per theme: `:root` rules, then the more specific light rules on top. */
function effective(css) {
  const blocks = rootBlocks(css);
  const dark = Object.assign({}, ...blocks.filter((b) => !b.light).map((b) => b.vars));
  const light = Object.assign({ ...dark }, ...blocks.filter((b) => b.light).map((b) => b.vars));
  return { dark, light };
}

const indexCss = (gui) => fs.readFileSync(path.join(ROOT, "apps", gui, "gui", "src", "index.css"), "utf8");
const built = (gui) => `${renderShadcn(loadTokens())}\n${indexCss(gui)}`;

for (const gui of GUIS) {
  test(`${gui}: with the generated block in front, every token variable renders as before`, () => {
    assert.deepEqual(effective(built(gui)), SNAPSHOT[gui]);
  });

  test(`${gui}: the GUI's own block keeps only values that differ from the token source`, () => {
    const tokens = shadcnValues(loadTokens());
    for (const b of rootBlocks(indexCss(gui))) {
      const theme = b.light ? "light" : "dark";
      for (const [name, value] of Object.entries(b.vars)) {
        assert.notEqual(value, tokens[theme][name], `${gui} ${theme} ${name} equals the token source: take it from packages/theme`);
      }
    }
  });

  test(`${gui}: the Vite configs put the token block in front of the stylesheet`, () => {
    const dir = path.join(ROOT, "apps", gui, "gui");
    for (const f of fs.readdirSync(dir).filter((f) => /^vite(\.[\w]+)?\.config\.ts$/.test(f))) {
      const text = fs.readFileSync(path.join(dir, f), "utf8");
      if (f === "vite.dump.config.ts") continue; // a vitest-only runner: CSS is not processed
      assert.match(text, /from "@event4u\/theme\/vite"/, f);
      assert.match(text, /plugins:\s*\[themeTokens\(\)/, f);
    }
    const pkg = JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8"));
    assert.equal(pkg.private, true, "a GUI may take a workspace: dependency only while it is never published");
    assert.equal(pkg.devDependencies?.["@event4u/theme"], "workspace:*");
  });
}
