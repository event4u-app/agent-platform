// A profile outside every repository (road-to-environments-that-leave-the-project-untouched 4.1, 4.2):
// the home maps a working folder to a manifest, found from any subfolder, the most specific folder
// winning; and for another machine the profile travels as a versioned package of logical repository
// names and paths relative to the shipped base, which the host compares before it writes anything.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";

import { main } from "../src/cli.js";
import type { ExecResult } from "../src/engine.js";
import { shQuote, type SshTransport } from "../src/machine.js";
import { findManifest, loadManifest } from "../src/manifest.js";
import { profileFor } from "../src/profile.js";
import { checkoutOnHost, planShip } from "../src/ship.js";
import { APP_DIR, CLI, cli, deps, fixture, type Fixture, MANIFEST, SECRET } from "./helpers.js";

const git = (cwd: string, ...args: string[]): string => {
  const r = spawnSync("git", args, { cwd, encoding: "utf8", env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" } });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim();
};

/** The project as a real repository without a manifest of its own: the untouched case. */
function untouched(f: Fixture): void {
  fs.rmSync(path.join(f.main, "agent-environment.yml"));
  fs.rmSync(path.join(f.main, ".git"), { recursive: true, force: true });
  git(f.main, "init", "-q", "-b", "main");
  fs.writeFileSync(path.join(f.main, ".gitignore"), ".env\n.worktrees/\n");
  git(f.main, "add", "-A");
  git(f.main, "commit", "-q", "-m", "first");
}

/** A profile in a folder outside every repository, naming the project's checkout by its absolute path. */
function profile(f: Fixture): string {
  const dir = path.join(f.root, "profiles");
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, "shop.yml");
  const text = MANIFEST.replace("compose:\n  files", "compose:\n  repository: main\n  files").replace("  api:\n    template", "  api:\n    repository: main\n    template") + `repositories:\n  main: { path: ${JSON.stringify(f.main)}, main: true }\n`;
  fs.writeFileSync(file, text);
  return file;
}

const envOf = (f: Fixture) => ({ EVENT4U_ENVIRONMENT_HOME: f.home, HOME: f.root });

test("a profile is found from any subfolder of its folder, and the most specific folder wins", async (t) => {
  const f = fixture(t);
  untouched(f);
  const outer = profile(f);
  const inner = path.join(f.root, "profiles", "api.yml");
  fs.copyFileSync(outer, inner);
  const deep = path.join(f.main, "api", "src", "deep");
  fs.mkdirSync(deep, { recursive: true });
  const env = envOf(f);
  assert.equal((await cli(f, ["profile", "set", outer, "--folder", f.main], { tty: true })).code, 0);
  assert.equal((await cli(f, ["profile", "set", inner, "--folder", path.join(f.main, "api")], { tty: true })).code, 0);
  assert.equal(findManifest(deep, undefined, env), fs.realpathSync(inner));
  assert.equal(findManifest(path.join(f.main, "api"), undefined, env), fs.realpathSync(inner));
  assert.equal(findManifest(f.main, undefined, env), fs.realpathSync(outer));
  // A sibling whose name starts like the folder is not below it.
  const sibling = `${f.main}-other`;
  fs.mkdirSync(sibling);
  assert.equal(profileFor(env, sibling), null);
  // Without the home nothing is consulted: the old answer, no manifest here.
  assert.throws(() => findManifest(deep), /no agent-environment\.yml/);
});

test("a manifest in the folder walk and --manifest win over a profile", async (t) => {
  const f = fixture(t);
  const env = envOf(f);
  const other = path.join(f.root, "elsewhere.yml");
  fs.writeFileSync(other, MANIFEST);
  assert.equal((await cli(f, ["profile", "set", other, "--folder", f.main], { tty: true })).code, 0);
  assert.equal(findManifest(path.join(f.main, "api"), undefined, env), path.join(f.main, "agent-environment.yml"));
  assert.equal(findManifest(f.main, "x.yml", env), path.join(f.main, "x.yml"));
});

test("profile set, list --json and unset: the home's mapping, its way in and its way out", async (t) => {
  const f = fixture(t);
  untouched(f);
  const file = profile(f);
  const set = await cli(f, ["profile", "set", path.relative(f.main, file), "--json"], { tty: true });
  assert.equal(set.code, 0, set.stderr);
  const real = fs.realpathSync(file);
  assert.deepEqual({ folder: set.json().profile.folder, manifest: set.json().profile.manifest }, { folder: fs.realpathSync(f.main), manifest: real });
  assert.equal(set.json().replaced, null);
  const stored = fs.readFileSync(path.join(f.home, "profiles.json"), "utf8");
  assert.equal(JSON.parse(stored).schema, 1);
  if (process.platform !== "win32") assert.equal(fs.statSync(path.join(f.home, "profiles.json")).mode & 0o777, 0o600);

  const list = await cli(f, ["profile", "list", "--json"], { cwd: path.join(f.main, "api") });
  assert.equal(list.code, 0);
  assert.equal(list.json().contract, 1);
  assert.deepEqual(list.json().profiles.map((p: { folder: string; manifest: string; applies: boolean; exists: boolean }) => [p.folder, p.manifest, p.applies, p.exists]), [[fs.realpathSync(f.main), real, true, true]]);
  const human = await cli(f, ["profile", "list"], { cwd: path.join(f.main, "api") });
  assert.match(human.stdout, new RegExp(`${path.basename(real)}.*applies here`));

  // Setting the same folder again replaces the entry and names the one it replaced.
  const again = await cli(f, ["profile", "set", file, "--folder", f.main, "--json"], { tty: true });
  assert.equal(again.json().replaced.manifest, real);
  assert.equal((await cli(f, ["profile", "list", "--json"])).json().profiles.length, 1);

  const unset = await cli(f, ["profile", "unset", "--folder", path.join(f.main, "."), "--json"]);
  assert.equal(unset.code, 0, unset.stderr);
  assert.equal(unset.json().removed.manifest, real);
  assert.deepEqual((await cli(f, ["profile", "list", "--json"])).json().profiles, []);
  const none = await cli(f, ["profile", "unset", "--json"]);
  assert.equal(none.code, 1);
  assert.match(none.json().error.message, /no profile/);
});

test("profile set refuses a manifest that does not load and a folder that is not one; nothing is written", async (t) => {
  const f = fixture(t);
  const bad = path.join(f.root, "bad.yml");
  fs.writeFileSync(bad, "version: 1\nproject: Shop!\n");
  assert.notEqual((await cli(f, ["profile", "set", bad])).code, 0);
  assert.equal((await cli(f, ["profile", "set", path.join(f.root, "missing.yml")])).code, 2);
  assert.equal((await cli(f, ["profile", "set", path.join(f.main, "agent-environment.yml"), "--folder", path.join(f.root, "nope")])).code, 2);
  assert.equal((await cli(f, ["profile", "bogus"])).code, 2);
  assert.equal(fs.existsSync(path.join(f.home, "profiles.json")), false);
});

test("plan in a project with no manifest of its own runs from the profile", async (t) => {
  const f = fixture(t);
  untouched(f);
  const file = profile(f);
  assert.equal((await cli(f, ["profile", "set", file, "--folder", f.main], { tty: true })).code, 0);
  let out = "";
  let err = "";
  const env = envOf(f);
  const code = await main(["plan", "--json"], { env, tty: true, out: (s) => (out += s), err: (s) => (err += s) }, { ...deps(f, { tty: true, env, cwd: path.join(f.main, "api") }), pins: env });
  assert.equal(code, 0, err);
  assert.equal(JSON.parse(out).plan.manifest, fs.realpathSync(file));
  assert.equal(git(f.main, "status", "--porcelain"), "", "the project's tree is untouched");
});

test("the profile store is declared with its way out, and home lists it", async (t) => {
  const stores = (JSON.parse(fs.readFileSync(path.join(APP_DIR, "store-manifest.json"), "utf8")) as { stores: { name: string; path: string; markers: string[]; delete_path: string; writer: string[] }[] }).stores;
  const row = stores.find((s) => s.path === ".event4u/environment/profiles.json");
  assert.ok(row, "profiles.json has a row");
  assert.ok(row.markers.includes("profiles.json"));
  assert.ok(row.writer.includes("src/profile.ts"));
  assert.match(row.delete_path, /profile unset/);
  const hostRow = stores.find((s) => s.path.includes("sources/.profiles/"));
  assert.ok(hostRow, "the host's shipped profiles have a row");
  const f = fixture(t);
  const r = spawnSync(process.execPath, [CLI, "home", "--json"], { env: { ...process.env, EVENT4U_ENVIRONMENT_HOME: f.home }, encoding: "utf8" });
  assert.ok((JSON.parse(r.stdout).stores as { name: string }[]).some((s) => s.name === row.name));
});

// ---- 4.2: a profile travels without git ----

interface Host {
  home: string;
  bin: string;
  calls: string[];
  t: SshTransport;
}

function host(f: Fixture): Host {
  const home = path.join(f.root, "host-home");
  const bin = path.join(f.root, "host-bin");
  fs.writeFileSync(bin, `#!/bin/sh\nexec ${shQuote(process.execPath)} ${shQuote(CLI)} "$@"\n`, { mode: 0o755 });
  const calls: string[] = [];
  const t: SshTransport = {
    exec(_alias, command, opts = {}) {
      calls.push(command);
      return new Promise<ExecResult>((resolve) => {
        const env: Record<string, string> = { PATH: process.env.PATH ?? "", HOME: f.root, EVENT4U_ENVIRONMENT_HOME: home, EVENT4U_ENVIRONMENT_DOCKER: "/nonexistent/docker" };
        const child = spawn("sh", ["-c", command], { env, stdio: ["pipe", "pipe", "pipe"] });
        let stdout = "";
        let stderr = "";
        child.stdout.on("data", (d: Buffer) => {
          stdout += d;
          opts.onOut?.(d.toString());
        });
        child.stderr.on("data", (d: Buffer) => {
          stderr += d;
          opts.onErr?.(d.toString());
        });
        child.on("close", (code) => resolve({ code: code ?? 1, stdout, stderr }));
        child.stdin.end(opts.input ?? "");
      });
    },
    gitUrl: (_a, p) => p,
    gitEnv: () => ({}),
    forward: async () => 0,
  };
  return { home, bin, calls, t };
}

test("a home profile outside Git with absolute repository paths ships as a package of logical names and relative paths", (t) => {
  const f = fixture(t);
  untouched(f);
  const m = loadManifest(profile(f));
  const plan = planShip(m, "main", {}, f.main, process.env);
  assert.ok(plan.profile, "the plan carries a profile package");
  assert.equal(plan.profile.version, 1);
  assert.deepEqual(plan.profile.repositories, { main: "." });
  assert.ok(!plan.profile.text.includes(f.root) && !JSON.stringify(plan.profile).includes(f.root), "no absolute laptop path in the package");
  assert.match(plan.profile.text, /path: "?\."?/);
  assert.deepEqual(plan.trees.map((x) => x.rel), ["."]);
  assert.deepEqual(plan.secrets, [{ rel: ".", values: { STRIPE_KEY: SECRET } }]);
});

test("a manifest inside Git still ships as before: no package, an absolute path refused", (t) => {
  const f = fixture(t);
  fs.rmSync(path.join(f.main, ".git"), { recursive: true, force: true });
  git(f.main, "init", "-q", "-b", "main");
  git(f.main, "add", "-A");
  git(f.main, "commit", "-q", "-m", "first");
  const plan = planShip(loadManifest(path.join(f.main, "agent-environment.yml")), "main", {}, f.main, process.env);
  assert.equal(plan.profile, undefined);
  assert.equal(plan.manifest, "agent-environment.yml");
});

test("a profile outside Git that reads files from its own folder is refused before anything is sent", (t) => {
  const f = fixture(t);
  untouched(f);
  const file = profile(f);
  fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace("  repository: main\n  files", "  files"));
  assert.throws(() => planShip(loadManifest(file), "main", {}, f.main, process.env), /compose\.repository/);
});

