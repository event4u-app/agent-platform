// The project section of agent-environment.yml (environment-repository roadmap 1.1) and
// its reader (1.2): the walk upward from any folder to the environment repository.
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";

import { MANIFEST_FILE, parseManifest, parseProjectFile, portableSegment, WINDOWS_DEVICE } from "../src/manifest.js";
import { findEnvironmentRepository, readProject } from "../src/project.js";
import { json, run, tempDir, tempHome } from "./helpers.js";

const PROJECT = `schema: 1
name: shop
project:
  main: api
  members:
    api:
      path: shop-api
      remote: "git@example.invalid:shop/api.git"
      branch: main
      role: backend
    web:
      path: shop-web
      remote: "https://example.invalid/shop/web.git"
      optional: true
  modules:
    - api:app/Modules/DailyReport
    - web:packages/ui
`;

function envRepo(t: { after: (fn: () => void) => void }, text = PROJECT): string {
  const dir = path.join(tempDir(t), "shop-environment");
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, MANIFEST_FILE), text);
  return dir;
}

function gitDir(dir: string): void {
  fs.mkdirSync(path.join(dir, ".git"), { recursive: true });
}

test("1.1: a file with only a project section is a valid project file, and no manifest for plan", () => {
  const dir = path.resolve("/envrepo");
  const p = parseProjectFile(PROJECT, dir);
  assert.deepEqual(p.errors, []);
  assert.equal(p.file?.name, "shop");
  assert.equal(p.file?.environment, undefined);
  assert.equal(p.file?.project?.main, "api");
  assert.equal(p.file?.project?.members.api?.role, "backend");
  assert.deepEqual(p.file?.project?.modules, [
    { member: "api", path: "app/Modules/DailyReport" },
    { member: "web", path: "packages/ui" },
  ]);
  assert.throws(() => parseManifest(PROJECT, path.join(dir, MANIFEST_FILE)), (e: { exit?: number; message: string }) => e.exit === 2 && /only a project section/.test(e.message));
});

test("1.1: neither a project nor an environment section is refused", () => {
  const { errors } = parseProjectFile("schema: 1\nname: shop\n", path.resolve("/p"));
  assert.ok(errors.some((e) => e.key === "environment"), JSON.stringify(errors));
});

test("1.1: a project file still validates its environment section when it has one", () => {
  const { errors } = parseProjectFile(`${PROJECT}environment:\n  compose: { repository: nope, files: [compose.yml] }\n  gateway: { routes: [ { path: /, service: web, port: 80 } ] }\n`, path.resolve("/p"));
  assert.ok(errors.some((e) => e.key === "environment" && /environment\.compose\.repository/.test(e.message)), JSON.stringify(errors));
  const versioned = parseProjectFile(`${PROJECT}environment:\n  version: 1\n  compose: { repository: api, files: [compose.yml] }\n  gateway: { routes: [ { path: /, service: web, port: 80 } ] }\n`, path.resolve("/p"));
  assert.ok(versioned.errors.some((e) => e.key === "environment.version"), JSON.stringify(versioned.errors));
});

test("1.1: the environment section is this product's manifest; without repositories it takes the members, main as main", () => {
  const dir = path.resolve("/envrepo");
  const text = `${PROJECT}environment:\n  compose: { repository: api, files: [compose.yml] }\n  gateway: { routes: [ { path: /, service: web, port: 80 } ] }\n`;
  const p = parseProjectFile(text, dir);
  assert.deepEqual(p.errors, []);
  const m = parseManifest(text, path.join(dir, MANIFEST_FILE));
  assert.equal(m.project, "shop");
  assert.deepEqual(m.repositories, { api: { path: path.join(dir, "shop-api"), main: true, role: "required" }, web: { path: path.join(dir, "shop-web"), main: false, role: "required" } });
  assert.equal(m.compose.repository, "api");
  assert.equal(m.projectSection?.main, "api");
});

