// road-to-environments-started-from-nexus 1.2: `agent-nexus environment …` is a thin bridge to the
// separate product's CLI `agent-environment`. Every sub-command is one `agent-environment … --json`
// call whose answer is passed through; Nexus stores none of it. The tests run the built CLI against
// a stand-in `agent-environment` on a temporary PATH (the isolated runner's marker keeps the
// search to that PATH), never a real one, never a real agent session.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CLI = path.resolve(HERE, "../../dist/index.js");
const gate = { skip: fs.existsSync(CLI) ? false : "run `npm run build` first (dist/index.js missing)" };
const INSTALL = "npm install -g @event4u/agent-environment";
const ENV = "web.main";

const tmp = (prefix: string) => fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));

const STUB = `import * as fs from "node:fs";
const args = process.argv.slice(2);
fs.appendFileSync(process.env.ENV_STUB_LOG, JSON.stringify({ args, cwd: process.cwd(), claudecode: process.env.CLAUDECODE ?? null, confirm: process.env.AGENT_ENVIRONMENT_SHARE_CONFIRM ?? null }) + "\\n");
const mode = process.env.ENV_STUB_MODE ?? "ok";
const out = (o) => process.stdout.write(JSON.stringify(o, null, 2) + "\\n");
if (mode === "sleep") setTimeout(() => {}, 15000);
else if (mode === "text") process.stdout.write("hello\\n");
else if (mode === "contract3") out({ contract: 3, environments: [] });
else if (mode === "refuse") { process.stdout.write(process.env.ENV_STUB_REFUSAL + "\\n"); process.exit(3); }
else if (mode === "error") { out({ contract: 1, error: { exit: 3, message: "an operation is running" } }); process.exit(3); }
else if (args[0] === "--version") out({ contract: 1, version: "0.1.0" });
else if (args[0] === "status" && args[1] && !args[1].startsWith("--")) {
  const f = process.env.ENV_STUB_COUNT;
  const n = f && fs.existsSync(f) ? Number(fs.readFileSync(f, "utf8")) : 0;
  if (f) fs.writeFileSync(f, String(n + 1));
  const state = n < 2 ? "starting" : (process.env.ENV_STUB_FINAL ?? "ready");
  out({ contract: 1, environment: { id: args[1], state, reason: state === "failed" ? "build failed" : null, url: "http://localhost:1" }, warnings: [] });
}
else if (args[0] === "status") out(JSON.parse(process.env.ENV_STUB_STATUS ?? '{"contract":1,"environments":[],"warnings":[]}'));
else if (args[0] === "doctor" && args.includes("--collisions")) { out(JSON.parse(process.env.ENV_STUB_DOCTOR ?? '{"contract":2,"ok":true,"collisions":"on","findings":[],"engine":null}')); process.exitCode = Number(process.env.ENV_STUB_DOCTOR_EXIT ?? 0); }
else if (args[0] === "up" || args[0] === "start") out({ contract: 1, event: "accepted", op: "op-1", env: "web.main", kind: "start", joined: false, url: null, capacity: { verdict: "ok", wouldHold: JSON.parse(process.env.ENV_STUB_HOLD ?? "[]") } });
else out({ contract: 1, command: args[0], id: "web.main" });
`;

interface Stub {
  bin: string;
  log: string;
}

/** A stand-in `agent-environment` on its own PATH folder, shaped as npm installs one. */
function stub(): Stub {
  const bin = tmp("env-bin-");
  const log = path.join(tmp("env-log-"), "calls.jsonl");
  fs.writeFileSync(log, "");
  if (process.platform === "win32") {
    // npm's Windows shim: agent-environment.cmd beside node_modules/@event4u/agent-environment/dist/index.js.
    const dir = path.join(bin, "node_modules", "@event4u", "agent-environment");
    fs.mkdirSync(path.join(dir, "dist"), { recursive: true });
    fs.writeFileSync(path.join(dir, "dist", "index.js"), STUB);
    fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ type: "module" }));
    fs.writeFileSync(path.join(bin, "agent-environment.cmd"), "@exit /b 9\r\n");
  } else {
    const script = path.join(tmp("env-stub-"), "stub.mjs");
    fs.writeFileSync(script, STUB);
    fs.writeFileSync(path.join(bin, "agent-environment"), `#!/bin/sh\nexec '${process.execPath}' '${script}' "$@"\n`, { mode: 0o755 });
  }
  return { bin, log };
}

function calls(s: Stub): { args: string[]; cwd: string; claudecode: string | null; confirm: string | null }[] {
  return fs.readFileSync(s.log, "utf8").split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l));
}

function run(home: string, bin: string, args: string[], o: { mode?: string; log?: string; cwd?: string; env?: Record<string, string> } = {}) {
  const r = spawnSync(process.execPath, [CLI, ...args], {
    cwd: o.cwd ?? home,
    env: { ...process.env, AGENT_SWITCH_HOME: home, HOME: home, USERPROFILE: home, NO_COLOR: "1", PATH: bin, ENV_STUB_MODE: o.mode ?? "ok", ENV_STUB_LOG: o.log ?? path.join(home, "..", "none.log"), ...o.env },
    encoding: "utf8",
    timeout: 60_000,
  });
  return { stdout: r.stdout, stderr: r.stderr, status: r.status };
}

