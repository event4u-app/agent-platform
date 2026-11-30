// Every `agents/` folder is ignored the same way: the root and each app carry the
// same managed block, so a path that is local-only at the root is local-only in
// an app too.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const APPS = fs.readdirSync(path.join(ROOT, "apps"));
const block = (file) => {
  const lines = fs.readFileSync(path.join(ROOT, file), "utf8").split("\n");
  const from = lines.indexOf("# event4u/agent-config");
  const to = lines.findIndex((l) => l.startsWith("# event4u/agent-config") && l.includes("END"));
  assert.ok(from >= 0 && to > from, `${file} has no complete managed block`);
  return lines.slice(from, to + 1).join("\n");
};
const anchored = block(".gitignore")
  .split("\n")
  .filter((l) => l.startsWith("/agents/"));

test("each app carries the root's managed block", () => {
  assert.ok(APPS.length >= 2);
  for (const app of APPS) assert.equal(block(`apps/${app}/.gitignore`), block(".gitignore"), app);
});

test("every local-only agents path is ignored at the root and in each app", () => {
  assert.ok(anchored.length > 10, anchored.join(" "));
  const samples = anchored.map((p) => p.slice(1).replace(/\*\*$/, "x/y.md").replace(/\.\*\./, ".1.").replace(/\/$/, "/probe.json"));
  const paths = ["", ...APPS.map((a) => `apps/${a}/`)].flatMap((base) => samples.map((s) => base + s));
  const r = spawnSync("git", ["check-ignore", "--no-index", "--stdin"], { cwd: ROOT, input: paths.join("\n"), encoding: "utf8" });
  const ignored = new Set(r.stdout.split("\n"));
  assert.deepEqual(
    paths.filter((p) => !ignored.has(p)),
    [],
  );
});

test("planning that is meant to be shared stays visible", () => {
  for (const base of ["", ...APPS.map((a) => `apps/${a}/`)]) {
    for (const file of ["agents/roadmaps/probe.md", "agents/adrs/probe.md", "agents/decisions/probe.md", "agents/settings/probe.yml"]) {
      const r = spawnSync("git", ["check-ignore", "--no-index", "-q", base + file], { cwd: ROOT });
      assert.equal(r.status, 1, `${base + file} is ignored`);
    }
  }
});

test("agent artefacts outside the shared folders stay local-only", () => {
  for (const base of ["", ...APPS.map((a) => `apps/${a}/`)]) {
    for (const file of ["agents/evidence/probe.md", "agents/map/code/map.json", "agents/roadmaps/archive/probe.md", "agents/roadmaps-progress.md"]) {
      const r = spawnSync("git", ["check-ignore", "--no-index", "-q", base + file], { cwd: ROOT });
      assert.equal(r.status, 0, `${base + file} is not ignored`);
    }
  }
});
