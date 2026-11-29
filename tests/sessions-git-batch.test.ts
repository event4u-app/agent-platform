import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

// ROOT is read at import: give this process its own home before loading anything.
const home = fs.mkdtempSync(path.join(os.tmpdir(), "asw-gitb-"));
process.env.AGENT_SWITCH_HOME = home;

const { sessionsWithGit } = await import("../src/commands/pr.js");
const { resetGitMemo, setGitMissPolicy, refreshGitMemo, GIT_MEMO_EVICT_ROUNDS } = await import("../src/commands/sessions.js");
const { gitFacts } = await import("../src/git-facts.js");
const { parseLsofCwds, pidCwds } = await import("../src/sessions.js");

const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, stdio: "ignore" });

/** A git repo on branch `main` with one commit. */
function repo(): string {
  // .native: Windows hands out the temp folder as an 8.3 short name (RUNNER~1); the code under test sees the long one.
  const d = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "asw-gitb-repo-")));
  git(d, "init", "-q", "-b", "main");
  git(d, "-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "--allow-empty", "-m", "c");
  return d;
}

/** A Claude profile with one live session, run by `pid`, named in the registry. */
function liveProfile(name: string, pid: number, id: string): void {
  const cfg = path.join(home, "claude", name, "config");
  const proj = path.join(cfg, "projects", "-tmp-proj");
  fs.mkdirSync(proj, { recursive: true });
  fs.writeFileSync(path.join(cfg, ".claude.json"), "{}");
  fs.writeFileSync(path.join(proj, `${id}.jsonl`), JSON.stringify({ type: "user", sessionId: id, cwd: "/tmp/proj", message: { role: "user", content: "hi" } }) + "\n");
  fs.mkdirSync(path.join(cfg, "sessions"));
  fs.writeFileSync(path.join(cfg, "sessions", `${pid}.json`), JSON.stringify({ pid, sessionId: id, cwd: "/tmp/proj" }));
}

const a = repo();
const b = repo();
liveProfile("one", process.pid, "1111aaaa-0000-4000-8000-000000000001");
liveProfile("two", process.ppid, "2222bbbb-0000-4000-8000-000000000002");

test("parseLsofCwds reads every pid's cwd from one lsof -Fpn listing", () => {
  const out = "p101\nfcwd\nn/Users/a/one\np202\nfcwd\nn/Users/b/with space\n";
  assert.deepEqual([...parseLsofCwds(out)], [[101, "/Users/a/one"], [202, "/Users/b/with space"]]);
  assert.deepEqual([...parseLsofCwds("")], []);
});

// Windows has no way to read another process's working folder: pidCwd answers null there by design.
test("pidCwds: a pid that is gone does not cost the live ones their folder", { skip: process.platform === "win32" }, () => {
  const gone = 2 ** 22 - 7; // above macOS's pid range
  const cwds = pidCwds([process.pid, gone]);
  assert.equal(fs.realpathSync(cwds.get(process.pid)!), fs.realpathSync(process.cwd()));
  assert.equal(cwds.has(gone), false);
});

test("one lookup for the working folders of every live session, across accounts", () => {
  const asked: number[][] = [];
  const cwds = new Map([[process.pid, a], [process.ppid, b]]);
  const rows = sessionsWithGit(10, (pids) => (asked.push([...pids]), cwds));
  assert.equal(asked.length, 1, "asked once per round, not once per session");
  assert.deepEqual(asked[0].sort(), [process.pid, process.ppid].sort());
  const byPid = new Map(rows.map((r) => [r.row.pid, r.git]));
  assert.equal(byPid.get(process.pid)?.cwd, a);
  assert.equal(byPid.get(process.pid)?.cwdSource, "process");
  assert.equal(byPid.get(process.ppid)?.toplevel, b);
});