/** The project is stored with a normal PATH (git); the environment calls then run with the stub's. */
function addProject(home: string, repo: string) {
  return run(home, process.env.PATH ?? "", ["project", "add", repo, "--name", "Shop", "--json"]);
}

function filesUnder(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    return e.isDirectory() ? filesUnder(p) : [p];
  });
}

function gitRepo(dir: string): string {
  fs.mkdirSync(dir, { recursive: true });
  const g = (...a: string[]) => execFileSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@t", ...a], { encoding: "utf8" });
  g("init", "-q", "-b", "main");
  fs.writeFileSync(path.join(dir, "f.txt"), "x");
  g("add", ".");
  g("commit", "-qm", "init");
  return fs.realpathSync.native(dir);
}

const installRe = new RegExp(INSTALL.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));

test("environment version --json without agent-environment: not installed, the install line, exit 0", gate, () => {
  const home = tmp("env-home-");
  const r = run(home, tmp("env-empty-"), ["environment", "version", "--json"]);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(JSON.parse(r.stdout), { contract: 2, installed: false, install: INSTALL });
  assert.deepEqual(filesUnder(home), []);
});

test("environment version --json with agent-environment: installed and its version, one call", gate, () => {
  const s = stub();
  const r = run(tmp("env-home-"), s.bin, ["environment", "version", "--json"], { log: s.log });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(JSON.parse(r.stdout), { contract: 2, installed: true, version: "0.1.0" });
  assert.deepEqual(calls(s).map((c) => c.args), [["--version", "--json"]]);
});

test("status without agent-environment: installed false and empty lists, exit 0 (a card shows the hint)", gate, () => {
  const r = run(tmp("env-home-"), tmp("env-empty-"), ["environment", "status", "--json"]);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(JSON.parse(r.stdout), { contract: 2, installed: false, install: INSTALL, environments: [], warnings: [] });
});

test("every other sub-command without agent-environment exits 6 with the install line", gate, () => {
  const home = tmp("env-home-");
  const empty = tmp("env-empty-");
  const j = run(home, empty, ["environment", "plan", "--json"]);
  assert.equal(j.status, 6);
  assert.deepEqual(JSON.parse(j.stdout), { contract: 2, installed: false, install: INSTALL, error: { reason: "not-installed", message: "Agent Environment is not installed" } });
  const h = run(home, empty, ["environment", "url", ENV]);
  assert.equal(h.status, 6);
  assert.match(h.stderr, installRe);
  assert.equal(run(home, empty, ["environment", "status", ENV, "--json"]).status, 6, "a status of one environment is not the list");
  assert.deepEqual(filesUnder(home), []);
});

