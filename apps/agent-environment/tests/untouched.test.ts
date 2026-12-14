// Roadmap road-to-environments-that-leave-the-project-untouched: the tree stays clean (Phase 1) and the transform keeps the project's wiring (Phase 2).
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";

import { compareWiring, externalNetworkNotes, overlay, retarget, reachablePairs } from "../src/compose.js";
import { diffFingerprints, fingerprint, gitStateChanges, noDifference } from "../src/fingerprint.js";
import { parseManifest } from "../src/manifest.js";
import { dropHostKeys, mountPointsInTrees, stubsFor } from "../src/tree-writes.js";
import { cli, fixture, MANIFEST, realGit, SECRET } from "./helpers.js";

const FILE = "/p/shop/agent-environment.yml";
const r = (...xs: string[]): string => path.resolve("/r", ...xs);

const MIN = "version: 1\nproject: shop\ncompose: { files: [compose.yml] }\ngateway: { routes: [ { path: /, service: web, port: 80 }, { path: /api/, service: api, port: 8080 } ] }\n";
const base = (m = parseManifest(MIN, FILE)) => ({ manifest: m, composeProject: "ae-shop-0", labels: { "dev.event4u.environment.id": "shop.main" }, envFiles: {}, envKeys: {}, trees: {}, gatewayConf: "/h/c", binding: { address: "127.0.0.1", port: 47100, shared: false } });

test("2.1 nested repositories: a path maps to the most specific root, whatever the key order (U5)", () => {
  const a = { main: r("src"), dir: r("trees", "a") };
  const b = { main: r("src", "lib"), dir: r("trees", "b") };
  for (const trees of [{ a, b }, { b, a }]) {
    assert.equal(retarget(r("src", "lib", "x"), trees), r("trees", "b", "x"), `order ${Object.keys(trees).join(",")}`);
    assert.equal(retarget(r("src", "app"), trees), r("trees", "a", "app"));
  }
  // The nested repository runs from its main checkout: its path stays, it never moves into the outer repository's tree.
  const bMain = { main: r("src", "lib"), dir: r("src", "lib") };
  for (const trees of [{ a, b: bMain }, { b: bMain, a }]) assert.equal(retarget(r("src", "lib", "x"), trees), r("src", "lib", "x"));
});

// Compose resolves `./lib/x` against the folder it reads the files from, which is the outer repository's tree: the
// nested repository's place inside that tree stands for the same place in the outer main checkout (U5 on the engine).
test("2.1 a path inside the outer repository's tree at the nested repository's place maps to the nested repository's tree", () => {
  const a = { main: r("src"), dir: r("src", ".worktrees", "a") };
  const b = { main: r("src", "lib"), dir: r("src", "lib", ".worktrees", "a") };
  for (const trees of [{ a, b }, { b, a }]) {
    assert.equal(retarget(r("src", ".worktrees", "a", "lib", "x"), trees), r("src", "lib", ".worktrees", "a", "x"), `order ${Object.keys(trees).join(",")}`);
    assert.equal(retarget(r("src", ".worktrees", "a", "lib"), trees), r("src", "lib", ".worktrees", "a"));
    assert.equal(retarget(r("src", ".worktrees", "a", "app"), trees), r("src", ".worktrees", "a", "app"), "the outer repository's own path stays in its tree");
    assert.equal(retarget(r("src", "lib", ".worktrees", "a", "x"), trees), r("src", "lib", ".worktrees", "a", "x"), "a path in the nested tree stays");
  }
  // The nested repository runs from its main checkout: the outer tree has no checkout of it there, so its main checkout is mounted.
  const bMain = { main: r("src", "lib"), dir: r("src", "lib") };
  for (const trees of [{ a, b: bMain }, { b: bMain, a }]) assert.equal(retarget(r("src", ".worktrees", "a", "lib", "x"), trees), r("src", "lib", "x"));
});

