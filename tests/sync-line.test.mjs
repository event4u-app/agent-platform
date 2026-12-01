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
