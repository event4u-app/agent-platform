// road-to-projects-that-know-their-repositories 2.3 (J6, after probe 0.2): a start reaches further
// members of its project with `--reach <member>`. Claude and Antigravity get `--add-dir` once per extra
// folder (session id and hooks kept); Codex reaches its start checkout only (its hook half was not
// observed). Claude drops added folders on resume, so every continuation passes the recorded reach again,
// from the session's own record only. Temp homes and fake agents only; no real session starts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

import { parseArgs, parseRun, repeatedValues } from "../src/args.js";
import { claudeArgs } from "../src/bridge/claude-bridge.js";
import { continuationReach, ownReach } from "../src/continuation-reach.js";
import { TmuxHost } from "../src/host/tmux-host.js";
import { LaunchWriter, readLaunchesFrom } from "../src/launches.js";
import { reachMembers, resolveStart, startReach } from "../src/project-resolve.js";
import { createProject, ProjectError, readProjects } from "../src/projects.js";
import { reachArgs } from "../src/reach-args.js";
import { openDriver, StoreUnavailable } from "../src/store/driver.js";
import { storeFile } from "../src/store/store.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CLI = path.resolve(HERE, "../../dist/index.js");
const built = fs.existsSync(CLI) ? false : "run `npm run build` first (dist/index.js missing)";
const noStore = await openDriver(":memory:").then(
  (d) => (d.close(), false as const),
  (e) => (e instanceof StoreUnavailable ? e.message : (() => { throw e; })()),
);
const noShebang = process.platform === "win32" ? "the fake agent is a script with a shebang" : false;
const noTmux = TmuxHost.available() ? false : "tmux is not installed here";

const tmp = () => fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "asw-preach-")));

function gitRepo(dir: string): string {
  fs.mkdirSync(dir, { recursive: true });
  const g = (...a: string[]) => execFileSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@t", ...a], { encoding: "utf8" });
  g("init", "-q", "-b", "main");
  fs.writeFileSync(path.join(dir, "f.txt"), "x");
  g("add", ".");
  g("commit", "-qm", "init");
  return dir;
}

interface Ran { cwd: string; argv: string[] }

/** A home with a project Shop (api main, web, js), a folder in no project, a Claude account and a fake `claude` that logs its argv. */
function world() {
  const home = tmp();
  const work = tmp();
  const at = (rel: string) => path.join(work, rel);
  for (const r of ["api", "web", "js"]) gitRepo(at(r));
  fs.mkdirSync(at("notes"));
  const file = path.join(home, "projects.json");
  const shop = createProject("Shop", [at("api"), at("web"), at("js")], { file, main: at("api") });
  const cfg = path.join(home, "claude", "work", "config");
  fs.mkdirSync(path.join(cfg, "projects"), { recursive: true });
  fs.writeFileSync(path.join(cfg, ".claude.json"), "{}");
  const log = path.join(home, "ran.jsonl");
  const bin = path.join(home, "fake-claude.mjs");
  fs.writeFileSync(bin, `#!${process.execPath}\nimport * as fs from "node:fs";\nif (process.argv[2] === "plugin") process.exit(0);\nfs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({ cwd: process.cwd(), argv: process.argv.slice(2) }) + "\\n");\n`, { mode: 0o755 });
  fs.writeFileSync(path.join(home, "state.json"), JSON.stringify({ active: {}, binaryPaths: { claude: bin } }));
  const projects = readProjects(file).projects;
  const ran = (): Ran[] => (fs.existsSync(log) ? fs.readFileSync(log, "utf8").split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l) as Ran) : []);
  return { home, work, at, file, projects, shop, ran, bin };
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

/** The folders after each `--add-dir`, in order. */
const addDirs = (argv: readonly string[]) => argv.flatMap((a, i) => (a === "--add-dir" && argv[i + 1] !== undefined ? [argv[i + 1]!] : []));
const real = (p: string) => fs.realpathSync.native(p);