// Compose resolves `../javascript` against the tree at `<main>/.worktrees/a`, so it lands in `<main>/.worktrees/javascript`:
// no tree, nothing of the sibling repository, and the engine would create that folder in the main checkout (side-by-side 2.1).
test("2.1 a bind source or build context in a repository's .worktrees folder but in no tree is refused", () => {
  const a = { main: r("src"), dir: r("src", ".worktrees", "a") };
  const js = { main: r("javascript"), dir: r("javascript", ".worktrees", "a") };
  const model = (vol: Record<string, any>) => ({ services: { web: { image: "nginx", ...vol, networks: { default: null } }, api: { image: "busybox", networks: { default: null } } }, networks: { default: {} } });
  const bind = { volumes: [{ type: "bind", source: r("src", ".worktrees", "javascript"), target: "/workspace", bind: { create_host_path: true } }] };
  assert.throws(() => overlay(model(bind), { ...base(), trees: { a, js } }), (e: Error) => /\.worktrees.*javascript.*no tree/s.test(e.message) && /web/.test(e.message));
  const ctx = { build: { context: r("src", ".worktrees", "tools") } };
  assert.throws(() => overlay(model(ctx), { ...base(), trees: { a } }), /no tree/);
  // A tree's own path and a path the tree's repository holds are fine.
  const own = { volumes: [{ type: "bind", source: r("src", ".worktrees", "a", "x"), target: "/x" }] };
  assert.equal(overlay(model(own), { ...base(), trees: { a } }).services.web.volumes[0].source, r("src", ".worktrees", "a", "x"));
});

test("2.1 two repositories with the same root are refused; a path already in a tree stays", () => {
  const trees = { a: { main: r("src"), dir: r("trees", "a") }, b: { main: r("src"), dir: r("trees", "b") } };
  assert.throws(() => retarget(r("src", "x"), trees), /both a and b/);
  assert.equal(retarget(r("trees", "a", "x"), trees), r("trees", "a", "x"));
});

test("2.1 the overlay maps a bind mount and a build context of the nested repository to its tree in both key orders", () => {
  const model = () => ({
    services: {
      web: { image: "nginx", volumes: [{ type: "bind", source: r("src", "lib", "x"), target: "/x" }], build: { context: r("src", "lib") }, networks: { default: null } },
      api: { image: "busybox", networks: { default: null } },
    },
    networks: { default: {} },
  });
  const a = { main: r("src"), dir: r("trees", "a") };
  const b = { main: r("src", "lib"), dir: r("trees", "b") };
  for (const trees of [{ a, b }, { b, a }]) {
    const ov = overlay(model(), { ...base(), trees });
    assert.equal(ov.services.web.volumes[0].source, r("trees", "b", "x"));
    assert.equal(ov.services.web.build.context, r("trees", "b"));
  }
});

// U6's model: web on an external network only, api on the external one with the alias backend and a private one.
const u6 = (): Record<string, any> => ({
  services: {
    web: { image: "nginx", networks: { shared: null } },
    api: { image: "busybox", networks: { shared: { aliases: ["backend"] }, private: null } },
  },
  networks: { shared: { external: true, name: "company_shared" }, private: {} },
});

test("2.2 an external network becomes one network of the environment with its aliases, so web still reaches backend (U6)", () => {
  const ov = overlay(u6(), base());
  assert.ok(ov.networks.shared, "the external network is kept as the environment's own");
  assert.equal(ov.networks.shared.external, undefined);
  assert.equal(ov.networks.shared.name, undefined, "no fixed name: Compose names it per environment");
  assert.equal(ov.networks.shared.labels["dev.event4u.environment.id"], "shop.main");
  assert.deepEqual(ov.services.api.networks.shared, { aliases: ["backend"] });
  assert.ok("shared" in ov.services.web.networks);
  const pairs = reachablePairs(ov);
  assert.ok(pairs.has("web→backend"), [...pairs].join(", "));
  assert.ok(pairs.has("web→api"));
});

test("2.2 an external network whose peers live outside the environment is named", () => {
  const notes = externalNetworkNotes(u6(), new Set());
  assert.deepEqual(notes, []);
  const lonely = u6();
  delete lonely.services.web;
  assert.deepEqual(externalNetworkNotes(lonely, new Set()), [{ network: "shared", services: ["api"] }]);
  assert.deepEqual(externalNetworkNotes(u6(), new Set(["web"])), [{ network: "shared", services: ["api"] }], "a service left out does not provide the network");
});

