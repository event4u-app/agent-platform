// Code and docs point at the platform repository. Only history may still name the
// old one: this list is the whole exception, so a catch-up that brings an old
// address back fails here.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

const OLD = /(github\.com[/:]|githubusercontent\.com\/)event4u-app\/agent-switch(?![\w-])|event4u-app\.github\.io\/agent-switch(?![\w-])|["'(=]\/agent-switch\//;

/** Records of the past: planning trees, a saved patch, links to old pull requests. */
const HISTORY = [
  /(^|\/)agents\//,
  /^apps\/agent-nexus\/docs\/design\//,
  /^tests\/links\.test\.mjs$/,
  // the importer reads from the old repository until it is retired
  /^scripts\/sync-line\.mjs$/,
  // agent-config is a file-for-file copy of its own repository until the
  // cutover (6.2); its links are fixed there and arrive by catch-up
  /^apps\/agent-config\//,
];
/** Test data that quotes pull requests and releases that exist only there. */
const HISTORIC_LINE = /\/(pull|releases\/tag)\/v?\d/;

/** The docs site holds one section per product; a link into it names the section. */
const BARE = /event4u-app\.github\.io\/agent-platform\/(?!agent-switch(?![\w-])|agent-nexus(?![\w-]))[\w#?]/;

test("every link into the docs site names a product's section", () => {
  const files = execFileSync("git", ["ls-files", "-z"], { cwd: ROOT, encoding: "utf8", maxBuffer: 256 * 1024 * 1024 }).split("\0").filter(Boolean);
  const hits = [];
  for (const file of files) {
    if (HISTORY.some((p) => p.test(file)) || !/\.(md|mdx|ts|tsx|json|mjs|js|rs|ya?ml|html)$/.test(file)) continue;
    const full = path.join(ROOT, file);
    if (!fs.existsSync(full)) continue;
    fs.readFileSync(full, "utf8")
      .split("\n")
      .forEach((line, i) => {
        if (BARE.test(line)) hits.push(`${file}:${i + 1}: ${line.trim().slice(0, 140)}`);
      });
  }
  assert.deepEqual(hits, []);
});

test("no code or document points at the old repository", () => {
  const files = execFileSync("git", ["ls-files", "-z"], { cwd: ROOT, encoding: "utf8", maxBuffer: 256 * 1024 * 1024 }).split("\0").filter(Boolean);
  assert.ok(files.length > 500, "the tracked tree was not read");
  const hits = [];
  for (const file of files) {
    if (HISTORY.some((p) => p.test(file))) continue;
    if (/\.(png|gif|ico|icns|webp|jpg|woff2?|gz)$/.test(file)) continue;
    const full = path.join(ROOT, file);
    if (!fs.existsSync(full)) continue;
    fs.readFileSync(full, "utf8")
      .split("\n")
      .forEach((line, i) => {
        if (OLD.test(line) && !HISTORIC_LINE.test(line)) hits.push(`${file}:${i + 1}: ${line.trim().slice(0, 120)}`);
      });
  }
  assert.deepEqual(hits, []);
});