test("2.3 resolution: a member name is its checkout; the start checkout and repeats count once", () => {
  const w = world();
  const t = resolveStart({ project: "Shop" }, w.projects);
  assert.deepEqual(reachMembers(t, ["web"], "claude"), [w.at("web")]);
  assert.deepEqual(reachMembers(t, ["web", "js", "web"], "claude"), [w.at("web"), w.at("js")]);
  assert.deepEqual(reachMembers(t, ["api"], "claude"), [], "the start checkout itself is not reached twice");
  assert.deepEqual(reachMembers(t, ["main", "web"], "antigravity"), [w.at("web")], "`main` names the start member here");
  assert.deepEqual(reachMembers(t, [w.at("js")], "claude"), [w.at("js")], "a member's path names it too");
  assert.deepEqual(reachMembers(t, [], "codex"), [], "no --reach: nothing to refuse, for any tool");
});

test("2.3 resolution: the three typed errors", () => {
  const w = world();
  const t = resolveStart({ project: "Shop" }, w.projects);
  assert.equal(codeOf(() => reachMembers(t, ["nope"], "claude")), "reach-unknown-member");
  assert.equal(codeOf(() => reachMembers(t, ["web"], "codex")), "reach-not-supported", "Codex has no addDir");
  const outside = resolveStart({ cwd: w.at("notes") }, w.projects);
  assert.equal(outside.project, null);
  assert.equal(codeOf(() => reachMembers(outside, ["web"], "claude")), "reach-no-project");
});

test("2.3: startReach records the start checkout first, then each extra folder once", () => {
  const p = { id: "p-1", revision: 3 } as never;
  assert.deepEqual(startReach({ project: p }, "/w/api", ["/w/web", "/w/api", "/w/web", "/w/js"]), { projectId: "p-1", projectRevision: 3, reach: ["/w/api", "/w/web", "/w/js"] });
  assert.deepEqual(startReach({ project: p }, "/w/api"), { projectId: "p-1", projectRevision: 3, reach: ["/w/api"] }, "default unchanged (J6)");
});

test("2.3 reachArgs: --add-dir per extra folder for a tool whose addDir is true, nothing for Codex", () => {
  const reach = ["/w/api", "/w/web", "/w/js", "/w/web"];
  assert.deepEqual(reachArgs("claude", reach, "/w/api"), ["--add-dir", "/w/web", "--add-dir", "/w/js"]);
  assert.deepEqual(reachArgs("antigravity", reach, "/w/api"), ["--add-dir", "/w/web", "--add-dir", "/w/js"]);
  assert.deepEqual(reachArgs("codex", reach, "/w/api"), []);
  assert.deepEqual(reachArgs("some-acp-agent", reach, "/w/api"), [], "an unknown tool has no capability");
  assert.deepEqual(reachArgs("claude", ["/w/api"], "/w/api"), [], "the start checkout alone adds nothing");
  assert.deepEqual(reachArgs("claude", reach, "/w/web"), ["--add-dir", "/w/api", "--add-dir", "/w/js"], "whatever folder the tool runs in is skipped");
  assert.deepEqual(reachArgs("claude", reach, "/w/api", ["--add-dir", "/w/js"]), ["--add-dir", "/w/web"], "a folder already given is not given again");
});

test("2.3 parsing: run takes --reach repeatedly before the binary's own arguments; -p, -c and -r refuse it", () => {
  assert.deepEqual(parseRun(["work", "--project", "Shop", "--reach", "web", "--reach", "js", "--", "--model", "x"]), { providerId: "claude", name: "work", args: ["--model", "x"], project: "Shop", reach: ["web", "js"] });
  assert.equal(parseRun(["work"]).reach, undefined);
  assert.deepEqual(parseRun(["work", "--", "--reach", "x"]).args, ["--reach", "x"], "after -- it is the binary's");
  assert.throws(() => parseRun(["work", "--reach"]), /needs a value/);
  assert.throws(() => parseRun(["-p", "hi", "--reach", "web"]), /apply to an interactive start/);
  assert.throws(() => parseRun(["-c", "--reach", "web"]), /do not apply/);
  // host start reads every --reach from argv; the general parser keeps its value out of the positionals.
  const argv = ["host", "start", "work", "--reach", "web", "--project", "Shop", "--reach", "js"];
  assert.deepEqual(parseArgs(argv).positional, ["start", "work"]);
  assert.deepEqual(repeatedValues(argv.slice(1), "--reach"), ["web", "js"]);
  assert.throws(() => repeatedValues(["start", "--reach"], "--reach"), /needs a value/);
});

