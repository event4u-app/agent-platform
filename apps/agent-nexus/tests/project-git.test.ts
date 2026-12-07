// road-to-projects-that-know-their-repositories 3.4: `project git` reads every
// member on call; an unreachable member is "unknown", never clean; `--fetch`
// fetches exactly one member. Temp repositories and local bare remotes only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

import { memberGit, pickMember, projectGit } from "../src/project-git.js";
import type { Member, Project } from "../src/projects.js";

const CLI = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../dist/index.js");
const gate = { skip: fs.existsSync(CLI) ? false : "run `npm run build` first (dist/index.js missing)" };
const tmp = () => fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "asw-pgit-")));
const g = (dir: string, ...a: string[]) => execFileSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@t", ...a], { encoding: "utf8" });

/** A bare remote, a clone tracking it, and a second clone that pushes a commit the first has not fetched. */
function tracked(work: string, name: string): { clone: string; pushNew: (msg: string) => void } {
  const bare = path.join(work, `${name}.git`);
  execFileSync("git", ["init", "-q", "--bare", "-b", "main", bare]);
  const seed = path.join(work, `${name}-seed`);
  fs.mkdirSync(seed);
  g(seed, "init", "-q", "-b", "main");
  fs.writeFileSync(path.join(seed, "f.txt"), "x");
  g(seed, "add", ".");
  g(seed, "commit", "-qm", "init");
  g(seed, "remote", "add", "origin", bare);
  g(seed, "push", "-q", "-u", "origin", "main");
  const clone = path.join(work, name);
  execFileSync("git", ["clone", "-q", bare, clone]);
  return {
    clone,
    pushNew: (msg) => {
      fs.writeFileSync(path.join(seed, "f.txt"), msg);
      g(seed, "commit", "-qam", msg);
      g(seed, "push", "-q", "origin", "main");
    },
  };
}

const repo = (p: string, main = false): Member => ({ kind: "repo", path: p, remote: null, main });
const project = (members: Member[]): Project => ({ id: "p-00000001", name: "Shop", revision: 2, members, pinned: false, archived: false, order: 0, createdAt: "2026-12-07T00:00:00.000Z" }) as Project;

test("3.4: an ok member carries branch, ahead/behind, dirty and its last commit", () => {
  const work = tmp();
  const api = tracked(work, "api");
  fs.writeFileSync(path.join(api.clone, "new.txt"), "n");
  fs.writeFileSync(path.join(api.clone, "f.txt"), "changed");
  g(api.clone, "commit", "-qam", "local work");
  fs.writeFileSync(path.join(api.clone, "f.txt"), "again");
  const row = memberGit(repo(api.clone, true));
  assert.equal(row.state, "ok");
  assert.equal(row.branch, "main");
  assert.equal(row.upstream, "origin/main");
  assert.equal(row.ahead, 1);
  assert.equal(row.behind, 0);
  assert.equal(row.dirty, true);
  assert.equal(row.changed, 2, "one modified, one untracked");
  assert.equal(row.lastCommit?.subject, "local work");
  assert.match(row.lastCommit?.at ?? "", /^\d{4}-\d\d-\d\dT/);
});

test("3.4: an unreachable member is unknown with nulls — never clean", () => {
  const work = tmp();
  const gone = path.join(work, "gone");
  const notRepo = path.join(work, "was-a-repo");
  fs.mkdirSync(notRepo);
  const plain = path.join(work, "notes");
  fs.mkdirSync(plain);
  const rows = projectGit(project([repo(gone, true), repo(notRepo), { kind: "folder", path: plain, remote: null, main: false }])).members;
  assert.deepEqual(rows.map((r) => [r.state, r.reason]), [["unknown", "missing"], ["unknown", "not-a-repository"], ["no-git", undefined]]);
  for (const r of rows) {
    assert.equal(r.dirty, null, "unknown is never dirty:false");
    assert.equal(r.changed, null);
    assert.equal(r.ahead, null);
    assert.equal(r.lastCommit, null);
  }
});

test("3.4: a branch with no upstream has null ahead/behind, a clean one says dirty:false", () => {
  const work = tmp();
  const dir = path.join(work, "solo");
  fs.mkdirSync(dir);
  g(dir, "init", "-q", "-b", "trunk");
  fs.writeFileSync(path.join(dir, "a"), "a");
  g(dir, "add", ".");
  g(dir, "commit", "-qm", "only");
  const row = memberGit(repo(dir));
  assert.equal(row.state, "ok");
  assert.equal(row.upstream, null);
  assert.equal(row.ahead, null);
  assert.equal(row.dirty, false);
});

test("3.4: pickMember takes a path, a folder name or main, and refuses anything else", () => {
  const p = project([repo("/x/api", true), repo("/x/web")]);
  assert.equal(pickMember(p, "main").path, "/x/api");
  assert.equal(pickMember(p, "web").path, "/x/web");
  assert.throws(() => pickMember(p, "other"), (e: { code?: string }) => e.code === "no-member");
  assert.throws(() => pickMember(p, "/elsewhere/web"), (e: { code?: string }) => e.code === "no-member");
});

test("3.4 CLI: --fetch fetches only the member it names; paths in the answer are the members' own", gate, () => {
  const home = tmp();
  const work = tmp();
  const api = tracked(work, "api");
  const web = tracked(work, "web");
  const run = (...a: string[]) => {
    const r = spawnSync("node", [CLI, ...a, "--json"], { env: { ...process.env, AGENT_SWITCH_HOME: home, HOME: home, USERPROFILE: home, NO_COLOR: "1" }, encoding: "utf8" });
    return { status: r.status, body: JSON.parse(r.stdout) };
  };
  const id = run("project", "add", api.clone, "--name", "Shop").body.projects[0].id as string;
  run("project", "add-repo", id, web.clone);
  api.pushNew("remote api");
  web.pushNew("remote web");
  const before = run("project", "git", id).body;
  assert.deepEqual(before.members.map((m: { behind: number }) => m.behind), [0, 0], "nothing is fetched by a read");
  const after = run("project", "git", id, "--fetch", "api").body;
  assert.deepEqual(after.fetched, { member: api.clone, ok: true });
  assert.deepEqual(after.members.map((m: { behind: number }) => m.behind), [1, 0], "only api was fetched");
  assert.deepEqual(after.members.map((m: { path: string }) => m.path), [api.clone, web.clone]);
  const bad = run("project", "git", id, "--fetch", "nope");
  assert.equal(bad.status, 1);
  assert.equal(bad.body.error, "no-member");
  assert.equal(run("project", "git", "p-ffffffff").body.error, "not-found");
});
