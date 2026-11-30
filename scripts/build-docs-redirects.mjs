#!/usr/bin/env node
// Builds the last deploy of the old documentation site: one redirect page per old
// page URL, plus a 404.html that sends any other old path to the matching section
// of the new Agent Switch docs. Static files only, no request to any other site.
// The page list and targets are in docs-redirects.json.
//
//   node scripts/build-docs-redirects.mjs [--out _old-site]
//
// Deployment (not done here): in the old repository the existing "Build docs"
// workflow publishes through GitHub Pages from an uploaded artifact. Run it once
// by hand (workflow_dispatch) with the upload step's `path` pointing at this
// folder instead of the Starlight build, so the folder becomes the site root.
// That is the old site's last deploy; after it, nothing there builds docs again.
//
// #anchor and ?query of the old URL are carried to the target by the page script,
// because a meta refresh alone drops the anchor. A renamed page may have no such
// anchor; the target then opens at the top. Browsers without scripts follow the
// meta refresh or the link and lose the anchor.
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

export const loadData = () => JSON.parse(fs.readFileSync(path.join(ROOT, "scripts", "docs-redirects.json"), "utf8"));

// A value is placed in an attribute, a string literal and element text; none of
// the three may be broken out of.
const attr = (s) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const js = (v) => JSON.stringify(v).replace(/</g, "\\u003c");

function redirectPage(target) {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>This page moved</title>
<meta name="robots" content="noindex">
<link rel="canonical" href="${attr(target)}">
<meta http-equiv="refresh" content="0; url=${attr(target)}">
<script>location.replace(${js(target)} + location.search + location.hash);</script>
</head>
<body>
<p>This page moved to <a href="${attr(target)}">${attr(target)}</a>.</p>
</body>
</html>
`;
}

function notFoundPage(data, base) {
  const config = { old: data.oldProject, base, pages: data.pages, sections: data.sections };
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>This page moved</title>
<meta name="robots" content="noindex">
<script>
(function () {
  var D = ${js(config)};
  var has = Object.prototype.hasOwnProperty;
  var prefix = "/" + D.old + "/";
  var path = location.pathname;
  var target = D.base + "/";
  if (path.indexOf(prefix) === 0) {
    var rel = "/" + path.slice(prefix.length);
    rel = rel.replace(/index\\.html$/, "").replace(/\\.html$/, "");
    if (rel.slice(-1) !== "/") rel += "/";
    var section = rel.split("/")[1];
    if (has.call(D.pages, rel)) target = D.base + D.pages[rel];
    else if (has.call(D.sections, section)) target = D.base + D.sections[section];
  }
  location.replace(target + location.search + location.hash);
})();
</script>
</head>
<body>
<p>${MOVED} <a href="${attr(base)}/">${attr(base)}/</a>.</p>
</body>
</html>
`;
}

/** Relative file name -> content, for every file of the site. */
export function buildPages(data) {
  const base = `${data.origin}/${data.newProject}/${data.newSection}`;
  const files = new Map();
  for (const [old, target] of Object.entries(data.pages)) files.set(`${old.slice(1)}index.html`, redirectPage(`${base}${target}`));
  files.set("404.html", notFoundPage(data, base));
  return files;
}

const MOVED = "The Agent Switch documentation moved to";

/** Whether `dir` may be emptied: it is empty, or an earlier run built it. */
function replaceable(dir) {
  if (!fs.existsSync(dir) || fs.readdirSync(dir).length === 0) return true;
  const marker = path.join(dir, "404.html");
  return fs.existsSync(marker) && fs.readFileSync(marker, "utf8").includes(MOVED);
}

/** Replaces `out` with the generated site. */
export function writeSite(out, data) {
  const dir = path.resolve(out);
  // the folder is emptied first, so it must not be one that holds anything else
  if (ROOT === dir || ROOT.startsWith(dir + path.sep) || fs.existsSync(path.join(dir, ".git")) || !replaceable(dir)) {
    throw new Error(`refusing to replace ${dir}: it holds files this script did not build`);
  }
  fs.rmSync(dir, { recursive: true, force: true });
  for (const [file, html] of buildPages(data)) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), html);
  }
  return dir;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const i = process.argv.indexOf("--out");
  const out = i > 0 ? process.argv[i + 1] : path.join(ROOT, "_old-site");
  const data = loadData();
  writeSite(out, data);
  console.log(`wrote ${Object.keys(data.pages).length} redirect pages and 404.html to ${path.relative(process.cwd(), out) || "."}`);
}
