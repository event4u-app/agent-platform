import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { canonical, gitFacts, gitFactsAsync, gitFactsWith, parseStatusV2, pathKey, stripCredentials, type GitCmd, type GitRun } from "../src/git-facts.js";

test("parseStatusV2 reads branch, head, ahead/behind and counts every kind of change", () => {
  const out = [
    "# branch.oid 1234567890abcdef1234567890abcdef12345678",
    "# branch.head feat/x",
    "# branch.upstream origin/feat/x",
    "# branch.ab +2 -1",
    "1 .M N... 100644 100644 100644 a b src/a.ts",
    "2 R. N... 100644 100644 100644 a b R100 src/new.ts\tsrc/old.ts",
    "u UU N... 100644 100644 100644 100644 a b c conflict.ts",
    "? notes.txt",
    "",
  ].join("\n");
  assert.deepEqual(parseStatusV2(out), { branch: "feat/x", headSha: "1234567890abcdef1234567890abcdef12345678", dirty: true, changed: 4, ahead: 2, behind: 1, upstream: "origin/feat/x" });
  assert.deepEqual(parseStatusV2("# branch.oid (initial)\n# branch.head (detached)\n"), { branch: null, headSha: null, dirty: false, changed: 0, ahead: null, behind: null, upstream: null });
});

test("stripCredentials removes user and token from a remote URL", () => {
  assert.equal(stripCredentials("https://user:ghp_secret@github.com/o/r.git"), "https://github.com/o/r.git");
  assert.equal(stripCredentials("git@github.com:o/r.git"), "git@github.com:o/r.git");
  assert.equal(stripCredentials("https://github.com/o/r"), "https://github.com/o/r");
});

const g = (cwd: string, ...args: string[]) => execFileSync("git", ["-C", cwd, "-c", "user.name=t", "-c", "user.email=t@t", ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });

test("gitFacts on a real repo, a linked worktree, a non-repo; a change shows without staleness", () => {
  const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "asw-git-")));
  const origin = path.join(base, "origin.git");
  g(base, "init", "-q", "--bare", origin);
  const repo = path.join(base, "repo");
  g(base, "clone", "-q", origin, repo);
  fs.writeFileSync(path.join(repo, "a.txt"), "1");
  g(repo, "add", ".");
  g(repo, "commit", "-qm", "one");
  g(repo, "push", "-q", "-u", "origin", "HEAD:main");
  g(repo, "branch", "-q", "-u", "origin/main");
  fs.writeFileSync(path.join(repo, "a.txt"), "2");
  g(repo, "commit", "-qam", "two");

  const f = gitFacts(path.join(repo))!;
  assert.equal(f.toplevel, repo);
  assert.ok(f.branch === "main" || f.branch === "master", f.branch!);
  assert.deepEqual([f.ahead, f.behind, f.dirty, f.worktree], [1, 0, false, false]);
  assert.equal(f.remote, origin);

  fs.writeFileSync(path.join(repo, "b.txt"), "new"); // untracked: no index or HEAD change
  const dirty = gitFacts(repo)!;
  assert.deepEqual([dirty.dirty, dirty.changed], [true, 1], "seen at once");

  const wt = path.join(base, "wt");
  g(repo, "worktree", "add", "-q", "-b", "side", wt);
  const w = gitFacts(path.join(wt))!;
  assert.deepEqual([w.branch, w.worktree, w.toplevel], ["side", true, wt]);

  assert.equal(gitFacts(base), null, "not a repo: null");
  assert.equal(gitFacts(path.join(base, "missing")), null);
});

test("gitFacts through a second spelling of the same folder (a symlink here, an 8.3 short name on Windows): still the main checkout, at its real path", () => {
  const real = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "gf-alias-")));
  const link = path.join(fs.realpathSync.native(os.tmpdir()), `gf-link-${process.pid}`);
  try {
    execFileSync("git", ["-C", real, "init", "-q", "-b", "main"]);
    fs.symlinkSync(real, link, "dir");
    const f = gitFacts(link)!;
    assert.equal(f.worktree, false, "the main checkout is not a linked worktree");
    assert.equal(f.toplevel, real);
  } finally {
    fs.rmSync(link, { force: true });
    fs.rmSync(real, { recursive: true, force: true });
  }
});