test("plan --machine from a profile: the host writes the package beside the trees, with paths relative to it, and runs there", async (t) => {
  const f = fixture(t);
  untouched(f);
  const file = profile(f);
  const h = host(f);
  fs.mkdirSync(f.home, { recursive: true, mode: 0o700 });
  const entry = { name: "box", ssh: "box", added: "2026-12-12T09:00:00Z", installed: { at: "2026-12-12T09:00:00Z", version: "0.1.0", user: "agent", home: h.home, runtime: path.join(f.root, "rt"), bin: h.bin, arch: "x64", docker: true } };
  fs.writeFileSync(path.join(f.home, "machines.json"), JSON.stringify({ schema: 1, machines: [entry] }), { mode: 0o600 });
  assert.equal((await cli(f, ["profile", "set", file, "--folder", f.main], { tty: true })).code, 0);
  const env = envOf(f);
  let err = "";
  await main(["plan", "--machine", "box", "--json"], { env, tty: true, out: () => {}, err: (s) => (err += s) }, { ...deps(f, { tty: true, env, ssh: h.t }), pins: env });
  const shipped = path.join(h.home, "sources", ".profiles", "shop", "agent-environment.yml");
  assert.ok(fs.existsSync(shipped), err);
  const there = loadManifest(shipped);
  assert.equal(there.repositories.main?.path, path.join(h.home, "sources", "shop"));
  assert.ok(!fs.readFileSync(shipped, "utf8").includes(f.main), "no laptop path on the host");
  const last = h.calls.at(-1) as string;
  assert.match(last, /'--manifest=[^']*[\\/]sources[\\/]\.profiles[\\/]shop[\\/]agent-environment\.yml' '--tree=main'$/);
  assert.equal(git(f.main, "status", "--porcelain"), "", "the project's tree is untouched");
});