test("2.3 the wiring check: every name a service reached before it still reaches; a lost one or a network outside stops", () => {
  const before = u6();
  assert.deepEqual(compareWiring(before, overlay(u6(), base()), new Set()), []);
  // Today's transform (external networks dropped) loses web → backend: the check names the pair.
  const broken = overlay(u6(), base());
  delete broken.services.web.networks.shared;
  broken.services.web.networks.default = null;
  const problems = compareWiring(before, broken, new Set());
  assert.ok(problems.some((p) => /web can no longer reach backend/.test(p)), problems.join("; "));
  const outside = overlay(u6(), base());
  outside.networks.shared = { external: true, name: "company_shared" };
  assert.ok(compareWiring(before, outside, new Set()).some((p) => /api joins shared, a network outside the environment/.test(p)));
  // A service left out by a switch or replaced by the shared database server is not missed.
  assert.deepEqual(compareWiring(before, overlay(u6(), { ...base(), leftOut: ["web"] }), new Set(["web"])), []);
});

test("2.3 a service without networks sits on default; the fixture's model keeps its wiring through the overlay", async () => {
  const { modelFor } = await import("./helpers.js");
  const m = modelFor("/p/shop");
  const ov = overlay(modelFor("/p/shop"), base(parseManifest(MANIFEST, FILE)));
  assert.deepEqual(compareWiring(m, ov, new Set(["db"])), [], "db is replaced by the shared server");
  assert.ok(reachablePairs({ services: { a: {}, b: {} } }).has("a→b"));
});

test("2.2 plan names an external network whose peers lived outside the stack", async (t) => {
  const f = fixture(t);
  const r = await cli(f, ["plan", "--json"]);
  assert.equal(r.code, 0);
  assert.deepEqual(r.json().plan.networks, [{ network: "shared", services: ["api"] }]);
  const h = await cli(f, ["plan"]);
  assert.match(h.stdout, /network {10}shared: external in the project and joined only by api here/);
});

// A file delivery for api (whose bind ./api:/app holds it), a host-tool file for web, and installed dependencies in a
// volume below the bind mount: every kind of write an environment may make into a tree.
const CLEAN = MANIFEST.replace("    secrets: [STRIPE_KEY]\n", "").replace("env:\n  api:", "env:\n  web:\n    values: { BASE: \"{{env.url}}\" }\n    deliver: { file: web.env.local }\n  api:\n    deliver: { file: api/.env.local }") + "dependencies: { api: { manager: npm, path: /app/node_modules } }\n";

/** The fixture's tree as a developer leaves it: local config, an ignored, an untracked and a changed file, a link. */
function lived(main: string): void {
  realGit(main, ["*.log", "web.env.local", "api/.env.local"]);
  execFileSync("git", ["-C", main, "config", "--local", "fixture.mine", "yes"]);
  fs.writeFileSync(path.join(main, "debug.log"), "ignored\n");
  fs.writeFileSync(path.join(main, "notes.txt"), "untracked\n");
  fs.appendFileSync(path.join(main, "compose.yml"), "# a local change\n");
  fs.symlinkSync("compose.yml", path.join(main, "compose.link"));
}

test("1.1 on a disposable clone: up, work and remove leave no difference; during the run only the declared writes appear", async (t) => {
  const f = fixture(t, CLEAN);
  lived(f.main);
  const before = fingerprint(f.main);
  assert.equal((await cli(f, ["up"])).code, 0);
  const rec = JSON.parse(fs.readFileSync(path.join(f.home, "environments", "shop.main", "state.json"), "utf8"));
  const declared = new Set(rec.files.map((x: { path: string }) => path.relative(f.main, x.path).split(path.sep).join("/")));
  const during = diffFingerprints(before, fingerprint(f.main));
  assert.deepEqual(during.removed, []);
  assert.deepEqual(during.changed, []);
  assert.deepEqual([...during.added].sort(), [...declared].sort(), "only what the record names appeared");
  assert.deepEqual([...declared].sort(), ["api/.env.local", "api/node_modules", "web.env.local"]);
  assert.equal(fs.readFileSync(path.join(f.main, "api", ".env.local"), "utf8"), "", "the mounted file's mount point is an empty, ignored file; its text lives in the home");
  assert.equal(execFileSync("git", ["-C", f.main, "status", "--porcelain"], { encoding: "utf8" }), " M compose.yml\n?? compose.link\n?? notes.txt\n", "git status shows only what the developer did");
  assert.equal((await cli(f, ["remove"])).code, 0);
  assert.ok(noDifference(diffFingerprints(before, fingerprint(f.main))), JSON.stringify(diffFingerprints(before, fingerprint(f.main))));
});