test("1.1: every refused project spelling names its key", () => {
  const cases: [string, string, string][] = [
    ["role: backend", "role: Back End", "project.members.api.role"],
    ["path: shop-api", "path: /abs/shop-api", "project.members.api.path"],
    ["path: shop-api", "path: ~/shop-api", "project.members.api.path"],
    ["path: shop-api", 'path: "shop\\\\api"', "project.members.api.path"],
    ["path: shop-api", "path: con", "project.members.api.path"],
    ["path: shop-api", "path: shop-web", "project.members.web.path"],
    ["path: shop-api", "path: shop-web/inner", "project.members.web.path"],
    ['remote: "git@example.invalid:shop/api.git"', 'remote: "--upload-pack=touch"', "project.members.api.remote"],
    ['remote: "git@example.invalid:shop/api.git"', 'remote: "ext::sh"', "project.members.api.remote"],
    ['remote: "git@example.invalid:shop/api.git"', 'remote: "https://user:token@example.invalid/shop/api.git"', "project.members.api.remote"],
    ['remote: "git@example.invalid:shop/api.git"', 'remote: "has space"', "project.members.api.remote"],
    ["branch: main", "branch: -evil", "project.members.api.branch"],
    ["branch: main", "branch: a..b", "project.members.api.branch"],
    ["    - api:app/Modules/DailyReport", "    - db:app", "project.modules[0]"],
    ["    - api:app/Modules/DailyReport", "    - api:../out", "project.modules[0]"],
    ["    - web:packages/ui", "    - api:app/Modules/DailyReport", "project.modules[1]"],
  ];
  for (const [from, to, key] of cases) {
    const text = PROJECT.replace(from, to);
    assert.notEqual(text, PROJECT, `case ${to} did not apply`);
    const { errors } = parseProjectFile(text, path.resolve("/p"));
    assert.ok(errors.some((e) => e.key === key), `${to} → ${key}: ${JSON.stringify(errors)}`);
  }
});

test("1.1: remotes a team commits are accepted: scp-like, ssh, https, git and file URLs", () => {
  for (const remote of ["git@github.com:acme/api.git", "ssh://git@host:22/acme/api.git", "https://host/acme/api.git", "git://host/acme/api.git", "file:///srv/git/api.git", "file:///C:/git/api.git"]) {
    const { errors } = parseProjectFile(PROJECT.replace("git@example.invalid:shop/api.git", remote), path.resolve("/p"));
    assert.deepEqual(errors, [], remote);
  }
});

test("1.2: the walk goes up past a member's .git to the environment repository", (t) => {
  const repo = envRepo(t);
  const module = path.join(repo, "shop-api", "app", "Modules", "DailyReport");
  fs.mkdirSync(module, { recursive: true });
  gitDir(path.join(repo, "shop-api"));
  const found = findEnvironmentRepository(module, null);
  assert.ok(found);
  assert.equal(found.dir, fs.realpathSync.native(repo));
  assert.equal(found.file, path.join(fs.realpathSync.native(repo), MANIFEST_FILE));
  assert.equal(found.name, "shop");
});

test("1.2: a main repository's manifest without a project section is passed over", (t) => {
  const repo = envRepo(t);
  const api = path.join(repo, "shop-api");
  fs.mkdirSync(api);
  gitDir(api);
  fs.writeFileSync(path.join(api, MANIFEST_FILE), "schema: 1\nname: shop\nenvironment:\n  compose: { files: [compose.yml] }\n  gateway: { routes: [ { path: /, service: api, port: 80 } ] }\n");
  assert.equal(findEnvironmentRepository(api, null)?.dir, fs.realpathSync.native(repo));
  // This product's flat manifest names its project with `project: <id>`: a name, not a section.
  fs.writeFileSync(path.join(api, MANIFEST_FILE), "version: 1\nproject: shop\ncompose: { files: [compose.yml] }\ngateway: { routes: [ { path: /, service: api, port: 80 } ] }\n");
  assert.equal(findEnvironmentRepository(api, null)?.dir, fs.realpathSync.native(repo));
});

test("1.2: no environment repository above is null, not an error", (t) => {
  const dir = tempDir(t);
  fs.mkdirSync(path.join(dir, "plain"));
  assert.equal(findEnvironmentRepository(path.join(dir, "plain"), null), null);
});

test("1.2: an environment repository inside another one is refused", (t) => {
  const outer = envRepo(t);
  const inner = path.join(outer, "shop-api");
  fs.mkdirSync(inner);
  fs.writeFileSync(path.join(inner, MANIFEST_FILE), PROJECT.replace("name: shop", "name: inner"));
  assert.throws(() => findEnvironmentRepository(inner, null), (e: { exit?: number; message: string }) => e.exit === 2 && /inside/.test(e.message));
});

