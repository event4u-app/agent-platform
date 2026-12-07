// road-to-projects-that-know-their-repositories 2.2 and 2.3: `run`, `host start`
// and `project resolve` (what the new-session dialog asks) land in the same folder
// for the same input — one shared fixture, tests/fixtures/projects/start-cases.json.
// Ambiguity and a missing main repository are typed errors that start nothing; a
// start in a project records its project, revision and reach (the start checkout).
// Temp homes and fake agents only; no real session starts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

import { parseRun } from "../src/args.js";
import { readLaunchesFrom } from "../src/launches.js";
import { createProject, ProjectError, readProjects, removeMember, setMain } from "../src/projects.js";
import { resolveStart, startReach } from "../src/project-resolve.js";
import { storeFile } from "../src/store/store.js";
import { openDriver, StoreUnavailable } from "../src/store/driver.js";
import { TmuxHost } from "../src/host/tmux-host.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CLI = path.resolve(HERE, "../../dist/index.js");
const built = fs.existsSync(CLI) ? false : "run `npm run build` first (dist/index.js missing)";
const noStore = await openDriver(":memory:").then(
  (d) => (d.close(), false as const),
  (e) => (e instanceof StoreUnavailable ? e.message : (() => { throw e; })()),
);
const noShebang = process.platform === "win32" ? "the fake agent is a script with a shebang" : false;

interface Case {
  name: string;
  input: { project?: string; repo?: string; cwd?: string };
  expect: { folder?: string; project?: string | null; error?: string };
}
const CASES = (JSON.parse(fs.readFileSync(path.resolve(HERE, "../../tests/fixtures/projects/start-cases.json"), "utf8")) as { cases: Case[] }).cases;

const tmp = () => fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "asw-pstart-")));

function gitRepo(dir: string): string {
  fs.mkdirSync(dir, { recursive: true });
  const g = (...a: string[]) => execFileSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@t", ...a], { encoding: "utf8" });
  g("init", "-q", "-b", "main");
  fs.writeFileSync(path.join(dir, "f.txt"), "x");
  g("add", ".");
  g("commit", "-qm", "init");
  return dir;
}