test("1.1 the fingerprint is sensitive: a write anywhere in the tree, an ignored file and the shared Git state each show", (t) => {
  const f = fixture(t, CLEAN);
  lived(f.main);
  const before = fingerprint(f.main);
  fs.appendFileSync(path.join(f.main, "debug.log"), "more\n");
  fs.writeFileSync(path.join(f.main, ".git", "hooks", "pre-commit"), "#!/bin/sh\n");
  fs.chmodSync(path.join(f.main, "notes.txt"), 0o755);
  const d = diffFingerprints(before, fingerprint(f.main));
  assert.ok(d.changed.includes("debug.log"));
  assert.deepEqual(gitStateChanges(d), ["git:common/hooks/pre-commit"]);
  if (process.platform !== "win32") assert.ok(d.changed.includes("notes.txt"), "a mode change shows");
});

test("1.2 a file delivery a bind mount holds is mounted, not written; one git would show is refused with the file and the reason", async (t) => {
  const f = fixture(t, CLEAN);
  lived(f.main);
  assert.equal((await cli(f, ["up"])).code, 0);
  const ov = JSON.parse(fs.readFileSync(path.join(f.home, "environments", "shop.main", "compose.overlay.json"), "utf8"));
  const m = ov.services.api.volumes.find((v: any) => v.target === "/app/.env.local");
  assert.equal(m.read_only, true);
  assert.ok(m.source.startsWith(f.home), "the rendered file stays in the home");
  // Not ignored: the empty mount point would show in git status.
  const g = fixture(t, CLEAN);
  realGit(g.main, ["web.env.local"]);
  const r = await cli(g, ["up", "--json"]);
  assert.equal(r.code, 1);
  assert.match(r.lines().at(-1).reason, /api mounts a file at \/app\/\.env\.local; the engine would leave an empty file at .*\.env\.local, which git would show/);
  assert.equal(fs.existsSync(path.join(g.main, "api", ".env.local")), false, "nothing was written");
  // A host-tool file git would show: refused.
  const h = fixture(t, CLEAN);
  realGit(h.main, ["api/.env.local"]);
  assert.match((await cli(h, ["up", "--json"])).lines().at(-1).reason, /git does not ignore .*web\.env\.local/);
  // No Git checkout: nothing can say it is ignored, so nothing is written.
  const n = fixture(t, CLEAN);
  assert.match((await cli(n, ["up", "--json"])).lines().at(-1).reason, /git cannot/);
});

test("1.2 remove takes back only an unchanged mount point; one a person filled stays and is reported", async (t) => {
  const f = fixture(t, CLEAN);
  lived(f.main);
  assert.equal((await cli(f, ["up"])).code, 0);
  fs.writeFileSync(path.join(f.main, "api", "node_modules", "mine.js"), "1\n");
  const r = (await cli(f, ["remove", "--json"])).json();
  assert.deepEqual(r.kept.files, [path.join(f.main, "api", "node_modules")]);
  assert.ok(fs.existsSync(path.join(f.main, "api", "node_modules", "mine.js")));
  assert.equal(fs.existsSync(path.join(f.main, "api", ".env.local")), false);
});

test("1.2 mount points: missing folders and files below a bind-mounted tree are found; existing ones need nothing", (t) => {
  const f = fixture(t);
  realGit(f.main, ["api/conf/"]);
  const ov = { services: { api: { volumes: [{ type: "bind", source: path.join(f.main, "api"), target: "/app" }, { type: "volume", source: "deps", target: "/app/node_modules" }, { type: "bind", source: path.join(f.main, "compose.yml"), target: "/app/conf/x.yml" }, { type: "volume", source: "y", target: "/data" }] } } };
  const points = mountPointsInTrees(ov, [f.main]);
  assert.deepEqual(points.map((p) => [p.target, p.file]), [["/app/node_modules", false], ["/app/conf/x.yml", true]]);
  const s = stubsFor(points);
  assert.deepEqual(s.refusals, []);
  assert.deepEqual(s.stubs.map((x) => [path.relative(f.main, x.path), x.kind]), [[path.join("api", "conf"), "stub-dir"], [path.join("api", "conf", "x.yml"), "stub-file"], [path.join("api", "node_modules"), "stub-dir"]], "parents before what lies in them");
  fs.mkdirSync(path.join(f.main, "api", "node_modules"));
  assert.equal(stubsFor(mountPointsInTrees(ov, [f.main])).stubs.filter((x) => x.path.endsWith("node_modules")).length, 0);
});

