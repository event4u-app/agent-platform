// The old documentation site is deployed one last time as static redirect pages.
// Both ends are pinned: every old page has a redirect, and every target is a page
// the new docs build produces.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import * as vm from "node:vm";

import { PRODUCTS } from "../scripts/products.mjs";
import { buildPages, loadData, writeSite } from "../scripts/build-docs-redirects.mjs";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const TAG = "legacy/switch/2.14.3";
const data = loadData();
const oldBase = `/${data.oldProject}`;
const newBase = `/${data.newProject}/${data.newSection}`;

const walk = (dir) =>
  fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]));

/** Pages the docs of one module build, as paths under the platform site. */
function builtPages(module) {
  const docs = path.join(ROOT, "apps", module, "starlight", "src", "content", "docs");
  return new Set(
    walk(docs)
      .filter((f) => /\.mdx?$/.test(f))
      .filter((f) => !/^draft:\s*true\s*$/m.test(fs.readFileSync(f, "utf8").split(/^---\s*$/m)[1] ?? ""))
      .map((f) => {
        const rel = path.relative(docs, f).split(path.sep).join("/").replace(/\.mdx?$/, "").replace(/(^|\/)index$/, "");
        return `/${data.newProject}/${module}/${rel}${rel ? "/" : ""}`;
      }),
  );
}
const WITH_DOCS = Object.entries(PRODUCTS).filter(([, p]) => fs.existsSync(path.join(ROOT, p.dir, "starlight"))).map(([m]) => m);
const built = Object.fromEntries(WITH_DOCS.map((m) => [m, builtPages(m)]));

const git = (...args) => execFileSync("git", args, { cwd: ROOT, encoding: "utf8" });
const tagExists = (() => {
  try {
    git("rev-parse", "--verify", "--quiet", `${TAG}^{commit}`);
    return true;
  } catch {
    return false;
  }
})();

/** Runs the page script of a generated file against a fake location. */
function visit(html, location) {
  const script = html.match(/<script>([\s\S]*?)<\/script>/)?.[1];
  assert.ok(script, "no script in the page");
  let target;
  vm.runInNewContext(script, { location: { search: "", hash: "", ...location, replace: (u) => (target = u) } });
  return target;
}

test("every target is a page the new docs build produces", () => {
  assert.ok(built["agent-switch"].size >= 27 && built["agent-nexus"].size > 0);
  const targets = [...Object.values(data.pages), ...Object.values(data.sections)];
  assert.ok(targets.length > 30);
  for (const t of targets) {
    const full = `${newBase}${t}`;
    const module = WITH_DOCS.find((m) => full.startsWith(`/${data.newProject}/${m}/`));
    assert.equal(module, data.newSection, `${t} does not lead into the ${data.newSection} section`);
    assert.ok(built[module].has(full), `${t} is not built by ${module}`);
  }
});

test("every page of the old site, and every redirect it served, has an entry", { skip: !tagExists && `tag ${TAG} is not in this clone` }, () => {
  const prefix = "starlight/src/content/docs/";
  const pages = git("ls-tree", "-r", "--name-only", TAG, "--", prefix)
    .split("\n")
    .filter((f) => /\.mdx?$/.test(f))
    .map((f) => {
      const rel = f.slice(prefix.length).replace(/\.mdx?$/, "").replace(/(^|\/)index$/, "");
      return `/${rel}${rel ? "/" : ""}`;
    });
  const config = git("show", `${TAG}:starlight/astro.config.mjs`);
  const served = [...config.matchAll(/^\s*'(\/[^']*)':\s*`\$\{BASE\}/gm)].map((m) => m[1]);
  assert.equal(pages.length, 27);
  assert.equal(served.length, 9);
  assert.deepEqual(Object.keys(data.pages).sort(), [...pages, ...served].sort());
});

