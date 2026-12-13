// road-to-an-environment-repository-per-project 5.3, the Nexus half: a task folder's trees
// (`<environment repository>/.worktrees/<task>/<member path>`, branch `worktree-<task>`, src/tree-set.ts)
// are known in the Worktrees listing as task-folder trees, grouped by task, and removed one member
// at a time through the one removal (claim, environment check, never forced); the last member's
// removal takes the emptied task folder with it. agent-config's cleanup root (W-H1) is not here.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { newTreeSet } from "../src/tree-set.js";
import { environmentKeeps, nexusMadeHere, removeTree, taskFolderOf, treeMaker, treeRows, TREE_MAKERS, type RemoveDeps, type TreeRow } from "../src/worktrees.js";
import { taskFolderGroups, type RepoTrees } from "../src/commands/worktrees.js";

const row = (p: string, branch: string | null, main = false): TreeRow => ({ path: p, head: "1".repeat(40), branch, locked: false, main });

test("5.3: a tree at <root>/.worktrees/<task>/<member path> on worktree-<task> is a task-folder tree, with its root, task and member", () => {
  assert.ok(TREE_MAKERS.includes("task-folder"));
  const main = "/env/team/api";
  const r = row("/env/.worktrees/task-one/team/api", "worktree-task-one");
  assert.equal(treeMaker(r, main), "task-folder");
  assert.deepEqual(taskFolderOf(r, main), { root: "/env", task: "task-one", member: "team/api" });
  // A member checked out outside the environment repository: the place names the member by the path below the task.
  assert.deepEqual(taskFolderOf(row("/env/.worktrees/t2/lib", "worktree-t2"), "/elsewhere/lib"), { root: "/env", task: "t2", member: "lib" });
  // Nexus made it, so its merged branch may be offered after the removal.
  assert.equal(nexusMadeHere(r, main), true);
});

test("5.3: anything else is not a task-folder tree — another branch, no member below the task, another member's place, the main checkout, the member's own trees", () => {
  const main = "/env/team/api";
  for (const [p, branch] of [
    ["/env/.worktrees/task-one/team/api", "worktree-other"],
    ["/env/.worktrees/task-one/team/api", null],
    ["/env/.worktrees/task-one", "worktree-task-one"],
    ["/env/.worktrees/task-one/lib", "worktree-task-one"],
  ] as const) {
    assert.equal(taskFolderOf(row(p, branch), main), null, `${p} on ${branch}`);
    assert.notEqual(treeMaker(row(p, branch), main), "task-folder", `${p} on ${branch}`);
  }
  assert.equal(taskFolderOf(row(main, "main", true), main), null);
  assert.equal(treeMaker(row("/env/team/api/.worktrees/task-one", "worktree-task-one"), main), "nexus");
  assert.equal(taskFolderOf(row("/env/team/api/.worktrees/task-one/x", "worktree-task-one"), main), null);
});

test("5.3: Windows paths (git's forward slashes or the native backslashes) are read alike, and the root keeps the spelling it was given", () => {
  const main = "C:\\env\\team\\api";
  assert.deepEqual(taskFolderOf(row("C:\\env\\.worktrees\\t\\team\\api", "worktree-t"), main), { root: "C:\\env", task: "t", member: "team/api" });
  assert.deepEqual(taskFolderOf(row("C:/env/.worktrees/t/team/api", "worktree-t"), "C:/env/team/api"), { root: "C:/env", task: "t", member: "team/api" });
  // A drive letter's case does not make it another member.
  assert.deepEqual(taskFolderOf(row("c:/env/.worktrees/t/team/api", "worktree-t"), main), { root: "c:/env", task: "t", member: "team/api" });
});

test("5.3: treeRows carry the task folder (null for every other tree), and an environment record rebuilt from labels that names the task keeps the tree", () => {
  const main = "/env/team/api";
  const rows = [row(main, "main", true), row("/env/.worktrees/t/team/api", "worktree-t"), row("/env/team/api/.worktrees/x", "worktree-x")];
  const out = treeRows(rows, main, null);
  assert.deepEqual(out.map((t) => t.taskFolder), [null, { root: "/env", task: "t", member: "team/api" }, null]);
  assert.deepEqual(out.map((t) => t.maker), ["other", "task-folder", "nexus"]);
  // A record rebuilt from the engine's labels names the main checkout and the tree's name: for a task folder that is the task.
  const read = () => ({ kind: "known" as const, list: [{ id: "demo.t", state: "stopped", tree: "t", dirs: [main] }] });
  assert.ok(environmentKeeps("/env/.worktrees/t/team/api", read, main, "t"));
  assert.equal(environmentKeeps("/env/.worktrees/t/team/api", read, main), null, "without the task's name only the folder's own name counts");
  const kept = treeRows(rows, main, null, () => [], read);
  assert.equal(kept[1]!.removable, false);
  assert.match(kept[1]!.environment!.reason, /demo\.t/);
});

