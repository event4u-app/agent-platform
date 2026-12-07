// road-to-projects-that-know-their-repositories 0.3 and 1.1 (J1): projects.json —
// atomic replace, the revision check, unknown keys kept, and a fixture for each
// crash point of a write. Temp folders only; no real state folder is touched.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import {
  addMember,
  createProject,
  findProject,
  mutateProjects,
  ProjectError,
  readProjects,
  removeMember,
  removeProject,
  renameProject,
  sanitizeRemote,
  scanForRepos,
  setFlag,
  setMain,
  type Project,
} from "../src/projects.js";
import { StoreRefused } from "../src/store-guard.js";

const tmp = () => fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "asw-proj-")));

function gitRepo(dir: string, remote?: string): string {
  fs.mkdirSync(dir, { recursive: true });
  const g = (...a: string[]) => execFileSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@t", ...a], { encoding: "utf8" });
  g("init", "-q", "-b", "main");
  fs.writeFileSync(path.join(dir, "f.txt"), "x");
  g("add", ".");
  g("commit", "-qm", "init");
  if (remote) g("remote", "add", "origin", remote);
  return dir;
}

const code = (fn: () => unknown): string => {
  try {
    fn();
  } catch (e) {
    if (e instanceof ProjectError) return e.code;
    throw e;
  }
  return "no error";
};

test("an absent file is no projects; nothing is written by a read", () => {
  const file = path.join(tmp(), "projects.json");
  assert.deepEqual(readProjects(file), { state: "absent", projects: [] });
  assert.equal(fs.existsSync(file), false);
});

test("create, then every member change bumps the project's revision; a stale revision is refused and nothing is written", () => {
  const root = tmp();
  const file = path.join(root, "projects.json");
  const api = gitRepo(path.join(root, "api"), "git@github.com:org/api.git");
  const web = gitRepo(path.join(root, "web"));
  const p = createProject("Shop", [api], { file });
  assert.equal(p.revision, 1);
  assert.deepEqual(p.members.map((m) => [m.kind, path.basename(m.path), m.main, m.remote]), [["repo", "api", true, "github.com/org/api"]]);
  const p2 = addMember(p.id, web, "repo", { file, expect: 1 });
  assert.equal(p2.revision, 2);
  const before = fs.readFileSync(file, "utf8");
  assert.equal(code(() => renameProject(p.id, "Other", { file, expect: 1 })), "stale-revision");
  assert.equal(fs.readFileSync(file, "utf8"), before);
  assert.equal(renameProject(p.id, "Other", { file, expect: 2 }).name, "Other");
});

test("one member is main; set-main moves it; the main member cannot be removed while others stay", () => {
  const root = tmp();
  const file = path.join(root, "projects.json");
  const a = gitRepo(path.join(root, "a"));
  const b = gitRepo(path.join(root, "b"));
  const p = createProject("P", [a, b], { file });
  assert.deepEqual(p.members.map((m) => m.main), [true, false]);
  const q = setMain(p.id, b, { file });
  assert.deepEqual(q.members.map((m) => m.main), [false, true]);
  assert.equal(code(() => removeMember(p.id, b, { file })), "main-member");
  assert.equal(removeMember(p.id, a, { file }).members.length, 1);
});

test("the same folder twice in one project is refused; a folder in two projects is allowed (owner J-Q1 = 2)", () => {
  const root = tmp();
  const file = path.join(root, "projects.json");
  const shared = gitRepo(path.join(root, "javascript"));
  const p = createProject("Apps", [shared], { file });
  assert.equal(code(() => addMember(p.id, shared, "repo", { file })), "duplicate-member");
  const q = createProject("Packages", [shared], { file });
  assert.notEqual(q.id, p.id);
  assert.equal(readProjects(file).projects.length, 2);
});

test("two clones of one remote stay two members", () => {
  const root = tmp();
  const file = path.join(root, "projects.json");
  const one = gitRepo(path.join(root, "api"), "https://github.com/org/api.git");
  const two = gitRepo(path.join(root, "api copy"), "git@github.com:org/api.git");
  const p = createProject("P", [one, two], { file });
  assert.equal(p.members.length, 2);
  assert.deepEqual(p.members.map((m) => m.remote), ["github.com/org/api", "github.com/org/api"]);
});

