// 3.1: the resume preflight's decision, moved from Agent Nexus' src/resume.ts.
// The git probe and the path rules are the host's; Nexus' tests/resume.test.ts
// keeps testing its real probe and node:path. Here the path rules are given, so
// both spellings are pinned.
import assert from "node:assert/strict";
import * as path from "node:path";
import { test } from "node:test";

import { codexResumeCommand, preflight as core, shellLine } from "../src/index.ts";

const preflight = (i, git, paths = path.posix) => core(i, git, paths);

const probe = (over = {}) => ({
  exists: () => over.exists ?? true,
  branchExists: () => over.branchExists ?? true,
  commitReachable: () => over.commitReachable ?? true,
  dirty: () => over.dirty ?? false,
});
const input = (over = {}) => ({
  sessionId: "7f3c2a91-4b1e",
  account: "work",
  cwd: "/code/app",
  branch: "feat/x",
  headSha: "abc1234",
  worktree: false,
  how: "continue",
  briefPath: "/cfg/handoff/7f3c2a91-4b1e.md",
  account_ready: { signedIn: true, tightestPct: 40 },
  ...over,
});

test("all clear: resume where it ran, with the exact command", () => {
  const p = preflight(input(), probe());
  assert.equal(p.target, "same_cwd");
  assert.ok(p.checks.every((c) => c.ok));
  assert.deepEqual(p.commands, [["agent-nexus", "run", "work", "--cwd", "/code/app", "--", "--resume", "7f3c2a91-4b1e"]]);
});

test("branch gone but commit reachable, or the checkout dirty: a new worktree at the last commit", () => {
  for (const over of [{ branchExists: false }, { dirty: true }]) {
    const p = preflight(input(), probe(over));
    assert.equal(p.target, "new_worktree");
    assert.match(p.suggestion, /new worktree at the session's last commit/);
    // A sibling of the checkout, joined by the host's path rules.
    const wt = "/code/app-resume-7f3c2a91";
    assert.deepEqual(p.commands[0], ["git", "-C", "/code/app", "worktree", "add", "--detach", wt, "abc1234"]);
    assert.deepEqual(p.commands[1].slice(0, 5), ["agent-nexus", "run", "work", "--cwd", wt]);
  }
  const lost = preflight(input(), probe({ branchExists: false, commitReachable: false }));
  assert.equal(lost.target, "same_cwd", "no commit to start a worktree from");
  assert.ok(lost.checks.some((c) => !c.ok && /commit/.test(c.text)));
});

test("a session that worked in a tree resumes in that tree, changes and all — no second tree is made (2.3, W6)", () => {
  const tree = "/code/app/.worktrees/fix-login-a1b2";
  for (const over of [{}, { dirty: true }]) {
    const p = preflight(input({ cwd: tree, branch: "worktree-fix-login-a1b2", worktree: true }), probe(over));
    assert.equal(p.target, "worktree");
    assert.equal(p.cwd, tree);
    assert.ok(!p.commands.some((c) => c.includes("worktree") && c.includes("add")), "no git worktree add");
    const run = p.commands.find((c) => c[1] === "run");
    assert.deepEqual(run.slice(0, 5), ["agent-nexus", "run", "work", "--cwd", tree]);
  }
});

test("the four ways: continue, fork, other account, new with brief", () => {
  assert.deepEqual(preflight(input({ how: "fork" }), probe()).commands.at(-1).slice(-3), ["--resume", "7f3c2a91-4b1e", "--fork-session"]);
  assert.deepEqual(preflight(input({ how: "account", toAccount: "side" }), probe()).commands, [["agent-nexus", "takeover", "7f3c2a91-4b1e", "--to", "side"]]);
  assert.deepEqual(preflight(input({ how: "brief", toAccount: "side" }), probe()).commands.map((c) => c.slice(0, 3)), [["agent-nexus", "handoff", "extract"], ["agent-nexus", "handoff", "seed"]]);
});

test("the account check says signed out or how full it is; a gone folder is said in words", () => {
  assert.match(preflight(input({ account_ready: { signedIn: false, tightestPct: null } }), probe()).checks.at(-1).text, /not signed in/);
  assert.match(preflight(input(), probe()).checks.at(-1).text, /40% of its tightest window/);
  const gone = preflight(input(), probe({ exists: false }));
  assert.equal(gone.checks[0].ok, false);
  assert.match(gone.suggestion, /folder is gone/);
});

test("shellLine quotes only what needs it", () => {
  assert.equal(shellLine(["agent-nexus", "run", "work", "--", "--resume", "id"]), "agent-nexus run work -- --resume id");
  assert.equal(shellLine(["git", "-C", "/my repo/it's"]), "git -C '/my repo/it'\\''s'");
});

test("the new worktree is joined by the host's path rules: a Windows checkout gets a Windows sibling", () => {
  const p = preflight(input({ cwd: "C:\\code\\app" }), probe({ dirty: true }), path.win32);
  assert.equal(p.target, "new_worktree");
  assert.equal(p.cwd, "C:\\code\\app-resume-7f3c2a91");
  assert.deepEqual(p.commands[0].slice(-2), ["C:\\code\\app-resume-7f3c2a91", "abc1234"]);
});

test("a Codex session resumes as it is: `codex resume <id>` on its own account, in its own folder", () => {
  assert.deepEqual(codexResumeCommand("main", "01a1a070-0000-4000-8000-000000000001", "/code/app"), ["agent-nexus", "run", "--provider", "codex", "main", "--cwd", "/code/app", "--", "resume", "01a1a070-0000-4000-8000-000000000001"]);
  assert.deepEqual(codexResumeCommand("main", "01a1a070", null), ["agent-nexus", "run", "--provider", "codex", "main", "--", "resume", "01a1a070"], "no folder known: where the command runs");
});

test("another account moves the session as it is: no worktree is made for a takeover that may be refused", () => {
  for (const over of [{ branchExists: false }, { dirty: true }]) {
    const p = preflight(input({ how: "account", toAccount: "side" }), probe(over));
    assert.equal(p.target, "same_cwd");
    assert.deepEqual(p.commands, [["agent-nexus", "takeover", "7f3c2a91-4b1e", "--to", "side"]]);
    assert.equal(p.cwd, "/code/app");
  }
  // The other ways still get their worktree.
  assert.equal(preflight(input({ how: "fork" }), probe({ dirty: true })).target, "new_worktree");
});

test("every check carries a stable id and its values, so a host can say it in its own language", () => {
  const ids = (i, over) => preflight(i, probe(over)).checks.map((c) => [c.id, c.params]);
  assert.deepEqual(ids(input(), {}), [
    ["folder.exists", { cwd: "/code/app" }],
    ["branch.exists", { branch: "feat/x" }],
    ["tree.cleanMain", undefined],
    ["account.readyPct", { account: "work", pct: 40 }],
  ]);
  assert.deepEqual(ids(input({ worktree: true }), { dirty: true, branchExists: false }).map((c) => c[0]), ["folder.exists", "branch.goneReachable", "tree.dirtyWorktree", "account.readyPct"]);
  assert.deepEqual(ids(input({ account_ready: { signedIn: false, tightestPct: null } }), { exists: false }), [["folder.gone", { cwd: "/code/app" }], ["account.notSignedIn", { account: "work" }]]);
  assert.equal(preflight(input({ account_ready: { signedIn: true, tightestPct: null } }), probe()).checks.at(-1).id, "account.ready");
  assert.equal(preflight(input(), probe({ branchExists: false, commitReachable: false })).checks[1].id, "branch.goneLost");
});
