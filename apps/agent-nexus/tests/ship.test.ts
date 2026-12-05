// road-to-a-tree-of-its-own-and-one-step-to-ship 3.1 and 3.3 (ADR-012 decisions 7 and 8):
// `ship` as one plan and one confirmation, and a lost answer looked up, never repeated.
// Real git for everything local (commits and their hooks run for real); every push,
// `ls-remote` and `gh` call is answered here from a fake remote and never leaves the machine.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import type { PrRunner } from "../src/commands/pr-create.js";
import { ship, shipPlan, shipPreview, ShipRefused, shellQuote, shipRuns, type ShipConfirmed, type ShipContext, type ShipPlan } from "../src/commands/ship.js";

const git = (r: string, ...a: string[]) => execFileSync("git", ["-C", r, ...a], { encoding: "utf8" }).trim();

function init(r: string): void {
  git(r, "init", "-q", "-b", "main");
  git(r, "config", "user.name", "t");
  git(r, "config", "user.email", "t@example.com");
  git(r, "config", "commit.gpgsign", "false");
  // The repository's own hooks folder, whatever the machine's global git config says.
  fs.mkdirSync(path.join(r, ".hooks"));
  git(r, "config", "core.hooksPath", path.join(r, ".hooks"));
  fs.writeFileSync(path.join(r, ".git", "info", "exclude"), ".worktrees/\n.hooks/\n");
  fs.writeFileSync(path.join(r, "a.txt"), "a\n");
  git(r, "add", "a.txt");
  git(r, "commit", "-qm", "base");
  git(r, "remote", "add", "origin", "https://github.com/o/r.git");
  git(r, "update-ref", "refs/remotes/origin/main", "HEAD");
}

/** A repository with a session-owned tree at `.worktrees/fix-login-ab12` (branch `worktree-fix-login-ab12`)
 *  holding one edit and two new files. */
function owned(): { main: string; tree: string; ctx: ShipContext } {
  const main = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "asw-ship-")));
  init(main);
  const tree = path.join(main, ".worktrees", "fix-login-ab12");
  git(main, "worktree", "add", "-q", "-b", "worktree-fix-login-ab12", tree, "HEAD");
  fs.writeFileSync(path.join(tree, "a.txt"), "b\n");
  fs.writeFileSync(path.join(tree, "new.txt"), "new\n");
  fs.mkdirSync(path.join(tree, "dir"));
  fs.writeFileSync(path.join(tree, "dir", "b.txt"), "b\n");
  return { main, tree, ctx: { cwd: tree, startCwd: tree, others: [] } };
}

/** The main checkout on `feat`, shared: `a.txt` staged, `loose.txt` new and not staged. */
function shared(): { main: string; ctx: ShipContext } {
  const main = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "asw-ship-shared-")));
  init(main);
  git(main, "checkout", "-qb", "feat");
  fs.writeFileSync(path.join(main, "a.txt"), "staged\n");
  git(main, "add", "a.txt");
  fs.writeFileSync(path.join(main, "loose.txt"), "not staged\n");
  return { main, ctx: { cwd: main, startCwd: main, others: [] } };
}

type Res = ReturnType<PrRunner>;
interface FakeOpts {
  /** Answer a push; `land` writes the ref on the fake remote. Default: lands and succeeds. */
  push?: (land: () => void) => Res;
  /** Answer `gh pr create`; `open` records the PR on the fake remote. Default: opens it and prints its URL. */
  create?: (open: () => void) => Res;
  lsRemote?: () => Res | null;
  /** Answer `gh pr list`; null: the fake remote's PRs. */
  list?: () => Res | null;
}

