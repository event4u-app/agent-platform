// The base agent-config's diff-scoped gates measure from (4.5): a pull request
// that carries a sync-line join is measured from the previous import, every
// other one as before. Proven on a throw-away platform and AC repository.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { commitBase, resolve } from "../scripts/config-diff-base.mjs";

const SCRIPTS = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "scripts");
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

function commit(repo, message, files) {
  for (const [file, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
    fs.writeFileSync(path.join(repo, file), text);
  }
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", message);
  return git(repo, "rev-parse", "HEAD");
}

const sync = (f) => {
  const r = spawnSync(process.execPath, [path.join(SCRIPTS, "sync-line.mjs"), "--line", "config", "--source", f.ac], { cwd: f.platform, env: ENV, encoding: "utf8" });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  return git(f.platform, "rev-parse", "HEAD");
};

/** A platform without agent-config, and an AC repository with two commits. */
function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "config-diff-base-"));
  const platform = path.join(root, "platform");
  const ac = path.join(root, "ac");
  for (const d of [platform, ac]) {
    fs.mkdirSync(d);
    git(d, "init", "-q", "-b", "main");
  }
  commit(ac, "feat: config", { "src/cli.ts": "cli\n", "package.json": '{ "name": "@x/config" }\n', ".github/workflows/ci.yml": "ci\n" });
  commit(ac, "feat: more", { "src/more.ts": "more\n" });
  const before = commit(platform, "chore: the platform", {
    "README.md": "platform\n",
    "scripts/import/agent-config.project.json": '{ "name": "agent-config" }\n',
  });
  return { root, platform, ac, before };
}

const relDiff = (repo, base) => git(path.join(repo, "apps/agent-config"), "diff", "--relative", "--name-only", `${base}...HEAD`).split("\n").filter(Boolean);

test("a pull request that is not about agent-config: n/a", () => {
  const f = fixture();
  const head = commit(f.platform, "docs: more", { "README.md": "platform 2\n" });
  assert.equal(resolve(f.platform, f.before, head).kind, "n/a");
});

test("the first import is measured from the moved old tip: only the platform's own files under apps/agent-config count", () => {
  const f = fixture();
  const head = sync(f);
  const r = resolve(f.platform, f.before, head);
  assert.equal(r.kind, "first-import");
  assert.equal(git(f.platform, "log", "-1", "--format=%(trailers:key=Old-Tip,valueonly)", r.base), git(f.ac, "rev-parse", "main"));
  assert.deepEqual(relDiff(f.platform, r.base), ["project.json"]);
  assert.ok(relDiff(f.platform, f.before).length > 3, "against the real base the whole import counts");
});

test("a catch-up is measured from the join of the previous old tip: what AC changed since, nothing older", () => {
  const f = fixture();
  const joined = sync(f);
  commit(f.ac, "feat: later", { "src/later.ts": "later\n" });
  const head = sync(f);
  const r = resolve(f.platform, joined, head);
  assert.equal(r.kind, "catch-up");
  assert.equal(r.base, joined);
  assert.deepEqual(relDiff(f.platform, r.base), ["src/later.ts"]);
});

const subjects = (repo, base, head) => git(repo, "log", "--no-merges", "--format=%s", `${base}..${head}`).split("\n").filter(Boolean);

test("the commit range of a join leaves out AC's own history and keeps the platform's commits", () => {
  const f = fixture();
  const joined = sync(f);
  const first = resolve(f.platform, f.before, joined);
  assert.ok(subjects(f.platform, f.before, joined).includes("feat: config"), "against the plain base AC's history is in the range");
  const firstRange = subjects(f.platform, commitBase(f.platform, f.before, first.tip), joined);
  assert.deepEqual(firstRange.filter((s) => s.startsWith("feat:")), []);
  assert.ok(firstRange.length >= 1, "the import's own move commit stays in the range");
  commit(f.ac, "feat: later", { "src/later.ts": "later\n" });
  const head = commit(f.platform, "fix: a platform edit", { "README.md": "platform 3\n" }) && sync(f);
  const r = resolve(f.platform, joined, head);
  assert.equal(r.kind, "catch-up");
  const range = subjects(f.platform, commitBase(f.platform, joined, r.tip), head);
  assert.ok(range.includes("fix: a platform edit"));
  assert.ok(!range.includes("feat: later"), "the caught-up AC commit is AC's, not the pull request's");
});

test("an ordinary agent-config pull request keeps its merge base", () => {
  const f = fixture();
  const joined = sync(f);
  git(f.platform, "switch", "-q", "-c", "edit");
  const head = commit(f.platform, "fix: an edit", { "apps/agent-config/src/cli.ts": "cli 2\n" });
  assert.deepEqual(resolve(f.platform, joined, head), { kind: "ordinary", base: joined });
});

test("--pin points origin/main at the base and keeps it there across a fetch", () => {
  const f = fixture();
  const remote = path.join(f.root, "remote.git");
  git(f.root, "init", "-q", "--bare", remote);
  git(f.platform, "push", "-q", remote, "main");
  git(f.platform, "remote", "add", "origin", remote);
  git(f.platform, "fetch", "-q", "origin");
  const head = sync(f);
  const ghEnv = path.join(f.root, "env");
  const ghPath = path.join(f.root, "path");
  const run = spawnSync(process.execPath, [path.join(SCRIPTS, "config-diff-base.mjs"), "--base", f.before, "--pin", "--branch", "main"], {
    cwd: f.platform,
    env: { ...ENV, GITHUB_ENV: ghEnv, GITHUB_PATH: ghPath, RUNNER_TEMP: f.root },
    encoding: "utf8",
  });
  assert.equal(run.status, 0, run.stderr);
  const base = resolve(f.platform, f.before, head).base;
  assert.equal(git(f.platform, "rev-parse", "origin/main"), base);
  assert.match(fs.readFileSync(ghEnv, "utf8"), new RegExp(`^CONFIG_DIFF_BASE=${base}\nRATCHET_BASE_REF=${base}\nCONFIG_COMMIT_BASE=[0-9a-f]{40}\n$`));
  const shimDir = fs.readFileSync(ghPath, "utf8").trim();
  const fetched = spawnSync("git", ["fetch", "-q", "origin", "+refs/heads/main:refs/remotes/origin/main"], {
    cwd: f.platform,
    env: { ...ENV, PATH: `${shimDir}${path.delimiter}${process.env.PATH}` },
    encoding: "utf8",
  });
  assert.equal(fetched.status, 0, fetched.stderr);
  assert.equal(git(f.platform, "rev-parse", "origin/main"), base, "a gate's own fetch does not take the base back");
});

test("an ordinary pull request pins nothing", () => {
  const f = fixture();
  const joined = sync(f);
  const ghEnv = path.join(f.root, "env");
  const run = spawnSync(process.execPath, [path.join(SCRIPTS, "config-diff-base.mjs"), "--base", joined, "--pin"], {
    cwd: f.platform,
    env: { ...ENV, GITHUB_ENV: ghEnv, RUNNER_TEMP: f.root },
    encoding: "utf8",
  });
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /kind=ordinary/);
  assert.equal(fs.existsSync(ghEnv), false);
});