const CASES: [string[], string[]][] = [
  [["status"], ["status", "--json"]],
  [["status", ENV, "--surface", "nexus", "--services"], ["status", ENV, "--json", "--surface=nexus", "--services"]],
  [["status", ENV, "--services", "--read-only"], ["status", ENV, "--json", "--services", "--read-only"]],
  [["status", "--tree", "a"], ["status", "--json", "--tree=a"]],
  // A repository may be named with one letter: only a path left of nothing is a drive.
  // The expectation is completed per run against the caller's folder (see BASED below).
  [["plan", "--tree", "a=/work/a"], ["plan", "--json", "--tree=a=/work/a"]],
  [["plan", "--for", "2h", "--switch", "db=own", "--switch", "x=off", "--read-only"], ["plan", "--json", "--for=2h", "--switch=db=own", "--switch=x=off", "--read-only"]],
  [["up", "--tree", "t", "--for", "8h", "--switch=gps=on", "--switch=worker=off", "--json"], ["up", "--json", "--tree=t", "--for=8h", "--switch=gps=on", "--switch=worker=off", "--detach"]],
  [["up", "--for=never"], ["up", "--json", "--for=never", "--detach"]],
  [["start", ENV], ["start", ENV, "--json", "--detach"]],
  [["stop", ENV], ["stop", ENV, "--json"]],
  [["unshare", ENV], ["unshare", ENV, "--json"]],
  [["reset", ENV], ["reset", ENV, "--json"]],
  [["url", ENV, "--read-only"], ["url", ENV, "--json", "--read-only"]],
  [["remove", ENV, "--data"], ["remove", ENV, "--json", "--data"]],
  [["share", ENV, "--for", "1d", "--interface", "lan"], ["share", ENV, "--json", "--for=1d", "--interface=lan"]],
  // The window's share (road 2.3): the preview and the confirmed act pass through unchanged.
  [["share", ENV, "--preview", "--for", "15m", "--interface", "192.168.1.5"], ["share", ENV, "--json", "--for=15m", "--interface=192.168.1.5", "--preview"]],
  [["share", ENV, "--for", "2026-12-12T10:30:00.000Z", "--interface", "fe80::1%en0", "--from-window"], ["share", ENV, "--json", "--for=2026-12-12T10:30:00.000Z", "--interface=fe80::1%en0", "--from-window"]],
  [["lifetime", ENV, "--share-for", "30m", "--preview"], ["lifetime", ENV, "--json", "--share-for=30m", "--preview"]],
  [["lifetime", ENV, "--share-for", "2026-12-12T10:30:00.000Z", "--from-window"], ["lifetime", ENV, "--json", "--share-for=2026-12-12T10:30:00.000Z", "--from-window"]],
  [["logs", ENV, "web", "--tail", "50", "--read-only"], ["logs", ENV, "web", "--json", "--tail=50", "--read-only"]],
  // Named actions (road-to-environments-that-leave-the-project-untouched 3.1).
  [["actions", ENV, "--read-only"], ["actions", ENV, "--json", "--read-only"]],
  [["run", ENV, "test"], ["run", ENV, "test", "--json"]],
  [["run", ENV, "logs", "web", "--tail", "20"], ["run", ENV, "logs", "web", "--json", "--tail=20"]],
  // Repair one part whose link is broken (road-to-two-environments-side-by-side 1.3): two words name the environment.
  [["repair", ENV, "web"], ["repair", ENV, "web", "--json"]],
  [["repair", ENV, "api_v2", "--machine", "box"], ["repair", ENV, "api_v2", "--json", "--machine=box"]],
  [["repair", "web"], ["repair", "web", "--json"]],
  [["lifetime", ENV, "--extend", "1h", "--share-for", "2h"], ["lifetime", ENV, "--json", "--extend=1h", "--share-for=2h"]],
  [["switch", ENV, "db", "own"], ["switch", ENV, "db", "own", "--json"]],
  [["doctor"], ["doctor", "--json"]],
  [["settings"], ["settings", "--json"]],
  [["settings", "get", "clock.lifetime"], ["settings", "get", "clock.lifetime", "--json"]],
  [["settings", "set", "clock.lifetime", "2h"], ["settings", "set", "clock.lifetime", "2h", "--json"]],
  [["settings", "unset", "clock.lifetime"], ["settings", "unset", "clock.lifetime", "--json"]],
  [["whoami"], ["whoami", "--json"]],
  [["sweep"], ["sweep", "--json"]],
  [["home"], ["home", "--json"]],
];

test("each sub-command is one agent-environment call with --json, values as --name=value, up/start always --detach", gate, () => {
  const s = stub();
  const home = tmp("env-home-");
  for (const [argv, expected] of CASES) {
    fs.writeFileSync(s.log, "");
    const r = run(home, s.bin, ["environment", ...argv, "--json"], { log: s.log });
    assert.equal(r.status, 0, `${argv.join(" ")}: ${r.stderr}`);
    assert.deepEqual(calls(s).map((c) => c.args), [expected.map((a) => based(a, home))], argv.join(" "));
  }
});

test("the window's confirmation token passes through to agent-environment's environment and is never printed (road 2.3)", gate, () => {
  const s = stub();
  const home = tmp("env-home-");
  const token = "0123456789abcdef".repeat(4);
  for (const argv of [
    ["share", ENV, "--for", "2026-12-12T10:30:00.000Z", "--interface", "192.168.1.5", "--from-window", "--json"],
    ["lifetime", ENV, "--share-for", "2026-12-12T10:30:00.000Z", "--from-window", "--json"],
    ["share", ENV, "--for", "2026-12-12T10:30:00.000Z", "--from-window"],
  ]) {
    fs.writeFileSync(s.log, "");
    const r = run(home, s.bin, ["environment", ...argv], { log: s.log, env: { AGENT_ENVIRONMENT_SHARE_CONFIRM: token } });
    assert.equal(r.status, 0, `${argv.join(" ")}: ${r.stderr}`);
    assert.deepEqual(calls(s).map((c) => c.confirm), [token], argv.join(" "));
    assert.ok(!r.stdout.includes(token) && !r.stderr.includes(token), `${argv.join(" ")} never prints it`);
  }
  fs.writeFileSync(s.log, "");
  run(home, s.bin, ["environment", "share", ENV, "--from-window", "--json"], { log: s.log, mode: "error", env: { AGENT_ENVIRONMENT_SHARE_CONFIRM: token } });
  assert.ok(calls(s).every((c) => !c.args.some((a) => a.includes(token))));
});

test("share and lifetime refuse --preview or --from-window with a value, and other subs refuse them (usage, nothing run)", gate, () => {
  const s = stub();
  const home = tmp("env-home-");
  for (const argv of [["share", ENV, "--preview=1"], ["share", ENV, "--from-window=yes"], ["stop", ENV, "--from-window"], ["up", "--preview"], ["lifetime", ENV, "--from-window=x"]]) {
    fs.writeFileSync(s.log, "");
    const r = run(home, s.bin, ["environment", ...argv, "--json"], { log: s.log });
    assert.equal(r.status, 2, argv.join(" "));
    assert.deepEqual(calls(s), [], argv.join(" "));
  }
});

