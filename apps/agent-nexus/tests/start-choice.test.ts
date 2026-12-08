import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { parseArgs, parseRun } from "../src/args.js";
import { choiceArgs, madeLine, newWorktree, removeWorktree, treeName } from "../src/start-choice.js";
import { setDebugLog } from "../src/debug-log.js";

test("choiceArgs: Claude takes --model and --effort as they are", () => {
  assert.deepEqual(choiceArgs("claude", { model: "opus", effort: "high" }), ["--model", "opus", "--effort", "high"]);
  assert.deepEqual(choiceArgs("claude", { effort: "max" }), ["--effort", "max"]);
  assert.deepEqual(choiceArgs("claude", {}), []);
});

test("choiceArgs: Codex takes --model, and thinking as its reasoning effort setting", () => {
  assert.deepEqual(choiceArgs("codex", { model: "gpt-5", effort: "medium" }), ["--model", "gpt-5", "-c", 'model_reasoning_effort="medium"']);
});

test("choiceArgs: Antigravity has no model or thinking choice, so asking for one is refused", () => {
  assert.deepEqual(choiceArgs("antigravity", {}), []);
  assert.throws(() => choiceArgs("antigravity", { model: "x" }), /Antigravity/);
  assert.throws(() => choiceArgs("antigravity", { effort: "high" }), /Antigravity/);
});

test("choiceArgs: Claude emits --advisor beside --effort; unset emits nothing", () => {
  assert.deepEqual(choiceArgs("claude", { model: "opus", effort: "high", advisor: "opus" }), ["--model", "opus", "--effort", "high", "--advisor", "opus"]);
  assert.deepEqual(choiceArgs("claude", { advisor: "opus" }), ["--advisor", "opus"]);
  assert.deepEqual(choiceArgs("claude", { model: "sonnet", effort: "low" }), ["--model", "sonnet", "--effort", "low"]);
});

test("choiceArgs: a provider without the advisor capability emits no flag and refuses one asked for", () => {
  assert.deepEqual(choiceArgs("codex", { model: "gpt-5" }), ["--model", "gpt-5"]);
  assert.throws(() => choiceArgs("codex", { advisor: "opus" }), /advisor/);
  assert.throws(() => choiceArgs("antigravity", { advisor: "opus" }), /Antigravity/);
});

test("choiceArgs: an advisor that is not a plain word is refused", () => {
  assert.throws(() => choiceArgs("claude", { advisor: "--dangerously-skip-permissions" }), /advisor/);
});

test("run and host start parse --advisor", () => {
  assert.equal(parseRun(["work", "--advisor", "opus"]).advisor, "opus");
  assert.equal(parseArgs(["host", "start", "--advisor", "opus"]).flags.advisor, "opus");
});

test("choiceArgs: a value that is not a plain word is refused", () => {
  assert.throws(() => choiceArgs("claude", { model: "--dangerously-skip-permissions" }), /model/);
  assert.throws(() => choiceArgs("codex", { effort: 'high" x="y' }), /thinking/);
});

test("treeName: the task's first words, slugged, plus four characters; no task: the tool", () => {
  const four = () => "a1b2";
  assert.equal(treeName("Fix the login bug in Safari — today!", "claude", four), "fix-the-login-bug-in-a1b2");
  assert.equal(treeName("Überarbeite die Ansicht", "claude", four), "uberarbeite-die-ansicht-a1b2");
  assert.equal(treeName("   ", "codex", four), "codex-a1b2");
  assert.equal(treeName(undefined, "codex", four), "codex-a1b2");
  assert.equal(treeName("a".repeat(80), "claude", four), `${"a".repeat(40)}-a1b2`);
  assert.match(treeName("x", "claude"), /^x-[a-z0-9]{4}$/);
});

/** A repository `app` with one commit and a `sub` folder, in a fresh temp root. */
function repoFixture(): { root: string; repo: string; g: (...a: string[]) => string } {
  // native: Windows' temp dir is an 8.3 short name; git reports the long one.
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "asw-wt-")));
  const repo = path.join(root, "app");
  fs.mkdirSync(path.join(repo, "sub"), { recursive: true });
  const g = (...a: string[]) => execFileSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@t", ...a], { encoding: "utf8" }).trim();
  g("init", "-q", "-b", "main");
  fs.writeFileSync(path.join(repo, "sub", "f.txt"), "x");
  g("add", ".");
  g("commit", "-qm", "init");
  return { root, repo, g };
}