test("1.3 mounts: a rendered file at a container path, values from the renderer, no value in the output", async (t) => {
  const manifest = `${MANIFEST}mounts:\n  api:\n    - { target: /usr/local/etc/php/conf.d/zz-session.ini, text: "session.name = {{env.prefix}}sess\\n" }\n  web:\n    - { target: /etc/app/config.json, template: config.tpl }\n`;
  const f = fixture(t, manifest);
  fs.writeFileSync(path.join(f.main, "config.tpl"), '{"url": "{{env.url}}", "key": "' + SECRET + '"}\n');
  const r = await cli(f, ["up", "--json"]);
  assert.equal(r.code, 0, r.stdout);
  assert.ok(!r.stdout.includes(SECRET));
  const ov = JSON.parse(fs.readFileSync(path.join(f.home, "environments", "shop.main", "compose.overlay.json"), "utf8"));
  const php = ov.services.api.volumes.find((v: any) => v.target === "/usr/local/etc/php/conf.d/zz-session.ini");
  assert.equal(php.read_only, true);
  assert.match(fs.readFileSync(php.source, "utf8"), /^session\.name = \S+sess$/m);
  const web = ov.services.web.volumes.find((v: any) => v.target === "/etc/app/config.json");
  assert.match(fs.readFileSync(web.source, "utf8"), /"url": "http:\/\/127\.0\.0\.1:47100\/"/);
  assert.throws(() => parseManifest(`${MANIFEST}mounts: { api: [ { target: relative/x, text: a } ] }\n`, FILE), /target/);
  assert.throws(() => parseManifest(`${MANIFEST}mounts: { api: [ { target: /x, text: a, template: b } ] }\n`, FILE), /exactly one of template and text/);
  assert.throws(() => parseManifest(`${MANIFEST}mounts: { api: [ { target: /x, text: a }, { target: /x, text: b } ] }\n`, FILE), /mounted twice/);
  const bad = fixture(t, `${MANIFEST}mounts: { nope: [ { target: /x, text: a } ] }\n`);
  assert.match((await cli(bad, ["up", "--json"])).lines().at(-1).reason, /mounts\.nope: the Compose files have no service nope/);
});

test("1.4 build secrets, build ssh, host key mounts and the SSH agent are dropped unless host_keys keeps them", () => {
  const svc = () => ({ build: { context: ".", secrets: ["npmrc"], ssh: ["default"] }, volumes: [{ type: "bind", source: "/home/dev/.ssh", target: "/root/.ssh" }, { type: "bind", source: "/run/host-services/ssh-auth.sock", target: "/ssh.sock" }, { type: "bind", source: "/src", target: "/app" }], environment: { SSH_AUTH_SOCK: "/ssh.sock", KEEP: "1" } });
  const services: Record<string, any> = { app: svc(), deploy: svc() };
  const dropped = dropHostKeys(services, ["deploy"]);
  assert.deepEqual(dropped, { app: ["build secrets", "build ssh", "host key mount", "SSH_AUTH_SOCK"] });
  assert.deepEqual(services.app.build, { context: "." });
  assert.deepEqual(services.app.volumes.map((v: any) => v.target), ["/app"]);
  assert.deepEqual(services.app.environment, { KEEP: "1" });
  assert.deepEqual(services.deploy, svc(), "a service host_keys names keeps them");
});