// A repo=dir value is resolved against the folder the call was made from, never the test's own.
function based(arg: string, from: string): string {
  const m = /^(--tree=[^=]+=)(.+)$/.exec(arg);
  return m ? `${m[1]}${path.resolve(from, m[2]!)}` : arg;
}

test("--tree and --manifest: relative paths resolve against the caller's folder, drive-less ones onto the caller's drive root, UNC paths stay as given", gate, () => {
  const s = stub();
  const home = tmp("env-home-");
  const unc = "\\\\srv\\share\\b";
  // Drive-relative (`C:wt`) on the caller's own drive: against the caller's folder, not a drive root.
  const driveRel = `${path.win32.parse(home).root.slice(0, 2)}wt`;
  const r = run(home, s.bin, ["environment", "plan", "--tree", "a=/work/a", "--tree", `b=${unc}`, "--tree", `c=${driveRel}`, "--manifest", "/m.yml", "--json"], { log: s.log });
  assert.equal(r.status, 0, r.stderr);
  const args = calls(s)[0]!.args;
  assert.deepEqual(args, ["plan", "--json", `--tree=a=${path.resolve(home, "/work/a")}`, `--tree=b=${path.resolve(home, unc)}`, `--tree=c=${path.resolve(home, driveRel)}`, `--manifest=${path.resolve(home, "/m.yml")}`]);
  if (process.platform === "win32") {
    const drive = path.win32.parse(home).root.toLowerCase();
    assert.ok(args[2]!.slice("--tree=a=".length).toLowerCase().startsWith(drive), `${args[2]} is on the caller's drive ${drive}`);
    assert.ok(args[5]!.slice("--manifest=".length).toLowerCase().startsWith(drive), `${args[5]} is on the caller's drive ${drive}`);
    assert.equal(args[3], `--tree=b=${unc}`, "a UNC path stays as it is");
    assert.equal(args[4], `--tree=c=${path.win32.join(home, "wt")}`, "a drive-relative path on the caller's drive is inside the caller's folder");
  }
});

test("--tree: a tree-set name stays, repo=dir gets an absolute dir, --manifest is absolute against the caller's cwd", gate, () => {
  const s = stub();
  const home = tmp("env-home-");
  const sub = path.join(home, "wt");
  fs.mkdirSync(sub);
  const r = run(home, s.bin, ["environment", "plan", "--dir", sub, "--tree", "feat-x", "--tree", "web=wt", "--manifest", "m.yml", "--json"], { log: s.log });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(calls(s)[0]!.args, ["plan", "--json", "--tree=feat-x", `--tree=web=${path.join(home, "wt")}`, `--manifest=${path.join(home, "m.yml")}`]);
});

test("working folder: --dir and --project choose it, an env id alone is neutral, no id and no flag is the caller's folder", gate, () => {
  const s = stub();
  const home = tmp("env-home-");
  const work = tmp("env-work-");
  const repo = gitRepo(path.join(work, "shop"));
  const other = path.join(work, "other");
  fs.mkdirSync(other);
  const added = addProject(home, repo);
  assert.equal(added.status, 0, added.stdout + added.stderr);
  const cwdOf = (argv: string[], from = home) => {
    fs.writeFileSync(s.log, "");
    const r = run(home, s.bin, ["environment", ...argv, "--json"], { log: s.log, cwd: from });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    return fs.realpathSync.native(calls(s)[0]!.cwd);
  };
  assert.equal(cwdOf(["plan", "--dir", other]), fs.realpathSync.native(other));
  assert.equal(cwdOf(["plan", "--dir", "other"], work), fs.realpathSync.native(other), "a relative --dir is against the caller's folder");
  assert.equal(cwdOf(["up", "--project", "Shop"]), repo);
  assert.equal(cwdOf(["plan"], other), fs.realpathSync.native(other), "no id, no flag: the caller's own folder");
  assert.equal(cwdOf(["stop", ENV], other), fs.realpathSync.native(os.tmpdir()), "an env id alone runs in a neutral folder");
  assert.equal(cwdOf(["status"], other), fs.realpathSync.native(os.tmpdir()));
  assert.equal(cwdOf(["settings"], other), fs.realpathSync.native(os.tmpdir()));
});

