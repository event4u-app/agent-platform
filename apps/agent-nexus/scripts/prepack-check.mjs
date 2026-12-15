#!/usr/bin/env node
// Prepack guard: refuse to pack/publish a tarball whose bin entry is not a
// runnable executable. `tsc` emits dist/index.js as 0644 with no execute bit;
// the build chmods it, but a registry install then relies on that bit being in
// the tarball (npm does not reliably re-chmod bin targets on install — a 0644
// bin lands on the user's machine and `agent-nexus` fails with "permission
// denied"). This runs on `npm pack` and `npm publish` (after `prepare`), so a
// missing shebang or execute bit fails fast instead of shipping a broken CLI.

import { readFileSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import * as path from "node:path";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const pkg = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8"));

// Every bin entry (agent-nexus and the short front door anx) is checked, not only the first.
const bins = typeof pkg.bin === "string" ? [pkg.bin] : Object.values(pkg.bin ?? {});
if (bins.length === 0) {
  console.error("prepack: package.json has no `bin` entry to check.");
  process.exit(1);
}
for (const bin of bins) {
  const binPath = path.join(root, bin);

  let st;
  try {
    st = statSync(binPath);
  } catch {
    console.error(`prepack: bin entry ${bin} is missing — run \`pnpm run build\` first.`);
    process.exit(1);
  }

  // The shebang lets the OS run it directly; without it npm's shim breaks too.
  const firstLine = readFileSync(binPath, "utf8").split("\n", 1)[0];
  if (!firstLine.startsWith("#!")) {
    console.error(`prepack: ${bin} has no shebang (first line: ${JSON.stringify(firstLine)}).`);
    process.exit(1);
  }

  // Any execute bit (owner/group/other) — 0o111. The build step must chmod +x.
  if ((st.mode & 0o111) === 0) {
    console.error(`prepack: ${bin} is not executable (mode ${(st.mode & 0o777).toString(8)}). The build step must \`chmod +x\` the bin entry.`);
    process.exit(1);
  }

  console.log(`prepack: ${bin} is a runnable executable (mode ${(st.mode & 0o777).toString(8)}). ✅`);
}

// `privacy status` reads the store manifest beside dist/ at run time; a tarball
// without it, or with another product's, ships a command that cannot answer.
const manifestPath = path.join(root, "store-manifest.json");
let manifest;
try {
  manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
} catch {
  console.error("prepack: store-manifest.json is missing or not JSON.");
  process.exit(1);
}
const product = pkg.name.split("/").pop();
if (manifest.product !== product || !(pkg.files ?? []).includes("store-manifest.json")) {
  console.error(`prepack: store-manifest.json must be ${product}'s and listed in package.json "files".`);
  process.exit(1);
}
console.log(`prepack: store-manifest.json ships with ${manifest.stores.length} stores. ✅`);
