// road-to-an-environment-repository-per-project 5.1: at the start of a multi-repository task, do the
// reached members point at each other by a sibling-relative path? The kinds projects 0.1 found
// build-relevant: Composer `path` repositories, npm `file:` links, compose files.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { memberLinks, referencesIn } from "../src/sibling-references.js";

const git = (cwd: string, ...a: string[]) => execFileSync("git", ["-C", cwd, ...a], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

/** An environment repository folder with member checkouts below it, each with the given tracked files. */
function project(members: Record<string, Record<string, string>>): { root: string; dirs: Record<string, string> } {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "asw-sibref-")));
  const dirs: Record<string, string> = {};
  for (const [name, files] of Object.entries(members)) {
    const dir = path.join(root, ...name.split("/"));
    fs.mkdirSync(dir, { recursive: true });
    git(dir, "init", "-q", "-b", "main");
    for (const [rel, body] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
      fs.writeFileSync(path.join(dir, rel), body);
    }
    git(dir, "add", "-A");
    git(dir, "-c", "user.email=t@example.com", "-c", "user.name=t", "commit", "-qm", "init", "--allow-empty");
    dirs[name] = dir;
  }
  return { root, dirs };
}

const composer = (url: string) => JSON.stringify({ repositories: [{ type: "path", url }, { type: "vcs", url: "../not-a-path-repo" }] });

test("5.1: a Composer path repository naming a sibling member is a link between the two", () => {
  const p = project({ api: { "composer.json": composer("../lib") }, lib: { "README.md": "x\n" } });
  const links = memberLinks([{ name: "api", dir: p.dirs.api! }, { name: "lib", dir: p.dirs.lib! }]);
  assert.deepEqual(links.map((l) => [l.from, l.to, l.kind, l.file, l.ref]), [["api", "lib", "composer-path", "composer.json", "../lib"]]);
});

test("5.1: Composer's object form of repositories is read too, and a vcs url is no path reference", () => {
  const body = JSON.stringify({ repositories: { local: { type: "path", url: "../lib/packages/*" }, other: { type: "vcs", url: "../lib" } } });
  const p = project({ api: { "composer.json": body }, lib: { "x.txt": "x\n" } });
  const refs = referencesIn(p.dirs.api!);
  assert.deepEqual(refs.map((r) => [r.kind, r.ref]), [["composer-path", "../lib/packages/*"]]);
  assert.deepEqual(memberLinks([{ name: "api", dir: p.dirs.api! }, { name: "lib", dir: p.dirs.lib! }]).map((l) => l.to), ["lib"]);
});

test("5.1: an npm file: dependency in a nested package.json reaches the sibling from that file's folder", () => {
  const pkg = JSON.stringify({ dependencies: { left: "^1.0.0", shared: "file:../../../js/packages/shared" }, devDependencies: { tool: "file:./tools/x" } });
  const p = project({ web: { "apps/site/package.json": pkg }, js: { "packages/shared/package.json": "{}" } });
  const links = memberLinks([{ name: "web", dir: p.dirs.web! }, { name: "js", dir: p.dirs.js! }]);
  assert.deepEqual(links.map((l) => [l.from, l.to, l.kind, l.file, l.ref]), [["web", "js", "npm-file", "apps/site/package.json", "file:../../../js/packages/shared"]]);
});

test("5.1: a compose file's build context, volume and a variable's default reach the sibling", () => {
  const compose = ["services:", "  api:", "    build: ../api", "    volumes:", "      - ${API_PATH:-../api}:/var/www", '      - "../api/storage:/data:ro"', "  db:", "    image: postgres"].join("\n");
  const p = project({ infra: { "docker-compose.yml": compose, "compose.override.yaml": "services: {}\n" }, api: { "x.txt": "x\n" } });
  const refs = referencesIn(p.dirs.infra!);
  assert.deepEqual(refs.map((r) => r.ref), ["../api", "../api", "../api/storage"]);
  const links = memberLinks([{ name: "infra", dir: p.dirs.infra! }, { name: "api", dir: p.dirs.api! }]);
  assert.equal(links.length, 3);
  assert.ok(links.every((l) => l.from === "infra" && l.to === "api" && l.kind === "compose"));
});

test("5.1: a path that leaves every member, or stays in its own member, is no link", () => {
  const p = project({
    api: { "composer.json": composer("../../somewhere-else"), "package.json": JSON.stringify({ dependencies: { self: "file:./packages/self", up: "file:../outside" } }) },
    lib: { "x.txt": "x\n" },
  });
  assert.deepEqual(memberLinks([{ name: "api", dir: p.dirs.api! }, { name: "lib", dir: p.dirs.lib! }]), []);
});

test("5.1: an absolute path is no sibling-relative reference", () => {
  const p = project({ api: { "composer.json": composer("/abs/lib"), "package.json": JSON.stringify({ dependencies: { x: "file:/abs/lib" } }) }, lib: { "x.txt": "x\n" } });
  assert.deepEqual(referencesIn(p.dirs.api!), []);
});

test("5.1: Windows separators in a reference are read as separators", () => {
  const p = project({ api: { "composer.json": composer("..\\lib"), "docker-compose.yml": "services:\n  a:\n    build: ..\\lib\\docker\n" }, lib: { "x.txt": "x\n" } });
  const links = memberLinks([{ name: "api", dir: p.dirs.api! }, { name: "lib", dir: p.dirs.lib! }]);
  assert.deepEqual(links.map((l) => [l.kind, l.to]), [["composer-path", "lib"], ["compose", "lib"]]);
});

