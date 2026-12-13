// road-to-an-environment-repository-per-project 5.2 (ADR-012 § Proposed amendment, option B): only
// where the reached members point at each other, the task's trees sit at
// `<environment repository>/.worktrees/<task>/<member path>` — real `git worktree add`, branch
// `worktree-<task>` per member, no links. Otherwise the trees stay at `<repo>/.worktrees/<task>`.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import type { EnvironmentReply } from "../src/environment.js";
import { removeWorktree } from "../src/start-choice.js";
import { resolveTaskFolder, taskFolderLine } from "../src/task-folder.js";
import { newTreeSet, startTrees, treeReach, treeSetLines } from "../src/tree-set.js";
import { readTreeDefaults, setTaskFolders, setTreeDefault } from "../src/worktree-default.js";

const git = (cwd: string, ...a: string[]) => execFileSync("git", ["-C", cwd, ...a], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

function checkout(dir: string, files: Record<string, string>): string {
  fs.mkdirSync(dir, { recursive: true });
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.email", "t@example.com");
  git(dir, "config", "user.name", "t");
  for (const [rel, body] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), body);
  }
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", "init");
  return dir;
}

/** An environment repository (itself a git repository) with members `team/api` (pointing at `lib`) and `lib`. */
function envRepo(): { root: string; api: string; lib: string } {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "asw-taskf-")));
  checkout(root, { "agent-environment.yml": "name: demo\n", ".gitignore": "/team/\n/lib/\n" });
  const api = checkout(path.join(root, "team", "api"), { "composer.json": JSON.stringify({ repositories: [{ type: "path", url: "../../lib" }] }) });
  const lib = checkout(path.join(root, "lib"), { "lib.txt": "lib\n" });
  return { root, api, lib };
}

const OPTS = { name: "task-one", base: "here" as const };

/** What `agent-environment project --json` answers for the repository. */
function projectReply(root: string, members: Record<string, string>): EnvironmentReply {
  return {
    kind: "json",
    exit: 0,
    json: { contract: 1, repository: root, members: Object.entries(members).map(([name, p]) => ({ name, path: p, dir: path.join(root, ...p.split("/")), state: "present" })) },
  };
}

test("5.2: with a task folder the trees sit side by side below the environment repository, one branch name each", () => {
  const e = envRepo();
  const folder = { root: e.root, members: [{ name: "api", path: "team/api", dir: e.api, reached: true }, { name: "lib", path: "lib", dir: e.lib, reached: true }], links: [] };
  const set = newTreeSet([e.api, e.lib], "claude", OPTS, { taskFolder: folder });
  assert.deepEqual(set.missing, []);
  assert.deepEqual(set.made.map((m) => m.dir), [path.join(e.root, ".worktrees", "task-one", "team", "api"), path.join(e.root, ".worktrees", "task-one", "lib")]);
  assert.deepEqual(set.made.map((m) => m.branch), ["worktree-task-one", "worktree-task-one"]);
  // A real tree of each member, no link: the relative reference resolves in the task folder.
  assert.equal(fs.lstatSync(set.made[0]!.dir).isSymbolicLink(), false);
  assert.equal(git(set.made[0]!.dir, "rev-parse", "--abbrev-ref", "HEAD"), "worktree-task-one");
  assert.ok(fs.existsSync(path.resolve(set.made[0]!.dir, "../../lib/lib.txt")));
  const slashes = (p: string) => p.replace(/\\/g, "/").toLowerCase();
  assert.ok(slashes(git(e.api, "worktree", "list", "--porcelain")).includes(slashes(set.made[0]!.dir)));
  // The environment repository's own status stays clean: the task folder is excluded, not committed.
  assert.equal(git(e.root, "status", "--porcelain"), "");
  assert.ok(fs.readFileSync(path.join(e.root, ".git", "info", "exclude"), "utf8").split(/\r?\n/).includes("/.worktrees/"));
  // Members keep no tree of their own for this task.
  assert.equal(fs.existsSync(path.join(e.api, ".worktrees")), false);
});

