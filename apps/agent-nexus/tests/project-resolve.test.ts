// road-to-projects-that-know-their-repositories 1.3 (J3, J4, J14): one
// resolution module — folder → project, project → start folder, reach → folders —
// with typed errors. AC1: a repository in no project resolves to exactly what the
// window derives at the pin (git-facts' repoRoot, else the toplevel, else the folder).
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { gitFacts } from "../src/git-facts.js";
import { createProject, ProjectError, readProjects, setMain } from "../src/projects.js";
import { reachFolders, resolveFolder, resolveRoot, startTarget } from "../src/project-resolve.js";

const tmp = () => fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "asw-res-")));

function gitRepo(dir: string): string {
  fs.mkdirSync(dir, { recursive: true });
  const g = (...a: string[]) => execFileSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@t", ...a], { encoding: "utf8" });
  g("init", "-q", "-b", "main");
  fs.writeFileSync(path.join(dir, "f.txt"), "x");
  g("add", ".");
  g("commit", "-qm", "init");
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

/** What the window derives at the pin (gui/src/v3/adapter/data.ts `rootOf`). */
const derivedAtPin = (dir: string): string => {
  const g = gitFacts(dir);
  return g?.repoRoot ?? g?.toplevel ?? dir;
};

test("AC1: with no project record, every folder resolves to what the window derives at the pin", () => {
  const root = tmp();
  const repo = gitRepo(path.join(root, "app"));
  fs.mkdirSync(path.join(repo, "sub"));
  const tree = path.join(repo, ".worktrees", "x");
  execFileSync("git", ["-C", repo, "worktree", "add", "-q", tree, "-b", "worktree-x"]);
  const sibling = path.join(root, "app-wt");
  execFileSync("git", ["-C", repo, "worktree", "add", "-q", sibling, "-b", "wt"]);
  const plain = path.join(root, "notes");
  fs.mkdirSync(plain);
  for (const dir of [repo, path.join(repo, "sub"), tree, sibling, plain]) {
    const r = resolveFolder(dir, []);
    assert.equal(r.kind, "derived", dir);
    assert.equal(r.kind === "derived" && r.root, derivedAtPin(dir), dir);
  }
});

test("a folder in exactly one project resolves to it, from the main checkout, a subfolder or a tree", () => {
  const root = tmp();
  const file = path.join(root, "projects.json");
  const api = gitRepo(path.join(root, "api"));
  const web = gitRepo(path.join(root, "web"));
  fs.mkdirSync(path.join(web, "src"));
  execFileSync("git", ["-C", web, "worktree", "add", "-q", path.join(web, ".worktrees", "t"), "-b", "worktree-t"]);
  const p = createProject("Shop", [api, web], { file });
  const all = readProjects(file).projects;
  for (const dir of [web, path.join(web, "src"), path.join(web, ".worktrees", "t")]) {
    const r = resolveFolder(dir, all);
    assert.equal(r.kind, "stored", dir);
    if (r.kind === "stored") assert.deepEqual([r.project.id, r.member.path], [p.id, web]);
  }
});

test("a folder member covers its subfolders; a folder outside every member is derived", () => {
  const root = tmp();
  const file = path.join(root, "projects.json");
  const docs = path.join(root, "docs");
  fs.mkdirSync(path.join(docs, "a"), { recursive: true });
  const p = createProject("Docs", [docs], { file });
  const all = readProjects(file).projects;
  const r = resolveFolder(path.join(docs, "a"), all);
  assert.equal(r.kind === "stored" && r.project.id, p.id);
  const outside = path.join(root, "else");
  fs.mkdirSync(outside);
  assert.equal(resolveFolder(outside, all).kind, "derived");
});

test("owner J-Q1 = 2: a repository in two projects never resolves without a choice", () => {
  const root = tmp();
  const file = path.join(root, "projects.json");
  const shared = gitRepo(path.join(root, "javascript"));
  const api = gitRepo(path.join(root, "api"));
  const apps = createProject("Apps", [api, shared], { file });
  const pkgs = createProject("Packages", [shared], { file });
  const all = readProjects(file).projects;
  const r = resolveFolder(shared, all);
  assert.equal(r.kind, "ambiguous");
  assert.deepEqual(r.kind === "ambiguous" && r.projects.map((x) => x.project.id).sort(), [apps.id, pkgs.id].sort());
  // An explicit start without a project asks (typed error); a typed `claude` stays unassigned.
  assert.equal(code(() => startTarget({ cwd: shared }, all, { explicit: true })), "ambiguous-project");
  assert.deepEqual(startTarget({ cwd: shared }, all, { explicit: false }), { cwd: shared, project: null, member: null });
  // With the project named, it resolves.
  const t = startTarget({ cwd: shared, project: pkgs.id }, all, { explicit: true });
  assert.deepEqual([t.cwd, t.project?.id], [shared, pkgs.id]);
  // A folder of the other project's members only is not ambiguous.
  assert.equal(resolveFolder(api, all).kind, "stored");
});

test("an archived project takes no part in resolution", () => {
  const root = tmp();
  const file = path.join(root, "projects.json");
  const shared = gitRepo(path.join(root, "javascript"));
  createProject("Apps", [shared], { file });
  const old = createProject("Old", [shared], { file });
  const all = readProjects(file).projects.map((p) => (p.id === old.id ? { ...p, archived: true } : p));
  assert.equal(resolveFolder(shared, all).kind, "stored");
});

test("J4: a project start lands in the main repository or its start folder; another member is one pick; a missing main blocks", () => {
  const root = tmp();
  const file = path.join(root, "projects.json");
  const api = gitRepo(path.join(root, "api"));
  const web = gitRepo(path.join(root, "web"));
  fs.mkdirSync(path.join(web, "app"));
  const p = createProject("Shop", [api, web], { file });
  let all = readProjects(file).projects;
  assert.equal(startTarget({ project: p.id }, all, { explicit: true }).cwd, api);
  assert.equal(startTarget({ project: p.id, repo: web }, all, { explicit: true }).cwd, web);
  setMain(p.id, web, { file, startFolder: "app" });
  all = readProjects(file).projects;
  assert.equal(startTarget({ project: p.id }, all, { explicit: true }).cwd, path.join(web, "app"));
  const outsider = gitRepo(path.join(root, "outsider"));
  assert.equal(code(() => startTarget({ project: p.id, repo: outsider }, all, { explicit: true })), "no-member");
  fs.rmSync(web, { recursive: true, force: true });
  assert.equal(code(() => startTarget({ project: p.id }, all, { explicit: true })), "missing-main");
  assert.equal(startTarget({ project: p.id, repo: api }, all, { explicit: true }).cwd, api);
});

test("a start folder that is gone is root-unavailable, never a fall-through to the member's root", () => {
  const root = tmp();
  const file = path.join(root, "projects.json");
  const api = gitRepo(path.join(root, "api"));
  fs.mkdirSync(path.join(api, "app"));
  const p = createProject("Shop", [api], { file });
  setMain(p.id, api, { file, startFolder: "app" });
  fs.rmSync(path.join(api, "app"), { recursive: true });
  assert.equal(code(() => startTarget({ project: p.id }, readProjects(file).projects, { explicit: true })), "root-unavailable");
});

test("reach: the start repository, plus members picked by path; a gone member is root-unavailable", () => {
  const root = tmp();
  const file = path.join(root, "projects.json");
  const api = gitRepo(path.join(root, "api"));
  const web = gitRepo(path.join(root, "web"));
  const p = createProject("Shop", [api, web], { file });
  const all = readProjects(file).projects;
  const proj = all.find((x) => x.id === p.id)!;
  assert.deepEqual(reachFolders(proj, api, []), [api]);
  assert.deepEqual(reachFolders(proj, api, [web, api]), [api, web]);
  fs.rmSync(web, { recursive: true, force: true });
  assert.equal(code(() => reachFolders(proj, api, [web])), "root-unavailable");
});

test("resolveRoot answers from a known main checkout without running git (what sessions --json uses)", () => {
  const root = tmp();
  const file = path.join(root, "projects.json");
  const api = gitRepo(path.join(root, "api"));
  const p = createProject("Shop", [api], { file });
  const all = readProjects(file).projects;
  const r = resolveRoot(api, all);
  assert.equal(r.kind === "stored" && r.project.id, p.id);
  assert.equal(resolveRoot(path.join(root, "nowhere"), all).kind, "derived");
});