test("status --project keeps the environments with a tree inside a member folder, and only their warnings", gate, () => {
  const s = stub();
  const home = tmp("env-home-");
  const work = tmp("env-work-");
  const repo = gitRepo(path.join(work, "shop"));
  const elsewhere = path.join(work, "elsewhere");
  fs.mkdirSync(elsewhere);
  assert.equal(addProject(home, repo).status, 0);
  const status = {
    contract: 1,
    environments: [
      { id: "shop.main", state: "ready", url: "http://localhost:1", share: null, trees: { shop: { dir: repo, source: "main" } } },
      { id: "shop.feat", state: "ready", url: "http://localhost:2", share: null, trees: { shop: { dir: path.join(repo, ".worktrees", "feat"), source: "tree" } } },
      { id: "other.main", state: "ready", url: "http://localhost:3", share: null, trees: { other: { dir: elsewhere, source: "main" } } },
    ],
    warnings: [{ env: "shop.feat", clock: "lifetime", message: "soon" }, { env: "other.main", clock: "lifetime", message: "soon" }],
  };
  const r = run(home, s.bin, ["environment", "status", "--project", "Shop", "--json"], { log: s.log, env: { ENV_STUB_STATUS: JSON.stringify(status) } });
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout);
  assert.deepEqual(out.environments.map((e: { id: string }) => e.id), ["shop.main", "shop.feat"]);
  assert.deepEqual(out.warnings.map((w: { env: string }) => w.env), ["shop.feat"]);
  assert.equal(out.contract, 1);
  assert.deepEqual(calls(s).map((c) => c.args), [["status", "--json"]], "AE is asked for everything; Nexus filters");
  const human = run(home, s.bin, ["environment", "status", "--project", "Shop"], { env: { ENV_STUB_STATUS: JSON.stringify(status) } });
  assert.match(human.stdout, /^shop\.main {2}ready {2}http:\/\/localhost:1$/m);
  assert.doesNotMatch(human.stdout, /other\.main/);
  const none = run(home, s.bin, ["environment", "status"], {});
  assert.equal(none.stdout, "No environments.\n");
});

test("human output: a status line per environment (shared marked); up prints the accepted line and what would have held it", gate, () => {
  const s = stub();
  const home = tmp("env-home-");
  const status = { contract: 1, environments: [{ id: "a.main", state: "ready", url: "http://x", share: { url: "http://s" }, trees: {} }, { id: "b.main", state: "stopped", url: null, share: null, trees: {} }], warnings: [] };
  const r = run(home, s.bin, ["environment", "status"], { env: { ENV_STUB_STATUS: JSON.stringify(status) } });
  assert.match(r.stdout, /^a\.main {2}ready {2}http:\/\/x {2}\(shared\)$/m);
  assert.match(r.stdout, /^b\.main {2}stopped$/m);
  // The deadline and the warnings are what a person must not miss.
  const timed = { contract: 1, environments: [{ id: "c.main", state: "ready", url: "http://c", share: null, trees: {}, clocks: { lifetime: { deadline: "2026-12-12T18:00:00Z" }, retention: { deadline: null } } }, { id: "d.main", state: "stopped", url: null, share: null, trees: {}, clocks: { lifetime: { deadline: null }, retention: { deadline: "2026-12-19T09:00:00Z" } } }], warnings: [{ env: "c.main", clock: "lifetime", deadline: "2026-12-12T18:00:00Z", minutes: 10, message: "c.main stops in 10 minutes" }] };
  const t = run(home, s.bin, ["environment", "status"], { env: { ENV_STUB_STATUS: JSON.stringify(timed) } });
  assert.match(t.stdout, /^c\.main {2}ready {2}http:\/\/c {2}stops 2026-12-12T18:00:00Z$/m);
  assert.match(t.stdout, /^d\.main {2}stopped {2}removed after 2026-12-19T09:00:00Z$/m);
  assert.match(t.stdout, /^warning: c\.main stops in 10 minutes$/m);
  const up = run(home, s.bin, ["environment", "up"], { env: { ENV_STUB_HOLD: JSON.stringify(["memory"]) } });
  assert.equal(up.status, 0, up.stderr);
  assert.match(up.stdout, /Starting web\.main \(operation op-1\)\. Follow it with: agent-nexus environment status web\.main/);
  assert.match(up.stderr, /memory/);
});

test("a contract mismatch, a non-JSON answer and a hang are 'not available', exit 6", gate, () => {
  const s = stub();
  const home = tmp("env-home-");
  for (const mode of ["contract3", "text"]) {
    const r = run(home, s.bin, ["environment", "whoami", "--json"], { mode });
    assert.equal(r.status, 6, mode);
    const j = JSON.parse(r.stdout);
    assert.equal(j.installed, true);
    assert.match(j.error.message, /^Agent Environment is not available: /);
  }
  const h = run(home, s.bin, ["environment", "whoami"], { mode: "text" });
  assert.equal(h.status, 6);
  assert.match(h.stderr, /Agent Environment is not available/);
  const slow = run(home, s.bin, ["environment", "whoami", "--json"], { mode: "sleep" });
  assert.equal(slow.status, 6);
  assert.equal(JSON.parse(slow.stdout).error.reason, "timeout");
});