test("5.2: a reached repository that is no member of the environment repository keeps its usual tree", () => {
  const e = envRepo();
  const other = checkout(fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "asw-taskf-other-"))), { "o.txt": "o\n" });
  const folder = { root: e.root, members: [{ name: "api", path: "team/api", dir: e.api, reached: true }, { name: "lib", path: "lib", dir: e.lib, reached: true }], links: [] };
  const set = newTreeSet([e.api, other], "claude", OPTS, { taskFolder: folder });
  assert.deepEqual(set.made.map((m) => m.dir), [path.join(e.root, ".worktrees", "task-one", "team", "api"), path.join(other, ".worktrees", "task-one")]);
});

test("5.2: a member whose branch is taken is that member's failure, named, and the others continue", () => {
  const e = envRepo();
  git(e.lib, "branch", "worktree-task-one");
  const folder = { root: e.root, members: [{ name: "api", path: "team/api", dir: e.api, reached: true }, { name: "lib", path: "lib", dir: e.lib, reached: true }], links: [] };
  const set = newTreeSet([e.api, e.lib], "claude", OPTS, { taskFolder: folder });
  assert.equal(set.made.length, 1);
  assert.equal(set.missing.length, 1);
  assert.match(set.missing[0]!.why, /the branch worktree-task-one exists already/);
  const qc = process.platform === "win32" ? '"' : "'";
  assert.match(treeSetLines(set, folder)[1]!, new RegExp(`git -C ${qc}.*${qc} worktree add ${qc}.*task-one.*lib${qc} -b worktree-task-one$`));
});

test("5.2: a link on the task folder's way is refused, never followed", { skip: process.platform === "win32" ? "a symbolic link needs a privilege on Windows" : false }, () => {
  const e = envRepo();
  const elsewhere = fs.mkdtempSync(path.join(os.tmpdir(), "asw-taskf-elsewhere-"));
  fs.symlinkSync(elsewhere, path.join(e.root, ".worktrees"));
  const folder = { root: e.root, members: [{ name: "api", path: "team/api", dir: e.api, reached: true }, { name: "lib", path: "lib", dir: e.lib, reached: true }], links: [] };
  const set = newTreeSet([e.api, e.lib], "claude", OPTS, { taskFolder: folder });
  assert.equal(set.made.length, 0);
  assert.ok(set.missing.every((m) => /symbolic link/.test(m.why)));
  assert.deepEqual(fs.readdirSync(elsewhere), []);
});

test("5.2: taking a pristine tree back also removes the task folder's emptied folders, and nothing else", () => {
  const e = envRepo();
  const folder = { root: e.root, members: [{ name: "api", path: "team/api", dir: e.api, reached: true }, { name: "lib", path: "lib", dir: e.lib, reached: true }], links: [] };
  const set = newTreeSet([e.api, e.lib], "claude", OPTS, { taskFolder: folder });
  assert.deepEqual(removeWorktree(set.made[0]!), { removed: true });
  assert.equal(fs.existsSync(path.join(e.root, ".worktrees", "task-one", "team")), false);
  assert.ok(fs.existsSync(path.join(e.root, ".worktrees", "task-one", "lib")));
  assert.deepEqual(removeWorktree(set.made[1]!), { removed: true });
  assert.equal(fs.existsSync(path.join(e.root, ".worktrees", "task-one")), false);
  assert.ok(fs.existsSync(path.join(e.root, ".worktrees")));
});

test("5.2: startTrees places the set in a task folder only when the resolver finds one, and says why", () => {
  const e = envRepo();
  const t = startTrees(e.api, "claude", OPTS, [e.api, e.lib], {
    taskFolder: () => ({ folder: { root: e.root, members: [{ name: "api", path: "team/api", dir: e.api, reached: true }, { name: "lib", path: "lib", dir: e.lib, reached: true }], links: [{ from: "api", to: "lib", file: "composer.json", kind: "composer-path", ref: "../../lib" }] } }),
  });
  assert.equal(t.start.dir, path.join(e.root, ".worktrees", "task-one", "team", "api"));
  assert.match(t.lines[0]!, /^Task folder .*task-one: api points at lib \(composer\.json: \.\.\/\.\.\/lib\); their trees sit side by side\.$/);
  const plain = startTrees(e.lib, "claude", { ...OPTS, name: "task-two" }, [e.lib, e.api], { taskFolder: () => ({ folder: null, why: "the reached members do not point at each other" }) });
  assert.equal(plain.start.dir, path.join(e.lib, ".worktrees", "task-two"));
  assert.equal(plain.lines[0], "Trees stay in each repository: the reached members do not point at each other.");
});

