// Import and catch-up of the two old release lines,
// proven on a throw-away old repository.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "scripts", "sync-line.mjs");

const ENV = {
  ...process.env,
  GIT_AUTHOR_NAME: "t",
  GIT_AUTHOR_EMAIL: "t@example.com",
  GIT_COMMITTER_NAME: "t",
  GIT_COMMITTER_EMAIL: "t@example.com",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
};

const git = (cwd, ...args) => execFileSync("git", args, { cwd, env: ENV, encoding: "utf8" }).trim();

function write(repo, file, text) {
  fs.mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
  fs.writeFileSync(path.join(repo, file), text);
}

function commit(repo, message, files) {
  for (const [file, text] of Object.entries(files)) write(repo, file, text);
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", message);
  return git(repo, "rev-parse", "HEAD");
}

const body = (n) => Array.from({ length: 20 }, (_, i) => `line ${i} of ${n}`).join("\n") + "\n";

/** An old repository with a shared root commit, a `main` and a `dev/v3` line. */
function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sync-line-"));
  const old = path.join(root, "old");
  const platform = path.join(root, "platform");
  fs.mkdirSync(old);
  fs.mkdirSync(platform);

  git(old, "init", "-q", "-b", "main");
  const shared = commit(old, "shared", {
    "src/a.ts": body("a"),
    "package.json": '{\n  "name": "@x/switch",\n  "version": "1.0.0"\n}\n',
    LICENSE: "MIT\n",
    ".gitignore": "dist/\n",
    "SECURITY.md": "report\n",
    ".github/workflows/ci.yml": "ci\n",
    ".github/assets/icon.png": "icon\n",
    "package-lock.json": "lock\n",
    "gui/package-lock.json": "gui lock\n",
  });
  git(old, "tag", "1.0.0");
  git(old, "branch", "dev/v3");
  commit(old, "main work", { "src/main-only.ts": body("main-only") });
  git(old, "checkout", "-q", "dev/v3");
  commit(old, "v3 work", { "src/engine.ts": body("engine") });
  git(old, "checkout", "-q", "main");

  git(platform, "init", "-q", "-b", "work");
  commit(platform, "planning", { "agents/plan.md": "plan\n", ".gitignore": "agents/tmp/\n" });
  return { root, old, platform, shared };
}

function sync(f, ...args) {
  return spawnSync(process.execPath, [SCRIPT, "--source", f.old, ...args], { cwd: f.platform, env: ENV, encoding: "utf8" });
}

const files = (repo, rev, dir) => git(repo, "ls-tree", "-r", "--name-only", rev, "--", dir).split("\n").filter(Boolean).sort();

test("import puts each line in its module and keeps old history", () => {
  const f = fixture();
  const r = sync(f);
  assert.equal(r.status, 0, r.stderr);

  assert.deepEqual(files(f.platform, "HEAD", "apps/agent-switch"), [
    "apps/agent-switch/.github/assets/icon.png",
    "apps/agent-switch/.gitignore",
    "apps/agent-switch/LICENSE",
    "apps/agent-switch/gui/package-lock.json",
    "apps/agent-switch/package.json",
    "apps/agent-switch/src/a.ts",
    "apps/agent-switch/src/main-only.ts",
  ]);
  assert.deepEqual(files(f.platform, "HEAD", "apps/agent-nexus"), [
    "apps/agent-nexus/.github/assets/icon.png",
    "apps/agent-nexus/.gitignore",
    "apps/agent-nexus/LICENSE",
    "apps/agent-nexus/gui/package-lock.json",
    "apps/agent-nexus/package.json",
    "apps/agent-nexus/src/a.ts",
    "apps/agent-nexus/src/engine.ts",
  ]);
  assert.equal(fs.readFileSync(path.join(f.platform, "agents/plan.md"), "utf8"), "plan\n");
  assert.equal(git(f.platform, "status", "--porcelain"), "", "the worktree follows HEAD");
  assert.equal(git(f.platform, "cat-file", "-t", f.shared), "commit", "old hashes resolve");
  const log = git(f.platform, "log", "--follow", "--format=%s", "--", "apps/agent-nexus/src/engine.ts");
  assert.match(log, /v3 work/);
  assert.equal(git(f.platform, "tag"), "legacy/switch/1.0.0", "old tag names are not recreated");
});