/** The fixture's world: a home holding projects.json, a Claude account and a fake `claude` that logs where it ran. */
function world() {
  const home = tmp();
  const work = tmp();
  const at = (rel: string) => path.join(work, rel);
  for (const r of ["api", "web", "js", "gone"]) gitRepo(at(r));
  fs.mkdirSync(at("web/src"));
  fs.mkdirSync(at("notes"));
  const file = path.join(home, "projects.json");
  const shop = createProject("Shop", [at("api"), at("web"), at("js")], { file, main: at("api") });
  createProject("Other", [at("js")], { file });
  createProject("Gone", [at("gone")], { file });
  fs.rmSync(at("gone"), { recursive: true });
  const cfg = path.join(home, "claude", "work", "config");
  fs.mkdirSync(path.join(cfg, "projects"), { recursive: true });
  fs.writeFileSync(path.join(cfg, ".claude.json"), "{}");
  const bin = path.join(home, "fake-claude.mjs");
  fs.writeFileSync(bin, `#!${process.execPath}\nimport * as fs from "node:fs";\nif (process.argv[2] === "plugin") process.exit(0);\nfs.appendFileSync(${JSON.stringify(path.join(home, "ran.jsonl"))}, JSON.stringify({ cwd: process.cwd(), argv: process.argv.slice(2), reachEnv: process.env.AGENT_NEXUS_REACH ?? null }) + "\\n");\n`, { mode: 0o755 });
  fs.writeFileSync(path.join(home, "state.json"), JSON.stringify({ active: {}, binaryPaths: { claude: bin } }));
  const projects = readProjects(file).projects;
  const ran = () => (fs.existsSync(path.join(home, "ran.jsonl")) ? fs.readFileSync(path.join(home, "ran.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l) as { cwd: string; argv: string[]; reachEnv: string | null }) : []);
  return { home, work, at, file, projects, shop, ran };
}

const idOf = (projects: ReturnType<typeof readProjects>["projects"], name: string) => projects.find((p) => p.name === name)!.id;

/** The case's input with the fixture's folders made absolute. */
function input(w: ReturnType<typeof world>, c: Case) {
  return { ...(c.input.project ? { project: c.input.project } : {}), ...(c.input.repo ? { repo: w.at(c.input.repo) } : {}), ...(c.input.cwd ? { cwd: w.at(c.input.cwd) } : {}) };
}

function codeOf(fn: () => unknown): string | null {
  try {
    fn();
    return null;
  } catch (e) {
    if (e instanceof ProjectError) return e.code;
    throw e;
  }
}

test("2.2 shared fixture: the resolver the doors use gives each case its folder or its typed error", () => {
  const w = world();
  for (const c of CASES) {
    const err = codeOf(() => resolveStart(input(w, c), w.projects));
    if (c.expect.error) {
      assert.equal(err, c.expect.error, c.name);
      continue;
    }
    assert.equal(err, null, c.name);
    const t = resolveStart(input(w, c), w.projects);
    assert.equal(t.cwd, w.at(c.expect.folder!), c.name);
    assert.equal(t.project?.name ?? null, c.expect.project, c.name);
  }
});

test("2.2 shared fixture: `project resolve --start` (the dialog's answer) gives the same folder for the same input", { skip: built }, () => {
  const w = world();
  for (const c of CASES) {
    const i = input(w, c);
    const args = ["project", "resolve", ...(i.cwd ? [i.cwd] : []), "--start", ...(i.project ? ["--project", i.project] : []), ...(i.repo ? ["--repo", i.repo] : []), "--json"];
    const r = spawnSync("node", [CLI, ...args], { env: { ...process.env, AGENT_SWITCH_HOME: w.home, HOME: w.home, USERPROFILE: w.home, NO_COLOR: "1" }, encoding: "utf8" });
    const body = JSON.parse(r.stdout);
    if (c.expect.error) {
      assert.deepEqual([r.status, body.error], [1, c.expect.error], c.name);
      continue;
    }
    assert.equal(r.status, 0, `${c.name}: ${r.stderr}`);
    assert.equal(body.cwd, w.at(c.expect.folder!), c.name);
    assert.equal(body.project?.name ?? null, c.expect.project, c.name);
  }
});

const profilesMod = new URL("../src/commands/profiles.js", import.meta.url).href;

test("2.2 shared fixture: `run` starts in the same folder, or starts nothing and names the typed error", { skip: noStore || noShebang }, () => {
  const w = world();
  for (const c of CASES) {
    const before = w.ran().length;
    const i = input(w, c);
    const code = `const { cmdRun } = await import(${JSON.stringify(profilesMod)}); cmdRun("claude", "work", [], ${JSON.stringify(i.cwd)}, ${JSON.stringify({ noWorktree: true, ...(i.project ? { project: i.project } : {}), ...(i.repo ? { repo: i.repo } : {}) })});`;
    const r = spawnSync(process.execPath, ["--no-warnings", "--input-type=module", "-e", code], { cwd: w.work, env: { ...process.env, AGENT_SWITCH_HOME: w.home }, encoding: "utf8", timeout: 20_000 });
    if (c.expect.error) {
      assert.equal(r.status, 1, c.name);
      assert.match(r.stderr, new RegExp(`error: ${c.expect.error}: `), c.name);
      assert.equal(w.ran().length, before, `${c.name}: nothing started`);
      continue;
    }
    assert.equal(r.status, 0, `${c.name}: ${r.stderr}`);
    const last = w.ran().at(-1)!;
    assert.equal(fs.realpathSync.native(last.cwd), w.at(c.expect.folder!), c.name);
    assert.equal(last.reachEnv, null, `${c.name}: the reach is never handed to the agent's own environment`);
  }
});

test("2.3: a `run` in a project records its project, revision and reach (the start checkout); a start outside records none", { skip: noStore || noShebang }, () => {
  const w = world();
  const go = (cwd: string | undefined, own: object) =>
    spawnSync(process.execPath, ["--no-warnings", "--input-type=module", "-e", `const { cmdRun } = await import(${JSON.stringify(profilesMod)}); cmdRun("claude", "work", [], ${JSON.stringify(cwd)}, ${JSON.stringify({ noWorktree: true, ...own })});`], { cwd: w.work, env: { ...process.env, AGENT_SWITCH_HOME: w.home }, encoding: "utf8", timeout: 20_000 });
  assert.equal(go(undefined, { project: "Shop" }).status, 0);
  assert.equal(go(w.at("notes"), {}).status, 0);
  const rows = readLaunchesFrom(storeFile(w.home));
  const inShop = rows.find((r) => fs.realpathSync.native(r.cwd) === w.at("api"))!;
  assert.deepEqual([inShop.projectId, inShop.projectRevision], [w.shop.id, w.shop.revision]);
  assert.deepEqual(inShop.reach.map((x) => fs.realpathSync.native(x)), [w.at("api")]);
  const plain = rows.find((r) => fs.realpathSync.native(r.cwd) === w.at("notes"))!;
  assert.deepEqual([plain.projectId, plain.reach], [null, [plain.cwd]]);
  // AC3: the project changes afterwards; the record keeps what the start had.
  setMain(w.shop.id, w.at("web"), { file: w.file });
  removeMember(w.shop.id, w.at("js"), { file: w.file });
  const again = readLaunchesFrom(storeFile(w.home)).find((r) => r.id === inShop.id)!;
  assert.deepEqual([again.projectRevision, again.reach], [inShop.projectRevision, inShop.reach]);
  // A new plain start in the project lands in the new main repository.
  assert.equal(go(undefined, { project: "Shop" }).status, 0);
  assert.equal(fs.realpathSync.native(w.ran().at(-1)!.cwd), w.at("web"));
});

test("2.2: a resume or handoff continues where it ran; --project does not apply to it", { skip: noStore || noShebang }, () => {
  const w = world();
  const r = spawnSync(process.execPath, ["--no-warnings", "--input-type=module", "-e", `const { cmdRun } = await import(${JSON.stringify(profilesMod)}); cmdRun("claude", "work", ["--resume", "7a1d7c3a-0000-4000-8000-0000000000aa"], ${JSON.stringify(w.at("js"))}, {});`], { cwd: w.work, env: { ...process.env, AGENT_SWITCH_HOME: w.home }, encoding: "utf8", timeout: 20_000 });
  assert.equal(r.status, 0, `an ambiguous folder never blocks a resume: ${r.stderr}`);
  assert.equal(fs.realpathSync.native(w.ran().at(-1)!.cwd), w.at("js"));
});

test("2.2: parseRun takes --project and --repo before the binary's own arguments", () => {
  assert.deepEqual(parseRun(["work", "--project", "Shop", "--repo", "/w/web", "--", "--model", "x"]), { providerId: "claude", name: "work", args: ["--model", "x"], project: "Shop", repo: "/w/web" });
  assert.throws(() => parseRun(["work", "--repo", "/a", "--cwd", "/b"]), /give one/);
  assert.throws(() => parseRun(["work", "--project"]), /needs a value/);
  assert.throws(() => parseRun(["-c", "--project", "Shop"]), /do not apply/);
  assert.deepEqual(parseRun(["work", "--", "--project", "x"]).args, ["--project", "x"], "after -- it is the binary's");
});

test("2.2/2.3: `host start` resolves the same way, refuses the typed errors, and records the reach with the hosted session", { skip: built || (TmuxHost.available() ? false : "tmux is not installed here") || noShebang }, () => {
  const w = world();
  const socket = `as-pstart-${process.pid}`;
  const env = { ...process.env, AGENT_SWITCH_HOME: w.home, HOME: w.home, USERPROFILE: w.home, NO_COLOR: "1", AGENT_SWITCH_HOST_SOCKET: socket };
  const host = (...a: string[]) => spawnSync("node", [CLI, "host", "start", "work", ...a, "--json"], { cwd: w.work, env, encoding: "utf8", timeout: 30_000 });
  try {
    for (const c of CASES.filter((x) => x.expect.error)) {
      const i = input(w, c);
      const r = host(...(i.project ? ["--project", i.project] : []), ...(i.repo ? ["--repo", i.repo] : []), ...(i.cwd ? ["--cwd", i.cwd] : []));
      assert.equal(r.status, 1, c.name);
      assert.match(r.stderr, new RegExp(`error: ${c.expect.error}: `), c.name);
    }
    const ok = host("--project", "Shop", "--repo", w.at("web"), "--no-worktree");
    assert.equal(ok.status, 0, ok.stderr);
    const s = JSON.parse(ok.stdout);
    assert.equal(fs.realpathSync.native(s.cwd), w.at("web"));
    assert.deepEqual([s.reach.projectId, s.reach.projectRevision], [idOf(w.projects, "Shop"), w.shop.revision]);
    assert.deepEqual(s.reach.reach.map((x: string) => fs.realpathSync.native(x)), [w.at("web")]);
    const reg = JSON.parse(fs.readFileSync(path.join(w.home, "host", "sessions.json"), "utf8"));
    assert.deepEqual(reg[s.key].reach, s.reach, "the hosted session's record carries it");
  } finally {
    spawnSync("tmux", ["-L", socket, "kill-server"]);
  }
});

test("2.3: startReach is the start checkout only, and nothing for a start outside every project", () => {
  const p = { id: "p-1", revision: 3 } as never;
  assert.deepEqual(startReach({ project: p }, "/w/api"), { projectId: "p-1", projectRevision: 3, reach: ["/w/api"] });
  assert.equal(startReach({ project: null }, "/w/api"), null);
});

test("2.3 AC3: a hosted respawn (in-place handoff to another account, or a model change) keeps the session's reach", { skip: (TmuxHost.available() ? false : "tmux is not installed here") || noShebang }, () => {
  const root = tmp();
  const bin = path.join(root, "fake");
  fs.writeFileSync(bin, "#!/bin/sh\nwhile IFS= read -r line; do :; done\n", { mode: 0o755 });
  const host = new TmuxHost(root, { socket: `as-preach-${process.pid}` });
  try {
    const reach = { projectId: "p-1a2b3c4d", projectRevision: 2, reach: [root] };
    const s = host.start({ provider: "claude", account: "work", configDir: "/cfg/work", cwd: root, bin, reach }, "h");
    assert.deepEqual(s.reach, reach);
    const moved = host.respawn(s.key, { provider: "claude", account: "side", configDir: "/cfg/side", cwd: root, bin, args: ["--resume", s.sessionId] }, "h");
    assert.deepEqual(moved.reach, reach);
    assert.deepEqual(host.list().find((x) => x.key === moved.key)?.reach, reach);
  } finally {
    host.killServer();
  }
});