test("5.3: the listing groups task-folder trees by task across repositories, members in listing order", () => {
  const tree = (p: string, task: string | null, member = "") => ({ ...row(p, task ? `worktree-${task}` : "x"), maker: task ? ("task-folder" as const) : ("other" as const), removable: "unknown" as const, reasons: [], sessions: [], environment: null, pr: null, taskFolder: task ? { root: "/env", task, member } : null });
  const repos: RepoTrees[] = [
    { repository: "/env/team/api", verdicts: "unknown", worktrees: [tree("/env/team/api", null), tree("/env/.worktrees/a/team/api", "a", "team/api"), tree("/env/.worktrees/b/team/api", "b", "team/api")] },
    { repository: "/env/lib", verdicts: "unknown", worktrees: [tree("/env/lib", null), tree("/env/.worktrees/a/lib", "a", "lib")] },
  ];
  assert.deepEqual(taskFolderGroups(repos), [
    { root: "/env", task: "a", folder: path.join("/env", ".worktrees", "a"), members: [{ member: "team/api", repository: "/env/team/api", path: "/env/.worktrees/a/team/api" }, { member: "lib", repository: "/env/lib", path: "/env/.worktrees/a/lib" }] },
    { root: "/env", task: "b", folder: path.join("/env", ".worktrees", "b"), members: [{ member: "team/api", repository: "/env/team/api", path: "/env/.worktrees/b/team/api" }] },
  ]);
  assert.deepEqual(taskFolderGroups([repos[0]!].map((r) => ({ ...r, worktrees: r.worktrees.slice(0, 1) }))), []);
  // Review finding (Codex, low): a Windows root spelled with another drive case or slashes is the same task folder.
  const win: RepoTrees[] = [
    { repository: "C:\\env\\api", verdicts: "unknown", worktrees: [{ ...tree("C:\\env\\.worktrees\\t\\api", "t", "api"), taskFolder: { root: "C:\\env", task: "t", member: "api" } }] },
    { repository: "c:/env/lib", verdicts: "unknown", worktrees: [{ ...tree("c:/env/.worktrees/t/lib", "t", "lib"), taskFolder: { root: "c:/env", task: "t", member: "lib" } }] },
  ];
  assert.deepEqual(taskFolderGroups(win).map((g) => g.members.map((m) => m.member)), [["api", "lib"]]);
});

// ---------- real git: one member at a time ----------

const git = (cwd: string, ...a: string[]) => execFileSync("git", ["-C", cwd, "-c", "user.name=t", "-c", "user.email=t@t", ...a], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

function checkout(dir: string, files: Record<string, string>): string {
  fs.mkdirSync(dir, { recursive: true });
  git(dir, "init", "-q", "-b", "main");
  for (const [rel, body] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), body);
  }
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", "init");
  return dir;
}

/** An environment repository with members `team/api` and `lib`, and a task folder `task-one` holding a tree of each. */
function taskFolder() {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "asw-taskreg-")));
  checkout(root, { "agent-environment.yml": "name: demo\n", ".gitignore": "/team/\n/lib/\n" });
  const api = checkout(path.join(root, "team", "api"), { "a.txt": "a\n" });
  const lib = checkout(path.join(root, "lib"), { "l.txt": "l\n" });
  const folder = { root, members: [{ name: "api", path: "team/api", dir: api, reached: true }, { name: "lib", path: "lib", dir: lib, reached: true }], links: [] };
  const set = newTreeSet([api, lib], "claude", { name: "task-one", base: "here" }, { taskFolder: folder });
  assert.deepEqual(set.missing, []);
  return { root, api, lib, apiTree: set.made[0]!.dir, libTree: set.made[1]!.dir, taskDir: path.join(root, ".worktrees", "task-one") };
}

function deps(steps: string[] = []): RemoveDeps & { journal: { path: string; action: string }[] } {
  const journal: { path: string; action: string }[] = [];
  // The members have no remote here: the merged PR stands in for the proof.
  return { ac: null, mergedHead: () => true, environments: () => ({ kind: "absent" as const }), journal, record: (e) => void journal.push({ path: e.path, action: e.action }), step: (at) => void steps.push(at) } as RemoveDeps & { journal: typeof journal };
}

