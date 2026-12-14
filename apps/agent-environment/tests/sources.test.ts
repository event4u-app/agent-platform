// What an environment runs (road-to-an-environment-that-says-what-it-runs 1.2–1.3): the source
// record names per repository the folder, origin, HEAD, dirtiness and role, per bind and build
// the tree it maps to, and per build the digests it was built from.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";

import { buildSources, mountSources, movedHeads } from "../src/source-record.js";
import { cli, type Fixture, fixture, tempDir } from "./helpers.js";

const git = (cwd: string, ...args: string[]): string => {
  const r = spawnSync("git", args, { cwd, encoding: "utf8", env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com" } });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim();
};

/** A tree `<main>/.worktrees/<name>` that is a Git repository with one commit. */
function gitTree(f: Fixture, name: string): string {
  const dir = path.join(f.main, ".worktrees", name);
  fs.mkdirSync(path.join(dir, "api"), { recursive: true });
  fs.writeFileSync(path.join(dir, "api", "index.txt"), "one\n");
  git(dir, "init", "-q", "-b", "main");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "first");
  return dir;
}

test("1.2: plan and status name per repository the folder, origin, HEAD, dirtiness and role; binds name their tree", async (t) => {
  const f = fixture(t);
  f.engine.databases.add("shop_template");
  const tree = gitTree(f, "feat-s");
  const head = git(tree, "rev-parse", "HEAD");
  const p = (await cli(f, ["plan", "--json"], { cwd: tree })).json().plan;
  assert.deepEqual(p.sources, [{ repository: "main", path: tree, origin: "tree", head, dirty: false, role: "required" }]);
  const r = await cli(f, ["up", "--json"], { cwd: tree });
  assert.equal(r.code, 0, r.stderr);
  const st = (await cli(f, ["status", "shop.feat-s", "--json"])).json().environment;
  assert.deepEqual(st.sources.repositories, [{ repository: "main", path: tree, origin: "tree", head, dirty: false, role: "required" }]);
  assert.ok(st.sources.mounts.some((x: { service: string; kind: string; repository: string; tree: string; source: string }) => x.service === "api" && x.kind === "bind" && x.repository === "main" && x.tree === tree && x.source === path.join(tree, "api")), JSON.stringify(st.sources.mounts));
  assert.match((await cli(f, ["status", "shop.feat-s"])).stdout, new RegExp(`main: .*feat-s \\(tree\\) at ${head.slice(0, 12)}`));
  fs.writeFileSync(path.join(tree, "api", "new.txt"), "x\n");
  const dirty = (await cli(f, ["plan", "--json"], { cwd: tree })).json().plan.sources[0];
  assert.equal(dirty.dirty, true, "uncommitted work is named");
  assert.equal((await cli(f, ["plan"], { cwd: tree })).code, 0);
});

test("1.2: a tree whose HEAD moved between plan and start is planned again, and the record names the new HEAD", async (t) => {
  const f = fixture(t);
  f.engine.databases.add("shop_template");
  const tree = gitTree(f, "feat-m");
  const first = git(tree, "rev-parse", "HEAD");
  const r = await cli(f, ["up", "--json"], {
    cwd: tree,
    step: (at) => {
      if (at !== "recorded") return;
      fs.writeFileSync(path.join(tree, "api", "index.txt"), "two\n");
      git(tree, "commit", "-q", "-am", "second");
    },
  });
  assert.equal(r.code, 0, r.stderr);
  const second = git(tree, "rev-parse", "HEAD");
  assert.notEqual(first, second);
  assert.ok(r.lines().some((l) => l.event === "progress" && l.step === "start" && /HEAD moved in main since the plan; planned again/.test(l.detail ?? "")), r.stdout);
  const st = (await cli(f, ["status", "shop.feat-m", "--json"])).json().environment;
  assert.equal(st.sources.repositories[0].head, second);
});

// The attribution reads the rendered (already retargeted) paths. Which tree Compose mounts for a nested repository is
// the overlay's retarget, made order-independent by road-to-environments-that-leave-the-project-untouched 2.1.
test("1.2: with nested repositories each rendered bind and build names the deepest tree, the same in either key order", (t) => {
  const root = tempDir(t);
  const outer = path.join(root, "shop-feat");
  const inner = path.join(outer, "packages", "lib-feat");
  const services = { api: { volumes: [{ type: "bind", source: path.join(outer, "api"), target: "/app" }, { type: "bind", source: path.join(inner, "src"), target: "/lib" }], build: { context: path.join(inner, "docker") } } };
  const a = mountSources(services, { shop: { dir: outer }, lib: { dir: inner } });
  const b = mountSources(services, { lib: { dir: inner }, shop: { dir: outer } });
  assert.deepEqual(a, b);
  assert.deepEqual(
    a.map((x) => [x.kind, x.source, x.repository, x.tree]),
    [
      ["bind", path.join(outer, "api"), "shop", outer],
      ["bind", path.join(inner, "src"), "lib", inner],
      ["build", path.join(inner, "docker"), "lib", inner],
    ],
  );
  assert.deepEqual(mountSources({ x: { volumes: [{ type: "bind", source: path.join(root, "elsewhere"), target: "/e" }] } }, { shop: { dir: outer } })[0]?.repository, null, "a folder in no tree names none");
  assert.deepEqual(movedHeads([{ repository: "shop", path: outer, origin: "tree", head: "a", dirty: false, role: "required" }], [{ repository: "shop", path: outer, origin: "tree", head: "b", dirty: false, role: "required" }]), ["shop"]);
});

test("1.3: a changed Dockerfile in tree A changes A's build record and not B's", (t) => {
  const root = tempDir(t);
  const ctx = (n: string): string => {
    const d = path.join(root, n, "api");
    fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(path.join(d, "Dockerfile"), "FROM busybox\n");
    fs.writeFileSync(path.join(d, "package-lock.json"), '{"lockfileVersion":3}\n');
    fs.writeFileSync(path.join(d, "secret.env"), "never read\n");
    return d;
  };
  const a = ctx("tree-a");
  const b = ctx("tree-b");
  const read = (d: string) => buildSources({ api: { build: { context: d } }, web: { image: "nginx" } });
  const [a1, b1] = [read(a), read(b)];
  assert.equal(a1.length, 1, "only built services");
  assert.deepEqual(Object.keys(a1[0]?.lockfiles ?? {}), ["package-lock.json"], "only lockfiles are read");
  assert.equal(a1[0]?.dockerfileDigest, b1[0]?.dockerfileDigest);
  fs.writeFileSync(path.join(a, "Dockerfile"), "FROM alpine\n");
  const [a2, b2] = [read(a), read(b)];
  assert.notEqual(a2[0]?.dockerfileDigest, a1[0]?.dockerfileDigest, "A's record changes");
  assert.deepEqual(b2, b1, "B's does not");
  fs.rmSync(path.join(a, "Dockerfile"));
  assert.equal(read(a)[0]?.dockerfileDigest, null, "a missing Dockerfile reads null");
  assert.equal(buildSources({ api: { build: { context: a, dockerfile: "docker/Dev.Dockerfile" } } })[0]?.dockerfile, "docker/Dev.Dockerfile");
});

test("1.3: a built service's record carries its Dockerfile, lockfiles and the image the container runs, from the tree it maps to", async (t) => {
  const f = fixture(t);
  f.engine.databases.add("shop_template");
  f.engine.model.services.api.build = { context: path.join(f.main, "api") };
  const tree = gitTree(f, "feat-b");
  fs.writeFileSync(path.join(tree, "api", "Dockerfile"), "FROM busybox\n");
  fs.writeFileSync(path.join(tree, "api", "composer.lock"), "{}\n");
  const r = await cli(f, ["up", "--json"], { cwd: tree });
  assert.equal(r.code, 0, r.stderr);
  const b = (await cli(f, ["status", "shop.feat-b", "--json"])).json().environment.sources.builds;
  assert.equal(b.length, 1);
  assert.equal(b[0].service, "api");
  assert.equal(b[0].context, path.join(tree, "api"), "the build context is the tree's");
  assert.match(b[0].dockerfileDigest, /^[0-9a-f]{64}$/);
  assert.deepEqual(Object.keys(b[0].lockfiles), ["composer.lock"]);
  assert.match(b[0].image, /^sha256:[0-9a-f]{64}$/);
  assert.match((await cli(f, ["status", "shop.feat-b"])).stdout, /build api: Dockerfile [0-9a-f]{12}, composer\.lock; image [0-9a-f]{12}/);
});