test("catch-up brings later commits into their module only", () => {
  const f = fixture();
  assert.equal(sync(f).status, 0);
  commit(f.platform, "platform change", {
    "apps/agent-nexus/package.json": '{\n  "name": "@x/nexus",\n  "version": "1.0.0"\n}\n',
  });
  git(f.old, "checkout", "-q", "dev/v3");
  const later = commit(f.old, "later v3 work", { "src/engine.ts": body("engine") + "more\n" });

  const before = git(f.platform, "rev-parse", "HEAD");
  const r = sync(f);
  assert.equal(r.status, 0, r.stderr);

  assert.match(fs.readFileSync(path.join(f.platform, "apps/agent-nexus/src/engine.ts"), "utf8"), /more/);
  assert.match(fs.readFileSync(path.join(f.platform, "apps/agent-nexus/package.json"), "utf8"), /@x\/nexus/);
  const changed = git(f.platform, "diff", "--name-only", before, "HEAD").split("\n");
  assert.deepEqual(changed, ["apps/agent-nexus/src/engine.ts"]);
  assert.equal(git(f.platform, "rev-list", later, "--not", "HEAD"), "");
  assert.equal(sync(f, "--check").status, 0);
});

test("--check fails while an old commit is missing here", () => {
  const f = fixture();
  assert.equal(sync(f).status, 0);
  commit(f.old, "not yet synced", { "src/main-only.ts": body("main-only") + "x\n" });
  const r = sync(f, "--check");
  assert.equal(r.status, 1);
  assert.match(r.stdout, /switch: 1 commit/);
});

test("catch-up works in a fresh clone, which has no line branches", () => {
  const f = fixture();
  assert.equal(sync(f).status, 0);
  git(f.platform, "branch", "-D", "line/switch", "line/nexus");
  const head = git(f.platform, "rev-parse", "HEAD");
  assert.equal(sync(f).status, 0, "nothing new");
  assert.equal(git(f.platform, "rev-parse", "HEAD"), head);

  git(f.platform, "branch", "-D", "line/switch", "line/nexus");
  commit(f.old, "later main work", { "src/main-only.ts": body("main-only") + "more\n" });
  const r = sync(f);
  assert.equal(r.status, 0, r.stderr);
  assert.match(fs.readFileSync(path.join(f.platform, "apps/agent-switch/src/main-only.ts"), "utf8"), /more/);
  assert.equal(sync(f, "--check").status, 0);
});

test("a second run with nothing new creates no commit", () => {
  const f = fixture();
  assert.equal(sync(f).status, 0);
  const head = git(f.platform, "rev-parse", "HEAD");
  assert.equal(sync(f).status, 0);
  assert.equal(git(f.platform, "rev-parse", "HEAD"), head);
});

test("a changed repo-wide file is named for porting by hand", () => {
  const f = fixture();
  assert.equal(sync(f).status, 0);
  commit(f.old, "ci change", { ".github/workflows/ci.yml": "ci v2\n" });
  const r = sync(f);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /port by hand.*\.github\/workflows\/ci\.yml/);
});

test("a lockfile change of an old line never comes back into a module", () => {
  const f = fixture();
  assert.equal(sync(f).status, 0);
  commit(f.old, "bump", { "package-lock.json": "lock 2\n", "pnpm-lock.yaml": "lock 2\n" });
  const r = sync(f);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /port by hand.*package-lock\.json/);
  assert.match(r.stdout, /port by hand.*pnpm-lock\.yaml/);
  assert.equal(files(f.platform, "HEAD", "apps/agent-switch/package-lock.json").length, 0);
  assert.equal(files(f.platform, "HEAD", "apps/agent-switch/pnpm-lock.yaml").length, 0);
});