test("repoRoot is the main checkout's root for the main checkout, a worktree outside the repository folder and one under .claude/worktrees", () => {
  const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "gf-root-")));
  try {
    const repo = path.join(base, "repo");
    fs.mkdirSync(repo);
    g(repo, "init", "-q", "-b", "main");
    fs.writeFileSync(path.join(repo, "a.txt"), "1");
    g(repo, "add", ".");
    g(repo, "commit", "-qm", "one");
    const outside = path.join(base, "repo-wt", "feature");
    g(repo, "worktree", "add", "-q", "-b", "feature", outside);
    const inside = path.join(repo, ".claude", "worktrees", "x");
    g(repo, "worktree", "add", "-q", "-b", "x", inside);

    const main = gitFacts(repo)!;
    assert.deepEqual([main.repoRoot, main.worktree], [repo, false]);
    const o = gitFacts(outside)!;
    assert.deepEqual([o.repoRoot, o.toplevel, o.worktree], [repo, outside, true]);
    const i = gitFacts(path.join(inside))!;
    assert.deepEqual([i.repoRoot, i.toplevel, i.worktree], [repo, inside, true]);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test("the sync and the async driver read the same facts from one repo", async () => {
  const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "gf-drv-")));
  try {
    const origin = path.join(base, "origin.git");
    g(base, "init", "-q", "--bare", origin);
    const repo = path.join(base, "repo");
    g(base, "clone", "-q", origin, repo);
    fs.writeFileSync(path.join(repo, "a.txt"), "1");
    g(repo, "add", ".");
    g(repo, "commit", "-qm", "one");
    g(repo, "push", "-q", "-u", "origin", "HEAD:main");
    fs.writeFileSync(path.join(repo, "new.txt"), "x");
    const wt = path.join(base, "wt");
    g(repo, "worktree", "add", "-q", "-b", "side", wt);
    for (const dir of [repo, wt, base, path.join(base, "missing")]) {
      for (const untracked of ["normal", "no"] as const) {
        assert.deepEqual(await gitFactsAsync(dir, { untracked }), gitFacts(dir, undefined, { untracked }), `${dir} ${untracked}`);
      }
    }
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test("untracked: no leaves new files out of the count; normal counts them", () => {
  const repo = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "gf-untr-")));
  try {
    g(repo, "init", "-q", "-b", "main");
    g(repo, "commit", "-q", "--allow-empty", "-m", "c");
    fs.writeFileSync(path.join(repo, "new.txt"), "x");
    assert.deepEqual([gitFacts(repo)!.changed, gitFacts(repo)!.dirty], [1, true]);
    assert.deepEqual([gitFacts(repo, undefined, { untracked: "no" })!.changed, gitFacts(repo, undefined, { untracked: "no" })!.dirty], [0, false]);
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
  }
});

