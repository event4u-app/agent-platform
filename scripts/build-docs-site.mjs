#!/usr/bin/env node
// Builds the one documentation site: a section per product under _site/<module>/
// and a front page that leads to both. Each module's docs must have their
// dependencies installed (`pnpm install` at the repository root).
//
//   node scripts/build-docs-site.mjs
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

import { PRODUCTS } from "./products.mjs";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const SITE = path.join(ROOT, "_site");
const ABOUT = {
  "agent-switch": "Accounts, limits and routing.",
  "agent-nexus": "Everything Agent Switch does, plus the window program.",
};

// The products with a Starlight site here; one without (or not imported yet) has none to build.
const WITH_DOCS = Object.fromEntries(Object.entries(PRODUCTS).filter(([, p]) => fs.existsSync(path.join(ROOT, p.dir, "starlight"))));

fs.rmSync(SITE, { recursive: true, force: true });
for (const module of Object.keys(WITH_DOCS)) {
  const docs = path.join(ROOT, "apps", module, "starlight");
  execFileSync("pnpm", ["run", "build"], { cwd: docs, stdio: "inherit", shell: process.platform === "win32" });
  fs.cpSync(path.join(docs, "dist"), path.join(SITE, module), { recursive: true });
}

const cards = Object.entries(WITH_DOCS)
  .map(([module, p]) => `    <li><a href="./${module}/"><strong>${p.name}</strong></a><br>${ABOUT[module]}<br><code>npm install -g ${p.npm}</code></li>`)
  .join("\n");
fs.writeFileSync(
  path.join(SITE, "index.html"),
  `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Agent Platform</title>
  <style>
    :root { color-scheme: light dark; }
    body { font: 16px/1.6 system-ui, sans-serif; max-width: 40rem; margin: 3rem auto; padding: 0 1rem; }
    li { margin-bottom: 1.5rem; }
  </style>
</head>
<body>
  <h1>Agent Platform</h1>
  <p>Local-first tools for working with AI coding agents. Install one of the two, never both.</p>
  <ul>
${cards}
  </ul>
</body>
</html>
`,
);
console.log(`built ${path.relative(ROOT, SITE)}/ with ${Object.keys(WITH_DOCS).join(" and ")}`);