const profilesMod = new URL("../src/commands/profiles.js", import.meta.url).href;

function runIn(w: ReturnType<typeof world>, provider: string, passthrough: string[], cwd: string | undefined, own: object) {
  const code = `const { cmdRun } = await import(${JSON.stringify(profilesMod)}); cmdRun(${JSON.stringify(provider)}, "work", ${JSON.stringify(passthrough)}, ${JSON.stringify(cwd)}, ${JSON.stringify(own)});`;
  return spawnSync(process.execPath, ["--no-warnings", "--input-type=module", "-e", code], { cwd: w.work, env: { ...process.env, AGENT_SWITCH_HOME: w.home }, encoding: "utf8", timeout: 20_000 });
}

test("2.3: `run --reach` passes --add-dir per member, records the full reach, and a resume passes it again", { skip: noStore || noShebang }, () => {
  const w = world();
  const r = runIn(w, "claude", [], undefined, { noWorktree: true, project: "Shop", reach: ["web", "js", "api"] });
  assert.equal(r.status, 0, r.stderr);
  const first = w.ran().at(-1)!;
  assert.deepEqual(addDirs(first.argv).map(real), [w.at("web"), w.at("js")]);
  const rec = readLaunchesFrom(storeFile(w.home)).find((x) => real(x.cwd) === w.at("api"))!;
  assert.deepEqual(rec.reach.map(real), [w.at("api"), w.at("web"), w.at("js")]);
  assert.deepEqual([rec.projectId, rec.projectRevision], [w.shop.id, w.shop.revision]);
  // Claude drops added folders on resume (probe 0.2): the continuation passes the recorded reach again, once.
  const again = runIn(w, "claude", ["--resume", rec.sessionId!], w.at("api"), {});
  assert.equal(again.status, 0, again.stderr);
  const resumed = w.ran().at(-1)!;
  assert.ok(resumed.argv.includes("--resume"));
  assert.deepEqual(addDirs(resumed.argv).map(real), [w.at("web"), w.at("js")]);
  // A reached folder that is gone by now is left out, so the tool still starts.
  fs.rmSync(w.at("js"), { recursive: true, force: true });
  assert.equal(runIn(w, "claude", ["--resume", rec.sessionId!], w.at("api"), {}).status, 0);
  assert.deepEqual(addDirs(w.ran().at(-1)!.argv).map(real), [w.at("web")]);
});

test("2.3 J8: `run --worktree --reach` makes a tree in each reached repository and reaches the trees, not the checkouts", { skip: noStore || noShebang }, () => {
  const w = world();
  const r = runIn(w, "claude", [], undefined, { worktree: true, base: "here", treeName: "reach-set", project: "Shop", reach: ["web"] });
  assert.equal(r.status, 0, r.stderr);
  const tree = (repo: string) => path.join(w.at(repo), ".worktrees", "reach-set");
  const last = w.ran().at(-1)!;
  assert.equal(real(last.cwd), real(tree("api")));
  assert.deepEqual(addDirs(last.argv).map(real), [real(tree("web"))]);
  const rec = readLaunchesFrom(storeFile(w.home)).find((x) => real(x.cwd) === real(tree("api")))!;
  assert.deepEqual(rec.reach.map(real), [real(tree("api")), real(tree("web"))]);
});

test("2.3: `run` without --reach reaches its start checkout only (J6 default)", { skip: noStore || noShebang }, () => {
  const w = world();
  assert.equal(runIn(w, "claude", [], undefined, { noWorktree: true, project: "Shop" }).status, 0);
  assert.deepEqual(addDirs(w.ran().at(-1)!.argv), []);
});

