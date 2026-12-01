#!/usr/bin/env node
// Audits the runtime dependencies of ONE workspace project. `pnpm audit` takes
// no filter and reports the whole workspace, so a docs-site advisory would fail
// the CLI's gate; this keeps the advisories whose path starts at that project.
//
//   node scripts/audit.mjs <project dir> [--audit-level low|moderate|high|critical]
import { spawnSync } from "node:child_process";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const LEVELS = ["low", "moderate", "high", "critical"];
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const [dir] = process.argv.slice(2);
const at = process.argv.indexOf("--audit-level");
const level = at >= 0 ? process.argv[at + 1] : "low";
if (!dir || !LEVELS.includes(level)) {
  console.error("usage: audit.mjs <project dir> [--audit-level low|moderate|high|critical]");
  process.exit(2);
}

// pnpm names an importer in a path by its directory with `/` spelled `__`.
const importer = path.relative(root, path.resolve(dir)).split(path.sep).join("__") || ".";
const r = spawnSync("pnpm", ["audit", "--prod", "--json"], { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024, shell: process.platform === "win32" });
let report;
try {
  report = JSON.parse(r.stdout);
} catch {
  console.error(`audit: pnpm audit gave no report (exit ${r.status})\n${r.stderr}`);
  process.exit(2);
}
if (report.error) {
  console.error(`audit: ${report.error.code ?? ""} ${report.error.summary ?? JSON.stringify(report.error)}`);
  process.exit(2);
}

const found = Object.values(report.advisories ?? {}).flatMap((a) => {
  const paths = a.findings.flatMap((f) => f.paths).filter((p) => p.split(">")[0] === importer);
  return paths.length && LEVELS.indexOf(a.severity) >= LEVELS.indexOf(level) ? [{ ...a, paths }] : [];
});
for (const a of found) console.log(`${a.severity} ${a.module_name} ${a.vulnerable_versions}: ${a.title}\n  ${a.url}\n  ${a.paths.slice(0, 3).join("\n  ")}`);
console.log(`${importer}: ${found.length} ${found.length === 1 ? "advisory" : "advisories"} at ${level} or above`);
process.exit(found.length ? 1 : 0);