test("1.4 a fixture service with build secrets and a key mount starts without them", async (t) => {
  const f = fixture(t);
  const model = f.engine.model as Record<string, any>;
  model.services.api.build = { context: f.main, secrets: ["npmrc"] };
  model.services.api.volumes.push({ type: "bind", source: path.join(f.root, ".ssh"), target: "/root/.ssh" });
  assert.equal((await cli(f, ["up"])).code, 0);
  const ov = JSON.parse(fs.readFileSync(path.join(f.home, "environments", "shop.main", "compose.overlay.json"), "utf8"));
  assert.equal(ov.services.api.build.secrets, undefined);
  assert.ok(!ov.services.api.volumes.some((v: any) => v.target === "/root/.ssh"));
});

test("1.1 the tripwire: a change to the shared Git state while the containers start stops the run and names the path", async (t) => {
  const f = fixture(t, CLEAN);
  lived(f.main);
  const run = f.engine.run.bind(f.engine);
  f.engine.run = async (args, opts) => {
    // A setup step in a container that writes a hook through a bind mount of the main checkout.
    if (args.includes("up") && args.includes("-d")) fs.writeFileSync(path.join(f.main, ".git", "hooks", "post-checkout"), "#!/bin/sh\n");
    return run(args, opts);
  };
  const r = await cli(f, ["up", "--json"]);
  assert.equal(r.code, 1);
  assert.match(r.lines().at(-1).reason, /the shared Git state changed while the environment started \(.*common git directory hooks\/post-checkout\); the environment is stopped, nothing was restored/);
  assert.ok(fs.existsSync(path.join(f.main, ".git", "hooks", "post-checkout")), "the evidence stays");
  assert.ok(f.engine.calls.some((c) => c.args.includes("stop")), "the environment was stopped");
});

test("1.2 plan marks each file delivery as a mount or a tree file, and lists the mounts", async (t) => {
  const f = fixture(t, `${CLEAN}mounts: { web: [ { target: /etc/app.ini, text: "a = 1" } ] }\n`);
  const p = (await cli(f, ["plan", "--json"])).json().plan;
  assert.deepEqual(p.files, [
    { service: "web", path: path.join(f.main, "web.env.local"), how: "tree", target: null },
    { service: "api", path: path.join(f.main, "api", ".env.local"), how: "mount", target: "/app/.env.local" },
  ]);
  assert.deepEqual(p.mounts, [{ service: "web", target: "/etc/app.ini" }]);
  const h = (await cli(f, ["plan"])).stdout;
  assert.match(h, /file {13}api: .*\.env\.local mounted at \/app\/\.env\.local/);
  assert.match(h, /file {13}web: .*web\.env\.local written into the tree for a host-side tool, only where git ignores it/);
});

// Untouched 1.1b, on the real engine (AE_DOCKER_TESTS=1): a volume and a file mounted below a bind-mounted folder make
// the engine create empty mount points in that folder on the host, and they outlive the container. Measured
// 2026-12-13 on macOS (OrbStack, engine 29.8.2) and on Linux (engine 27.5.1 in a privileged container, local
// filesystem; the stubs there belong to root). The answer is in tree-writes.ts: the environment makes them first.
test("1.1b the engine leaves empty mount points in a bind-mounted tree", { skip: process.env.AE_DOCKER_TESTS !== "1" && "set AE_DOCKER_TESTS=1 to run against the container engine", timeout: 300_000 }, (t) => {
  const f = fixture(t);
  const conf = path.join(f.root, "rendered.conf");
  fs.writeFileSync(conf, "a = 1\n");
  const vol = `ae-stub-probe-${process.pid}`;
  t.after(() => execFileSync("docker", ["volume", "rm", "-f", vol], { stdio: "ignore" }));
  execFileSync("docker", ["run", "--rm", "-v", `${f.main}:/app`, "-v", `${conf}:/app/conf/settings.conf:ro`, "-v", `${vol}:/app/node_modules`, "busybox", "true"], { stdio: "ignore" });
  assert.equal(fs.statSync(path.join(f.main, "conf", "settings.conf")).size, 0, "an empty file where the file was mounted");
  assert.deepEqual(fs.readdirSync(path.join(f.main, "node_modules")), [], "an empty folder where the volume was mounted");
});