test("git facts are read again after a reset; without one a run keeps its first answer", () => {
  const cwds = new Map([[process.pid, a], [process.ppid, b]]);
  const branchOf = () => sessionsWithGit(10, () => cwds).find((r) => r.row.pid === process.pid)?.git?.branch;
  resetGitMemo();
  assert.equal(branchOf(), "main");
  git(a, "checkout", "-q", "-b", "feature");
  assert.equal(branchOf(), "main", "one run asks git once per folder");
  resetGitMemo();
  assert.equal(branchOf(), "feature");
});

/** The daemon's mode, for one test; the CLI's mode again afterwards. */
async function inDaemonMode(fn: () => Promise<void>): Promise<void> {
  resetGitMemo();
  setGitMissPolicy("defer");
  try {
    await fn();
  } finally {
    setGitMissPolicy("sync");
    resetGitMemo();
  }
}

const daemonGit = () => sessionsWithGit(10, () => new Map([[process.pid, a], [process.ppid, b]])).find((r) => r.row.pid === process.pid)?.git ?? null;

test("daemon mode: a folder seen for the first time runs no git now, and has facts after the miss refresh", () =>
  inDaemonMode(async () => {
    assert.equal(daemonGit(), null, "a miss answers null instead of running git on the loop");
    await refreshGitMemo({ onlyMisses: true });
    assert.equal(daemonGit()?.toplevel, a);
  }));

test("daemon mode: the refresh reads branch and HEAD again, so a checkout shows from the next round", () =>
  inDaemonMode(async () => {
    git(a, "checkout", "-q", "-B", "main");
    daemonGit();
    await refreshGitMemo({ onlyMisses: true });
    assert.equal(daemonGit()?.branch, "main");
    git(a, "checkout", "-q", "-B", "round-two");
    assert.equal(daemonGit()?.branch, "main", "between refreshes the memo answers");
    await refreshGitMemo();
    assert.equal(daemonGit()?.branch, "round-two");
    git(a, "checkout", "-q", "main");
  }));

test("daemon mode: a refresh that gets no answer drops the facts; it never keeps an old HEAD", () =>
  inDaemonMode(async () => {
    daemonGit();
    await refreshGitMemo({ onlyMisses: true });
    assert.ok(daemonGit()?.headSha);
    await refreshGitMemo({ factsOf: async () => null });
    assert.equal(daemonGit(), null, "the session is skipped this round");
    await refreshGitMemo();
    assert.equal(daemonGit()?.toplevel, a, "and read again on the next round");
  }));

test("daemon mode: a second refresh while one runs waits for it instead of starting more git", () =>
  inDaemonMode(async () => {
    daemonGit();
    let calls = 0;
    const factsOf = async (cwd: string) => (calls++, gitFacts(cwd));
    const first = refreshGitMemo({ onlyMisses: true, factsOf });
    const second = refreshGitMemo({ onlyMisses: true, factsOf });
    assert.equal(first, second);
    await first;
    assert.equal(calls, 2, "one read per folder (a and b), not one per call");
  }));

test("daemon mode: a folder no session works in any more is forgotten after a number of rounds", () =>
  inDaemonMode(async () => {
    daemonGit();
    const factsOf = async (cwd: string) => gitFacts(cwd);
    await refreshGitMemo({ onlyMisses: true, factsOf });
    assert.ok(daemonGit());
    for (let i = 0; i <= GIT_MEMO_EVICT_ROUNDS; i++) await refreshGitMemo({ factsOf });
    assert.equal(daemonGit(), null, "evicted: a miss again");
  }));

test("daemon mode: the refresh skips the untracked-file scan the daemon never reads", () =>
  inDaemonMode(async () => {
    const extra = path.join(a, "untracked.txt");
    fs.writeFileSync(extra, "x");
    try {
      daemonGit();
      await refreshGitMemo({ onlyMisses: true });
      assert.equal(daemonGit()?.changed, 0);
      assert.equal(gitFacts(a)?.changed, 1, "the CLI still counts it");
    } finally {
      fs.rmSync(extra);
    }
  }));
