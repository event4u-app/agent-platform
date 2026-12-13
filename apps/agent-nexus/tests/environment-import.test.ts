// road-to-an-environment-repository-per-project 4.1: Nexus imports an environment repository as a
// project. The members come from Agent Environment's own reader (`agent-environment project --json`),
// never from a second parser here; the link to the repository is the person's (projects.json), the
// member list is shared and edited in the repository's file (`project init --update`), as a change the
// person commits. The spawn is injected: no real agent-environment runs. Temp folders only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { buildQueue, emptyState, itemId, snooze } from "../src/attention.js";
import type { EnvironmentDeps, EnvironmentSpawn } from "../src/environment.js";
import { environmentCandidates, environmentRepositoryAbove, environmentVersion, importEnvironment, PROJECT_ENVIRONMENT, shareEnvironment } from "../src/environment-import.js";
import { createProject, ProjectError, readProjects, removeProject } from "../src/projects.js";

const tmp = () => fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "nx-envimp-")));

function gitRepo(dir: string, remote?: string): string {
  fs.mkdirSync(dir, { recursive: true });
  const g = (...a: string[]) => execFileSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@t", ...a], { encoding: "utf8" });
  g("init", "-q", "-b", "main");
  if (remote) g("remote", "add", "origin", remote);
  return dir;
}

const FILE = "schema: 1\nname: shop\nproject:\n  main: api\n  members:\n    api:\n      path: shop-api\n    web:\n      path: shop-web\n    docs:\n      path: shop-docs\n";

/** An environment repository with api and web checked out, docs missing. */
function envRepo(root: string): { repo: string; api: string; web: string } {
  const repo = path.join(root, "shop-environment");
  fs.mkdirSync(repo, { recursive: true });
  fs.writeFileSync(path.join(repo, "agent-environment.yml"), FILE);
  return { repo, api: gitRepo(path.join(repo, "shop-api"), "git@github.com:acme/shop-api.git"), web: gitRepo(path.join(repo, "shop-web")) };
}

function view(repo: string) {
  const m = (name: string, p: string, state: string, main = false) => ({ name, path: p, dir: path.join(repo, p), remote: null, branch: null, role: null, optional: false, main, state });
  return { contract: 1, repository: repo, file: path.join(repo, "agent-environment.yml"), name: "shop", environment: false, main: "api", here: null, members: [m("api", "shop-api", "present", true), m("web", "shop-web", "present"), m("docs", "shop-docs", "missing")], modules: [] };
}

/** A stand-in for agent-environment: records each call, answers by its first argument. */
function fake(answer: (args: string[]) => { status: number; json: unknown }): { deps: EnvironmentDeps; calls: { args: string[]; cwd: string }[] } {
  const calls: { args: string[]; cwd: string }[] = [];
  const spawn: EnvironmentSpawn = (_cmd, args, cwd) => {
    calls.push({ args, cwd });
    const a = answer(args);
    return { status: a.status, stdout: JSON.stringify(a.json), timedOut: false, failed: false };
  };
  return { deps: { find: () => ({ file: "agent-environment", prefix: [] }), spawn }, calls };
}

const sha = (text: string) => crypto.createHash("sha256").update(text).digest("hex").slice(0, 16);

test("the repository above a member: the nearest folder whose file has a project section; a flat manifest is passed over", () => {
  const root = tmp();
  const { repo, api } = envRepo(root);
  fs.writeFileSync(path.join(api, "agent-environment.yml"), "version: 1\nproject: shop\ncompose: { files: [c.yml] }\n");
  assert.equal(environmentRepositoryAbove(api), repo);
  assert.equal(environmentRepositoryAbove(path.join(api, "deep", "er")), repo);
  assert.equal(environmentRepositoryAbove(gitRepo(path.join(tmp(), "lonely"))), null);
  assert.equal(environmentVersion(repo), sha(FILE), "the same version Agent Environment's --update shows");
});

test("Needs you offers a project whose main member lies in an environment repository; Later hides it until the file changes", () => {
  const root = tmp();
  const file = path.join(root, "projects.json");
  const { repo, api } = envRepo(root);
  const p = createProject("Shop", [api], { file });
  const items = environmentCandidates(readProjects(file).projects);
  assert.equal(items.length, 1);
  assert.equal(items[0]!.subject, `${PROJECT_ENVIRONMENT}${p.id}`);
  assert.equal(items[0]!.verb, "Import");
  assert.equal(items[0]!.version, sha(FILE));
  assert.match(items[0]!.detail ?? "", new RegExp(`import-environment --project ${p.id} --expect ${sha(FILE)}`));
  const later = snooze(emptyState(), { id: itemId(items[0]!.kind, items[0]!.subject), version: items[0]!.version });
  assert.deepEqual(buildQueue(environmentCandidates(readProjects(file).projects), later), []);
  fs.appendFileSync(path.join(repo, "agent-environment.yml"), "# edited\n");
  assert.equal(buildQueue(environmentCandidates(readProjects(file).projects), later).length, 1, "a changed file is offered again");
  createProject("Lonely", [gitRepo(path.join(tmp(), "lonely"))], { file });
  assert.equal(environmentCandidates(readProjects(file).projects).length, 1, "no repository above: no offer");
});