test("1.5 run --probe-writes: the setup runs against copies of the trees; every write is listed with its answer; the tree is untouched", async (t) => {
  const f = fixture(t, `${MANIFEST}actions:\n  setup: { service: api, command: [composer, install] }\n`);
  fs.writeFileSync(path.join(f.main, "api", "composer.lock"), "{}\n");
  realGit(f.main, ["api/var/"]);
  assert.equal((await cli(f, ["up"])).code, 0);
  const before = fingerprint(f.main);
  const run = f.engine.run.bind(f.engine);
  let probeArgs: readonly string[] = [];
  f.engine.run = async (args, opts) => {
    const ovFile = args[args.indexOf("-f") + 1] as string;
    if (args.includes("run") && ovFile.endsWith("compose.probe.json")) {
      probeArgs = args;
      const ov = JSON.parse(fs.readFileSync(ovFile, "utf8"));
      const app = ov.services.api.volumes.find((v: any) => v.target === "/app").source as string;
      fs.mkdirSync(path.join(app, "var", "cache"), { recursive: true });
      fs.writeFileSync(path.join(app, "var", "cache", "x"), "1");
      fs.writeFileSync(path.join(app, "composer.lock"), '{"changed": true}\n');
      fs.writeFileSync(path.join(app, "generated.php"), "<?php\n");
      return { code: 0, stdout: "fatal: not a git repository (or any of the parent directories): .git\n", stderr: "" };
    }
    return run(args, opts);
  };
  const r = await cli(f, ["run", "setup", "--probe-writes", "--json"]);
  assert.equal(r.code, 0, r.stdout);
  const j = r.json();
  assert.deepEqual(probeArgs.slice(probeArgs.indexOf("run"), probeArgs.indexOf("run") + 5), ["run", "--rm", "--no-deps", "-T", "api"], "a new one-off container");
  const byPath = Object.fromEntries(j.probe.writes.map((w: any) => [w.path, w]));
  assert.deepEqual(Object.keys(byPath).sort(), ["api/composer.lock", "api/generated.php", "api/var"]);
  assert.deepEqual([byPath["api/var"].change, byPath["api/var"].ignored, byPath["api/var"].answer], ["added", true, "volume"]);
  assert.deepEqual([byPath["api/composer.lock"].change, byPath["api/composer.lock"].answer], ["changed", "limit"]);
  assert.deepEqual([byPath["api/generated.php"].ignored, byPath["api/generated.php"].answer], [false, "limit"]);
  assert.equal(j.probe.gitStep, true, "a step that calls git is listed");
  assert.ok(noDifference(diffFingerprints(before, fingerprint(f.main))), "the developer's tree was never written");
  assert.equal(fs.existsSync(path.join(f.home, "environments", "shop.main", "probe")), false, "the copies are gone");
  assert.equal(probeArgs[probeArgs.indexOf("-p") + 1], "ae-shop-0-probe", "a Compose project of its own: the environment's volumes are not the probe's");
  assert.ok(f.engine.calls.some((c) => c.args.includes("ae-shop-0-probe") && c.args.includes("down")), "the probe's own resources are removed");
  assert.equal((await cli(f, ["run", "logs", "--probe-writes"])).code, 2, "a built-in is not probed");
});

test("1.1 the tripwire also names a change on a start that fails, and one made while the services come up", async (t) => {
  const f = fixture(t, CLEAN);
  lived(f.main);
  const run = f.engine.run.bind(f.engine);
  f.engine.run = async (args, opts) => {
    if (args.includes("up") && args.includes("-d")) {
      fs.writeFileSync(path.join(f.main, ".git", "hooks", "pre-push"), "#!/bin/sh\n");
      return { code: 1, stdout: "", stderr: "container exited" };
    }
    return run(args, opts);
  };
  const r = await cli(f, ["up", "--json"]);
  assert.equal(r.code, 1);
  assert.match(r.lines().at(-1).reason, /container exited.*the shared Git state changed while the environment started \(.*hooks\/pre-push\); nothing was restored/);
  const g = fixture(t, CLEAN);
  lived(g.main);
  const grun = g.engine.run.bind(g.engine);
  g.engine.run = async (args, opts) => {
    // A link probe: the service is up and writes the configuration while it becomes ready.
    if (args.includes("exec") && args.includes("wget")) fs.appendFileSync(path.join(g.main, ".git", "config"), "[x]\n");
    return grun(args, opts);
  };
  assert.match((await cli(g, ["up", "--json"])).lines().at(-1).reason, /the shared Git state changed .*common git directory config\); the environment is stopped/);
});