test("5.2 (council 2026-12-13, option A): a start in one member also gets trees of the members its build points at, for the build only", () => {
  const e = envRepo();
  const core = checkout(path.join(e.root, "core"), { "c.txt": "c\n" });
  fs.writeFileSync(path.join(e.lib, "package.json"), JSON.stringify({ dependencies: { core: "file:../core" } }));
  git(e.lib, "add", "package.json");
  git(e.lib, "commit", "-qm", "core");
  const resolver = (c: readonly string[]) => resolveTaskFolder(c, { on: () => true, call: () => projectReply(e.root, { api: "team/api", lib: "lib", core: "core", spare: "team/spare" }) });
  const t = startTrees(e.api, "claude", OPTS, [e.api], { taskFolder: resolver });
  const at = (...p: string[]) => path.join(e.root, ".worktrees", "task-one", ...p);
  assert.equal(t.start.dir, at("team", "api"));
  assert.deepEqual(t.made.map((m) => m.dir), [at("team", "api"), at("lib"), at("core")]);
  assert.deepEqual(t.buildOnly.map((m) => m.dir), [at("lib"), at("core")]);
  assert.ok(fs.existsSync(path.resolve(t.start.dir, "../../lib/package.json")));
  assert.match(t.lines[0]!, /api points at lib .*lib points at core .*; their trees sit side by side\. For the build only, not reached by the session: lib, core\.$/);
  // J6: the recorded reach stays the start checkout.
  assert.deepEqual(treeReach({ projectId: "p", reach: [e.api] }, t)?.reach, [t.start.cwd]);
  assert.equal(fs.existsSync(at("team", "spare")), false, "a member nothing points at gets no tree");
});

test("5.2: a start whose member points at nothing keeps its own tree, exactly as before", () => {
  const e = envRepo();
  const t = startTrees(e.lib, "claude", OPTS, [e.lib], { taskFolder: (c) => resolveTaskFolder(c, { on: () => true, call: () => projectReply(e.root, { api: "team/api", lib: "lib" }) }) });
  assert.equal(t.start.dir, path.join(e.lib, ".worktrees", "task-one"));
  assert.deepEqual(t.buildOnly, []);
  assert.equal(t.lines[0], `Trees stay in each repository: the reached members of ${e.root} do not point at another member.`);
});

test("5.2: without a resolver a single-repository start asks nothing", () => {
  const e = envRepo();
  const t = startTrees(e.api, "claude", OPTS, [e.api]);
  assert.equal(t.start.dir, path.join(e.api, ".worktrees", "task-one"));
  assert.deepEqual(t.buildOnly, []);
});

test("5.2: a task folder whose name is taken is refused whole, so two tasks never share one", () => {
  const e = envRepo();
  fs.mkdirSync(path.join(e.root, ".worktrees", "task-one"), { recursive: true });
  const folder = { root: e.root, members: [{ name: "api", path: "team/api", dir: e.api, reached: true }, { name: "lib", path: "lib", dir: e.lib, reached: true }], links: [] };
  const set = newTreeSet([e.api, e.lib], "claude", OPTS, { taskFolder: folder });
  assert.deepEqual(set.made, []);
  assert.ok(set.missing.every((m) => /task folder .* exists already/.test(m.why)), JSON.stringify(set.missing));
});

test("5.2: the line for a tree not made quotes its paths, and offers no command after a refused link", () => {
  const folder = { root: "/env/Client Work", members: [{ name: "api", path: "api", dir: "/env/Client Work/api", reached: true }], links: [] };
  const lines = treeSetLines({ name: "t", made: [], missing: [{ repo: "/code/My Repo", why: "the branch worktree-t exists already" }, { repo: "/code/b", why: "refused: /code/b/.worktrees is a symbolic link" }] }, folder, "linux");
  assert.match(lines[0]!, /git -C '\/code\/My Repo' worktree add '\.worktrees\/t' -b worktree-t$/);
  assert.doesNotMatch(lines[1]!, /git -C/);
});

