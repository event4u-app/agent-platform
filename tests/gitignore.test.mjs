// Every `agents/` folder is ignored the same way: the root and each app carry the
// same managed block, so a path that is local-only at the root is local-only in
// an app too. apps/agent-config is the exception (D5): it is the imported
// event4u/agent-config repository, which tracks its agents/ tree and keeps its
// own .gitignore, so nothing it tracks may be ignored here.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
/** Imported with its own .gitignore and a tracked agents/ tree; tested below. */
const OWN_IGNORE = new Set(["agent-config"]);
const APPS = fs.readdirSync(path.join(ROOT, "apps")).filter((app) => !OWN_IGNORE.has(app));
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

// The installer writes per-person host permissions there; tracked, one person's
// grants would reach everyone who clones (privacy roadmap T7, 0.4).
test("Claude Code's personal settings file is ignored at the root and in each app's managed block", () => {
  for (const file of [".gitignore", ...APPS.map((a) => `apps/${a}/.gitignore`)]) {
    assert.ok(block(file).split("\n").includes(".claude/settings.local.json"), `${file} block lacks .claude/settings.local.json`);
  }
  for (const base of ["", ...APPS.map((a) => `apps/${a}/`)]) {
    const r = spawnSync("git", ["check-ignore", "--no-index", "-q", `${base}.claude/settings.local.json`], { cwd: ROOT });
    assert.equal(r.status, 0, `${base}.claude/settings.local.json is not ignored`);
  }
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

test("nothing agent-config tracks is ignored here, not its agents/ tree nor its shipped settings template", () => {
  const tracked = [
    "agents/evidence/run/probe.json",
    "agents/map/code/map.json",
    "agents/roadmaps/archive/probe.md",
    "agents/roadmaps/later/probe.md",
    "agents/roles/probe.md",
    "agents/reference/probe.md",
    "agents/reports/probe.md",
    "agents/tickets/probe.md",
    "agents/templates/agent-settings.example",
    "agents/index.md",
    "agents/.agent-tools.yml",
    "src/templates/minimal/.agent-settings.yml",
  ].map((p) => `apps/agent-config/${p}`);
  const r = spawnSync("git", ["-c", "core.excludesFile=/dev/null", "check-ignore", "--no-index", "--stdin"], { cwd: ROOT, input: tracked.join("\n"), encoding: "utf8" });
  assert.deepEqual(r.stdout.split("\n").filter(Boolean), []);
});

test("the agent-config exception reaches no other app", () => {
  for (const file of ["apps/agent-switch/agents/evidence/probe.md", "apps/agent-nexus/agents/roadmaps/archive/probe.md", "apps/agent-switch/src/.agent-settings.yml"]) {
    const r = spawnSync("git", ["check-ignore", "--no-index", "-q", file], { cwd: ROOT });
    assert.equal(r.status, 0, `${file} is not ignored`);
  }
});