test("one redirect page per old URL, with a 404 page that maps unknown paths", () => {
  const files = buildPages(data);
  for (const old of Object.keys(data.pages)) {
    const file = `${old.slice(1)}index.html`;
    assert.ok(files.has(file), `missing ${file}`);
  }
  assert.ok(files.has("404.html"));
  assert.equal(files.size, Object.keys(data.pages).length + 1);
});

test("a redirect page keeps hash and query, and names its target without a script too", () => {
  const files = buildPages(data);
  const old = "/guides/tray-gui/";
  const html = files.get("guides/tray-gui/index.html");
  const target = `${data.origin}${newBase}/guides/desktop-app/`;
  assert.match(html, new RegExp(`<meta http-equiv="refresh" content="0; url=${target}">`));
  assert.match(html, new RegExp(`<link rel="canonical" href="${target}">`));
  assert.match(html, new RegExp(`<a href="${target}">`));
  assert.equal(visit(html, { pathname: `${oldBase}${old}` }), target);
  assert.equal(visit(html, { pathname: `${oldBase}${old}`, search: "?a=1", hash: "#usage" }), `${target}?a=1#usage`);
});

test("the 404 page maps unknown old paths to the matching new section", () => {
  const html = buildPages(data).get("404.html");
  const go = (pathname, extra) => visit(html, { pathname, ...extra });
  const base = `${data.origin}${newBase}`;
  assert.equal(go(`${oldBase}/guides/does-not-exist/`), `${base}/guides/everyday-workflow/`);
  assert.equal(go(`${oldBase}/reference/old-page`, { hash: "#x", search: "?q=1" }), `${base}/reference/cli/?q=1#x`);
  assert.equal(go(`${oldBase}/getting-started/other/`), `${base}/start-here/install/`);
  assert.equal(go(`${oldBase}/something-else/`), `${base}/`);
  assert.equal(go(`${oldBase}/_astro/old.css`), `${base}/`);
  assert.equal(go("/unrelated/path/"), `${base}/`);
  // a known page requested without its trailing slash or as a file still lands on its own target
  assert.equal(go(`${oldBase}/guides/tray-gui`), `${base}/guides/desktop-app/`);
  assert.equal(go(`${oldBase}/guides/tray-gui/index.html`), `${base}/guides/desktop-app/`);
  assert.equal(go(`${oldBase}/guides/codex.html`), `${base}/guides/codex/`);
});

test("output makes no external request and links only to the new site", () => {
  for (const [file, html] of buildPages(data)) {
    assert.doesNotMatch(html, /<script[^>]*\ssrc=|<link[^>]*rel="?(stylesheet|preload|prefetch|preconnect)|@import|<img|<iframe|url\(/i, file);
    for (const url of html.match(/https?:\/\/[^\s"'<>)]+/g) ?? []) {
      const base = `${data.origin}${newBase}`;
      assert.ok(url === base || url.startsWith(`${base}/`), `${file}: ${url}`);
    }
  }
});

test("writeSite writes exactly the generated files and replaces an earlier run", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "docs-redirects-"));
  const out = path.join(dir, "site");
  try {
    fs.mkdirSync(out);
    fs.writeFileSync(path.join(out, "stale.html"), "old");
    assert.throws(() => writeSite(out, data), /refus/i, "a folder it did not build is left alone");
    assert.equal(fs.readFileSync(path.join(out, "stale.html"), "utf8"), "old");
    fs.rmSync(path.join(out, "stale.html"));
    writeSite(out, data);
    fs.writeFileSync(path.join(out, "stale.html"), "old");
    writeSite(out, data);
    assert.equal(fs.existsSync(path.join(out, "stale.html")), false, "its own earlier run is replaced");
    const expected = [...buildPages(data).keys()].sort();
    const actual = walk(out).map((f) => path.relative(out, f).split(path.sep).join("/")).sort();
    assert.deepEqual(actual, expected);
    assert.throws(() => writeSite(ROOT, data), /refus/i);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