test("5.2: an info/exclude that is a link is never written through", { skip: process.platform === "win32" ? "a symbolic link needs a privilege on Windows" : false }, () => {
  const e = envRepo();
  const outside = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "asw-taskf-excl-")), "exclude");
  fs.writeFileSync(outside, "# elsewhere\n");
  const excl = path.join(e.root, ".git", "info", "exclude");
  fs.rmSync(excl, { force: true });
  fs.symlinkSync(outside, excl);
  const folder = { root: e.root, members: [{ name: "api", path: "team/api", dir: e.api, reached: true }, { name: "lib", path: "lib", dir: e.lib, reached: true }], links: [] };
  newTreeSet([e.api, e.lib], "claude", OPTS, { taskFolder: folder });
  assert.equal(fs.readFileSync(outside, "utf8"), "# elsewhere\n");
});

test("5.1: the resolver is silent while task folders are off, and asks nothing", () => {
  const e = envRepo();
  let calls = 0;
  const r = resolveTaskFolder([e.api, e.lib], { on: () => false, call: () => (calls++, projectReply(e.root, {})) });
  assert.deepEqual(r, { folder: null, why: null });
  assert.equal(calls, 0);
});

test("5.1: the resolver finds the members, their link, and the environment repository through Agent Environment", () => {
  const e = envRepo();
  let args: string[] = [];
  const r = resolveTaskFolder([path.join(e.api), e.lib], { on: () => true, call: (a) => ((args = a), projectReply(e.root, { api: "team/api", lib: "lib", gone: "gone" })) });
  assert.deepEqual(args, ["project", `--dir=${e.api}`, "--json"]);
  assert.ok(r.folder);
  assert.equal(r.folder.root, e.root);
  assert.deepEqual(r.folder.members.map((m) => [m.name, m.path, m.reached]), [["api", "team/api", true], ["lib", "lib", true]]);
  assert.deepEqual(r.folder.links.map((l) => [l.from, l.to]), [["api", "lib"]]);
});

test("5.1: members that do not point at each other keep the usual trees, and the line says so", () => {
  const e = envRepo();
  fs.writeFileSync(path.join(e.api, "composer.json"), "{}");
  git(e.api, "commit", "-qam", "no path repo");
  const r = resolveTaskFolder([e.api, e.lib], { on: () => true, call: () => projectReply(e.root, { api: "team/api", lib: "lib" }) });
  assert.deepEqual(r, { folder: null, why: `the reached members of ${e.root} do not point at another member` });
});

test("5.1: no Agent Environment, no environment repository, or one reached member: no task folder, and why", () => {
  const e = envRepo();
  const absent = resolveTaskFolder([e.api, e.lib], { on: () => true, call: () => ({ kind: "absent" }) });
  assert.equal(absent.folder, null);
  assert.match(absent.why ?? "", /agent-environment is not installed/);
  const unavailable = resolveTaskFolder([e.api, e.lib], { on: () => true, call: () => ({ kind: "unavailable", reason: "timeout" }) });
  assert.match(unavailable.why ?? "", /could not be read \(timeout\)/);
  const none = resolveTaskFolder([e.api, e.lib], { on: () => true, call: () => ({ kind: "json", exit: 1, json: { contract: 1, error: { exit: 1, message: "no environment repository above x" } } }) });
  assert.match(none.why ?? "", /^no environment repository above/);
  const one = resolveTaskFolder([e.api, e.lib], { on: () => true, call: () => projectReply(e.root, { other: "other" }) });
  assert.match(one.why ?? "", /none of the reached repositories is a member of/);
});

test("5.2: the line names every link once per pair", () => {
  const line = taskFolderLine("/env/.worktrees/t", [
    { from: "api", to: "lib", file: "composer.json", kind: "composer-path", ref: "../lib" },
    { from: "api", to: "lib", file: "package.json", kind: "npm-file", ref: "file:../lib" },
    { from: "infra", to: "api", file: "docker-compose.yml", kind: "compose", ref: "../api" },
  ]);
  assert.equal(line, "Task folder /env/.worktrees/t: api points at lib (composer.json: ../lib), infra points at api (docker-compose.yml: ../api); their trees sit side by side.");
});