test("artefacts the platform keeps local never come back with a catch-up", () => {
  const f = fixture();
  commit(f.old, "plans and a map", { "agents/map/code.json": "map 1\n", "agents/roadmaps/plan.md": "plan 1\n" });
  assert.equal(sync(f).status, 0);
  // The platform decides later that maps stay on the machine.
  git(f.platform, "rm", "-q", "--cached", "apps/agent-switch/agents/map/code.json");
  commit(f.platform, "keep maps local", { ".gitignore": "agents/tmp/\n/apps/*/agents/*\n!/apps/*/agents/roadmaps/\n" });

  commit(f.old, "map and plan change", { "agents/map/code.json": "map 2\n", "agents/roadmaps/plan.md": "plan 2\n" });
  const r = sync(f);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(files(f.platform, "HEAD", "apps/agent-switch/agents"), ["apps/agent-switch/agents/roadmaps/plan.md"]);
  assert.equal(fs.readFileSync(path.join(f.platform, "apps/agent-switch/agents/roadmaps/plan.md"), "utf8"), "plan 2\n");
  assert.equal(sync(f, "--check").status, 0);
});

test("a file kept local since the last catch-up and similar to a platform file is no conflict", () => {
  const f = fixture();
  commit(f.old, "plans", { "agents/map/code.json": body("map") });
  assert.equal(sync(f).status, 0);
  // The platform keeps maps local from now on and holds a near copy under another path.
  git(f.platform, "rm", "-q", "--cached", "apps/agent-switch/agents/map/code.json");
  commit(f.platform, "keep maps local", { ".gitignore": "agents/tmp/\n/apps/*/agents/map/\n", "docs/code.json": body("map") });

  commit(f.old, "more work", { "src/more.ts": body("more") });
  const r = sync(f);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.ok(fs.existsSync(path.join(f.platform, "apps/agent-switch/src/more.ts")));
  assert.ok(fs.existsSync(path.join(f.platform, "docs/code.json")));
});

test("a source that lags behind what was imported changes nothing", () => {
  const f = fixture();
  const old = git(f.old, "rev-parse", "main");
  commit(f.old, "newer main work", { "src/newer.ts": body("newer") });
  assert.equal(sync(f).status, 0);
  const head = git(f.platform, "rev-parse", "HEAD");
  const line = git(f.platform, "rev-parse", "line/switch");

  git(f.old, "reset", "-q", "--hard", old);
  const r = sync(f);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /switch: nothing newer, main there is behind the imported/);
  assert.equal(git(f.platform, "rev-parse", "HEAD"), head);
  assert.equal(git(f.platform, "rev-parse", "line/switch"), line);
  assert.ok(fs.existsSync(path.join(f.platform, "apps/agent-switch/src/newer.ts")));
});

test("a source that left the imported history is refused, and the other line still comes", () => {
  const f = fixture();
  commit(f.old, "published", { "src/published.ts": body("published") });
  assert.equal(sync(f).status, 0);
  git(f.old, "reset", "-q", "--hard", "HEAD^");
  commit(f.old, "something else", { "src/else.ts": body("else") });
  git(f.old, "checkout", "-q", "dev/v3");
  commit(f.old, "later v3 work", { "src/later.ts": body("later") });
  const line = git(f.platform, "rev-parse", "line/switch");

  const r = sync(f);
  assert.equal(r.status, 1, r.stdout);
  assert.match(r.stderr, /switch: main there does not contain the imported/);
  assert.equal(git(f.platform, "rev-parse", "line/switch"), line);
  assert.ok(!fs.existsSync(path.join(f.platform, "apps/agent-switch/src/else.ts")));
  assert.ok(fs.existsSync(path.join(f.platform, "apps/agent-switch/src/published.ts")));
  assert.ok(fs.existsSync(path.join(f.platform, "apps/agent-nexus/src/later.ts")), r.stdout + r.stderr);
});