test("import by folder makes one project: the checked-out members, the file's main, the link; missing members are named", () => {
  const root = tmp();
  const file = path.join(root, "projects.json");
  const { repo, api, web } = envRepo(root);
  const f = fake(() => ({ status: 0, json: view(repo) }));
  const r = importEnvironment({ dir: repo }, { file, deps: f.deps });
  assert.deepEqual(f.calls, [{ args: ["project", "--json", `--dir=${repo}`], cwd: repo }]);
  assert.equal(r.written, true);
  assert.equal(r.repository, repo);
  assert.deepEqual(r.added, [api, web]);
  assert.deepEqual(r.missing, [{ name: "docs", path: "shop-docs", state: "missing" }]);
  const stored = readProjects(file).projects;
  assert.equal(stored.length, 1);
  assert.equal(stored[0]!.name, "shop");
  assert.equal(stored[0]!.environment, repo);
  assert.deepEqual(stored[0]!.members.map((m) => [m.path, m.main]), [[api, true], [web, false]]);
  assert.deepEqual(environmentCandidates(stored), [], "a linked project is not offered again");
  const again = importEnvironment({ dir: repo }, { file, deps: f.deps });
  assert.equal(again.written, false, "importing again adds nothing");
  assert.equal(readProjects(file).projects.length, 1);
  removeProject(stored[0]!.id, { file });
  assert.deepEqual(readProjects(file).projects, [], "the way out: project remove drops the project and its link, no folder touched");
  assert.ok(fs.existsSync(path.join(repo, "agent-environment.yml")) && fs.existsSync(api));
});

test("import into a stored project at the version shown: adds the members it lacks; a file changed since is refused, nothing written", () => {
  const root = tmp();
  const file = path.join(root, "projects.json");
  const { repo, api, web } = envRepo(root);
  const p = createProject("My shop", [api], { file });
  const f = fake(() => ({ status: 0, json: view(repo) }));
  const shown = environmentVersion(repo)!;
  fs.appendFileSync(path.join(repo, "agent-environment.yml"), "# edited\n");
  assert.throws(() => importEnvironment({ project: p.id, expect: shown }, { file, deps: f.deps }), (e: unknown) => e instanceof ProjectError && e.code === "changed");
  assert.equal(readProjects(file).projects[0]!.members.length, 1);
  const r = importEnvironment({ project: p.id, expect: environmentVersion(repo)! }, { file, deps: f.deps });
  assert.deepEqual(r.added, [web]);
  const now = readProjects(file).projects[0]!;
  assert.equal(now.name, "My shop", "the person's name stays");
  assert.equal(now.environment, repo);
  assert.deepEqual(now.members.map((m) => [m.path, m.main]), [[api, true], [web, false]]);
});

test("import refuses: agent-environment absent, its refusal passed on, no member checked out, a project not in an environment repository", () => {
  const root = tmp();
  const file = path.join(root, "projects.json");
  const { repo } = envRepo(root);
  const absent: EnvironmentDeps = { find: () => null };
  assert.throws(() => importEnvironment({ dir: repo }, { file, deps: absent }), (e: unknown) => e instanceof ProjectError && e.code === "environment-absent" && /npm install -g @event4u\/agent-environment/.test(e.message));
  const refusing = fake(() => ({ status: 1, json: { contract: 1, error: { exit: 1, message: "no environment repository above /x" } } }));
  assert.throws(() => importEnvironment({ dir: repo }, { file, deps: refusing.deps }), (e: unknown) => e instanceof ProjectError && e.code === "environment-refused" && /no environment repository above/.test(e.message));
  const none = fake(() => ({ status: 0, json: { ...view(repo), members: view(repo).members.map((m) => ({ ...m, state: "missing" })) } }));
  assert.throws(() => importEnvironment({ dir: repo }, { file, deps: none.deps }), (e: unknown) => e instanceof ProjectError && e.code === "no-member" && /agent-nexus project setup /.test(e.message));
  const lonely = createProject("Lonely", [gitRepo(path.join(tmp(), "lonely"))], { file });
  assert.throws(() => importEnvironment({ project: lonely.id }, { file, deps: refusing.deps }), (e: unknown) => e instanceof ProjectError && e.code === "no-environment");
  assert.equal(readProjects(file).projects.length, 1, "nothing written by any refusal");
});