test("5.1: task folders are off by default; on and off are stored beside the tree default and survive its --all", () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "asw-taskf-set-")), "worktree-default.json");
  assert.equal(readTreeDefaults(file, () => false).taskFolders, "off");
  setTaskFolders("on", file);
  assert.equal(readTreeDefaults(file).taskFolders, "on");
  setTreeDefault("off", { all: true }, file);
  assert.equal(readTreeDefaults(file).taskFolders, "on");
  setTaskFolders("off", file);
  assert.equal(readTreeDefaults(file).taskFolders, "off");
});

test("5.2: both starts that make trees (run and host start) ask the task-folder resolver", () => {
  const src = (f: string) => fs.readFileSync(new URL(`../../src/commands/${f}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");
  for (const f of ["host.ts", "profiles.ts"]) {
    const calls = src(f).match(/startTrees\([^\n]*\)/g) ?? [];
    assert.ok(calls.length > 0, f);
    for (const c of calls) assert.match(c, /\{ taskFolder: resolveTaskFolder \}\)$/, `${f}: ${c}`);
  }
});

test("5.2: an info folder that is a link is never written through either", { skip: process.platform === "win32" ? "a symbolic link needs a privilege on Windows" : false }, () => {
  const e = envRepo();
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), "asw-taskf-info-"));
  fs.rmSync(path.join(e.root, ".git", "info"), { recursive: true, force: true });
  fs.symlinkSync(outside, path.join(e.root, ".git", "info"));
  const folder = { root: e.root, members: [{ name: "api", path: "team/api", dir: e.api, reached: true }, { name: "lib", path: "lib", dir: e.lib, reached: true }], links: [] };
  newTreeSet([e.api, e.lib], "claude", OPTS, { taskFolder: folder });
  assert.deepEqual(fs.readdirSync(outside), []);
});

test("5.2: a set that made no tree leaves no task folder behind, so the name can be used again", () => {
  const e = envRepo();
  git(e.api, "branch", "worktree-task-one");
  git(e.lib, "branch", "worktree-task-one");
  const folder = { root: e.root, members: [{ name: "api", path: "team/api", dir: e.api, reached: true }, { name: "lib", path: "lib", dir: e.lib, reached: true }], links: [] };
  const set = newTreeSet([e.api, e.lib], "claude", OPTS, { taskFolder: folder });
  assert.deepEqual(set.made, []);
  assert.equal(fs.existsSync(path.join(e.root, ".worktrees", "task-one")), false);
});

test("5.2: on Windows the command for a tree not made is quoted for cmd", () => {
  const lines = treeSetLines({ name: "t", made: [], missing: [{ repo: "C:\\Client Work\\api", why: "the branch worktree-t exists already" }] }, undefined, "win32");
  assert.match(lines[0]!, /git -C "C:\\Client Work\\api" worktree add "\.worktrees\/t" -b worktree-t$/);
});

test("5.2: on Windows a path a shell would expand gets no command to paste", () => {
  for (const repo of ["C:\\work\\$(whoami)\\api", "C:\\work\\%USERNAME%\\api", "C:\\work\\a&b"]) {
    const [line] = treeSetLines({ name: "t", made: [], missing: [{ repo, why: "the branch worktree-t exists already" }] }, undefined, "win32");
    assert.doesNotMatch(line!, /git -C/, repo);
  }
});

test("5.2: a .worktrees folder another start just made is no reason to refuse this task's folder", () => {
  const e = envRepo();
  const folder = { root: e.root, members: [{ name: "api", path: "team/api", dir: e.api, reached: true }, { name: "lib", path: "lib", dir: e.lib, reached: true }], links: [] };
  const first = newTreeSet([e.api], "claude", { ...OPTS, name: "task-a" }, { taskFolder: folder });
  const second = newTreeSet([e.lib], "claude", { ...OPTS, name: "task-b" }, { taskFolder: folder });
  assert.equal(first.made.length, 1);
  assert.deepEqual(second.missing, []);
});

test("5.5a: the pin project --json carries reaches the task folder and its trees; a root that is not the pinned one gets no tree", () => {
  const e = envRepo();
  const st = fs.statSync(e.root, { bigint: true });
  const pin = { dev: String(st.dev), ino: String(st.ino) };
  const reply = projectReply(e.root, { api: "team/api", lib: "lib" }) as Extract<EnvironmentReply, { kind: "json" }>;
  const answer = resolveTaskFolder([e.api], { on: () => true, call: () => ({ ...reply, json: { ...reply.json, pin: { dir: e.root, ...pin, at: "2026-12-13T00:00:00Z" } } }) as EnvironmentReply });
  assert.deepEqual(answer.folder?.pin, pin);
  const set = newTreeSet([e.api, e.lib], "claude", OPTS, { taskFolder: answer.folder! });
  assert.deepEqual(set.missing, []);
  assert.deepEqual(set.made.map((m) => m.taskFolder?.pin), [pin, pin]);
  assert.deepEqual(removeWorktree(set.made[0]!), { removed: true });
  const other = newTreeSet([e.api, e.lib], "claude", { ...OPTS, name: "task-two" }, { taskFolder: { ...answer.folder!, pin: { dev: pin.dev, ino: `${BigInt(pin.ino) + 1n}` } } });
  assert.equal(other.made.length, 0);
  assert.ok(other.missing.length > 0 && other.missing.every((m) => /not the environment repository Agent Environment pinned/.test(m.why)), JSON.stringify(other.missing));
  assert.equal(fs.existsSync(path.join(e.root, ".worktrees", "task-two")), false);
});

test("5.5a review: Agent Environment's pin refusal, or a pin Nexus cannot read, stops the start before any tree is made", () => {
  const e = envRepo();
  const reply = projectReply(e.root, { api: "team/api", lib: "lib" }) as Extract<EnvironmentReply, { kind: "json" }>;
  const mismatch: EnvironmentReply = { kind: "json", exit: 2, json: { contract: 1, error: { exit: 2, code: "root-pin-mismatch", message: `the environment repository pinned at ${e.root} is not the folder there now` } } };
  const bad: EnvironmentReply = { ...reply, json: { ...reply.json, pin: { dir: e.root, dev: 16777232, ino: 99 } } };
  for (const answer of [mismatch, bad]) {
    const placed = resolveTaskFolder([e.api], { on: () => true, call: () => answer });
    assert.equal(placed.refused, true);
    let made = 0;
    assert.throws(
      () => startTrees(e.api, "claude", OPTS, [e.api, e.lib], { taskFolder: () => placed, make: () => (made++, undefined as never) }),
      /could not make the start tree: refused: /,
    );
    assert.equal(made, 0, "no tree, not even a plain one in the checkout the path reaches");
  }
  assert.equal(fs.existsSync(path.join(e.api, ".worktrees")), false);
  assert.equal(fs.existsSync(path.join(e.root, ".worktrees")), false);
});

test("5.5a review: a tree in a task folder whose root is not the pinned folder any more is kept, never removed", () => {
  const e = envRepo();
  const st = fs.statSync(e.root, { bigint: true });
  const folder = { root: e.root, members: [{ name: "api", path: "team/api", dir: e.api, reached: true }, { name: "lib", path: "lib", dir: e.lib, reached: true }], links: [], pin: { dev: String(st.dev), ino: String(st.ino) } };
  const set = newTreeSet([e.api, e.lib], "claude", OPTS, { taskFolder: folder });
  assert.equal(set.made.length, 2);
  const stale = { ...set.made[0]!, taskFolder: { ...set.made[0]!.taskFolder!, pin: { dev: String(st.dev), ino: `${st.ino + 1n}` } } };
  const r = removeWorktree(stale);
  assert.equal(r.removed, false);
  assert.match((r as { why: string }).why, /not the environment repository Agent Environment pinned/);
  assert.ok(fs.existsSync(set.made[0]!.dir), "the tree stays");
  assert.match(git(e.api, "branch", "--list", "worktree-task-one"), /worktree-task-one/);
});