test("a conflict stops with an ordinary unfinished merge", () => {
  const f = fixture();
  assert.equal(sync(f).status, 0);
  commit(f.platform, "platform edit", { "apps/agent-switch/src/a.ts": "platform\n" });
  commit(f.old, "old edit", { "src/a.ts": "old\n" });
  const r = sync(f);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /apps\/agent-switch\/src\/a\.ts/);
  assert.match(git(f.platform, "status", "--porcelain"), /^UU apps\/agent-switch\/src\/a\.ts/m);

  write(f.platform, "apps/agent-switch/src/a.ts", "resolved\n");
  git(f.platform, "add", "apps/agent-switch/src/a.ts");
  git(f.platform, "commit", "-q", "--no-edit");
  assert.equal(sync(f, "--check").status, 0);
});

test("a dirty worktree is refused", () => {
  const f = fixture();
  write(f.platform, "agents/plan.md", "unsaved\n");
  const r = sync(f);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /uncommitted/);
});

// A third line from a second source: agent-config, imported beside the two old
// lines with its own tag namespace, its tracked agents/ tree and its lockfile.

const OVERLAY = "scripts/import/agent-config.project.json";
const MANIFEST = "tests/fixtures/imported/agent-config.json";

/** The fixture above plus a second old repository and the platform files the config line needs. */
function configFixture() {
  const f = fixture();
  commit(f.old, "switch plans and a map", { "agents/map/code.json": "map\n", "agents/roadmaps/plan.md": "plan\n" });
  const ac = path.join(f.root, "ac");
  fs.mkdirSync(ac);
  git(ac, "init", "-q", "-b", "main");
  commit(ac, "config", {
    "src/cli.ts": body("cli"),
    "package.json": '{\n  "name": "@x/config",\n  "version": "1.0.0"\n}\n',
    "package-lock.json": "config lock\n",
    "SECURITY.md": "report\n",
    ".gitignore": "/node_modules/\n",
    ".github/workflows/ci.yml": "config ci\n",
    ".github/dependabot.yml": "updates\n",
    "agents/evidence/run.md": "evidence\n",
    "agents/map/code.json": "config map\n",
    "agents/roadmaps/archive/done.md": "done\n",
    "agents/templates/settings.example": "example\n",
    "src/templates/minimal/.agent-settings.yml": "settings\n",
  });
  git(ac, "tag", "1.0.0");
  commit(ac, "more config", { "src/more.ts": body("more") });
  git(ac, "tag", "1.1.0");
  commit(f.platform, "the platform keeps agent maps local and defines the config project", {
    ".gitignore": "agents/tmp/\n/apps/*/agents/*\n!/apps/*/agents/roadmaps/\n/apps/*/agents/roadmaps/*/\n",
    [OVERLAY]: '{\n  "name": "agent-config"\n}\n',
  });
  return { ...f, ac };
}

const syncConfig = (f, ...args) =>
  spawnSync(process.execPath, [SCRIPT, "--line", "config", "--source", f.ac, ...args], { cwd: f.platform, env: ENV, encoding: "utf8" });