test("a git config that timed out is asked again next time; a remote that has no URL is remembered", () => {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "gf-remote-")));
  try {
    const status = "# branch.oid 1234567\n# branch.head main\n# branch.upstream origin/main\n# branch.ab +0 -0\n";
    const runner = (config: GitRun) => {
      const asked: GitCmd[] = [];
      const run = (c: GitCmd): GitRun => {
        asked.push(c);
        if (c.args[0] === "rev-parse") return { status: 0, stdout: `${dir}\n${dir}/.git\n${dir}/.git\n` };
        if (c.args[0] === "status") return { status: 0, stdout: status };
        return config;
      };
      return { asked, run, configCalls: () => asked.filter((c) => c.args[0] === "config").length };
    };
    const timedOut = runner(null);
    assert.equal(gitFactsWith(dir, timedOut.run)!.remote, null);
    assert.equal(gitFactsWith(dir, timedOut.run)!.remote, null);
    assert.equal(timedOut.configCalls(), 2, "a timeout is not an answer: ask again");

    const answered = runner({ status: 0, stdout: "https://u:t@github.com/o/r.git\n" });
    assert.equal(gitFactsWith(dir, answered.run)!.remote, "https://github.com/o/r.git");
    assert.equal(gitFactsWith(dir, answered.run)!.remote, "https://github.com/o/r.git");
    assert.equal(answered.configCalls(), 1, "a real answer is cached");

    const fresh = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "gf-remote2-")));
    try {
      const noUrl = (c: GitCmd): GitRun => c.args[0] === "rev-parse" ? { status: 0, stdout: `${fresh}\n${fresh}/.git\n${fresh}/.git\n` } : c.args[0] === "status" ? { status: 0, stdout: status } : { status: 1, stdout: "" };
      let calls = 0;
      const counted = (c: GitCmd) => (c.args[0] === "config" && calls++, noUrl(c));
      assert.equal(gitFactsWith(fresh, counted)!.remote, null);
      assert.equal(gitFactsWith(fresh, counted)!.remote, null);
      assert.equal(calls, 1, "exit 1 means no URL is set: that is an answer");
    } finally {
      fs.rmSync(fresh, { recursive: true, force: true });
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("the upstream remote's default branch is read from its HEAD and remembered; a timeout is asked again", () => {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "gf-default-")));
  try {
    const status = (branch: string, upstream: string | null) => `# branch.oid 1234567\n# branch.head ${branch}\n${upstream ? `# branch.upstream ${upstream}\n# branch.ab +2 -0\n` : ""}`;
    const runner = (head: GitRun, st: string) => {
      const asked: GitCmd[] = [];
      const run = (c: GitCmd): GitRun => {
        asked.push(c);
        if (c.args[0] === "rev-parse") return { status: 0, stdout: `${dir}\n${dir}/.git\n${dir}/.git\n` };
        if (c.args[0] === "status") return { status: 0, stdout: st };
        if (c.args[0] === "symbolic-ref") return head;
        return { status: 0, stdout: "git@github.com:o/r.git\n" };
      };
      return { run, headCalls: () => asked.filter((c) => c.args[0] === "symbolic-ref").length, asked };
    };
    const onMain = runner({ status: 0, stdout: "origin/develop\n" }, status("main", "origin/main"));
    assert.equal(gitFactsWith(dir, onMain.run)!.defaultBranch, "develop");
    assert.deepEqual(onMain.asked.find((c) => c.args[0] === "symbolic-ref")!.args, ["symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"]);
    assert.equal(gitFactsWith(dir, onMain.run)!.defaultBranch, "develop");
    assert.equal(onMain.headCalls(), 1, "an answer is remembered");

    const timedOut = runner(null, status("feat", "upstream/feat"));
    assert.equal(gitFactsWith(dir, timedOut.run)!.defaultBranch, null);
    assert.equal(gitFactsWith(dir, timedOut.run)!.defaultBranch, null);
    assert.equal(timedOut.headCalls(), 2, "a timeout is not an answer: ask again");

    const unset = runner({ status: 1, stdout: "" }, status("feat", "fork/feat"));
    assert.equal(gitFactsWith(dir, unset.run)!.defaultBranch, null, "no HEAD on the remote: none");

    const local = runner({ status: 0, stdout: "origin/main\n" }, status("feat", null));
    assert.equal(gitFactsWith(dir, local.run)!.defaultBranch, null, "no upstream: no remote to ask");
    assert.equal(local.headCalls(), 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("a rev-parse or status that does not answer gives null, never a guess", () => {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "gf-null-")));
  try {
    assert.equal(gitFactsWith(dir, () => null), null);
    assert.equal(gitFactsWith(dir, (c) => (c.args[0] === "rev-parse" ? { status: 0, stdout: `${dir}\n${dir}/.git\n${dir}/.git\n` } : null)), null);
    assert.equal(gitFactsWith(dir, () => ({ status: 128, stdout: "" })), null, "not a repo");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("canonical: a path not on disk resolves through its nearest folder that is, so another spelling of that folder (a link; on Windows a short name) gives one answer", () => {
  const real = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "asw-canon-")));
  const alias = `${real}-alias`;
  fs.symlinkSync(real, alias, "junction");
  assert.equal(canonical(path.join(alias, "no", "such", "file.txt")), path.join(real, "no", "such", "file.txt"));
  assert.equal(canonical(alias), real);
});

test("pathKey: on Windows without case and with either separator (git prints C:/…, the system C:\\…); elsewhere as written", () => {
  assert.equal(pathKey("C:/Users/Runner/app", "win32"), pathKey("c:\\users\\runner\\app", "win32"));
  assert.notEqual(pathKey("/Users/Runner/app", "linux"), pathKey("/users/runner/app", "linux"));
  assert.equal(pathKey("/a\\b", "linux"), "/a\\b");
});