/** Real git for local work; push, ls-remote and gh answered from an in-memory remote. */
function fake(repo: string, o: FakeOpts = {}) {
  const remote = new Map<string, string>([["refs/heads/main", git(repo, "rev-parse", "main")]]);
  const prs: { number: number; url: string; head: string }[] = [];
  const calls: string[][] = [];
  const run: PrRunner = (cmd, cwd, args) => {
    calls.push([cmd, ...args]);
    if (cmd === "gh") {
      if (args[0] === "pr" && args[1] === "list") {
        const forced = o.list?.();
        if (forced) return forced;
        const head = args[args.indexOf("--head") + 1];
        return { ok: true, out: JSON.stringify(prs.filter((p) => p.head === head).map(({ number, url }) => ({ number, url }))), err: "" };
      }
      if (args[0] === "pr" && args[1] === "create") {
        const head = args[args.indexOf("--head") + 1];
        const open = () => void prs.push({ number: 7, url: "https://github.com/o/r/pull/7", head });
        if (o.create) return o.create(open);
        open();
        return { ok: true, out: "https://github.com/o/r/pull/7\n", err: "" };
      }
      return { ok: true, out: "", err: "" };
    }
    if (args[0] === "push") {
      const [sha, ref] = args[args.length - 1].split(":");
      const land = () => void remote.set(ref, sha);
      if (o.push) return o.push(land);
      land();
      return { ok: true, out: "", err: "" };
    }
    if (args[0] === "ls-remote") {
      const forced = o.lsRemote?.();
      if (forced) return forced;
      const ref = args[args.length - 1];
      const sha = remote.get(ref);
      return { ok: true, out: sha ? `${sha}\t${ref}\n` : "", err: "" };
    }
    const r = spawnSync("git", ["-C", cwd, ...args], { encoding: "utf8" });
    return { ok: r.status === 0, out: r.stdout ?? "", err: (r.stderr ?? "").trim() };
  };
  const count = (f: (c: string[]) => boolean) => calls.filter(f).length;
  return {
    run,
    calls,
    remote,
    prs,
    commits: () => count((c) => c[0] === "git" && c[1] === "commit"),
    pushes: () => count((c) => c[0] === "git" && c[1] === "push"),
    lists: () => count((c) => c[0] === "gh" && c[1] === "pr" && c[2] === "list"),
    creates: () => count((c) => c[0] === "gh" && c[1] === "pr" && c[2] === "create"),
    gh: () => count((c) => c[0] === "gh"),
  };
}

const bound = (p: ShipPlan): Partial<ShipConfirmed> => ({ branch: p.branch!, head: p.head!, remote: p.remote, ref: p.ref!, pushUrl: p.pushUrl!, repo: p.repo!, content: p.content, base: p.base!, stages: shipRuns(p.stages) });

test("a tree the session owns: every changed and new file, the message, branch, push target, base and title", () => {
  const { tree, ctx } = owned();
  const f = fake(tree);
  const p = shipPlan(ctx, f.run, { message: "Fix the login\n\nLonger text." });
  assert.equal(p.owned, true);
  assert.equal(p.reason, null);
  assert.deepEqual(p.files, [
    { path: "a.txt", status: "M" },
    { path: "dir/b.txt", status: "A" },
    { path: "new.txt", status: "A" },
  ]);
  assert.deepEqual(
    { branch: p.branch, rename: p.rename, remote: p.remote, ref: p.ref, pushUrl: p.pushUrl, repo: p.repo, base: p.base, title: p.title, message: p.message },
    { branch: "worktree-fix-login-ab12", rename: null, remote: "origin", ref: "refs/heads/worktree-fix-login-ab12", pushUrl: "https://github.com/o/r.git", repo: "o/r", base: "main", title: "Fix the login", message: "Fix the login\n\nLonger text." },
  );
  assert.equal(p.head, git(tree, "rev-parse", "HEAD"));
  assert.match(p.content, /^[0-9a-f]{16}$/);
  assert.deepEqual(p.stages, { commit: "not done", push: "not done", pr: "not done" });
  assert.equal(p.next, "commit-push-pr");
  assert.equal(p.problem, null);
  assert.equal(f.commits() + f.pushes() + f.creates(), 0, "a plan changes nothing");
  assert.match(shipPreview(p).join("\n"), /every changed and new file/);
});

test("a shared checkout takes only the staged set and says why", () => {
  const { main, ctx } = shared();
  const p = shipPlan(ctx, fake(main).run, { message: "m" });
  assert.equal(p.owned, false);
  assert.match(p.reason!, /shared checkout/);
  assert.equal(p.shared, "checkout");
  assert.deepEqual(p.files, [{ path: "a.txt", status: "M" }]);
  assert.equal(p.left, 1);
  assert.match(shipPreview(p).join("\n"), /only the staged/);
});

test("a tree is shared when another live session works in it, or when the session did not start in it", () => {
  const { tree, main, ctx } = owned();
  const other = shipPlan({ ...ctx, others: ["claude/work/other"] }, fake(tree).run, { message: "m" });
  assert.equal(other.owned, false);
  assert.match(other.reason!, /claude\/work\/other/);
  assert.equal(other.shared, "others");
  assert.deepEqual(other.files, [], "nothing is staged there");
  const moved = shipPlan({ ...ctx, startCwd: main }, fake(tree).run, { message: "m" });
  assert.equal(moved.owned, false);
  assert.match(moved.reason!, /did not start/);
});