test("5.5a: a repository Agent Environment pinned whose folder is not the pinned one is its own refusal, with the way back, nothing written", () => {
  const root = tmp();
  const file = path.join(root, "projects.json");
  const { repo } = envRepo(root);
  const pinned = fake(() => ({ status: 2, json: { contract: 1, error: { exit: 2, code: "root-pin-mismatch", kind: "moved", repository: "/new/shop-environment", message: "the environment repository pinned at /old/shop-environment is now at /new/shop-environment; nothing in it is read.", repin: "agent-environment project pin --dir /new/shop-environment", unpin: "agent-environment project unpin --dir /old/shop-environment" } } }));
  assert.throws(
    () => importEnvironment({ dir: repo }, { file, deps: pinned.deps }),
    (e: unknown) => e instanceof ProjectError && e.code === "environment-pin-mismatch" && /pinned at \/old\/shop-environment/.test(e.message) && /agent-environment project pin --dir \/new\/shop-environment/.test(e.message) && /agent-environment project unpin --dir \/old\/shop-environment/.test(e.message),
  );
  assert.equal(readProjects(file).projects.length, 0);
});

test("share: members the project holds below the repository but the file lacks go to `project init --update`; with --write at the version shown", () => {
  const root = tmp();
  const file = path.join(root, "projects.json");
  const { repo, api } = envRepo(root);
  const extra = gitRepo(path.join(repo, "shop-admin"));
  const outside = gitRepo(path.join(tmp(), "elsewhere"));
  const p = createProject("Shop", [api, extra, outside], { file });
  const upd = { contract: 1, name: "shop", target: path.join(repo, "agent-environment.yml"), written: false, yaml: "…", members: [], undecided: [], read: [], update: true, version: "0123456789abcdef", changes: [{ change: "add", member: "shop-admin", path: "shop-admin" }] };
  const f = fake((args) => (args[0] === "project" && args.includes("--update") ? { status: 0, json: { ...upd, written: args.includes("--write") } } : { status: 0, json: view(repo) }));
  assert.throws(() => shareEnvironment(p.id, { write: false }, { file, deps: f.deps }), (e: unknown) => e instanceof ProjectError && e.code === "no-environment");
  importEnvironment({ project: p.id }, { file, deps: f.deps });
  f.calls.length = 0;
  const shown = shareEnvironment(p.id, { write: false }, { file, deps: f.deps });
  assert.deepEqual(f.calls, [
    { args: ["project", "--json", `--dir=${repo}`], cwd: repo },
    { args: ["project", "init", "--json", `--into=${repo}`, `--repo=shop-admin=${extra}`, "--update"], cwd: repo },
  ], "the file's members read first; only the member below the repository and not in the file is proposed");
  assert.equal(shown.version, "0123456789abcdef");
  assert.deepEqual(shown.changes, upd.changes);
  assert.equal(shown.written, false);
  f.calls.length = 0;
  const w = shareEnvironment(p.id, { write: true, expect: "0123456789abcdef" }, { file, deps: f.deps });
  assert.deepEqual(f.calls[1]!.args, ["project", "init", "--json", `--into=${repo}`, "--expect=0123456789abcdef", `--repo=shop-admin=${extra}`, "--update", "--write"]);
  assert.equal(w.written, true);
  assert.throws(() => shareEnvironment(p.id, { write: true }, { file, deps: f.deps }), (e: unknown) => e instanceof ProjectError && e.code === "bad-value");
});

test("share with nothing to add calls nothing", () => {
  const root = tmp();
  const file = path.join(root, "projects.json");
  const { repo, api, web } = envRepo(root);
  const f = fake(() => ({ status: 0, json: view(repo) }));
  const p = createProject("Shop", [api, web], { file });
  importEnvironment({ project: p.id }, { file, deps: f.deps });
  f.calls.length = 0;
  const r = shareEnvironment(p.id, { write: false }, { file, deps: f.deps });
  assert.deepEqual(r.changes, []);
  assert.deepEqual(f.calls.map((c) => c.args[0]), ["project"], "only the read that lists the file's members");
});

test("review: a member whose path is a link inside the repository to a checkout outside it is not shared", (t) => {
  const root = tmp();
  const file = path.join(root, "projects.json");
  const { repo, api } = envRepo(root);
  const outside = gitRepo(path.join(tmp(), "other-checkout"));
  const link = path.join(repo, "vendor");
  try {
    fs.symlinkSync(outside, link, "dir");
  } catch (e) {
    // Windows without the symlink privilege: the case cannot be built there.
    if ((e as NodeJS.ErrnoException).code === "EPERM") return t.skip("no symlink privilege");
    throw e;
  }
  const f = fake(() => ({ status: 0, json: view(repo) }));
  const p = createProject("Shop", [api], { file });
  importEnvironment({ project: p.id }, { file, deps: f.deps });
  // A hand-edited record: the link itself as a repository member (Nexus stores real paths, a person may not).
  const raw = JSON.parse(fs.readFileSync(file, "utf8"));
  raw.projects[0].members.push({ kind: "repo", path: link, remote: null, main: false });
  fs.writeFileSync(file, JSON.stringify(raw));
  f.calls.length = 0;
  const r = shareEnvironment(p.id, { write: false }, { file, deps: f.deps });
  assert.deepEqual(r.changes, []);
  assert.deepEqual(f.calls.map((c) => c.args[1]), ["--json"], "no project init call for the linked checkout");
});