test("1.2: a broken file on the walk stops it with a refusal that names the file", (t) => {
  const repo = envRepo(t, "schema: 1\nname: [unclosed\n");
  const below = path.join(repo, "x");
  fs.mkdirSync(below);
  assert.throws(() => findEnvironmentRepository(below, null), (e: { exit?: number; message: string }) => e.exit === 2 && e.message.includes(MANIFEST_FILE));
});

test("1.2: an invalid project section is refused with every error", (t) => {
  const repo = envRepo(t, PROJECT.replace("main: api", "main: db"));
  assert.throws(() => readProject(repo, null), (e: { exit?: number; message: string }) => e.exit === 2 && /project\.main/.test(e.message));
});

test("1.2: members with their state: present, missing, not a repository, outside; modules with their agents folder", (t) => {
  const text = `schema: 1
name: shop
project:
  main: api
  members:
    api: { path: shop-api }
    web: { path: shop-web }
    docs: { path: docs }
    lib: { path: ../shared-lib }
  modules:
    - api:app/Modules/DailyReport
`;
  const repo = envRepo(t, text);
  fs.mkdirSync(path.join(repo, "shop-api", "app", "Modules", "DailyReport"), { recursive: true });
  gitDir(path.join(repo, "shop-api"));
  fs.mkdirSync(path.join(repo, "docs"));
  const view = readProject(path.join(repo, "shop-api", "app"), null);
  const state = Object.fromEntries(view.members.map((m) => [m.name, m.state]));
  assert.deepEqual(state, { api: "present", web: "missing", docs: "not-a-repository", lib: "outside" });
  assert.equal(view.here, "api");
  assert.deepEqual(view.modules, [{ member: "api", path: "app/Modules/DailyReport", dir: path.join(view.repository, "shop-api", "app", "Modules", "DailyReport"), agents: "agents/api/app/Modules/DailyReport" }]);
});

test("1.2: a member folder that is a symlink out of the repository is outside", (t) => {
  const repo = envRepo(t, "schema: 1\nname: shop\nproject:\n  members:\n    api: { path: shop-api }\n");
  const elsewhere = tempDir(t);
  gitDir(elsewhere);
  try {
    fs.symlinkSync(elsewhere, path.join(repo, "shop-api"), "dir");
  } catch {
    t.skip("symlinks need a privilege here (Windows without developer mode)");
    return;
  }
  assert.equal(readProject(repo, null).members[0]?.state, "outside");
});

test("1.2: a Windows-style relative member path with backslashes is refused, forward slashes work on every platform", (t) => {
  const repo = envRepo(t, "schema: 1\nname: shop\nproject:\n  members:\n    api: { path: group/shop-api }\n");
  fs.mkdirSync(path.join(repo, "group", "shop-api"), { recursive: true });
  gitDir(path.join(repo, "group", "shop-api"));
  const view = readProject(repo, null);
  assert.equal(view.members[0]?.dir, path.join(view.repository, "group", "shop-api"));
  assert.equal(view.members[0]?.state, "present");
});

test("the project command: --json view, exit 1 when no environment repository is above", (t) => {
  const repo = envRepo(t);
  const home = tempHome(t);
  const r = run(home, ["project", "--json"], { cwd: repo });
  assert.equal(r.status, 0, r.stderr);
  const out = json(r);
  assert.equal(out.contract, 2);
  assert.equal(out.name, "shop");
  assert.equal(out.repository, fs.realpathSync.native(repo));
  assert.equal(out.environment, false);
  assert.deepEqual(out.members.map((m: { name: string; state: string }) => [m.name, m.state]), [["api", "missing"], ["web", "missing"]]);
  const human = run(home, ["project"], { cwd: repo });
  assert.equal(human.status, 0, human.stderr);
  assert.match(human.stdout, /shop-api\s+missing/);
  const none = run(home, ["project", "--json"], { cwd: tempDir(t) });
  assert.equal(none.status, 1);
  assert.match(json(none).error.message, /no environment repository/);
  const dirFlag = run(home, ["project", "--dir", repo, "--json"], { cwd: tempDir(t) });
  assert.equal(dirFlag.status, 0, dirFlag.stderr);
});