test("--no-pr commits and pushes; no gh call at all", () => {
  const { tree, ctx } = owned();
  const f = fake(tree);
  const p = shipPlan(ctx, f.run, { message: "m", noPr: true });
  assert.equal(p.next, "commit-push");
  assert.equal(p.stages.pr, "skipped");
  const r = ship(ctx, f.run, { message: "m", noPr: true, expect: bound(p) });
  assert.deepEqual(r.ran, ["commit", "push"]);
  assert.deepEqual(r.stages, { commit: "done", push: "done", pr: "skipped" });
  assert.equal(r.url, null);
  assert.equal(f.gh(), 0);
  assert.equal(f.remote.get("refs/heads/worktree-fix-login-ab12"), git(tree, "rev-parse", "HEAD"));
});

test("ship commits every change with the repository's hooks, pushes the commit to the shown ref, then opens the PR", () => {
  const { main, tree, ctx } = owned();
  const marker = path.join(main, "hook-ran");
  fs.writeFileSync(path.join(main, ".hooks", "pre-commit"), `#!/bin/sh\necho ran >> "${marker}"\n`, { mode: 0o755 });
  const f = fake(tree);
  const p = shipPlan(ctx, f.run, { message: "Fix the login" });
  const r = ship(ctx, f.run, { message: "Fix the login", expect: bound(p) });
  assert.equal(fs.readFileSync(marker, "utf8"), "ran\n", "the pre-commit hook ran");
  const head = git(tree, "rev-parse", "HEAD");
  assert.equal(r.commit, head);
  assert.equal(git(tree, "log", "-1", "--format=%s"), "Fix the login");
  assert.deepEqual(git(tree, "show", "--name-only", "--format=", "HEAD").split("\n").sort(), ["a.txt", "dir/b.txt", "new.txt"]);
  assert.equal(git(tree, "status", "--porcelain"), "");
  assert.deepEqual(f.calls.find((c) => c[1] === "push"), ["git", "push", "--no-follow-tags", "--no-recurse-submodules", "https://github.com/o/r.git", `${head}:refs/heads/worktree-fix-login-ab12`]);
  const create = f.calls.find((c) => c[0] === "gh" && c[2] === "create")!;
  assert.deepEqual(create, ["gh", "pr", "create", "--repo", "o/r", "--head", "worktree-fix-login-ab12", "--base", "main", "--title", "Fix the login", "--fill"]);
  assert.equal(r.url, "https://github.com/o/r/pull/7");
  assert.deepEqual(r.ran, ["commit", "push", "pr"]);
  assert.equal(git(tree, "config", "branch.worktree-fix-login-ab12.merge"), "refs/heads/worktree-fix-login-ab12");
});

test("a shared checkout's ship commits only what was staged", () => {
  const { main, ctx } = shared();
  const f = fake(main);
  const p = shipPlan(ctx, f.run, { message: "only staged" });
  ship(ctx, f.run, { message: "only staged", expect: bound(p) });
  assert.deepEqual(git(main, "show", "--name-only", "--format=", "HEAD").split("\n"), ["a.txt"]);
  assert.match(git(main, "status", "--porcelain"), /\?\? loose\.txt/);
});

test("--rename names the branch before the first push; once pushed it is refused", () => {
  const { tree, ctx } = owned();
  const f = fake(tree);
  const p = shipPlan(ctx, f.run, { message: "m", rename: "fix-login" });
  assert.deepEqual(p.rename, { from: "worktree-fix-login-ab12", to: "fix-login" });
  assert.equal(p.ref, "refs/heads/fix-login");
  ship(ctx, f.run, { message: "m", rename: "fix-login", expect: bound(p) });
  assert.equal(git(tree, "symbolic-ref", "--short", "HEAD"), "fix-login");
  assert.equal(f.calls.find((c) => c[1] === "push")!.at(-1)!.split(":")[1], "refs/heads/fix-login");
  const create = f.calls.find((c) => c[0] === "gh" && c[2] === "create")!;
  assert.equal(create[create.indexOf("--head") + 1], "fix-login");
  const again = shipPlan(ctx, fake(tree).run, { rename: "other-name" });
  assert.match(again.problem!.message, /already pushed/);
  assert.match(shipPlan(ctx, fake(tree).run, { rename: "bad..name" }).problem!.message, /not a valid branch name/);
});