test("a plain folder is a member of kind folder; a repository given by a subfolder or a worktree is stored by its main checkout", () => {
  const root = tmp();
  const file = path.join(root, "projects.json");
  const repo = gitRepo(path.join(root, "app"));
  fs.mkdirSync(path.join(repo, "sub"));
  execFileSync("git", ["-C", repo, "worktree", "add", "-q", path.join(repo, ".worktrees", "x"), "-b", "worktree-x"]);
  const plain = path.join(root, "notes");
  fs.mkdirSync(plain);
  const p = createProject("P", [path.join(repo, "sub")], { file });
  assert.equal(p.members[0]!.path, repo);
  assert.equal(code(() => addMember(p.id, path.join(repo, ".worktrees", "x"), "repo", { file })), "duplicate-member");
  const q = addMember(p.id, plain, "folder", { file });
  assert.deepEqual(q.members.map((m) => m.kind), ["repo", "folder"]);
  assert.equal(code(() => addMember(p.id, path.join(root, "nope"), "folder", { file })), "root-unavailable");
});

test("unknown keys at every level survive a write", () => {
  const root = tmp();
  const file = path.join(root, "projects.json");
  const a = gitRepo(path.join(root, "a"));
  const p = createProject("P", [a], { file });
  const stored = JSON.parse(fs.readFileSync(file, "utf8"));
  stored.future = { x: 1 };
  stored.projects[0].color = "teal";
  stored.projects[0].members[0].weight = 3;
  stored.projects.push({ id: "zz", name: "From a newer build", revision: 4, members: [], kind: "remote" });
  fs.writeFileSync(file, JSON.stringify(stored));
  renameProject(p.id, "Q", { file });
  const after = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.deepEqual(after.future, { x: 1 });
  assert.equal(after.projects[0].color, "teal");
  assert.equal(after.projects[0].members[0].weight, 3);
  assert.equal(after.projects[0].name, "Q");
  assert.ok(after.projects.some((x: Project) => x.id === "zz"));
});

test("remove takes the record and nothing on disk", () => {
  const root = tmp();
  const file = path.join(root, "projects.json");
  const a = gitRepo(path.join(root, "a"));
  const p = createProject("P", [a], { file });
  removeProject(p.id, { file });
  assert.equal(readProjects(file).projects.length, 0);
  assert.ok(fs.existsSync(path.join(a, "f.txt")));
});

test("pin and archive are flags; a name or an id finds a project, two of the same name are ambiguous", () => {
  const root = tmp();
  const file = path.join(root, "projects.json");
  const a = gitRepo(path.join(root, "a"));
  const p = createProject("Same", [a], { file });
  assert.equal(setFlag(p.id, "pinned", true, { file }).pinned, true);
  assert.equal(setFlag(p.id, "archived", true, { file }).archived, true);
  createProject("same", [a], { file });
  const all = readProjects(file).projects;
  assert.equal(findProject(all, p.id).id, p.id);
  assert.equal(code(() => findProject(all, "SAME")), "ambiguous-name");
  assert.equal(code(() => findProject(all, "missing")), "not-found");
});

test("a credential in a project name is refused and nothing is written", () => {
  const root = tmp();
  const file = path.join(root, "projects.json");
  const a = gitRepo(path.join(root, "a"));
  assert.throws(() => createProject("ghp_0123456789abcdefghijklmnopqrstuvwxyzAB", [a], { file }), StoreRefused);
  assert.equal(fs.existsSync(file), false);
});

test("the remote is stored without credentials, host/path only", () => {
  assert.equal(sanitizeRemote("https://x-access-token:secret@github.com/org/repo.git"), "github.com/org/repo");
  assert.equal(sanitizeRemote("git@github.com:org/repo.git"), "github.com/org/repo");
  assert.equal(sanitizeRemote("ssh://git@gitlab.example.com:2222/a/b.git"), "gitlab.example.com/a/b");
  assert.equal(sanitizeRemote("GitHub.com/Org/Repo"), "github.com/org/repo");
  assert.equal(sanitizeRemote(""), null);
  assert.equal(sanitizeRemote("/local/path/repo.git"), null);
});