test("review 1: a remote with a query or fragment is refused (tokens hide there), and project --json never returns one", (t) => {
  for (const remote of ["https://host/r.git?access_token=SECRETVALUE", "https://host/r.git#frag", "ssh://git@host/r.git?x=1", "https://host/r.git?"]) {
    const { errors } = parseProjectFile(PROJECT.replace("git@example.invalid:shop/api.git", remote), path.resolve("/p"));
    assert.ok(errors.some((e) => e.key === "project.members.api.remote" && /query or fragment/.test(e.message)), `${remote}: ${JSON.stringify(errors)}`);
  }
  const repo = envRepo(t, PROJECT.replace("git@example.invalid:shop/api.git", "https://host/r.git?access_token=SECRETVALUE"));
  const r = run(tempHome(t), ["project", "--json"], { cwd: repo });
  assert.equal(r.status, 2);
  assert.equal(`${r.stdout}${r.stderr}`.includes("SECRETVALUE"), false);
});

test("review 2: a .git segment in a member or module path is refused, in any case", () => {
  for (const [from, to, key] of [
    ["path: shop-api", "path: shop-api/.git", "project.members.api.path"],
    ["path: shop-api", "path: .GIT", "project.members.api.path"],
    ["path: shop-api", "path: x/.Git/y", "project.members.api.path"],
    ["    - api:app/Modules/DailyReport", "    - api:app/.git", "project.modules[0]"],
  ] as const) {
    const { errors } = parseProjectFile(PROJECT.replace(from, to), path.resolve("/p"));
    assert.ok(errors.some((e) => e.key === key), `${to}: ${JSON.stringify(errors)}`);
  }
});

test("review 2: a member that is the environment repository's own folder is outside", (t) => {
  const repo = envRepo(t, "schema: 1\nname: shop\nproject:\n  members:\n    self: { path: ../shop-environment }\n");
  gitDir(repo);
  const view = readProject(repo, null);
  assert.equal(view.members[0]?.state, "outside");
  assert.equal(view.here, null);
});

test("review 3: Windows-incompatible characters and superscript device names are refused in names and paths", () => {
  for (const bad of ["a<b", "a>b", "a|b", "a?b", "a*b", 'a"b', "a\x01b", "COM¹", "lpt²", "com³.txt"]) {
    const text = PROJECT.replace("path: shop-api", `path: ${JSON.stringify(bad)}`);
    const { errors } = parseProjectFile(text, path.resolve("/p"));
    assert.ok(errors.some((e) => e.key === "project.members.api.path"), `${JSON.stringify(bad)}: ${JSON.stringify(errors)}`);
  }
  assert.equal(portableSegment("COM¹"), false);
  assert.equal(portableSegment("a?b"), false);
  assert.equal(portableSegment("fine-name.txt"), true);
  assert.equal(WINDOWS_DEVICE.test("LPT³"), true);
});

test("review 7: a member name made only of digits is refused", () => {
  for (const n of ["10", "2"]) {
    const text = PROJECT.replace("    web:\n", `    ${n}:\n`).replace("path: shop-web", "path: shop-other");
    const { errors } = parseProjectFile(text, path.resolve("/p"));
    assert.ok(errors.some((e) => e.key === `project.members.${n}` && /needs a letter/.test(e.message)), JSON.stringify(errors));
  }
  assert.deepEqual(parseProjectFile(PROJECT.replace("    web:\n", "    web2:\n").replace("- web:packages", "- web2:packages"), path.resolve("/p")).errors, []);
});

test("review 8: a member reached through an in-repository symlink is still here", (t) => {
  const repo = envRepo(t, "schema: 1\nname: shop\nproject:\n  members:\n    api: { path: alias }\n");
  const real = path.join(repo, "real-api");
  fs.mkdirSync(path.join(real, "sub"), { recursive: true });
  gitDir(real);
  try {
    fs.symlinkSync(real, path.join(repo, "alias"), "dir");
  } catch {
    t.skip("symlinks need a privilege here (Windows without developer mode)");
    return;
  }
  const view = readProject(path.join(real, "sub"), null);
  assert.equal(view.members[0]?.state, "present");
  assert.equal(view.here, "api");
});