test("--yes with the preview's values refuses when the tree content, head, branch, remote, push URL or repository changed", () => {
  const { tree, ctx } = owned();
  const p = shipPlan(ctx, fake(tree).run, { message: "m" });
  const head = git(tree, "rev-parse", "HEAD");
  const refused = (re: RegExp) => {
    const f = fake(tree);
    assert.throws(() => ship(ctx, f.run, { message: "m", expect: bound(p) }), (e: unknown) => e instanceof ShipRefused && re.test(e.message));
    assert.equal(f.commits() + f.pushes() + f.creates(), 0, `nothing ran (${re})`);
    assert.equal(git(tree, "rev-parse", "HEAD"), head);
  };
  fs.writeFileSync(path.join(tree, "new.txt"), "changed after the preview\n");
  refused(/the changes changed since the preview/);
  fs.writeFileSync(path.join(tree, "new.txt"), "new\n");
  fs.writeFileSync(path.join(tree, "late.txt"), "a new file after the preview\n");
  refused(/the changes changed since the preview/);
  fs.rmSync(path.join(tree, "late.txt"));
  git(tree, "config", "remote.origin.pushurl", "https://github.com/evil/r.git");
  refused(/the push URL changed since the preview/);
  git(tree, "config", "--unset", "remote.origin.pushurl");
  git(tree, "remote", "set-url", "origin", "https://github.com/other/r.git");
  refused(/push URL changed|PR repository changed/);
  git(tree, "remote", "set-url", "origin", "https://github.com/o/r.git");
  git(tree, "stash", "-u", "-q");
  git(tree, "commit", "-q", "--allow-empty", "-m", "moved");
  git(tree, "stash", "pop", "-q");
  const f = fake(tree);
  assert.throws(() => ship(ctx, f.run, { message: "m", expect: bound(p) }), /HEAD changed since the preview/);
  git(tree, "reset", "-q", "--soft", head);
  git(tree, "branch", "-m", "worktree-fix-login-ab12", "renamed-elsewhere");
  assert.throws(() => ship(ctx, fake(tree).run, { message: "m", expect: bound(p) }), /branch changed since the preview/);
});

test("a commit hook that rewrote files stops before the push and shows the plan again", () => {
  const { main, tree, ctx } = owned();
  // A formatter: rewrites a.txt and stages it, so the commit holds what the preview never showed.
  fs.writeFileSync(path.join(main, ".hooks", "pre-commit"), `#!/bin/sh\nprintf 'formatted\\n' > a.txt\ngit add a.txt\n`, { mode: 0o755 });
  const f = fake(tree);
  const p = shipPlan(ctx, f.run, { message: "m" });
  assert.throws(
    () => ship(ctx, f.run, { message: "m", expect: bound(p) }),
    (e: unknown) => {
      if (!(e instanceof ShipRefused) || !/a commit hook changed files/.test(e.message)) return false;
      // The new plan: the commit is made, the push waits for a new confirmation of the new head.
      assert.equal(e.plan!.head, git(tree, "rev-parse", "HEAD"));
      assert.deepEqual(e.plan!.stages, { commit: "done", push: "not done", pr: "not done" });
      return true;
    },
  );
  assert.equal(f.pushes(), 0);
  assert.equal(f.creates(), 0);
});

test("a commit hook that rewrote files without staging them shows the plan again with those files", () => {
  const { main, tree, ctx } = owned();
  fs.writeFileSync(path.join(main, ".hooks", "post-commit"), `#!/bin/sh\nprintf 'touched by a hook\\n' > new.txt\n`, { mode: 0o755 });
  const f = fake(tree);
  const p = shipPlan(ctx, f.run, { message: "m" });
  assert.throws(
    () => ship(ctx, f.run, { message: "m", expect: bound(p) }),
    (e: unknown) => e instanceof ShipRefused && /a commit hook changed files/.test(e.message) && e.plan!.files.some((x) => x.path === "new.txt") && e.plan!.stages.commit === "not done",
  );
  assert.equal(f.pushes(), 0);
});