/** The fixture with a remote `origin` (a bare repository) whose main is one commit ahead of the local checkout. */
function remoteFixture(): { root: string; repo: string; g: (...a: string[]) => string; remoteHead: string; localHead: string } {
  const f = repoFixture();
  const bare = path.join(f.root, "origin.git");
  execFileSync("git", ["init", "-q", "--bare", "-b", "main", bare]);
  f.g("remote", "add", "origin", bare);
  f.g("push", "-q", "origin", "main");
  f.g("remote", "set-head", "origin", "main");
  // Someone else pushes a commit the local checkout has not fetched.
  const other = path.join(f.root, "other");
  execFileSync("git", ["clone", "-q", bare, other]);
  fs.writeFileSync(path.join(other, "new.txt"), "y");
  const o = (...a: string[]) => execFileSync("git", ["-C", other, "-c", "user.name=t", "-c", "user.email=t@t", ...a], { encoding: "utf8" }).trim();
  o("add", ".");
  o("commit", "-qm", "ahead");
  o("push", "-q", "origin", "main");
  return { ...f, remoteHead: o("rev-parse", "HEAD"), localHead: f.g("rev-parse", "HEAD") };
}

const head = (dir: string) => execFileSync("git", ["-C", dir, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
const four = () => "k3x9";

test("newWorktree: <repo>/.worktrees/<name> on branch worktree-<name>, named from the task", () => {
  const { repo } = repoFixture();
  const made = newWorktree(path.join(repo, "sub"), "codex", { task: "Make Darcula the default", rand: four });
  assert.equal(made.name, "make-darcula-the-default-k3x9");
  assert.equal(made.dir, path.join(repo, ".worktrees", "make-darcula-the-default-k3x9"));
  assert.equal(made.cwd, path.join(made.dir, "sub"));
  assert.equal(made.branch, "worktree-make-darcula-the-default-k3x9");
  assert.ok(fs.existsSync(path.join(made.cwd, "f.txt")));
  assert.equal(execFileSync("git", ["-C", made.cwd, "branch", "--show-current"], { encoding: "utf8" }).trim(), made.branch);
});

test("newWorktree: --name is taken as it is; a name that is not a plain word is refused", () => {
  const { repo } = repoFixture();
  const made = newWorktree(repo, "claude", { name: "event-store", rand: four });
  assert.equal(made.dir, path.join(repo, ".worktrees", "event-store"));
  assert.equal(made.branch, "worktree-event-store");
  for (const bad of ["../up", "a b", "-x", "x.lock", "a..b", ""]) assert.throws(() => newWorktree(repo, "claude", { name: bad }), /not a tree name/, bad);
});

test("newWorktree: the folder is kept out of git status through .git/info/exclude, never .gitignore", () => {
  const { repo, g } = repoFixture();
  newWorktree(repo, "claude", { name: "one" });
  newWorktree(repo, "claude", { name: "two" });
  assert.equal(g("status", "--porcelain"), "", "the trees do not show up in the repository's status");
  assert.equal(fs.existsSync(path.join(repo, ".gitignore")), false);
  const exclude = fs.readFileSync(path.join(repo, ".git", "info", "exclude"), "utf8");
  assert.equal(exclude.split("\n").filter((l) => l === "/.worktrees/").length, 1, "one line, also after a second tree");
});

test("newWorktree: no exclude line when the folder is ignored already", () => {
  const { repo, g } = repoFixture();
  fs.writeFileSync(path.join(repo, ".gitignore"), ".worktrees/\n");
  g("add", ".gitignore");
  g("commit", "-qm", "ignore");
  const before = fs.readFileSync(path.join(repo, ".git", "info", "exclude"), "utf8");
  newWorktree(repo, "claude", { name: "one" });
  assert.equal(fs.readFileSync(path.join(repo, ".git", "info", "exclude"), "utf8"), before);
});

test("newWorktree: two starts with one name get their own branch and folder", () => {
  const { repo } = repoFixture();
  const a = newWorktree(repo, "claude", { name: "same" });
  const b = newWorktree(repo, "claude", { name: "same" });
  assert.equal(b.name, "same-2");
  assert.notEqual(a.branch, b.branch);
  assert.ok(fs.existsSync(a.dir) && fs.existsSync(b.dir));
});

test("newWorktree: started from inside a tree, the new one sits in the main repository's .worktrees, never nested", () => {
  const { repo } = repoFixture();
  const first = newWorktree(path.join(repo, "sub"), "claude", { name: "first" });
  const second = newWorktree(first.cwd, "claude", { name: "second" });
  assert.equal(second.dir, path.join(repo, ".worktrees", "second"));
  assert.equal(second.cwd, path.join(second.dir, "sub"));
});

test("newWorktree: started from an untracked subfolder, the session starts in the nearest folder the new checkout has", () => {
  const { repo } = repoFixture();
  fs.mkdirSync(path.join(repo, "sub", "scratch", "deep"), { recursive: true });
  const made = newWorktree(path.join(repo, "sub", "scratch", "deep"), "claude", { name: "deep" });
  assert.equal(made.cwd, path.join(repo, ".worktrees", "deep", "sub"));
  fs.mkdirSync(path.join(repo, "loose"));
  const top = newWorktree(path.join(repo, "loose"), "claude", { name: "loose" });
  assert.equal(top.cwd, top.dir, "nothing of the path is checked out: the checkout's root");
});

test("newWorktree: fresh starts from the remote's default branch, fetched, and says so", () => {
  const { repo, remoteHead, localHead } = remoteFixture();
  assert.notEqual(remoteHead, localHead);
  const made = newWorktree(repo, "claude", { name: "fresh", base: "fresh" });
  assert.equal(head(made.dir), remoteHead);
  assert.deepEqual({ asked: made.base.asked, ref: made.base.ref, how: made.base.how }, { asked: "fresh", ref: "origin/main", how: "fetched" });
  assert.match(made.base.note, /origin\/main/);
  // The tree's branch does not track the trunk: a push never lands on main by itself.
  assert.equal(spawnSync("git", ["-C", made.dir, "config", "--get", `branch.${made.branch}.merge`], { encoding: "utf8" }).stdout.trim(), "");
});

test("newWorktree: fresh fetches the default branch itself, also when the remote's refspec does not map it", () => {
  const { repo, g, remoteHead } = remoteFixture();
  g("config", "--replace-all", "remote.origin.fetch", "+refs/heads/other:refs/remotes/origin/other");
  const made = newWorktree(repo, "claude", { name: "mapped", base: "fresh" });
  assert.equal(head(made.dir), remoteHead, "the commit just fetched, never the stale cached one");
  assert.equal(made.base.how, "fetched");
  assert.equal(made.base.commit, remoteHead);
});

test("newWorktree: fresh is the default", () => {
  const { repo, remoteHead } = remoteFixture();
  assert.equal(head(newWorktree(repo, "claude", { name: "d" }).dir), remoteHead);
});

test("newWorktree: here starts from the folder's HEAD", () => {
  const { repo, localHead } = remoteFixture();
  const made = newWorktree(repo, "claude", { name: "here", base: "here" });
  assert.equal(head(made.dir), localHead);
  assert.equal(made.base.how, "head");
});

test("newWorktree: fresh falls back to the cached remote ref when the fetch fails or takes too long, and says which", { skip: process.platform === "win32" ? "the hanging fetch is a POSIX shell command" : false }, () => {
  const { repo, g, localHead } = remoteFixture();
  // Unreachable: the fetch fails at once.
  g("remote", "set-url", "origin", path.join(repo, "gone.git"));
  const failed = newWorktree(repo, "claude", { name: "cached", base: "fresh" });
  assert.equal(head(failed.dir), localHead, "the cached origin/main is where the last push left it");
  assert.equal(failed.base.how, "cached");
  assert.match(failed.base.note, /cached origin\/main/);
  // Hanging: the fetch is stopped at its time limit.
  g("remote", "set-url", "origin", "ssh://example.invalid/x.git");
  g("config", "core.sshCommand", "sleep 5;:");
  const t0 = Date.now();
  const slow = newWorktree(repo, "claude", { name: "slow", base: "fresh", fetchTimeoutMs: 300 });
  assert.ok(Date.now() - t0 < 4000, "the time limit holds");
  assert.equal(slow.base.how, "cached");
});

test("newWorktree: fresh without a remote starts from HEAD and says so", () => {
  const { repo, g } = repoFixture();
  const made = newWorktree(repo, "claude", { name: "local", base: "fresh" });
  assert.equal(head(made.dir), g("rev-parse", "HEAD"));
  assert.equal(made.base.how, "head");
  assert.match(made.base.note, /no remote/);
});

/** A directory symlink, or false after skipping the test where the OS refuses one (Windows without the privilege). */
function trySymlink(t: { skip: (m: string) => void }, target: string, at: string): boolean {
  try {
    fs.symlinkSync(target, at, "dir");
    return true;
  } catch (e) {
    if (process.platform === "win32" && (e as NodeJS.ErrnoException).code === "EPERM") {
      t.skip("creating a symbolic link needs a privilege this Windows account lacks");
      return false;
    }
    throw e;
  }
}

test("newWorktree: a symlinked .worktrees or tree path is refused", (t) => {
  const { root, repo } = repoFixture();
  const elsewhere = path.join(root, "elsewhere");
  fs.mkdirSync(elsewhere);
  if (!trySymlink(t, elsewhere, path.join(repo, ".worktrees"))) return;
  assert.throws(() => newWorktree(repo, "claude", { name: "x" }), /symbolic link/);
  assert.deepEqual(fs.readdirSync(elsewhere), [], "nothing was made behind the link");
  fs.unlinkSync(path.join(repo, ".worktrees"));
  fs.mkdirSync(path.join(repo, ".worktrees"));
  fs.symlinkSync(elsewhere, path.join(repo, ".worktrees", "x"), "dir");
  assert.throws(() => newWorktree(repo, "claude", { name: "x" }), /symbolic link/);
});

test("newWorktree: a .worktrees folder that belongs to another repository is refused with the reason", () => {
  const { repo } = repoFixture();
  fs.mkdirSync(path.join(repo, ".worktrees"));
  execFileSync("git", ["init", "-q", path.join(repo, ".worktrees")]);
  assert.throws(() => newWorktree(repo, "claude", { name: "x" }), /another repository/);
});

/** Every file under `dir`, as text, for a search. */
function allText(dir: string): string {
  if (!fs.existsSync(dir)) return "";
  return fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => fs.readFileSync(path.join(e.parentPath, e.name), "utf8")).join("\n");
}

test(".worktreeinclude: only files that are listed and ignored are copied; names logged, contents never", () => {
  const { repo, g } = repoFixture();
  const SECRET = "TOKEN=wt-include-secret-7f3a9c";
  fs.writeFileSync(path.join(repo, ".gitignore"), ".env\n.env.local\nbuild/\n");
  fs.writeFileSync(path.join(repo, ".worktreeinclude"), "# what a new tree needs\n.env\ntracked.txt\nloose.txt\nconfig/*.json\n");
  fs.writeFileSync(path.join(repo, "tracked.txt"), "committed");
  g("add", ".gitignore", ".worktreeinclude", "tracked.txt");
  g("commit", "-qm", "include");
  fs.writeFileSync(path.join(repo, "tracked.txt"), "local edit, not committed");
  fs.writeFileSync(path.join(repo, ".env"), SECRET, { mode: 0o600 });
  fs.writeFileSync(path.join(repo, ".env.local"), "listed nowhere");
  fs.writeFileSync(path.join(repo, "loose.txt"), "untracked but not ignored");
  fs.mkdirSync(path.join(repo, "build"));
  fs.writeFileSync(path.join(repo, "build", "out.js"), "ignored, not listed");
  setDebugLog(true);
  const out: string[] = [];
  const write = process.stdout.write.bind(process.stdout);
  const log = console.log;
  process.stdout.write = ((chunk: string | Uint8Array) => (out.push(String(chunk)), true)) as typeof process.stdout.write;
  console.log = (...a: unknown[]) => void out.push(a.join(" "));
  let made;
  let store = "";
  try {
    made = newWorktree(repo, "claude", { name: "inc", base: "here" });
    out.push(madeLine(made));
    store = allText(process.env.AGENT_SWITCH_HOME!);
  } finally {
    process.stdout.write = write;
    console.log = log;
    setDebugLog(false);
  }
  assert.deepEqual(made.copied, [".env"]);
  assert.equal(fs.readFileSync(path.join(made.dir, ".env"), "utf8"), SECRET);
  if (process.platform !== "win32") assert.equal(fs.statSync(path.join(made.dir, ".env")).mode & 0o777, 0o600);
  assert.equal(fs.readFileSync(path.join(made.dir, "tracked.txt"), "utf8"), "committed", "a tracked file comes from git, never copied over");
  assert.equal(fs.existsSync(path.join(made.dir, "loose.txt")), false, "listed but not ignored");
  assert.equal(fs.existsSync(path.join(made.dir, ".env.local")), false, "ignored but not listed");
  assert.equal(fs.existsSync(path.join(made.dir, "build", "out.js")), false);
  assert.match(store, /worktree-include/, "the copy is in the debug log");
  assert.match(store, /\.env/, "by name");
  assert.match(out.join("\n"), /Copied from \.worktreeinclude: \.env/);
  for (const [where, text] of [["stdout", out.join("\n")], ["state folder (debug log, stores)", store]] as const) assert.equal(text.includes("wt-include-secret"), false, `no copied byte in ${where}`);
});

test(".worktreeinclude: without the file nothing is copied", () => {
  const { repo } = repoFixture();
  fs.writeFileSync(path.join(repo, ".gitignore"), ".env\n");
  fs.writeFileSync(path.join(repo, ".env"), "x");
  assert.deepEqual(newWorktree(repo, "claude", { name: "none", base: "here" }).copied, []);
});

test("removeWorktree: takes back a pristine checkout and its branch", () => {
  const { repo, g } = repoFixture();
  const made = newWorktree(repo, "claude", { name: "back" });
  assert.deepEqual(removeWorktree(made), { removed: true });
  assert.equal(fs.existsSync(made.dir), false);
  assert.equal(g("branch", "--list", made.branch), "");
});

test("removeWorktree: a tree with a change, an untracked file or a commit is kept with its branch, never forced", () => {
  const { repo, g } = repoFixture();
  const edited = newWorktree(repo, "claude", { name: "edited", base: "here" });
  fs.writeFileSync(path.join(edited.dir, "sub", "f.txt"), "work in progress");
  const untracked = newWorktree(repo, "claude", { name: "untracked", base: "here" });
  fs.writeFileSync(path.join(untracked.dir, "new.txt"), "new work");
  const committed = newWorktree(repo, "claude", { name: "committed", base: "here" });
  fs.writeFileSync(path.join(committed.dir, "c.txt"), "c");
  execFileSync("git", ["-C", committed.dir, "-c", "user.name=t", "-c", "user.email=t@t", "add", "c.txt"]);
  execFileSync("git", ["-C", committed.dir, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "work"]);
  for (const m of [edited, untracked, committed]) {
    const r = removeWorktree(m);
    assert.equal(r.removed, false, m.name);
    assert.match(r.why ?? "", /./, m.name);
    assert.ok(fs.existsSync(m.dir), `${m.name}: the checkout stays`);
    assert.equal(g("branch", "--list", m.branch).replace(/^[*+ ]+/, ""), m.branch, `${m.name}: the branch stays`);
  }
  assert.equal(fs.readFileSync(path.join(edited.dir, "sub", "f.txt"), "utf8"), "work in progress");
});

test(".worktreeinclude: a file the new tree does not ignore is not copied, and its name is reported", () => {
  const { repo, g } = repoFixture();
  fs.writeFileSync(path.join(repo, ".gitignore"), "build/\n");
  fs.writeFileSync(path.join(repo, ".worktreeinclude"), "local.secret\n");
  g("add", ".gitignore", ".worktreeinclude");
  g("commit", "-qm", "include");
  // Ignored in this checkout only: an edit to .gitignore the tree's base does not have.
  fs.appendFileSync(path.join(repo, ".gitignore"), "local.secret\n");
  fs.writeFileSync(path.join(repo, "local.secret"), "s");
  const made = newWorktree(repo, "claude", { name: "skip", base: "here" });
  assert.deepEqual(made.copied, []);
  assert.deepEqual(made.skipped, ["local.secret"]);
  assert.equal(fs.existsSync(path.join(made.dir, "local.secret")), false, "it would be an ordinary untracked file there, and ship would take it");
  assert.match(madeLine(made), /local\.secret/);
});

test(".worktreeinclude: a destination under a symlinked folder of the new tree is refused; nothing lands outside", (t) => {
  const f = repoFixture();
  fs.writeFileSync(path.join(f.repo, ".gitignore"), "config/app.json\n");
  fs.writeFileSync(path.join(f.repo, ".worktreeinclude"), "config/app.json\n");
  f.g("add", ".gitignore", ".worktreeinclude");
  f.g("commit", "-qm", "include");
  const bare = path.join(f.root, "origin.git");
  execFileSync("git", ["init", "-q", "--bare", "-b", "main", bare]);
  f.g("remote", "add", "origin", bare);
  f.g("push", "-q", "origin", "main");
  f.g("remote", "set-head", "origin", "main");
  // The remote's main tracks `config` as a link to a folder outside the repository.
  const outside = path.join(f.root, "outside");
  fs.mkdirSync(outside);
  const other = path.join(f.root, "other");
  execFileSync("git", ["clone", "-q", bare, other]);
  if (!trySymlink(t, outside, path.join(other, "config"))) return;
  const o = (...a: string[]) => execFileSync("git", ["-C", other, "-c", "user.name=t", "-c", "user.email=t@t", ...a], { encoding: "utf8" });
  o("add", "config");
  o("commit", "-qm", "link");
  o("push", "-q", "origin", "main");
  fs.mkdirSync(path.join(f.repo, "config"));
  fs.writeFileSync(path.join(f.repo, "config", "app.json"), "{}");
  const made = newWorktree(f.repo, "claude", { name: "linked", base: "fresh" });
  assert.equal(made.base.how, "fetched");
  assert.deepEqual(fs.readdirSync(outside), [], "nothing was written through the link");
  assert.deepEqual(made.copied, []);
  assert.deepEqual(made.skipped, ["config/app.json"]);
});

test("newWorktree: outside a git repository it says so", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "asw-nogit-"));
  assert.throws(() => newWorktree(dir, "claude"), /not a git repository/);
});

