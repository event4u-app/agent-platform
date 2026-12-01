// The Vite plugin puts the generated block in front of exactly one stylesheet.
import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { loadTokens, renderShadcn } from "../src/index.mjs";
import { themeTokens } from "../src/vite.mjs";

function plugin(options) {
  const p = themeTokens(options);
  const root = path.resolve("/gui");
  p.configResolved({ root });
  const watched = [];
  const transform = (code, id) => p.transform.call({ addWatchFile: (f) => watched.push(f) }, code, id);
  return { p, root, transform, watched };
}

test("the GUI stylesheet starts with the generated block, its own rules follow", () => {
  const { root, transform, watched } = plugin();
  const out = transform("body { color: red; }\n", path.join(root, "src", "index.css"));
  assert.equal(out.code, `${renderShadcn(loadTokens())}\nbody { color: red; }\n`);
  assert.equal(watched.length, 1, "the token source is watched in dev");
});

test("other files and queried imports (?raw) stay as written", () => {
  const { root, transform } = plugin();
  assert.equal(transform("x", path.join(root, "src", "other.css")), null);
  assert.equal(transform("x", `${path.join(root, "src", "index.css")}?raw`), null);
  assert.equal(transform("x", path.join(root, "src", "main.tsx")), null);
});

test("the stylesheet is configurable and runs before Vite's CSS pipeline", () => {
  const { p, root, transform } = plugin({ stylesheet: "styles/app.css" });
  assert.equal(p.enforce, "pre");
  assert.ok(transform("x", path.join(root, "styles", "app.css")).code.endsWith("\nx"));
  assert.equal(transform("x", path.join(root, "src", "index.css")), null);
});