test("agent-environment's own error JSON passes through with its exit code", gate, () => {
  const s = stub();
  const r = run(tmp("env-home-"), s.bin, ["environment", "stop", ENV, "--json"], { mode: "error" });
  assert.equal(r.status, 3);
  assert.deepEqual(JSON.parse(r.stdout), { contract: 1, error: { exit: 3, message: "an operation is running" } });
  const h = run(tmp("env-home-"), s.bin, ["environment", "stop", ENV], { mode: "error" });
  assert.equal(h.status, 3);
  assert.match(h.stderr, /an operation is running/);
});

test("usage errors exit 2 and never call agent-environment", gate, () => {
  const s = stub();
  const home = tmp("env-home-");
  const work = tmp("env-work-");
  const repo = gitRepo(path.join(work, "shop"));
  assert.equal(addProject(home, repo).status, 0);
  const bad: string[][] = [
    ["bogus"],
    [],
    ["mcp"],
    ["init"],
    ["project"],
    ["setup"],
    ["caches"],
    ["help"],
    ["__op"],
    ["stop", "Not_An_Id"],
    ["stop", "web"],
    ["stop", ENV, "extra"],
    ["plan", "stray"],
    ["plan", "--dir", "/x", "--project", "Shop"],
    ["status", ENV, "--project", "Shop"],
    ["status", ENV, "--tree", "a"],
    // As the product's own status: one tree name, and --surface records an open surface, so not --read-only.
    ["status", "--tree", "a", "--tree", "b"],
    ["status", "--tree", "a=/x"],
    ["status", "--surface", "nexus", "--read-only"],
    ["up", "--for", "--data"],
    ["up", "--for="],
    ["up", "--for=--x"],
    ["stop", "-x"],
    ["stop", "-"],
    ["stop", ENV, "--data"],
    ["remove", ENV, "--bogus"],
    ["up", "--wait=1"],
    ["status", "--wait"],
    ["plan", "--tree", "bad name"],
    // agent-environment's own tree-name rule (its src/trees.ts TREE_NAME): no slash, so no ../ either.
    ["plan", "--tree", "a/b"],
    ["plan", "--tree", "x/../.."],
    ["plan", "--tree", "-x"],
    ["plan", "--dir", "/definitely/not/a/folder"],
    ["plan", "--project", "NoSuchProject"],
    ["switch", "db"],
    ["switch", ENV, "db", "own", "extra"],
    ["switch", "Bad_Id", "db", "own"],
    ["settings", "set", "clock.lifetime"],
    ["settings", "get"],
    ["settings", "bogus"],
    ["logs", ENV, "a", "b"],
    ["run"],
    ["run", ENV],
    ["run", ENV, "shell"],
    ["run", "shell", "web"],
    ["run", ENV, "logs", "web", "extra"],
    ["repair"],
    ["repair", ENV, "web", "extra"],
    ["repair", "Bad_Id", "web"],
    ["repair", ENV, "we b"],
    ["repair", ENV, "_web"],
    ["repair", ENV, "web/../x"],
    ["repair", ENV, "-web"],
    ["repair", ENV, "web", "--data"],
    ["whoami", "--dir", "/x"],
    ["up", "--"],
  ];
  for (const argv of bad) {
    const r = run(home, s.bin, ["environment", ...argv, "--json"], { log: s.log });
    assert.equal(r.status, 2, `${argv.join(" ")}: ${r.stdout}${r.stderr}`);
    assert.equal(JSON.parse(r.stdout).error.reason, "usage", argv.join(" "));
  }
  assert.deepEqual(calls(s), [], "agent-environment was never called");
  const h = run(home, s.bin, ["environment", "bogus"], { log: s.log });
  assert.equal(h.status, 2);
  assert.match(h.stderr, /usage: agent-nexus environment /);
});

test("the caller's CLAUDECODE variable reaches agent-environment (it tells a person from an agent by it)", gate, () => {
  const s = stub();
  const home = tmp("env-home-");
  run(home, s.bin, ["environment", "whoami", "--json"], { log: s.log, env: { CLAUDECODE: "1" } });
  run(home, s.bin, ["environment", "whoami", "--json"], { log: s.log });
  assert.deepEqual(calls(s).map((c) => c.claudecode), ["1", null]);
});

test("up --wait: --json prints only the final status answer and exits 0 once ready", gate, () => {
  const s = stub();
  const home = tmp("env-home-");
  const count = path.join(tmp("env-count-"), "n");
  const r = run(home, s.bin, ["environment", "up", "--wait", "--json"], { log: s.log, env: { ENV_STUB_COUNT: count, ENV_STUB_FINAL: "ready" } });
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout);
  assert.equal(out.environment.state, "ready");
  assert.equal(out.event, undefined, "not the accepted line");
  assert.deepEqual(calls(s).map((c) => c.args[0]), ["up", "status", "status", "status"]);
});

test("up --wait: a degraded end exits 1, as the product's own up does (an edge did not answer)", gate, () => {
  const s = stub();
  const home = tmp("env-home-");
  const count = path.join(tmp("env-count-"), "n");
  const r = run(home, s.bin, ["environment", "up", "--wait", "--json"], { log: s.log, env: { ENV_STUB_COUNT: count, ENV_STUB_FINAL: "degraded" } });
  assert.equal(r.status, 1, r.stderr);
  assert.equal(JSON.parse(r.stdout).environment.state, "degraded");
});