test("parseRun: --model, --effort and --worktree are agent-nexus's before a bare --", () => {
  const r = parseRun(["work", "--model", "opus", "--effort", "high", "--worktree", "--", "--model", "kept"]);
  assert.equal(r.name, "work");
  assert.equal(r.model, "opus");
  assert.equal(r.effort, "high");
  assert.equal(r.worktree, true);
  assert.deepEqual(r.args, ["--model", "kept"]);
  assert.throws(() => parseRun(["work", "--model"]), /--model needs a value/);
});

test("parseRun: --base and --name take values before a bare --", () => {
  const r = parseRun(["work", "--worktree", "--base", "here", "--name", "event-store", "--", "--name", "kept"]);
  assert.equal(r.base, "here");
  assert.equal(r.treeName, "event-store");
  assert.deepEqual(r.args, ["--name", "kept"]);
  assert.throws(() => parseRun(["work", "--worktree", "--base", "stale"]), /--base is fresh or here/);
  assert.throws(() => parseRun(["work", "--base", "here"]), /--base and --name need --worktree/);
});

test("parseArgs: host start --worktree is a switch, --model and --effort take values", () => {
  const p = parseArgs(["host", "start", "work", "--model", "opus", "--effort", "high", "--worktree", "--cwd", "/r"]);
  assert.deepEqual(p.positional, ["start", "work"]);
  assert.equal(p.flags.model, "opus");
  assert.equal(p.flags.effort, "high");
  assert.equal(p.flags.worktree, true);
});
