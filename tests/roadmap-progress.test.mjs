// scripts/roadmap-progress.mjs: one dashboard per roadmap root, kept current by
// the editor hooks, checked in CI. Every case runs against a throwaway
// repository with three roots — the platform root, apps/agent-nexus and
// apps/agent-config — so nothing here touches the real dashboards.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPT = path.join(ROOT, "scripts", "roadmap-progress.mjs");
const DASH = path.join("agents", "roadmaps-progress.md");

const roadmap = (title, box = " ") =>
  `---\nstatus: open\n---\n\n# Roadmap: ${title}\n\n## Phase 1 — Only\n\n- [x] **1.1** Done.\n- [${box}] **1.2** Next.\n`;

function git(cwd, ...args) {
  const r = spawnSync("git", ["-c", "user.email=t@example.com", "-c", "user.name=t", ...args], { cwd, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout;
}

/** A git repository with three roots; dashboards and state gitignored like the real ones. */
function repo({ ignore = true } = {}) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "roadmap-progress-"));
  for (const [dir, name] of [
    [".", "road-to-the-platform.md"],
    ["apps/agent-nexus", "road-to-nexus.md"],
    ["apps/agent-config", "road-to-config.md"],
  ]) {
    fs.mkdirSync(path.join(base, dir, "agents", "roadmaps"), { recursive: true });
    fs.writeFileSync(path.join(base, dir, "agents", "roadmaps", name), roadmap(name));
  }
  if (ignore) fs.writeFileSync(path.join(base, ".gitignore"), "**/agents/roadmaps-progress.md\n/agents/state/\n");
  git(base, "init", "-q");
  git(base, "add", "-A");
  git(base, "commit", "-qm", "fixture");
  return base;
}

function run(base, args, input) {
  return spawnSync(process.execPath, [SCRIPT, "--base", base, ...args], { cwd: base, encoding: "utf8", input });
}

const exists = (base, dir) => fs.existsSync(path.join(base, dir, DASH));
const read = (base, dir) => fs.readFileSync(path.join(base, dir, DASH), "utf8");
const hook = (base, file) => run(base, ["--hook"], JSON.stringify({ tool_name: "Edit", tool_input: { file_path: file }, cwd: base }));

test("--archive is refused with exit 2, and an unknown --repo too", () => {
  const base = repo();
  const r = run(base, ["--archive"]);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /--archive is refused/);
  assert.equal(run(base, ["--repo", "apps/nowhere"]).status, 2);
});

test("write covers every root except agent-config's; --all and --repo take it", () => {
  const base = repo();
  assert.equal(run(base, []).status, 0);
  assert.ok(exists(base, "."));
  assert.ok(exists(base, "apps/agent-nexus"));
  assert.ok(!exists(base, "apps/agent-config"));
  assert.equal(run(base, ["--repo", "apps/agent-config"]).status, 0);
  assert.ok(exists(base, "apps/agent-config"));
  fs.rmSync(path.join(base, "apps/agent-config", DASH));
  assert.equal(run(base, ["--all"]).status, 0);
  assert.ok(exists(base, "apps/agent-config"));
  assert.match(read(base, "."), /\]\(roadmaps\/road-to-the-platform\.md\)/);
});

test("a ticked box makes --check exit 1 until --stop, which prints nothing", () => {
  const base = repo();
  assert.equal(run(base, ["--all"]).status, 0);
  assert.equal(run(base, ["--check", "--all"]).status, 0);
  const file = path.join(base, "apps/agent-nexus/agents/roadmaps/road-to-nexus.md");
  fs.writeFileSync(file, roadmap("road-to-nexus.md", "x"));
  assert.equal(run(base, ["--check", "--all"]).status, 1);
  const stop = run(base, ["--stop"]);
  assert.equal(stop.status, 0);
  assert.equal(stop.stdout + stop.stderr, "");
  assert.equal(run(base, ["--check", "--all"]).status, 0);
  const again = run(base, ["--stop"]);
  assert.equal(again.status, 0, "a second --stop with nothing changed is a no-op");
});

test("--hook regenerates only the root of the edited roadmap and never prints", () => {
  const base = repo();
  assert.equal(run(base, ["--all"]).status, 0);
  const before = { root: read(base, "."), nexus: read(base, "apps/agent-nexus"), ac: read(base, "apps/agent-config") };

  const rootFile = path.join(base, "agents/roadmaps/road-to-the-platform.md");
  fs.writeFileSync(rootFile, roadmap("road-to-the-platform.md", "x"));
  const r1 = hook(base, rootFile);
  assert.equal(r1.status, 0);
  assert.equal(r1.stdout + r1.stderr, "");
  assert.notEqual(read(base, "."), before.root);
  assert.equal(read(base, "apps/agent-nexus"), before.nexus);

  const nexusFile = "apps/agent-nexus/agents/roadmaps/road-to-nexus.md";
  fs.writeFileSync(path.join(base, nexusFile), roadmap("road-to-nexus.md", "x"));
  const afterRoot = read(base, ".");
  assert.equal(hook(base, nexusFile).status, 0, "a path relative to the hook's cwd works");
  assert.notEqual(read(base, "apps/agent-nexus"), before.nexus);
  assert.equal(read(base, "."), afterRoot);
  assert.equal(read(base, "apps/agent-config"), before.ac);
});

test("--hook ignores files outside roadmaps and bad input, always exit 0 and silent", () => {
  const base = repo();
  for (const input of ["not json", "", JSON.stringify({ tool_input: { file_path: path.join(base, "README.md") } })]) {
    const r = run(base, ["--hook"], input);
    assert.equal(r.status, 0);
    assert.equal(r.stdout + r.stderr, "");
  }
  assert.ok(!exists(base, "."));
  const bad = run(base, ["--hook", "--bogus"], "{}");
  assert.equal(bad.status, 0);
  assert.equal(bad.stdout + bad.stderr, "");
});

test("--ci: renders every root, every tracked roadmap is linked, the tree stays as it was", () => {
  const base = repo();
  const r = run(base, ["--ci", "--all"]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /apps\/agent-nexus: dashboard renders/);
  assert.equal(git(base, "status", "--porcelain"), "");
});

test("--ci fails when a rendered dashboard is not gitignored", () => {
  const base = repo({ ignore: false });
  const r = run(base, ["--ci"]);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /changed the working tree/);
});

test("--watch regenerates a root when one of its roadmaps changes", async () => {
  const base = repo();
  const child = spawn(process.execPath, [SCRIPT, "--base", base, "--watch"], { cwd: base, stdio: ["ignore", "pipe", "pipe"] });
  let out = "";
  child.stdout.on("data", (d) => {
    out += d;
  });
  const kill = setTimeout(() => child.kill(), 15_000);
  try {
    await waitFor(() => out.includes("watching"), 10_000);
    await waitFor(() => exists(base, "."), 10_000);
    const before = read(base, ".");
    fs.writeFileSync(path.join(base, "agents/roadmaps/road-to-the-platform.md"), roadmap("road-to-the-platform.md", "x"));
    await waitFor(() => exists(base, ".") && read(base, ".") !== before, 10_000);
  } finally {
    clearTimeout(kill);
    child.kill();
  }
});

async function waitFor(cond, ms) {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 50));
  }
}