test("up --wait: a failed end state exits 1; human output has the accepted line and each state change", gate, () => {
  const s = stub();
  const home = tmp("env-home-");
  const count = path.join(tmp("env-count-"), "n");
  const r = run(home, s.bin, ["environment", "start", ENV, "--wait"], { log: s.log, env: { ENV_STUB_COUNT: count, ENV_STUB_FINAL: "failed" } });
  assert.equal(r.status, 1);
  assert.match(r.stdout, /Starting web\.main/);
  assert.match(r.stdout, /starting/);
  assert.match(r.stdout, /failed/);
});

// road-to-environments-started-from-nexus 5.1: whether a session Nexus starts gets its environment in its variables.
test("environment session: ships off, on and off again, never calls agent-environment; a wrong word is a usage error", gate, () => {
  const home = tmp("env-home-");
  const s = stub();
  const show = run(home, s.bin, ["environment", "session", "--json"], { log: s.log });
  assert.equal(show.status, 0, show.stderr);
  assert.deepEqual(JSON.parse(show.stdout), { contract: 2, session: { enabled: false, variables: ["AGENT_NEXUS_ENVIRONMENT", "AGENT_NEXUS_ENVIRONMENT_URL", "AGENT_NEXUS_ENVIRONMENT_STATUS"] } });
  const on = run(home, s.bin, ["environment", "session", "on", "--json"], { log: s.log });
  assert.equal(on.status, 0, on.stderr);
  assert.equal(JSON.parse(on.stdout).session.enabled, true);
  assert.match(run(home, s.bin, ["environment", "session"], { log: s.log }).stdout, /on/i);
  const off = run(home, s.bin, ["environment", "session", "off", "--json"], { log: s.log });
  assert.equal(JSON.parse(off.stdout).session.enabled, false);
  assert.deepEqual(calls(s), []);
  const bad = run(home, s.bin, ["environment", "session", "maybe", "--json"], { log: s.log });
  assert.equal(bad.status, 2);
  assert.equal(JSON.parse(bad.stdout).error.reason, "usage");
});