test("2.3: `run --reach` refuses with a typed error and starts nothing (no project, unknown member, Codex)", { skip: noStore || noShebang }, () => {
  const w = world();
  const cases: [string, string | undefined, object, string][] = [
    ["claude", w.at("notes"), { noWorktree: true, reach: ["web"] }, "reach-no-project"],
    ["claude", undefined, { noWorktree: true, project: "Shop", reach: ["nope"] }, "reach-unknown-member"],
    ["codex", undefined, { noWorktree: true, project: "Shop", reach: ["web"] }, "reach-not-supported"],
  ];
  for (const [provider, cwd, own, code] of cases) {
    const before = w.ran().length;
    const r = runIn(w, provider, [], cwd, own);
    assert.equal(r.status, 1, code);
    assert.match(r.stderr, new RegExp(`error: ${code}: `), code);
    assert.equal(w.ran().length, before, `${code}: nothing started`);
  }
});

test("2.3: a continuation's reach comes from the session's own launch record (or its hosted record), folders that exist only", { skip: noStore }, () => {
  const root = tmp();
  const file = path.join(root, "store.db");
  const [api, web, gone] = ["api", "web", "gone"].map((d) => path.join(root, d));
  fs.mkdirSync(api);
  fs.mkdirSync(web);
  const reach = { projectId: "p-1", projectRevision: 2, reach: [api, web, gone] };
  new LaunchWriter(file, { id: "l-1", provider: "claude", account: "work", sessionId: "7a1d7c3a-0000-4000-8000-0000000000aa", origin: "as-terminal", cwd: api, startedAt: new Date().toISOString(), reach }).write({});
  const none = () => null;
  assert.deepEqual(ownReach("claude", "work", "7a1d7c3a-0000-4000-8000-0000000000aa", { launchFile: file, hostRecord: none })?.reach, [api, web, gone]);
  assert.deepEqual(continuationReach("claude", "work", "7a1d7c3a-0000-4000-8000-0000000000aa", api, [], { launchFile: file, hostRecord: none }), ["--add-dir", web]);
  assert.deepEqual(continuationReach("claude", "side", "7a1d7c3a-0000-4000-8000-0000000000aa", api, [], { launchFile: file, hostRecord: none }), [], "another account's session has its own record");
  assert.deepEqual(continuationReach("codex", "work", "7a1d7c3a-0000-4000-8000-0000000000aa", api, [], { launchFile: file, hostRecord: (k) => (k.startsWith("codex/") ? { reach } as never : null) }), [], "Codex never gets --add-dir");
  // A hosted session writes no launch record: its registry entry holds the reach.
  const hosted = (k: string) => (k === "claude/work/0b1d7c3a-0000-4000-8000-0000000000bb" ? ({ reach } as never) : null);
  assert.deepEqual(continuationReach("claude", "work", "0b1d7c3a-0000-4000-8000-0000000000bb", api, ["--add-dir", web], { launchFile: file, hostRecord: hosted }), [], "already given");
  assert.deepEqual(continuationReach("claude", "work", "0b1d7c3a-0000-4000-8000-0000000000bb", api, [], { launchFile: file, hostRecord: hosted }), ["--add-dir", web]);
});

test("2.3: the hosted window gets --add-dir from the recorded reach, at the start and at every respawn; never for Codex", () => {
  const root = tmp();
  const other = path.join(root, "web");
  fs.mkdirSync(other);
  const reach = { projectId: "p-1", projectRevision: 1, reach: [root, other, path.join(root, "gone")] };
  assert.deepEqual(TmuxHost.reachFlags("claude", reach, root, []), ["--add-dir", other]);
  assert.deepEqual(TmuxHost.reachFlags("claude", reach, root, ["--resume", "x", "--add-dir", other]), [], "a caller that passed it already");
  assert.deepEqual(TmuxHost.reachFlags("antigravity", reach, root, []), ["--add-dir", other]);
  assert.deepEqual(TmuxHost.reachFlags("codex", reach, root, []), []);
  assert.deepEqual(TmuxHost.reachFlags("claude", undefined, root, []), []);
});

