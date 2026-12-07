// scripts/check-roadmaps.mjs runs agent-config's trackability and blocker
// checks over the platform's roadmap roots. Fixture trees (no git, so every
// file counts) pin the red cases; the real tree must pass.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPT = path.join(ROOT, "scripts", "check-roadmaps.mjs");

const GOOD = "---\nstatus: open\n---\n\n# Roadmap: good\n\n## Phase 1 — Only\n\n- [ ] **1.1** Step.\n";

function tree(files) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "check-roadmaps-"));
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(base, rel)), { recursive: true });
    fs.writeFileSync(path.join(base, rel), text);
  }
  return base;
}

const run = (base) => spawnSync(process.execPath, [SCRIPT, "--base", base], { encoding: "utf8" });

test("the repository's roadmaps pass", () => {
  const r = spawnSync(process.execPath, [SCRIPT], { cwd: ROOT, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
});

test("a clean fixture passes", () => {
  const r = run(tree({ "agents/roadmaps/road-to-good.md": GOOD, "apps/x/agents/roadmaps/road-to-x.md": GOOD }));
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /apps\/x: roadmaps trackable/);
});

test("a phase with zero checkboxes is red", () => {
  const bad = `${GOOD}\n## Phase 2 — Empty\n\n- **2.1** a bullet, not a checkbox.\n`;
  const r = run(tree({ "agents/roadmaps/road-to-bad.md": bad }));
  assert.equal(r.status, 1);
  assert.match(r.stderr, /Phase 2 \(Empty\) has zero trackable checkboxes/);
});

test("an incomplete blocker is red", () => {
  const bad = `${GOOD}\n## Blockers\n\n### blocker: waiting\n\n- **Status:** open\n- **Owner:** owner\n`;
  const r = run(tree({ "apps/x/agents/roadmaps/road-to-bad.md": bad, "agents/roadmaps/road-to-good.md": GOOD }));
  assert.equal(r.status, 1);
  assert.match(r.stderr, /road-to-bad\.md: line \d+: .*waiting/);
});

test("a root with zero roadmaps is red", () => {
  const base = tree({ "agents/roadmaps/road-to-good.md": GOOD });
  fs.mkdirSync(path.join(base, "apps", "empty", "agents", "roadmaps"), { recursive: true });
  const r = run(base);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /zero roadmaps/);
});

test("agent-config's root is left to agent-config", () => {
  const bad = "---\nstatus: open\n---\n\n# Roadmap: bad\n\nno phases\n";
  const r = run(tree({ "agents/roadmaps/road-to-good.md": GOOD, "apps/agent-config/agents/roadmaps/road-to-bad.md": bad }));
  assert.equal(r.status, 0, r.stderr);
});
