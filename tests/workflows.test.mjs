// GitHub rejects a whole workflow file for mistakes nothing local would notice.
// This pins the ones that have happened.
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", ".github", "workflows");
const FILES = fs.readdirSync(DIR).filter((f) => f.endsWith(".yml"));

/** The lines of one top-level key, up to the next top-level key. */
function topLevel(text, key) {
  const lines = text.split("\n");
  const from = lines.indexOf(`${key}:`);
  if (from < 0) return [];
  const rest = lines.slice(from + 1);
  const to = rest.findIndex((l) => /^[A-Za-z]/.test(l));
  return to < 0 ? rest : rest.slice(0, to);
}

test("workflow-level defaults and concurrency use no context they may not use", () => {
  assert.ok(FILES.length >= 5, FILES.join(" "));
  for (const file of FILES) {
    const text = fs.readFileSync(path.join(DIR, file), "utf8");
    assert.deepEqual(
      topLevel(text, "defaults").filter((l) => l.includes("${{")),
      [],
      `${file}: workflow-level defaults take no expressions; set them per job`,
    );
  }
});

test("the contract step runs after both products are built", () => {
  const text = fs.readFileSync(path.join(DIR, "module-ci.yml"), "utf8");
  const build = text.indexOf("      - name: Build both products\n        run: pnpm run build\n        working-directory: .\n");
  assert.ok(build >= 0 && build < text.indexOf("tests/contract/"), "the contract tests need both builds");
});

test("every job of the module checks runs inside its module", () => {
  const text = fs.readFileSync(path.join(DIR, "module-ci.yml"), "utf8");
  const jobs = topLevel(text, "jobs").join("\n").split(/\n(?= {2}[a-z-]+:\n)/);
  assert.ok(jobs.length >= 7, String(jobs.length));
  for (const job of jobs) {
    assert.match(job, / {4}defaults:\n {6}run:\n {8}working-directory: apps\/\$\{\{ inputs\.module \}\}\n/, job.split("\n")[0]);
  }
});

test("node comes from .node-version, except the test matrix of 22.17 and 24", () => {
  const ROOT = path.join(DIR, "..", "..");
  assert.equal(fs.readFileSync(path.join(ROOT, ".node-version"), "utf8").trim(), "24");
  for (const file of FILES) {
    const text = fs.readFileSync(path.join(DIR, file), "utf8");
    const pins = text.split("\n").filter((l) => /node-version:/.test(l));
    for (const pin of pins) {
      assert.match(pin, /node-version(-file)?: (\.node-version|\$\{\{ matrix\.node \}\})$/, `${file}: ${pin.trim()}`);
    }
    assert.doesNotMatch(text, /node: \[[^\]]*\b20\b/, `${file}: no job on node 20`);
  }
  const matrix = fs.readFileSync(path.join(DIR, "module-ci.yml"), "utf8");
  assert.match(matrix, /\n {8}node: \["22\.17", "24"\]\n/);
});

test("root and Nexus require node 22.17; Switch keeps 20 until its bridge release", () => {
  const ROOT = path.join(DIR, "..", "..");
  const engines = (p) => JSON.parse(fs.readFileSync(path.join(ROOT, p), "utf8")).engines.node;
  assert.equal(engines("package.json"), ">=22.17");
  assert.equal(engines("apps/agent-nexus/package.json"), ">=22.17");
  assert.equal(engines("apps/agent-switch/package.json"), ">=20");
});

/** The jobs of ci.yml, each as its id and the text of its block. */
function ciJobs() {
  const text = fs.readFileSync(path.join(DIR, "ci.yml"), "utf8");
  return topLevel(text, "jobs")
    .join("\n")
    .split(/\n(?= {2}[a-z-]+:\n)/)
    .map((block) => ({ id: block.match(/^ {2}([a-z-]+):/m)?.[1], block }))
    .filter((j) => j.id);
}

test("one always-running \"Platform result\" job needs every other CI job", () => {
  const jobs = ciJobs();
  const result = jobs.filter((j) => /\n {4}name: Platform result\n/.test(j.block));
  assert.equal(result.length, 1, "exactly one job is named Platform result");
  const { id, block } = result[0];
  assert.match(block, /\n {4}if: always\(\)\n/);
  const needs = block.match(/\n {4}needs: \[([^\]]*)\]\n/)?.[1].split(",").map((s) => s.trim()) ?? [];
  assert.deepEqual(needs.sort(), jobs.map((j) => j.id).filter((j) => j !== id).sort());
  assert.match(block, /affected-products\.mjs --verdict/);
});

test("CI runs every night, so PR selections have a full run to compare with", () => {
  const text = fs.readFileSync(path.join(DIR, "ci.yml"), "utf8");
  assert.match(topLevel(text, "on").join("\n"), /\n {2}schedule:\n {4}- cron: "[^"]+"/);
  assert.match(text, /\*\) node scripts\/affected-products\.mjs --all ;;/, "a scheduled run selects every product");
});

test("the changes job sees the whole history for the merge base", () => {
  const changes = ciJobs().find((j) => j.id === "changes");
  assert.ok(changes, "a changes job");
  assert.match(changes.block, /fetch-depth: 0/);
});