test("a line of a second source is imported with its tracked agents tree, its lockfile and its own tag namespace", () => {
  const f = configFixture();
  assert.equal(sync(f).status, 0, "the old lines first, as before");
  const r = syncConfig(f);
  assert.equal(r.status, 0, r.stdout + r.stderr);

  assert.deepEqual(files(f.platform, "HEAD", "apps/agent-config"), [
    "apps/agent-config/.github/dependabot.yml",
    "apps/agent-config/.github/workflows/ci.yml",
    "apps/agent-config/.gitignore",
    "apps/agent-config/SECURITY.md",
    "apps/agent-config/agents/evidence/run.md",
    "apps/agent-config/agents/map/code.json",
    "apps/agent-config/agents/roadmaps/archive/done.md",
    "apps/agent-config/agents/templates/settings.example",
    "apps/agent-config/package-lock.json",
    "apps/agent-config/package.json",
    "apps/agent-config/project.json",
    "apps/agent-config/src/cli.ts",
    "apps/agent-config/src/more.ts",
    "apps/agent-config/src/templates/minimal/.agent-settings.yml",
  ]);
  assert.deepEqual(files(f.platform, "HEAD", "apps/agent-switch/agents"), ["apps/agent-switch/agents/roadmaps/plan.md"], "the old lines still drop what the platform keeps local");
  assert.equal(git(f.platform, "show", "HEAD:apps/agent-config/project.json"), '{\n  "name": "agent-config"\n}', "the platform's project file is placed beside the import");
  assert.deepEqual(git(f.platform, "tag").split("\n").sort(), ["legacy/config/1.0.0", "legacy/config/1.1.0", "legacy/switch/1.0.0"]);
  assert.equal(git(f.platform, "status", "--porcelain"), "", "the worktree follows HEAD");
  assert.match(git(f.platform, "log", "--follow", "--format=%s", "--", "apps/agent-config/src/cli.ts"), /^config$/m);
  assert.doesNotMatch(r.stdout, /left at the old root/, "agent-config leaves nothing at its old root");
  assert.match(r.stdout, /config: inert below apps\/agent-config: \.github\/dependabot\.yml, \.github\/workflows\/ci\.yml/);
  assert.match(r.stdout, /config: ported to the root, re-run node scripts\/port-config-workflows\.mjs --write: \.github\/workflows\/ci\.yml/);

  const manifest = JSON.parse(git(f.platform, "show", `HEAD:${MANIFEST}`));
  assert.equal(manifest.oldTip, git(f.ac, "rev-parse", "main"));
  assert.equal(manifest.sourceFiles, 13);
  assert.deepEqual(manifest.stripped, []);
  assert.deepEqual(manifest.dropped, []);
  assert.equal(manifest.files, 13);
  assert.deepEqual(manifest.platformFiles, ["project.json"]);
});

test("--line config touches neither old line", () => {
  const f = configFixture();
  const r = syncConfig(f);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(files(f.platform, "HEAD", "apps/agent-switch").length, 0);
  assert.equal(files(f.platform, "HEAD", "apps/agent-nexus").length, 0);
  assert.ok(files(f.platform, "HEAD", "apps/agent-config").length > 0);
  assert.deepEqual(git(f.platform, "tag").split("\n").sort(), ["legacy/config/1.0.0", "legacy/config/1.1.0"]);
});

test("catch-up of the second source brings its commits into its module only", () => {
  const f = configFixture();
  assert.equal(sync(f).status, 0);
  assert.equal(syncConfig(f).status, 0);
  commit(f.ac, "later config work", { "src/cli.ts": body("cli") + "more\n", "agents/evidence/later.md": "later\n", ".github/workflows/ci.yml": "config ci 2\n" });
  git(f.ac, "tag", "1.2.0");
  const before = git(f.platform, "rev-parse", "HEAD");

  const r = syncConfig(f);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.deepEqual(git(f.platform, "diff", "--name-only", before, "HEAD").split("\n"), [
    "apps/agent-config/.github/workflows/ci.yml",
    "apps/agent-config/agents/evidence/later.md",
    "apps/agent-config/src/cli.ts",
    MANIFEST,
  ]);
  assert.doesNotMatch(r.stdout, /port by hand/);
  assert.match(r.stdout, /config: ported to the root, re-run node scripts\/port-config-workflows\.mjs --write: \.github\/workflows\/ci\.yml/);
  assert.ok(git(f.platform, "tag").split("\n").includes("legacy/config/1.2.0"));
  const manifest = JSON.parse(fs.readFileSync(path.join(f.platform, MANIFEST), "utf8"));
  assert.equal(manifest.oldTip, git(f.ac, "rev-parse", "main"));
  assert.equal(manifest.files, 14);
  assert.equal(syncConfig(f, "--check").status, 0);
  assert.equal(sync(f, "--check").status, 0, "the old lines are still complete");
});