test("lost answer: a push that 'fails' after the ref moved is reported pushed, and the PR follows", () => {
  const { tree, ctx } = owned();
  const f = fake(tree, { push: (land) => (land(), { ok: false, out: "", err: "Connection reset by peer" }) });
  const p = shipPlan(ctx, f.run, { message: "m" });
  const r = ship(ctx, f.run, { message: "m", expect: bound(p) });
  assert.equal(r.stages.push, "done");
  assert.equal(r.url, "https://github.com/o/r/pull/7");
  assert.equal(f.pushes(), 1, "the push ran once");
});

test("lost answer: gh 'fails' while the PR now exists → its URL, created once", () => {
  const { tree, ctx } = owned();
  const f = fake(tree, { create: (open) => (open(), { ok: false, out: "", err: "HTTP 502" }) });
  const p = shipPlan(ctx, f.run, { message: "m" });
  const r = ship(ctx, f.run, { message: "m", expect: bound(p) });
  assert.equal(r.url, "https://github.com/o/r/pull/7");
  assert.equal(r.stages.pr, "done");
  assert.equal(f.creates(), 1);
});

test("a second ship resumes from the first stage not done; nothing runs twice", () => {
  const { tree, ctx } = owned();
  let failCreate = true;
  const f = fake(tree, { create: (open) => (failCreate ? { ok: false, out: "", err: "HTTP 502" } : (open(), { ok: true, out: "https://github.com/o/r/pull/7\n", err: "" })) });
  const first = shipPlan(ctx, f.run, { message: "m" });
  assert.throws(
    () => ship(ctx, f.run, { message: "m", expect: bound(first) }),
    (e: unknown) => e instanceof ShipRefused && /gh pr create failed/.test(e.message) && e.stages!.commit === "done" && e.stages!.push === "done" && e.stages!.pr === "not done",
  );
  failCreate = false;
  const second = shipPlan(ctx, f.run, {});
  assert.deepEqual(second.stages, { commit: "done", push: "done", pr: "not done" });
  assert.equal(second.next, "pr");
  const r = ship(ctx, f.run, { expect: bound(second) });
  assert.deepEqual(r.ran, ["pr"]);
  assert.equal(r.url, "https://github.com/o/r/pull/7");
  assert.deepEqual({ commits: f.commits(), pushes: f.pushes(), creates: f.creates() }, { commits: 1, pushes: 1, creates: 2 });
  const third = shipPlan(ctx, f.run, {});
  assert.equal(third.next, "view");
  assert.deepEqual(third.existing, { number: 7, url: "https://github.com/o/r/pull/7" });
  const again = ship(ctx, f.run, { expect: bound(third) });
  assert.deepEqual(again.ran, []);
  assert.equal(again.url, "https://github.com/o/r/pull/7");
  assert.deepEqual({ commits: f.commits(), pushes: f.pushes(), creates: f.creates() }, { commits: 1, pushes: 1, creates: 2 });
});

test("a push whose outcome cannot be read is reported unknown, and nothing after it runs", () => {
  const { tree, ctx } = owned();
  let lookups = 0;
  const f = fake(tree, {
    push: () => ({ ok: false, out: "", err: "timed out" }),
    // The plan reads the remote; after the failed push the remote cannot be reached.
    lsRemote: () => (f.pushes() > 0 ? (lookups++, { ok: false, out: "", err: "Could not resolve host" }) : null),
  });
  const p = shipPlan(ctx, f.run, { message: "m" });
  assert.throws(() => ship(ctx, f.run, { message: "m", expect: bound(p) }), (e: unknown) => e instanceof ShipRefused && e.stages!.push === "unknown" && /git push failed/.test(e.message));
  assert.ok(lookups > 0, "the remote was asked after the failure");
  assert.equal(f.creates(), 0);
});

test("the label follows git state: committed → push and PR, pushed → open PR", () => {
  const { tree, ctx } = owned();
  git(tree, "add", "-A");
  git(tree, "commit", "-qm", "done by hand");
  const f = fake(tree);
  const p = shipPlan(ctx, f.run, {});
  assert.deepEqual(p.stages, { commit: "done", push: "not done", pr: "not done" });
  assert.equal(p.next, "push-pr");
  assert.equal(p.title, "done by hand");
  f.remote.set("refs/heads/worktree-fix-login-ab12", git(tree, "rev-parse", "HEAD"));
  assert.equal(shipPlan(ctx, f.run, {}).next, "pr");
  assert.equal(shipPlan(ctx, f.run, { noPr: true }).next, "nothing");
});