test("the host refuses a profile package that does not match what was sent; nothing is written", async (t) => {
  const f = fixture(t);
  const env = { EVENT4U_ENVIRONMENT_HOME: path.join(f.root, "h") };
  const text = (p: string) => MANIFEST.replace("compose:\n  files", "compose:\n  repository: main\n  files") + `repositories:\n  main: { path: ${p}, main: true }\n`;
  const base = { project: "shop", trees: [], secrets: [] };
  await assert.rejects(checkoutOnHost(env, { ...base, profile: { version: 2, text: text("."), repositories: { main: "." } } }), /version 2/);
  await assert.rejects(checkoutOnHost(env, { ...base, profile: { version: 1, text: text("."), repositories: { main: "." } } }), /main.*not among the trees sent/);
  const sent = [{ rel: ".", store: "0".repeat(16), commit: "a".repeat(40) }];
  await assert.rejects(checkoutOnHost(env, { ...base, trees: sent, profile: { version: 1, text: text("api"), repositories: { main: "." } } }), /does not match/);
  await assert.rejects(checkoutOnHost(env, { ...base, trees: sent, profile: { version: 1, text: text("."), repositories: { main: ".", extra: "." } } }), /does not match/);
  await assert.rejects(checkoutOnHost(env, { ...base, profile: { version: 1, text: text("/abs/shop"), repositories: { main: "/abs/shop" } } }), /not a path below/);
  assert.equal(fs.existsSync(path.join(f.root, "h", "sources", ".profiles")), false);
});