test("environment autosweep: off by default, on, status on, off; works without agent-environment; the service setting only", gate, () => {
  const home = tmp("env-home-");
  const none = tmp("env-empty-");
  const status = (args: string[] = ["status"]) => run(home, none, ["environment", "autosweep", ...args, "--json"]);
  let r = status();
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(JSON.parse(r.stdout), { contract: 2, autosweep: { enabled: false, everyMs: 300000 } });
  r = run(home, none, ["environment", "autosweep"]);
  assert.match(r.stdout, /does not sweep environments \(off\)/);
  assert.match(r.stdout, /agent-nexus environment autosweep on/);
  r = status(["on"]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(JSON.parse(r.stdout).autosweep.enabled, true);
  assert.equal(JSON.parse(status().stdout).autosweep.enabled, true);
  r = run(home, none, ["environment", "autosweep", "status"]);
  assert.match(r.stdout, /runs agent-environment sweep every 5 minutes \(on\)/);
  assert.match(r.stdout, /agent-nexus environment autosweep off/);
  r = status(["off"]);
  assert.equal(JSON.parse(r.stdout).autosweep.enabled, false);
});

test("environment autosweep: any other word is a usage error, exit 2, and changes nothing", gate, () => {
  const home = tmp("env-home-");
  const none = tmp("env-empty-");
  const r = run(home, none, ["environment", "autosweep", "maybe", "--json"]);
  assert.equal(r.status, 2);
  assert.equal(JSON.parse(r.stdout).error.reason, "usage");
  assert.equal(JSON.parse(run(home, none, ["environment", "autosweep", "--json"]).stdout).autosweep.enabled, false);
  assert.equal(run(home, none, ["environment", "autosweep", "on", "off"]).status, 2);
});

test("up held on capacity by an agent: the product's refusal passes through whole, exit 3 (4.2)", gate, () => {
  const s = stub();
  const home = tmp("env-home-");
  const refusal = { contract: 1, error: { exit: 3, message: "web.main is not started: memory 91% in use. Try again later, or a person starts it", needs: "capacity", capacity: { verdict: "hold", reasons: ["memory 91% in use"] } } };
  const r = run(home, s.bin, ["environment", "up", "--json"], { log: s.log, mode: "refuse", env: { ENV_STUB_REFUSAL: JSON.stringify(refusal), CLAUDECODE: "1" } });
  assert.equal(r.status, 3);
  assert.deepEqual(JSON.parse(r.stdout), refusal);
  const h = run(home, s.bin, ["environment", "up"], { log: s.log, mode: "refuse", env: { ENV_STUB_REFUSAL: JSON.stringify(refusal), CLAUDECODE: "1" } });
  assert.equal(h.status, 3);
  assert.match(h.stderr, /web\.main is not started: memory 91% in use/);
  assert.equal(h.stdout, "");
});

// road-to-environments-wherever-they-run: the machine passes through; machine sub-commands are one call each.
test("--machine, status --all-machines and machine list/add/install/uninstall/remove pass through as one call each", gate, () => {
  const s = stub();
  const home = tmp("env-home-");
  const go = (args: string[]) => run(home, s.bin, ["environment", ...args, "--json"], { log: s.log });
  for (const args of [
    ["status", "--all-machines"],
    ["stop", ENV, "--machine", "s1"],
    ["lifetime", ENV, "--extend", "1h", "--machine", "local"],
    ["machine", "list", "--reach"],
    ["machine", "add", "office", "--ssh", "office-host", "--tier", "own-site"],
    ["machine", "add", "s1", "--on", "big", "--simulated", "--memory", "2g"],
    ["machine", "install", "office"],
    ["machine", "uninstall", "office"],
    ["machine", "remove", "office"],
  ]) {
    const r = go(args);
    assert.equal(r.status, 0, `${args.join(" ")}: ${r.stderr}`);
  }
  assert.deepEqual(
    calls(s).map((c) => c.args),
    [
      ["status", "--json", "--all-machines"],
      ["stop", ENV, "--json", "--machine=s1"],
      ["lifetime", ENV, "--json", "--extend=1h", "--machine=local"],
      ["machine", "list", "--json", "--reach"],
      ["machine", "add", "office", "--json", "--ssh=office-host", "--tier=own-site"],
      ["machine", "add", "s1", "--json", "--on=big", "--memory=2g", "--simulated"],
      ["machine", "install", "office", "--json"],
      ["machine", "uninstall", "office", "--json"],
      ["machine", "remove", "office", "--json"],
    ],
  );
});

test("machine connect and a wrong machine shape are refused before any call; --all-machines takes no id", gate, () => {
  const s = stub();
  const home = tmp("env-home-");
  for (const args of [["machine", "connect", "box"], ["machine", "list", "box"], ["machine", "install"], ["machine", "frobnicate", "x"], ["status", ENV, "--all-machines"]]) {
    const r = run(home, s.bin, ["environment", ...args, "--json"], { log: s.log });
    assert.equal(r.status, 2, `${args.join(" ")} should be a usage error`);
  }
  assert.deepEqual(calls(s), []);
});

test("environment collisions: the session folder's environment, its collisions only, read-only; exit 0 with a finding", gate, () => {
  const s = stub();
  const home = tmp("env-home-");
  const dir = tmp("env-coll-");
  const statusJson = JSON.stringify({ contract: 2, environments: [{ id: "shop.main", state: "ready", url: "http://127.0.0.1:47101/", trees: { app: { dir, source: "tree" } } }], warnings: [] });
  const doctor = JSON.stringify({
    contract: 2,
    ok: false,
    collisions: "on",
    engine: null,
    findings: [
      { check: "alias-collision", file: "(engine)", line: 0, detail: "api ...", alias: "api", network: "ae-shop-1_default", projects: ["ae-shop-1", "container pairhand"], services: ["api"], environments: ["shop.main"] },
      { check: "alias-collision", file: "(engine)", line: 0, detail: "db ...", alias: "db", network: "shared", projects: ["alpha", "beta"], services: ["db"], environments: [] },
    ],
  });
  const env = { ENV_STUB_STATUS: statusJson, ENV_STUB_DOCTOR: doctor, ENV_STUB_DOCTOR_EXIT: "1" };
  const j = run(home, s.bin, ["environment", "collisions", "--dir", dir, "--json"], { log: s.log, env });
  assert.equal(j.status, 0, j.stderr);
  assert.deepEqual(JSON.parse(j.stdout), { contract: 2, environment: "shop.main", check: "on", collisions: [{ alias: "api", network: "ae-shop-1_default", projects: ["ae-shop-1", "container pairhand"], services: ["api"] }] });
  const c = calls(s);
  assert.deepEqual(c.map((x) => x.args), [["status", "--json", "--read-only"], ["doctor", "--collisions", "--json"]]);
  assert.equal(c[1]!.cwd, dir);
  const h = run(home, s.bin, ["environment", "collisions", "--dir", dir], { log: s.log, env });
  assert.equal(h.status, 0, h.stderr);
  assert.match(h.stdout, /shop\.main: api on network ae-shop-1_default is answered by ae-shop-1, container pairhand/);
  const off = run(home, s.bin, ["environment", "collisions", "--dir", dir], { log: s.log, env: { ENV_STUB_STATUS: statusJson, ENV_STUB_DOCTOR: JSON.stringify({ contract: 2, ok: true, collisions: "off", findings: [], engine: null }) } });
  assert.match(off.stdout, /off for this project/);
  assert.equal(run(home, s.bin, ["environment", "collisions", ENV, "--json"], { log: s.log }).status, 2, "takes no environment id");
  assert.deepEqual(filesUnder(home), []);
});