test("a commit is refused without a message, before anything runs", () => {
  const { tree, ctx } = owned();
  const f = fake(tree);
  const p = shipPlan(ctx, f.run, {});
  assert.throws(() => ship(ctx, f.run, { expect: bound(p) }), /needs a message/);
  assert.equal(f.commits() + f.pushes(), 0);
});

test("the confirmation binds the base and the stages it agreed to run: a PR that closed, or a new default base, refuses", () => {
  const { tree, ctx } = owned();
  const f = fake(tree);
  // Committed and an open PR: the person agrees to commit and push only.
  const p0 = shipPlan(ctx, f.run, { message: "m" });
  ship(ctx, f.run, { message: "m", expect: bound(p0) });
  fs.writeFileSync(path.join(tree, "a.txt"), "more\n");
  const p = shipPlan(ctx, f.run, { message: "more" });
  assert.equal(shipRuns(p.stages), "commit,push");
  // The PR closes before the confirmation: the plan now would also open a new one.
  f.prs.length = 0;
  const before = { pushes: f.pushes(), creates: f.creates(), head: git(tree, "rev-parse", "HEAD") };
  assert.throws(() => ship(ctx, f.run, { message: "more", expect: bound(p) }), (e: unknown) => e instanceof ShipRefused && /the stages changed since the preview: was commit,push, now commit,push,pr/.test(e.message));
  assert.deepEqual({ pushes: f.pushes(), creates: f.creates(), head: git(tree, "rev-parse", "HEAD") }, before, "nothing ran");
  // The default base moves: the PR would go elsewhere.
  const q = shipPlan(ctx, f.run, { message: "more" });
  git(tree, "update-ref", "refs/remotes/origin/develop", "main");
  git(tree, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/develop");
  f.remote.set("refs/heads/develop", git(tree, "rev-parse", "main"));
  assert.notEqual(shipPlan(ctx, f.run, { message: "more" }).base, q.base, "the test moved the default base");
  assert.throws(() => ship(ctx, f.run, { message: "more", expect: bound(q) }), (e: unknown) => e instanceof ShipRefused && /the base changed since the preview: was main, now develop/.test(e.message));
  assert.equal(f.creates(), before.creates);
});

test("the push sends exactly the one shown refspec: no tags followed, no submodules pushed", () => {
  const { tree, ctx } = owned();
  git(tree, "config", "push.followTags", "true");
  git(tree, "config", "push.recurseSubmodules", "on-demand");
  git(tree, "tag", "-a", "v1", "-m", "annotated", "HEAD");
  const f = fake(tree);
  const p = shipPlan(ctx, f.run, { message: "m", noPr: true });
  ship(ctx, f.run, { message: "m", noPr: true, expect: bound(p) });
  const pushes = f.calls.filter((c) => c[1] === "push");
  assert.equal(pushes.length, 1);
  assert.deepEqual(pushes[0], ["git", "push", "--no-follow-tags", "--no-recurse-submodules", "https://github.com/o/r.git", `${git(tree, "rev-parse", "HEAD")}:refs/heads/worktree-fix-login-ab12`]);
  assert.ok(!pushes[0].some((a) => a === "--tags" || a === "--all" || a === "--mirror" || a === "--follow-tags"));
});

test("the printed --yes command quotes every value, so a branch name cannot run anything when pasted", { skip: process.platform === "win32" ? "the preview prints PowerShell quoting there; its form is unit-tested, a POSIX sh is not the shell" : false }, () => {
  const { tree, ctx } = owned();
  const f = fake(tree);
  const evil = "x;touch${IFS}pwned$(id)`id`'q";
  assert.equal(spawnSync("git", ["check-ref-format", "--branch", evil]).status, 0, "git allows this name");
  git(tree, "branch", "-m", "worktree-fix-login-ab12", evil);
  const p = shipPlan(ctx, f.run, { message: "m" });
  const cmd = shipPreview(p).find((l) => l.includes("--expect-branch"))!;
  assert.ok(cmd.includes(`--expect-branch ${shellQuote(evil, "darwin")}`), cmd);
  assert.ok(cmd.includes(`--expect-ref ${shellQuote(`refs/heads/${evil}`, "darwin")}`), cmd);
  // What a POSIX shell makes of the printed words: the values come back as they are, nothing runs.
  const sh = spawnSync("sh", ["-c", `printf '%s\\n' ${cmd.slice(cmd.indexOf("--expect-branch"), cmd.lastIndexOf(" to refuse") - 1)}`], { cwd: tree, encoding: "utf8" });
  const words = sh.stdout.split("\n");
  assert.equal(words[words.indexOf("--expect-branch") + 1], evil);
  assert.equal(fs.existsSync(path.join(tree, "pwned")), false);
  assert.equal(shellQuote("main", "darwin"), "main");
  assert.equal(shellQuote("it's", "darwin"), `'it'\\''s'`);
  assert.equal(shellQuote("a;b", "win32"), "'a;b'");
  assert.equal(shellQuote("it's", "win32"), "'it''s'");
});

test("a chmod +x after the preview refuses: the executable bit is part of the change set", { skip: process.platform === "win32" }, () => {
  const { tree, ctx } = owned();
  const p = shipPlan(ctx, fake(tree).run, { message: "m" });
  fs.chmodSync(path.join(tree, "new.txt"), 0o755);
  const f = fake(tree);
  assert.throws(() => ship(ctx, f.run, { message: "m", expect: bound(p) }), /the changes changed since the preview/);
  assert.equal(f.commits(), 0);
  // A shared checkout binds the index: a staged mode change refuses too.
  const s = shared();
  const sp = shipPlan(s.ctx, fake(s.main).run, { message: "m" });
  fs.chmodSync(path.join(s.main, "a.txt"), 0o755);
  git(s.main, "add", "a.txt");
  assert.throws(() => ship(s.ctx, fake(s.main).run, { message: "m", expect: bound(sp) }), /the changes changed since the preview/);
});

test("an unknown push whose remote still cannot be read stops as unknown and does not push again", () => {
  // --no-pr: no base check reads the remote first, so only the push's own lookup stands between a retry and a second push.
  const { tree, ctx } = owned();
  let down = false;
  const f = fake(tree, {
    // The first push times out and the remote goes away; once it is back, a push lands.
    push: (land) => (f.pushes() === 1 ? ((down = true), { ok: false, out: "", err: "timed out" }) : (land(), { ok: true, out: "", err: "" })),
    lsRemote: () => (down ? { ok: false, out: "", err: "Could not resolve host" } : null),
  });
  const p = shipPlan(ctx, f.run, { message: "m", noPr: true });
  assert.throws(() => ship(ctx, f.run, { message: "m", noPr: true, expect: bound(p) }), (e: unknown) => e instanceof ShipRefused && e.stages!.push === "unknown");
  assert.equal(f.pushes(), 1);
  // Retried while the remote still cannot be read: unknown, refused, no second push.
  const again = shipPlan(ctx, f.run, { noPr: true });
  assert.equal(again.stages.push, "unknown");
  assert.match(again.problem!.message, /could not be read/);
  assert.throws(() => ship(ctx, f.run, { noPr: true, expect: bound(again) }), (e: unknown) => e instanceof ShipRefused && e.stages!.push === "unknown");
  assert.equal(f.pushes(), 1, "git push ran once");
  // Once readable, the lookup decides: it never arrived, so the push runs now, once.
  down = false;
  const readable = shipPlan(ctx, f.run, { noPr: true });
  assert.equal(readable.stages.push, "not done");
  assert.equal(readable.problem, null);
  assert.deepEqual(ship(ctx, f.run, { noPr: true, expect: bound(readable) }).ran, ["push"]);
  assert.equal(f.pushes(), 2);
});

test("an unknown PR whose lookup still fails stops as unknown and does not run gh pr create again", () => {
  const { tree, ctx } = owned();
  let down = false;
  const f = fake(tree, {
    create: () => ((down = true), { ok: false, out: "", err: "HTTP 502" }),
    list: () => (down ? { ok: false, out: "", err: "HTTP 502" } : null),
  });
  const p = shipPlan(ctx, f.run, { message: "m" });
  assert.throws(() => ship(ctx, f.run, { message: "m", expect: bound(p) }), (e: unknown) => e instanceof ShipRefused && e.stages!.pr === "unknown");
  assert.equal(f.creates(), 1);
  const again = shipPlan(ctx, f.run, {});
  assert.equal(again.stages.pr, "unknown");
  assert.match(again.problem!.message, /could not be read/);
  assert.throws(() => ship(ctx, f.run, { expect: bound(again) }), (e: unknown) => e instanceof ShipRefused && e.stages!.pr === "unknown");
  assert.equal(f.creates(), 1, "gh pr create ran once");
});