test("2.3: a hosted respawn (model change, in-place handoff, back from the chat) passes the recorded reach again", { skip: noTmux || noShebang }, () => {
  const root = tmp();
  const other = path.join(root, "web");
  fs.mkdirSync(other);
  const log = path.join(root, "argv.log");
  const bin = path.join(root, "fake");
  fs.writeFileSync(bin, `#!/bin/sh\nprintf '%s\\n' "$*" >> '${log}'\nwhile IFS= read -r line; do :; done\n`, { mode: 0o755 });
  const host = new TmuxHost(root, { socket: `as-preach2-${process.pid}` });
  const lines = (n: number) => {
    const until = Date.now() + 10_000;
    while (Date.now() < until) {
      const got = fs.existsSync(log) ? fs.readFileSync(log, "utf8").split(/\r?\n/).filter(Boolean) : [];
      if (got.length >= n) return got;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
    }
    assert.fail(`the fake agent ran fewer than ${n} times`);
  };
  try {
    const reach = { projectId: "p-1", projectRevision: 2, reach: [root, other] };
    const s = host.start({ provider: "claude", account: "work", configDir: "/cfg/work", cwd: root, bin, reach }, "h");
    assert.match(lines(1)[0]!, new RegExp(`--add-dir ${other.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`));
    host.respawn(s.key, { provider: "claude", account: "side", configDir: "/cfg/side", cwd: root, bin, args: ["--resume", s.sessionId, "--model", "opus"] }, "h");
    const second = lines(2)[1]!;
    assert.match(second, /--resume/);
    assert.equal(second.split(" ").filter((a) => a === "--add-dir").length, 1, second);
  } finally {
    host.killServer();
  }
});

test("2.3: a chat's every agent start (fresh, resume, a clear's successor) carries the reach flags", () => {
  const base = { mode: "default" as const, model: undefined, suggestions: false };
  const add = ["--add-dir", "/w/web"];
  assert.deepEqual(addDirs(claudeArgs({ ...base, sessionId: "s-1", fresh: false, addDirArgs: add })), ["/w/web"]);
  assert.deepEqual(addDirs(claudeArgs({ ...base, sessionId: "s-1", fresh: true, addDirArgs: add })), ["/w/web"]);
  assert.deepEqual(addDirs(claudeArgs({ ...base, sessionId: null, fresh: undefined })), []);
});

test("2.3: `host start --reach` records the full reach and passes --add-dir; Codex is refused", { skip: built || noTmux || noShebang }, () => {
  const w = world();
  const socket = `as-preach3-${process.pid}`;
  const env = { ...process.env, AGENT_SWITCH_HOME: w.home, HOME: w.home, USERPROFILE: w.home, NO_COLOR: "1", AGENT_SWITCH_HOST_SOCKET: socket };
  const host = (...a: string[]) => spawnSync("node", [CLI, "host", "start", ...a, "--json"], { cwd: w.work, env, encoding: "utf8", timeout: 30_000 });
  try {
    const refused = host("work", "--provider", "codex", "--project", "Shop", "--reach", "web", "--no-worktree");
    assert.equal(refused.status, 1);
    assert.match(refused.stderr, /error: reach-not-supported: /);
    const unknown = host("work", "--project", "Shop", "--reach", "nope", "--no-worktree");
    assert.match(unknown.stderr, /error: reach-unknown-member: /);
    const ok = host("work", "--project", "Shop", "--reach", "web", "--reach", "js", "--no-worktree");
    assert.equal(ok.status, 0, ok.stderr);
    const s = JSON.parse(ok.stdout);
    assert.deepEqual(s.reach.reach.map(real), [w.at("api"), w.at("web"), w.at("js")]);
    const until = Date.now() + 10_000;
    while (w.ran().length === 0 && Date.now() < until) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
    assert.deepEqual(addDirs(w.ran().at(-1)!.argv).map(real), [w.at("web"), w.at("js")]);
  } finally {
    spawnSync("tmux", ["-L", socket, "kill-server"]);
  }
});