test("in a fresh clone a line finds its own moved commits, not another line's of the same branch name", () => {
  const f = configFixture();
  assert.equal(sync(f).status, 0);
  assert.equal(syncConfig(f).status, 0);
  git(f.platform, "branch", "-D", "line/switch", "line/nexus", "line/config");
  const head = git(f.platform, "rev-parse", "HEAD");
  assert.equal(syncConfig(f).status, 0, "nothing new");
  assert.equal(sync(f).status, 0, "nothing new");
  assert.equal(git(f.platform, "rev-parse", "HEAD"), head);

  git(f.platform, "branch", "-D", "line/switch", "line/nexus", "line/config");
  commit(f.ac, "later config work", { "src/later.ts": body("later") });
  commit(f.old, "later main work", { "src/main-only.ts": body("main-only") + "more\n" });
  const before = git(f.platform, "rev-parse", "HEAD");
  const r = syncConfig(f);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.deepEqual(git(f.platform, "diff", "--name-only", before, "HEAD").split("\n"), ["apps/agent-config/src/later.ts", MANIFEST]);
  assert.equal(sync(f).status, 0);
  assert.match(fs.readFileSync(path.join(f.platform, "apps/agent-switch/src/main-only.ts"), "utf8"), /more/);
  assert.equal(files(f.platform, "HEAD", "apps/agent-switch/src/later.ts").length, 0);
});

test("--check of the second source fails while one of its commits is missing here", () => {
  const f = configFixture();
  assert.equal(syncConfig(f).status, 0);
  commit(f.ac, "not yet synced", { "src/x.ts": body("x") });
  const r = syncConfig(f, "--check");
  assert.equal(r.status, 1);
  assert.match(r.stdout, /config: 1 commit\(s\) of main missing here/);
});

test("an unknown line is refused", () => {
  const f = configFixture();
  const r = spawnSync(process.execPath, [SCRIPT, "--line", "nope", "--source", f.ac], { cwd: f.platform, env: ENV, encoding: "utf8" });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /unknown line nope/);
});

test("the platform's project file must exist before the second source is imported", () => {
  const f = configFixture();
  git(f.platform, "rm", "-q", OVERLAY);
  git(f.platform, "commit", "-q", "-m", "no project file");
  const r = syncConfig(f);
  assert.equal(r.status, 1);
  assert.match(r.stderr, new RegExp(OVERLAY.replace(/[/.]/g, "\\$&")));
  assert.equal(files(f.platform, "HEAD", "apps/agent-config").length, 0);
});

test("the parity check passes on an import and names a lost or an extra file", async () => {
  const { checkParity } = await import("../scripts/import-parity.mjs");
  const { LINES } = await import("../scripts/sync-line.mjs");
  const line = LINES.find((l) => l.id === "config");
  const f = configFixture();
  assert.equal(checkParity(f.platform, line), null, "nothing to check before the import");
  commit(f.platform, "agent-config keeps its agents tree", { ".gitignore": fs.readFileSync(path.join(f.platform, ".gitignore"), "utf8") + "!/apps/agent-config/agents/**\n" });
  assert.equal(syncConfig(f).status, 0);
  assert.deepEqual(checkParity(f.platform, line), []);

  git(f.platform, "rm", "-q", "apps/agent-config/agents/evidence/run.md");
  commit(f.platform, "a platform edit inside the module", { "apps/agent-config/src/platform.ts": "x\n" });
  const problems = checkParity(f.platform, line).join("\n");
  assert.match(problems, /missing here: apps\/agent-config\/agents\/evidence\/run\.md/);
  assert.match(problems, /not in the source: apps\/agent-config\/src\/platform\.ts/);
});

test("the parity check names tracked files the ignore rules here would drop", async () => {
  const { checkParity } = await import("../scripts/import-parity.mjs");
  const { LINES } = await import("../scripts/sync-line.mjs");
  const f = configFixture();
  assert.equal(syncConfig(f).status, 0);
  assert.match(checkParity(f.platform, LINES.find((l) => l.id === "config")).join("\n"), /4 tracked file\(s\) the ignore rules here would drop/);
});