test("crash before the temp file is complete: the stored file is read as it was, the leftover is cleared by the next write", () => {
  const root = tmp();
  const file = path.join(root, "projects.json");
  const a = gitRepo(path.join(root, "a"));
  const p = createProject("P", [a], { file });
  const before = fs.readFileSync(file, "utf8");
  assert.throws(() => renameProject(p.id, "Q", { file, crash: "mid-temp" }), /simulated crash/);
  assert.equal(fs.readFileSync(file, "utf8"), before);
  assert.equal(readProjects(file).projects[0]!.name, "P");
  assert.ok(fs.readdirSync(root).some((n) => n.endsWith(".tmp")), "the half-written temp file is left behind");
  renameProject(p.id, "R", { file });
  assert.equal(readProjects(file).projects[0]!.name, "R");
  assert.equal(fs.readdirSync(root).filter((n) => n.endsWith(".tmp")).length, 0);
});

test("crash between the complete temp file and the rename: the old file stands, the temp file is never promoted by a read", () => {
  const root = tmp();
  const file = path.join(root, "projects.json");
  const a = gitRepo(path.join(root, "a"));
  const p = createProject("P", [a], { file });
  assert.throws(() => renameProject(p.id, "Q", { file, crash: "before-rename" }), /simulated crash/);
  assert.equal(readProjects(file).projects[0]!.name, "P");
  assert.equal(readProjects(file).projects[0]!.revision, 1);
});

test("crash before the first file exists: still absent, a temp file alone is not a store", () => {
  const root = tmp();
  const file = path.join(root, "projects.json");
  const a = gitRepo(path.join(root, "a"));
  assert.throws(() => createProject("P", [a], { file, crash: "before-rename" }), /simulated crash/);
  assert.equal(readProjects(file).state, "absent");
});

test("a file that is not JSON is unreadable, never empty: every write is refused and the file is left as it is", () => {
  const root = tmp();
  const file = path.join(root, "projects.json");
  const a = gitRepo(path.join(root, "a"));
  fs.writeFileSync(file, '{"schema":1,"projects":[{"id":"p-1","na');
  const r = readProjects(file);
  assert.equal(r.state, "unreadable");
  assert.equal(code(() => createProject("P", [a], { file })), "unreadable");
  assert.equal(fs.readFileSync(file, "utf8"), '{"schema":1,"projects":[{"id":"p-1","na');
});

test("a newer schema is read for what it knows and refused for writes", () => {
  const root = tmp();
  const file = path.join(root, "projects.json");
  const a = gitRepo(path.join(root, "a"));
  fs.writeFileSync(file, JSON.stringify({ schema: 2, projects: [] }));
  assert.equal(readProjects(file).state, "newer");
  assert.equal(code(() => createProject("P", [a], { file })), "newer-schema");
});

test("two writers in a row each see the other's change (the lock and the re-read under it)", () => {
  const root = tmp();
  const file = path.join(root, "projects.json");
  const a = gitRepo(path.join(root, "a"));
  const p = createProject("P", [a], { file });
  mutateProjects((all) => ({ projects: all.map((x) => (x.id === p.id ? { ...x, pinned: true } : x)), result: null }), { file });
  renameProject(p.id, "Q", { file });
  const now = readProjects(file).projects[0]!;
  assert.deepEqual([now.name, now.pinned], ["Q", true]);
});


test("a parent-folder scan finds main checkouts up to depth 3, skips dependency folders and worktrees, and stops at its cap", () => {
  const root = tmp();
  gitRepo(path.join(root, "api"));
  gitRepo(path.join(root, "group", "web"));
  gitRepo(path.join(root, "a", "b", "c"));
  gitRepo(path.join(root, "a", "b", "c", "d", "too-deep"));
  gitRepo(path.join(root, "node_modules", "dep"));
  gitRepo(path.join(root, "vendor", "pkg"));
  execFileSync("git", ["-C", path.join(root, "api"), "worktree", "add", "-q", path.join(root, "api-wt"), "-b", "wt"]);
  const found = scanForRepos(root);
  assert.deepEqual(found.repos.map((r) => path.relative(root, r)).sort(), ["a/b/c", "api", "group/web"].map((x) => x.split("/").join(path.sep)).sort());
  assert.equal(found.truncated, false);
  assert.equal(found.worktrees, 1);
  const capped = scanForRepos(root, { max: 2 });
  assert.equal(capped.repos.length, 2);
  assert.equal(capped.truncated, true);
});