test("5.3: a member's tree is removed alone, through the claim; the task folder stays while another member's tree is in it, and goes with the last", () => {
  const t = taskFolder();
  const steps: string[] = [];
  const d = deps(steps);
  const plan = removeTree(t.apiTree, { yes: false }, d);
  assert.match(plan.plan ?? "", /would remove/);
  const first = removeTree(t.apiTree, { yes: true }, d);
  assert.equal(first.removed, true, first.refused ?? "");
  assert.deepEqual(steps, ["claimed", "removing"], "the removal claims the tree (4.7) before it reads Agent Environment");
  assert.equal(first.nexusBranch, true, "the merged worktree-<task> branch may be offered");
  assert.equal(first.main, t.api);
  assert.equal(fs.existsSync(t.apiTree), false);
  assert.equal(fs.existsSync(path.join(t.taskDir, "team")), false, "the folders the removal emptied go");
  assert.ok(fs.existsSync(t.libTree), "the other member's tree is untouched");
  assert.equal(git(t.lib, "worktree", "list", "--porcelain").includes("task-one"), true);
  assert.equal(git(t.api, "branch", "--list", "worktree-task-one").replace(/^[*+ ]+/, ""), "worktree-task-one", "the branch stays");
  const last = removeTree(t.libTree, { yes: true }, d);
  assert.equal(last.removed, true, last.refused ?? "");
  assert.equal(fs.existsSync(t.taskDir), false, "the emptied task folder goes with its last tree");
  assert.ok(fs.existsSync(path.join(t.root, ".worktrees")), ".worktrees itself stays");
  assert.deepEqual(d.journal.map((j) => j.action), ["worktree removed", "worktree removed"]);
});

test("5.3: a member's tree with changes is kept, never forced, and the task folder and the other member stay", () => {
  const t = taskFolder();
  // The bytes git checked out: with core.autocrlf (Windows' default) that is `a\r\n`, and writing `a\n` back is a change.
  const checkedOut = fs.readFileSync(path.join(t.apiTree, "a.txt"));
  fs.writeFileSync(path.join(t.apiTree, "a.txt"), "changed\n");
  const r = removeTree(t.apiTree, { yes: true }, deps());
  assert.equal(r.removed, false);
  assert.match(r.refused ?? "", /changes|modified/);
  assert.ok(fs.existsSync(t.apiTree));
  assert.ok(fs.existsSync(t.libTree));
  // A file left in the task folder beside the trees keeps the folder after both trees went.
  fs.writeFileSync(path.join(t.apiTree, "a.txt"), checkedOut);
  fs.writeFileSync(path.join(t.taskDir, "notes.txt"), "mine\n");
  const api = removeTree(t.apiTree, { yes: true }, deps());
  assert.equal(api.removed, true, api.refused ?? "");
  const lib = removeTree(t.libTree, { yes: true }, deps());
  assert.equal(lib.removed, true, lib.refused ?? "");
  assert.equal(fs.readFileSync(path.join(t.taskDir, "notes.txt"), "utf8"), "mine\n", "a folder with anything else in it is never removed");
});

test("5.3: an environment that uses a member's tree keeps that tree; the other member is removed", () => {
  const t = taskFolder();
  const env = () => ({ kind: "known" as const, list: [{ id: "demo.task-one", state: "ready", dirs: [t.apiTree] }] });
  const kept = removeTree(t.apiTree, { yes: true }, { ...deps(), environments: env });
  assert.equal(kept.removed, false);
  assert.match(kept.refused ?? "", /demo\.task-one runs in it/);
  assert.equal(removeTree(t.libTree, { yes: true }, { ...deps(), environments: env }).removed, true);
  assert.ok(fs.existsSync(t.apiTree));
});

test("5.3: with agent-config installed its apply takes the member's tree (by the member's branch, in the member's repository), and the emptied task folder goes", () => {
  const t = taskFolder();
  assert.equal(removeTree(t.libTree, { yes: true }, deps()).removed, true);
  const asked: string[][] = [];
  const ac = (args: string[]) => {
    asked.push(args);
    // agent-config's own git removes the tree; Nexus prunes what that emptied.
    git(t.api, "worktree", "remove", t.apiTree);
    return { status: 0, stdout: JSON.stringify({ outcomes: [{ path: t.apiTree, removed: true }] }) };
  };
  const r = removeTree(t.apiTree, { yes: true }, { ...deps(), ac });
  assert.equal(r.removed, true, r.refused ?? "");
  assert.equal(r.by, "agent-config");
  assert.deepEqual(asked, [["worktree:cleanup", "apply", t.api, "--branch=worktree-task-one", "--json"]]);
  assert.equal(fs.existsSync(t.taskDir), false);
});