test("1.2 a mount point is never made, nor removed, through a link out of the tree", async (t) => {
  const f = fixture(t);
  realGit(f.main, ["api/conf/"]);
  const outside = path.join(f.root, "outside");
  fs.mkdirSync(outside);
  fs.symlinkSync(outside, path.join(f.main, "api", "conf"));
  const ov = { services: { api: { volumes: [{ type: "bind", source: path.join(f.main, "api"), target: "/app" }, { type: "volume", source: "c", target: "/app/conf/cache" }] } } };
  const s = stubsFor(mountPointsInTrees(ov, [f.main]));
  assert.deepEqual(s.stubs, []);
  assert.match(s.refusals[0] ?? "", /leads out of the tree through a link/);
  // A recorded mount point whose folder became a link is kept, never removed through it.
  const { removeTreeFiles } = await import("../src/render.js");
  fs.mkdirSync(path.join(outside, "cache"));
  const r = removeTreeFiles([{ path: path.join(f.main, "api", "conf", "cache"), sha256: "", kind: "stub-dir" }]);
  assert.deepEqual(r.removed, []);
  assert.ok(fs.existsSync(path.join(outside, "cache")));
});

test("1.2 a mount point someone else made between the record and the start is taken out of the record, never removed", async (t) => {
  const f = fixture(t);
  const { materialize } = await import("../src/tree-writes.js");
  const dir = path.join(f.main, "api", "node_modules");
  fs.mkdirSync(dir);
  assert.deepEqual(materialize([{ path: dir, sha256: "", kind: "stub-dir" }], []).notOurs, [dir]);
});

test("1.5 a bind of a folder that holds the tree is refused, never probed against the live tree", async (t) => {
  const f = fixture(t, `${MANIFEST}actions:\n  setup: { service: api, command: [make] }\n`);
  realGit(f.main);
  (f.engine.model as Record<string, any>).services.api.volumes.push({ type: "bind", source: f.root, target: "/all" });
  assert.equal((await cli(f, ["up"])).code, 0);
  const r = await cli(f, ["run", "setup", "--probe-writes", "--json"]);
  assert.equal(r.code, 2, "refused");
  assert.match(r.stdout + r.stderr, /holds the tree .*not probed/);
});

test("2.3 another service carrying the same alias is not the same wiring; a container's network namespace is outside", () => {
  const before = { services: { web: { networks: { a: null } }, api: { networks: { a: { aliases: ["backend"] } } }, other: { networks: { a: { aliases: ["backend"] }, b: null } } }, networks: { a: {}, b: {} } };
  const after = structuredClone(before) as Record<string, any>;
  after.services.api.networks = { b: { aliases: ["backend"] } };
  assert.ok(compareWiring(before, after, new Set()).some((p) => /web can no longer reach backend at api/.test(p)));
  const shared = { services: { web: { network_mode: "container:main-db" } } };
  assert.ok(compareWiring({ services: { web: {} } }, shared, new Set()).some((p) => /shares the network of the container main-db/.test(p)));
});

test("1.3 a switch that changes only a mounted file's text recreates the service that mounts it", async (t) => {
  const f = fixture(t, `${MANIFEST}switches:\n  flags: { off: { web: { X: "0" } }, on: { web: { X: "1" } } }\nmounts:\n  api: [ { target: /etc/flags.ini, text: "flags = {{switch.flags}}" } ]\n`);
  assert.equal((await cli(f, ["up"])).code, 0);
  const r = (await cli(f, ["switch", "flags", "on", "--json"])).json();
  assert.ok(r.restarted.includes("api"), JSON.stringify(r));
});

test("3.1 a credential in an action's command or description is masked in actions --json and run --json", async (t) => {
  const f = fixture(t, `${MANIFEST}actions:\n  deploy: { service: api, command: [push, --token, "${SECRET}"], description: "uses ${SECRET}" }\n`);
  assert.equal((await cli(f, ["up"])).code, 0);
  const a = await cli(f, ["actions", "--json"]);
  assert.ok(!a.stdout.includes(SECRET), a.stdout);
  const r = await cli(f, ["run", "deploy", "--json"]);
  assert.ok(!r.stdout.includes(SECRET), r.stdout);
});