test("5.1: the committed files are read, the ones a tree gets, not a working copy's edit", () => {
  const p = project({ api: { "package.json": JSON.stringify({ dependencies: { lib: "file:../lib" } }) }, lib: { "x.txt": "x\n" } });
  fs.writeFileSync(path.join(p.dirs.api!, "package.json"), "{}"); // unstaged: the new tree restores the committed file
  assert.deepEqual(memberLinks([{ name: "api", dir: p.dirs.api! }, { name: "lib", dir: p.dirs.lib! }]).map((l) => l.to), ["lib"]);
});

test("5.1: a folder of the working copy replaced by a link to elsewhere is never read through", { skip: process.platform === "win32" ? "a symbolic link needs a privilege on Windows" : false }, () => {
  const p = project({ api: { "packages/app/package.json": JSON.stringify({ name: "app" }) }, lib: { "x.txt": "x\n" } });
  const elsewhere = fs.mkdtempSync(path.join(os.tmpdir(), "asw-sibref-elsewhere-"));
  fs.writeFileSync(path.join(elsewhere, "package.json"), JSON.stringify({ dependencies: { lib: "file:../../../lib" } }));
  fs.rmSync(path.join(p.dirs.api!, "packages", "app"), { recursive: true });
  fs.symlinkSync(elsewhere, path.join(p.dirs.api!, "packages", "app"));
  assert.deepEqual(referencesIn(p.dirs.api!), []);
});

test("5.1: only tracked files count; vendor and node_modules are never read", () => {
  const p = project({ api: { "vendor/acme/x/composer.json": composer("../../../../lib"), "node_modules/y/package.json": JSON.stringify({ dependencies: { a: "file:../../../lib" } }) }, lib: { "x.txt": "x\n" } });
  fs.writeFileSync(path.join(p.dirs.api!, "composer.json"), composer("../lib")); // untracked
  assert.deepEqual(memberLinks([{ name: "api", dir: p.dirs.api! }, { name: "lib", dir: p.dirs.lib! }]), []);
});

test("5.1: a reference file that is a symbolic link is not followed", { skip: process.platform === "win32" ? "a symbolic link needs a privilege on Windows" : false }, () => {
  const p = project({ api: { "x.txt": "x\n" }, lib: { "x.txt": "x\n" } });
  const outside = path.join(p.root, "outside-composer.json");
  fs.writeFileSync(outside, composer("../lib"));
  fs.symlinkSync(outside, path.join(p.dirs.api!, "composer.json"));
  git(p.dirs.api!, "add", "composer.json");
  git(p.dirs.api!, "-c", "user.email=t@example.com", "-c", "user.name=t", "commit", "-qm", "link");
  assert.deepEqual(referencesIn(p.dirs.api!), []);
});

test("5.1: a member reached through a link counts by its real folder", { skip: process.platform === "win32" ? "a symbolic link needs a privilege on Windows" : false }, () => {
  const p = project({ api: { "composer.json": composer("../lib") }, lib: { "x.txt": "x\n" } });
  const alias = path.join(os.tmpdir(), `asw-sibref-alias-${process.pid}-${Date.now()}`);
  fs.symlinkSync(p.dirs.lib!, alias);
  try {
    assert.deepEqual(memberLinks([{ name: "api", dir: p.dirs.api! }, { name: "lib", dir: alias }]).map((l) => l.to), ["lib"]);
  } finally {
    fs.unlinkSync(alias);
  }
});

test("5.1: a file that does not parse is skipped, never fatal", () => {
  const p = project({ api: { "composer.json": "{ not json", "package.json": "[]" }, lib: { "x.txt": "x\n" } });
  assert.deepEqual(referencesIn(p.dirs.api!), []);
});

test("5.1: a folder that is no git checkout has no references", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "asw-sibref-nogit-"));
  fs.writeFileSync(path.join(dir, "composer.json"), composer("../lib"));
  assert.deepEqual(referencesIn(dir), []);
});

test("5.1: a compose comment is no reference, and a quoted path with a space is read whole", () => {
  const compose = ["services:", "  a:", "    # old: build: ../api", '    build: "../Shared Lib/docker"', "    volumes:", "      - '../Shared Lib:/lib' # mounted"].join("\n");
  const p = project({ infra: { "docker-compose.yml": compose }, api: { "x.txt": "x\n" }, "Shared Lib": { "x.txt": "x\n" } });
  assert.deepEqual(referencesIn(p.dirs.infra!).map((r) => r.ref), ["../Shared Lib/docker", "../Shared Lib"]);
  assert.deepEqual(memberLinks([{ name: "infra", dir: p.dirs.infra! }, { name: "api", dir: p.dirs.api! }, { name: "lib", dir: p.dirs["Shared Lib"]! }]).map((l) => l.to), ["lib", "lib"]);
});

test("5.1: a # inside a quoted compose path is part of the path, not a comment", () => {
  const p = project({ infra: { "docker-compose.yml": 'services:\n  a:\n    build: "../lib # archive" # old\n' }, "lib # archive": { "x.txt": "x\n" } });
  assert.deepEqual(referencesIn(p.dirs.infra!).map((r) => r.ref), ["../lib # archive"]);
});
