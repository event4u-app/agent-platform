// init, plan, doctor and the tree per repository: what is read from a project
// without running it.
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";

import { parseManifest } from "../src/manifest.js";
import { cli, fixture, filesBelow } from "./helpers.js";

test("init proposes a manifest with a source per line and an undecided list; it runs nothing", async (t) => {
  const f = fixture(t);
  fs.rmSync(path.join(f.main, "agent-environment.yml"));
  fs.mkdirSync(path.join(f.main, ".devcontainer"));
  fs.writeFileSync(path.join(f.main, ".devcontainer", "devcontainer.json"), '{\n  // one container\n  "dockerComposeFile": ["../compose.yml"],\n  "service": "api",\n}\n');
  fs.writeFileSync(path.join(f.main, "package.json"), '{"name":"shop","scripts":{"dev":"vite"}}');
  const r = await cli(f, ["init", "--json"]);
  assert.equal(r.code, 0, r.stderr);
  const j = r.json();
  assert.equal(j.file, path.join(f.main, "agent-environment.yml"));
  assert.equal(j.written, true);
  assert.deepEqual(j.read.sort(), [".devcontainer/devcontainer.json", ".env.example", "compose.yml", "package.json"]);
  const text = fs.readFileSync(j.file, "utf8");
  assert.match(text, /- \{ path: \/, service: web, port: 80 \}\s+# from: compose\.yml:2 \(web publishes container port 80\)/);
  assert.match(text, /APP_URL: "\{\{env\.url\}\}"\s+# from: \.env\.example:1/);
  assert.match(text, /caches: \[redis\]\s+# from: compose\.yml:\d+ \(redis:7\)/);
  assert.match(text, /# Undecided — init could not tell:/);
  assert.ok(j.undecided.some((u: string) => /db runs postgres:16/.test(u)));
  assert.ok(j.undecided.some((u: string) => /STRIPE_KEY/.test(u)), "an empty secret-like key is listed, never read");
  assert.equal(f.engine.calls.length, 0);
  const m = parseManifest(text, j.file);
  assert.equal(m.project, "shop");
  assert.equal((await cli(f, ["init"])).code, 2, "an existing manifest is not replaced");
  assert.equal((await cli(f, ["init", "--force"])).code, 0);
});

test("init writes into the environment repository beside the main checkout when there is one", async (t) => {
  const f = fixture(t);
  fs.rmSync(path.join(f.main, "agent-environment.yml"));
  const envRepo = path.join(f.root, "shop-environment");
  fs.mkdirSync(envRepo);
  const j = (await cli(f, ["init", "--json"])).json();
  assert.equal(j.file, path.join(envRepo, "agent-environment.yml"));
  const m = parseManifest(fs.readFileSync(j.file, "utf8"), j.file);
  assert.equal(m.repositories.main?.path, f.main);
  const plan = await cli(f, ["plan", "--json"]);
  assert.equal(plan.code, 0, plan.stderr);
  assert.equal(plan.json().plan.manifest, j.file, "the manifest is found beside the checkout");
  const out = path.join(f.root, "elsewhere");
  fs.mkdirSync(out);
  assert.equal((await cli(f, ["init", "--out", out, "--json"])).json().file, path.join(out, "agent-environment.yml"));
  assert.equal((await cli(f, ["init", "--print"])).code, 0);
});

test("plan names the compose project, port, trees and lifetime and writes nothing", async (t) => {
  const f = fixture(t);
  const tree = path.join(f.main, ".worktrees", "feat-x");
  fs.mkdirSync(tree, { recursive: true });
  const r = await cli(f, ["plan", "--for", "3h", "--json"], { cwd: tree });
  assert.equal(r.code, 0, r.stderr);
  const p = r.json().plan;
  assert.equal(p.id, "shop.feat-x");
  assert.equal(p.composeProject, "ae-shop-0");
  assert.equal(p.port, 47100);
  assert.equal(p.slotReserved, false);
  assert.deepEqual(p.parts, [{ repository: "main", dir: tree, source: "tree", role: "required" }]);
  assert.deepEqual(p.services, ["api", "redis", "web"]);
  assert.deepEqual(p.databases, [{ name: "main", database: "ae_shop_0_main", template: "shop_template", server: "shared-pg" }]);
  assert.equal(p.clocks.lifetime.value, "3h");
  assert.equal(fs.existsSync(f.home), false, "nothing written");
  assert.match((await cli(f, ["plan"], { cwd: tree })).stdout, /compose project\s+ae-shop-0\s+\(slot not reserved yet\)/);
});

test("trees per repository: --tree repo=dir, else .worktrees/<name>, else the main checkout; binds follow", async (t) => {
  const f = fixture(t);
  const tree = path.join(f.main, ".worktrees", "feat-y");
  fs.mkdirSync(path.join(tree, "api"), { recursive: true });
  const r = await cli(f, ["up", "--tree", "feat-y", "--json"]);
  assert.equal(r.code, 0, r.stderr);
  const st = (await cli(f, ["status", "shop.feat-y", "--json"])).json().environment;
  assert.deepEqual(st.trees.main, { dir: tree, source: "tree" });
  const ov = JSON.parse(fs.readFileSync(path.join(f.home, "environments", "shop.feat-y", "compose.overlay.json"), "utf8"));
  assert.equal(ov.services.api.volumes[0].source, path.join(tree, "api"));
  const other = path.join(f.root, "custom");
  fs.mkdirSync(other);
  const s2 = (await cli(f, ["plan", "--tree", "nope", "--tree", `main=${other}`, "--json"])).json().plan;
  assert.deepEqual(s2.parts, [{ repository: "main", dir: other, source: "flag", role: "required" }]);
  const none = (await cli(f, ["plan", "--tree", "not-there", "--json"])).json().plan;
  assert.equal(none.parts[0].source, "main", "a missing tree is never looked for as a branch");
  assert.equal(none.parts[0].missing, true, "plan names the missing tree");
  const refused = await cli(f, ["up", "--tree", "not-there", "--json"]);
  assert.equal(refused.code, 2, "a required repository without its tree refuses the start");
  assert.equal((await cli(f, ["plan", "--tree", "web=/x"])).code, 2, "an unknown repository is refused");
});

test("1.1: a required repository without its tree refuses up and names the tree; a dependency runs from main and says so", async (t) => {
  const f = fixture(t);
  const lib = path.join(f.root, "lib");
  fs.mkdirSync(path.join(lib, ".git"), { recursive: true });
  const base = fs.readFileSync(path.join(f.main, "agent-environment.yml"), "utf8");
  const two = (role: string): string => base.replace("compose:\n", `repositories:\n  main: { path: ., main: true }\n  lib: { path: ../lib${role} }\ncompose:\n`);
  fs.writeFileSync(path.join(f.main, "agent-environment.yml"), two(""));
  const tree = path.join(f.main, ".worktrees", "feat-z");
  fs.mkdirSync(path.join(tree, "api"), { recursive: true });
  const r = await cli(f, ["up", "--json"], { cwd: tree });
  assert.equal(r.code, 2, r.stdout);
  assert.match(r.stderr, /lib: no tree feat-z at .*lib[\\/]\.worktrees[\\/]feat-z/);
  assert.match(r.stderr, /role: dependency/, "the refusal names the way out");
  assert.equal(f.engine.calls.filter((c) => c.args[0] === "compose").length, 0, "nothing started");
  assert.equal(fs.existsSync(path.join(f.home, "environments", "shop.feat-z")), false, "nothing reserved");
  const p = (await cli(f, ["plan", "--json"], { cwd: tree })).json().plan;
  assert.deepEqual(p.parts.find((x: { repository: string }) => x.repository === "lib"), { repository: "lib", dir: lib, source: "main", role: "required", missing: true });
  assert.match((await cli(f, ["plan"], { cwd: tree })).stdout, /no tree feat-z: up refuses/);
  fs.writeFileSync(path.join(f.main, "agent-environment.yml"), two(", role: dependency"));
  const ok = await cli(f, ["up", "--json"], { cwd: tree });
  assert.equal(ok.code, 0, ok.stderr);
  const st = (await cli(f, ["status", "shop.feat-z", "--json"])).json().environment;
  assert.deepEqual(st.trees.lib, { dir: lib, source: "main" });
  assert.deepEqual(st.trees.main, { dir: tree, source: "tree" });
  assert.match((await cli(f, ["plan"], { cwd: tree })).stdout, /\(main checkout, dependency\)  — no tree feat-z: runs from the main checkout/);
  // A record that runs lib from main (written when lib was a dependency, or before 1.1): with lib required again,
  // a start by id is refused like a start by tree.
  assert.equal((await cli(f, ["stop", "shop.feat-z"])).code, 0);
  fs.writeFileSync(path.join(f.main, "agent-environment.yml"), two(""));
  const byId = await cli(f, ["start", "shop.feat-z"]);
  assert.equal(byId.code, 2, byId.stdout);
  assert.match(byId.stderr, /would run lib from the main checkout, not from the tree feat-z/);
  fs.writeFileSync(path.join(f.main, "agent-environment.yml"), two(", role: dependency"));
  const bad = fs.readFileSync(path.join(f.main, "agent-environment.yml"), "utf8").replace("role: dependency", "role: optional");
  fs.writeFileSync(path.join(f.main, "agent-environment.yml"), bad);
  assert.notEqual((await cli(f, ["plan"], { cwd: tree })).code, 0, "an unknown role is refused");
});

test("doctor reports what keeps environments apart, with file and line, and lists what it does not own", async (t) => {
  const f = fixture(t);
  f.engine.foreign();
  const file = path.join(f.main, "compose.yml");
  const text = fs.readFileSync(file, "utf8").replace("volumes:\n  data: {}", "  worker:\n    image: busybox\n    privileged: true\n    environment:\n      TOKEN: ${WORKER_TOKEN}\n      LEVEL: ${LEVEL:-info}\nvolumes:\n  data: {}");
  fs.writeFileSync(file, text);
  const at = (needle: string): number => text.split("\n").findIndex((l) => l.includes(needle)) + 1;
  const r = await cli(f, ["doctor", "--json"]);
  assert.equal(r.code, 1);
  const j = r.json();
  const rows = j.findings.map((x: any) => `${x.check}:${x.line}`);
  assert.deepEqual(rows, [`fixed-container-name:${at("container_name")}`, `published-port:${at("ports:")}`, `privileged:${at("privileged")}`, `external-network:${at("  shared:")}`, `variable-without-source:${at("WORKER_TOKEN")}`]);
  assert.deepEqual(j.notOwned, [
    { kind: "container", name: "someone-else" },
    { kind: "volume", name: "other_data" },
    { kind: "network", name: "other_default" },
  ]);
  assert.equal(f.engine.count((a) => a.includes("rm")), 0, "doctor deletes nothing");
  assert.equal(filesBelow(f.home).length, 0);
});

test("doctor names an orphan: a labelled resource with no state in this home", async (t) => {
  const f = fixture(t);
  assert.equal((await cli(f, ["up"])).code, 0);
  fs.rmSync(path.join(f.home, "environments", "shop.main"), { recursive: true });
  const j = (await cli(f, ["doctor", "--json"])).json();
  assert.ok(j.findings.some((x: any) => x.check === "orphaned" && /shop\.main/.test(x.detail)));
  const s = (await cli(f, ["sweep", "--json"])).json();
  assert.deepEqual(s.rebuilt, ["shop.main"], "sweep writes the lost state again from the labels (roadmap 3.4)");
  assert.deepEqual(s.orphans, []);
  assert.ok(f.engine.owned().containers.length > 0, "and removes nothing");
  f.engine.containers.set("stray", { name: "stray", service: "x", state: "running", labels: { "dev.event4u.environment.id": "other.main" }, project: "x" });
  const again = (await cli(f, ["sweep", "--json"])).json();
  assert.deepEqual(again.orphans.map((o: any) => o.name), ["stray"], "a resource missing its key labels stays an orphan, listed and never removed");
  assert.ok(f.engine.containers.has("stray"));
});
