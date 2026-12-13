// The side-by-side run (.github/workflows/side-by-side.yml) installs both
// products globally and registers services, so it runs on fresh GitHub runners
// only. What can be decided without installing anything is pinned here: the
// refusal to run anywhere else, the fake data, how outputs are read, the plan of
// named checks per platform, and the protocol.
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import {
  PRODUCTS,
  SCENARIOS,
  TRACER_SOURCE,
  answeredBy,
  bridgeStatus,
  childEnv,
  diffData,
  doctorActiveCli,
  doctorShellNote,
  exitCode,
  fence,
  homeLeftovers,
  plan,
  productOfCommandLine,
  registration,
  redact,
  renderProtocol,
  runnerRefusal,
  seedState,
  serviceManager,
  snapshotData,
  timing,
  tracedScripts,
  updateRefusal,
} from "../scripts/side-by-side-checks.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "sbs-"));

test("runs only on a GitHub-hosted runner", () => {
  assert.match(runnerRefusal({}), /GitHub-hosted runner/);
  assert.match(runnerRefusal({ GITHUB_ACTIONS: "true", RUNNER_ENVIRONMENT: "self-hosted", RUNNER_TEMP: "/t" }), /GitHub-hosted runner/);
  assert.match(runnerRefusal({ GITHUB_ACTIONS: "true", RUNNER_ENVIRONMENT: "github-hosted" }), /RUNNER_TEMP/);
  assert.equal(runnerRefusal({ GITHUB_ACTIONS: "true", RUNNER_ENVIRONMENT: "github-hosted", RUNNER_TEMP: "/t" }), null);
});

test("a runner HOME that already holds agent data is refused", () => {
  const home = tmp();
  assert.deepEqual(homeLeftovers(home), []);
  fs.mkdirSync(path.join(home, ".claude"));
  fs.mkdirSync(path.join(home, "Library", "LaunchAgents"), { recursive: true });
  fs.writeFileSync(path.join(home, "Library", "LaunchAgents", "com.event4u.agent-nexus.plist"), "");
  assert.deepEqual(homeLeftovers(home).sort(), [".claude", path.join("Library", "LaunchAgents", "com.event4u.agent-nexus.plist")].sort());
});

test("commands get no token, secret or real profile variable", () => {
  const env = childEnv({
    PATH: "/bin",
    HOME: "/h",
    GITHUB_TOKEN: "x",
    ACTIONS_RUNTIME_TOKEN: "x",
    ACTIONS_ID_TOKEN_REQUEST_URL: "x",
    NPM_CONFIG_USERCONFIG: "/x",
    NODE_AUTH_TOKEN: "x",
    MY_SECRET: "x",
    AGENT_SWITCH_HOME: "/elsewhere",
    CLAUDE_CONFIG_DIR: "/real",
    RUNNER_TEMP: "/t",
  });
  assert.deepEqual(Object.keys(env).sort(), ["HOME", "PATH", "RUNNER_TEMP"]);
});

test("the protocol hides the runner's paths and secret-shaped text", () => {
  const out = redact("at /home/runner/.agent-switch and /tmp/rt/x token=sk-ant-abcdefghijklmnopqrstuvwxyz0123 ghp_abcdefghijklmnopqrstuvwxyz0123456789", {
    home: "/home/runner",
    temp: "/tmp/rt",
  });
  assert.equal(out.includes("/home/runner"), false);
  assert.equal(out.includes("/tmp/rt"), false);
  assert.match(out, /~\/\.agent-switch/);
  assert.match(out, /\$RUNNER_TEMP\/x/);
  assert.doesNotMatch(out, /sk-ant-abcdef|ghp_abcdef/);
  // Windows paths, in either slash and case.
  assert.equal(redact("C:\\Users\\runneradmin\\.agent-switch", { home: "C:\\Users\\runneradmin", temp: "D:\\a\\_temp" }), "~\\.agent-switch");
  assert.equal(redact("c:\\users\\RUNNERADMIN\\x", { home: "C:\\Users\\runneradmin", temp: "D:\\a\\_temp" }), "~\\x");
  // The checkout, also where it lies inside HOME.
  assert.equal(redact("npm install -g /home/runner/work/ap/ap/packs/a.tgz", { home: "/home/runner", temp: "/t", workspace: "/home/runner/work/ap/ap" }), "npm install -g $WORKSPACE/packs/a.tgz");
  assert.equal(redact("D:\\a\\ap\\ap\\packs\\a.tgz", { home: "C:\\Users\\runneradmin", temp: "D:\\a\\_temp", workspace: "D:\\a\\ap\\ap" }), "$WORKSPACE\\packs\\a.tgz");
});

test("the seeded data holds profiles, a pool, a folder rule and usage history, and no credential", () => {
  const root = tmp();
  const project = tmp();
  const seeded = seedState(root, { project, now: new Date("2026-12-01T10:00:00Z") });
  assert.deepEqual(seeded.profiles, ["claude/home", "claude/work", "codex/side"]);
  for (const p of seeded.profiles) assert.ok(fs.statSync(path.join(root, ...p.split("/"), "config")).isDirectory(), p);
  const files = fs.readdirSync(root, { recursive: true }).map(String);
  assert.deepEqual(files.filter((f) => /credential|auth\.json|token/i.test(f)), []);
  const snap = snapshotData(root);
  assert.deepEqual(snap.profiles, seeded.profiles);
  assert.deepEqual(snap.pools.pools[0].members, ["claude/work", "claude/home"]);
  assert.deepEqual(Object.values(snap.mappings.mappings), [{ claude: "work" }]);
  assert.equal(snap.history["claude/work"].samples.length, 3);
  assert.equal(seeded.ruleProfile, "claude/work");
});

test("a change to profiles, pool, rule or history is named; a rewrite with the same content is not", () => {
  const root = tmp();
  seedState(root, { project: tmp() });
  const before = snapshotData(root);
  // Same content, other formatting: what a writer that keeps unknown keys may do.
  const pools = path.join(root, "pools.json");
  fs.writeFileSync(pools, JSON.stringify(JSON.parse(fs.readFileSync(pools, "utf8"))));
  assert.deepEqual(diffData(before, snapshotData(root)), []);
  fs.rmSync(path.join(root, "codex", "side"), { recursive: true });
  fs.writeFileSync(path.join(root, "mappings.json"), JSON.stringify({ mappings: {} }));
  fs.writeFileSync(path.join(root, "claude", "work", "usage-history.json"), JSON.stringify({ samples: [] }));
  assert.deepEqual(diffData(before, snapshotData(root)), ["profiles", "mappings", "history claude/work"]);
});

test("the trace names the CLI that answered", () => {
  const nexus = "/opt/node/lib/node_modules/@event4u/agent-nexus/dist/index.js";
  const sw = "C:\\npm\\node_modules\\@event4u\\agent-switch\\dist\\index.js";
  const text = `${JSON.stringify({ pid: 1, script: sw })}\nnot json\n${JSON.stringify({ pid: 2, script: nexus })}\n`;
  assert.deepEqual(tracedScripts(text), [sw, nexus]);
  assert.equal(answeredBy(tracedScripts(text)), "agent-nexus");
  assert.equal(answeredBy([sw]), "agent-switch");
  assert.equal(answeredBy(["/x/npm-cli.js"]), null);
  assert.equal(answeredBy([]), null);
});

test("the tracer records the real file a command started through npm's bin link, not the link", { skip: process.platform === "win32" ? "npm links bins with .cmd shims on Windows, which start node on the real file" : false }, async () => {
  const { spawnSync } = await import("node:child_process");
  const dir = fs.realpathSync(tmp());
  const real = path.join(dir, "node_modules", "@event4u", "agent-switch", "dist", "index.js");
  fs.mkdirSync(path.dirname(real), { recursive: true });
  fs.writeFileSync(real, "");
  fs.mkdirSync(path.join(dir, "bin"));
  fs.symlinkSync(real, path.join(dir, "bin", "agent-switch"));
  fs.writeFileSync(path.join(dir, "trace.cjs"), TRACER_SOURCE);
  const trace = path.join(dir, "trace.jsonl");
  const r = spawnSync(process.execPath, ["--require", path.join(dir, "trace.cjs"), path.join(dir, "bin", "agent-switch")], { encoding: "utf8", env: { ...process.env, SBS_TRACE: trace } });
  assert.equal(r.status, 0, r.stderr);
  const scripts = tracedScripts(fs.readFileSync(trace, "utf8"));
  assert.deepEqual(scripts, [real]);
  assert.equal(answeredBy(scripts), "agent-switch");
});

test("the bridge's own status is read from its JSON line", () => {
  assert.deepEqual(bridgeStatus('{"active":true,"nexus":"/x/index.js","off":false}\n'), { active: true, nexus: "/x/index.js", off: false });
  assert.equal(bridgeStatus("Agent Nexus is not installed."), null);
});

test("the daemon's product is read from its command line", () => {
  assert.equal(productOfCommandLine("/usr/bin/node /usr/lib/node_modules/@event4u/agent-nexus/dist/index.js service run"), "agent-nexus");
  assert.equal(productOfCommandLine('"C:\\node\\node.exe" "C:\\npm\\node_modules\\@event4u\\agent-switch\\dist\\index.js" "service" "run"'), "agent-switch");
  assert.equal(productOfCommandLine("/bin/zsh"), null);
});

test("a registration counts only where the service manager has it", () => {
  const sw = PRODUCTS.switch;
  assert.equal(registration("darwin", sw, { file: true, query: { status: 0, stdout: `123\t0\t${sw.label}\n` } }).registered, true);
  assert.equal(registration("darwin", sw, { file: true, query: { status: 0, stdout: "123\t0\tcom.other\n" } }).registered, true, "launchd loads a plist left behind at the next login");
  assert.equal(registration("darwin", sw, { file: false, query: { status: 0, stdout: "123\t0\tcom.other\n" } }).registered, false);
  assert.equal(registration("darwin", sw, { file: false, query: { status: 0, stdout: `123\t0\t${sw.label}\n` } }).registered, true, "loaded counts, the file may be gone already");
  assert.equal(registration("linux", sw, { file: true, query: { status: 0, stdout: "enabled\n" } }).registered, true);
  assert.equal(registration("linux", sw, { file: false, query: { status: 1, stdout: "not-found\n" } }).registered, false);
  assert.equal(registration("linux", sw, { file: true, query: { status: 1, stdout: "disabled\n" } }).registered, true, "a unit file left behind still counts");
  assert.equal(registration("win32", sw, { file: false, query: { status: 0, stdout: `TaskName: \\${sw.label}\n` } }).registered, true);
  assert.equal(registration("win32", sw, { file: false, query: { status: 1, stdout: "ERROR: The system cannot find the file specified.\n" } }).registered, false);
});

test("a missing service manager is said plainly, never taken for a pass", () => {
  assert.deepEqual(serviceManager("darwin", { status: 0, stdout: "gui/501 = {" }), { available: true, name: "launchd" });
  assert.match(serviceManager("darwin", { status: 113, stdout: "" }).why, /no GUI session/);
  assert.deepEqual(serviceManager("linux", { status: 1, stdout: "degraded\n" }), { available: true, name: "systemd --user" });
  assert.match(serviceManager("linux", { status: 1, stdout: "Failed to connect to bus" }).why, /systemd user instance/);
  assert.deepEqual(serviceManager("win32", { status: 0, stdout: "" }), { available: true, name: "Task Scheduler" });
  assert.match(serviceManager("win32", null).why, /schtasks/);
});

test("the refusal beside an old Switch carries the update line", () => {
  const text = "Agent Switch is installed for this user in a version that does not pass its commands on to Agent Nexus … Update Agent Switch (npm install -g @event4u/agent-switch@latest), which then hands switching over";
  assert.equal(updateRefusal({ status: 1, out: text }), true);
  assert.equal(updateRefusal({ status: 0, out: text }), false, "a refusal exits non-zero");
  assert.equal(updateRefusal({ status: 1, out: "some other failure" }), false);
});

test("doctor's note on a shell line that calls agent-switch is found with its fix", () => {
  const report = (check) => JSON.stringify({ schema: 1, readiness: "attention", checks: [{ id: "guard", status: "ok" }, check] });
  const note = { id: "shell-integration", status: "info", title: "Shell integration loads through Agent Switch", detail: "~/.bashrc runs `agent-switch shellenv`", fix: "Run `agent-nexus shellenv install` to add Agent Nexus's own line." };
  assert.equal(doctorShellNote(report(note)).ok, true);
  assert.equal(doctorShellNote(report({ id: "shell-integration", status: "warn", title: "Shell integration not found" })).ok, false);
  assert.equal(doctorShellNote(report({ ...note, fix: undefined })).ok, false);
  assert.equal(doctorShellNote("not json").ok, false);
});

test("every platform runs steps 1.1 to 1.5 as named checks, Windows also 1.6", () => {
  for (const platform of ["linux", "darwin", "win32"]) {
    const names = SCENARIOS.flatMap((s) => plan(s, platform).map((c) => c.name));
    assert.equal(new Set(names).size, names.length, "names are unique per platform");
    for (const step of ["1.1", "1.2", "1.3", "1.4", "1.5"]) assert.ok(names.some((n) => n.startsWith(`${step} `)), `${platform} ${step}`);
    assert.equal(names.some((n) => n.startsWith("1.6 ")), platform === "win32", platform);
    // The roadmap's checks, each by name.
    for (const want of [/1\.1 .*agent-switch list reaches Nexus/, /1\.1 .*dir --guard .*reaches Nexus/, /1\.1 .*hook event reaches Nexus/, /1\.1 .*Switch's registration is gone/, /1\.1 .*Nexus' daemon runs/, /1\.1 data unchanged/, /1\.3 .*runs alone/, /1\.4 .*doctor/, /1\.5 .*update line/]) {
      assert.ok(names.some((n) => want.test(n)), `${platform}: ${want}`);
    }
  }
  assert.throws(() => plan("nope", "linux"), /scenario/);
});

test("checks that need a service manager say so in the plan", () => {
  const svc = plan("switch-first", "linux").filter((c) => c.service).map((c) => c.id);
  assert.ok(svc.includes("switch-registered") && svc.includes("switch-gone") && svc.includes("nexus-runs"), svc.join(" "));
  assert.equal(plan("switch-first", "linux").find((c) => c.id === "bridge-list").service, false);
});

test("the job fails on a failed check and on a planned check that never ran; a said skip does not", () => {
  const planned = [{ id: "a", name: "A" }, { id: "b", name: "B", service: true }, { id: "c", name: "C" }];
  assert.equal(exitCode(planned, new Map([["a", { status: "pass" }], ["b", { status: "skip", why: "no launchd" }], ["c", { status: "pass" }]])), 0);
  assert.equal(exitCode(planned, new Map([["a", { status: "pass" }], ["b", { status: "skip", why: "x" }], ["c", { status: "fail" }]])), 1);
  assert.equal(exitCode(planned, new Map([["a", { status: "pass" }], ["b", { status: "skip", why: "x" }]])), 1);
  assert.equal(exitCode(planned, new Map([["a", { status: "pass" }], ["b", { status: "skip" }], ["c", { status: "pass" }]])), 1, "a skip without a reason fails");
});

test("the protocol lists every check and every command with its output, fenced safely", () => {
  const planned = plan("old-switch", "linux");
  const results = new Map([[planned[0].id, { status: "pass", detail: "clean" }]]);
  const md = renderProtocol({
    platform: "linux",
    scenario: "old-switch",
    planned,
    results,
    manager: { available: false, why: "no systemd user instance" },
    steps: [{ label: "install", cmd: "npm install -g x.tgz", status: 0, ms: 1200, out: "added 1 package\n``` nested ```", err: "" }],
    observations: ["Nexus' registration after npm uninstall: present"],
  });
  for (const c of planned) assert.ok(md.includes(c.name), c.name);
  assert.match(md, /never ran/);
  assert.match(md, /no systemd user instance/);
  assert.match(md, /npm install -g x\.tgz/);
  assert.match(md, /Nexus' registration after npm uninstall/);
  assert.match(fence("a ``` b"), /^````\n/);
  assert.match(fence("plain"), /^```\n/);
});

// The real CLIs, built but not installed, against the seeded data. Runs only
// inside the isolated runner, which gives a temporary home and state folder and
// blocks every service tool: `node scripts/test-isolated.mjs -- node --test
// tests/side-by-side-run.test.mjs` (after `npm run build`).
const probeRoot = process.env.AGENT_PLATFORM_PROBE_ROOT;
const isolated = !!probeRoot && fs.existsSync(path.join(probeRoot, ".agent-platform-test-isolated"));
const built = ["agent-switch", "agent-nexus"].every((m) => fs.existsSync(path.join(ROOT, "apps", m, "dist", "index.js")));

test(
  "the seeded data reads back through both built CLIs, and doctor's note is found",
  { skip: !isolated ? "only under node scripts/test-isolated.mjs" : !built ? "build both products first" : false, timeout: 60_000 },
  async () => {
    const { spawnSync } = await import("node:child_process");
    const state = process.env.AGENT_SWITCH_HOME;
    const home = os.homedir();
    assert.ok(state && state.startsWith(home + path.sep), "the isolated runner sets a temporary state folder");
    const project = fs.realpathSync(fs.mkdtempSync(path.join(home, "project-")));
    seedState(state, { project });
    const before = snapshotData(state);
    const cli = (m, args, opts = {}) =>
      spawnSync(process.execPath, [path.join(ROOT, "apps", m, "dist", "index.js"), ...args], { encoding: "utf8", timeout: 30_000, env: { ...process.env, AGENT_SWITCH_BRIDGE: "off" }, ...opts });
    for (const m of ["agent-switch", "agent-nexus"]) {
      const list = cli(m, ["list"]);
      assert.equal(list.status, 0, `${m} list: ${list.stderr}`);
      for (const name of ["work", "home", "side"]) assert.match(list.stdout, new RegExp(`\\b${name}\\b`), `${m} list:\n${list.stdout}`);
      const dir = cli(m, ["dir", "--guard"], { cwd: project });
      assert.equal(dir.status, 0, `${m} dir --guard: ${dir.stderr}`);
      assert.equal(dir.stdout.trim().split("\n").pop(), path.join(state, "claude", "work", "config"), `${m} dir --guard`);
    }
    const input = JSON.stringify({ hook_event_name: "Stop", session_id: "sbs-local", cwd: project });
    const hook = cli("agent-nexus", ["__hook-event"], { input, env: { ...process.env, CLAUDE_CONFIG_DIR: path.join(state, "claude", "work", "config") } });
    assert.equal(hook.status, 0, hook.stderr);
    assert.match(fs.readFileSync(path.join(state, "events", "claude-work.jsonl"), "utf8"), /sbs-local/);
    assert.deepEqual(diffData(before, snapshotData(state)), []);

    fs.writeFileSync(path.join(home, ".bashrc"), 'eval "$(agent-switch shellenv)"\n');
    const doctor = cli("agent-nexus", ["doctor", "--json"]);
    const note = doctorShellNote(doctor.stdout);
    assert.equal(note.ok, true, note.detail);
    const bars = cli("agent-nexus", ["beside-switch", "--json"]);
    assert.equal(bars.status, 0, bars.stderr);
    assert.equal(JSON.parse(bars.stdout).installed, false, "the isolated machine has no Switch installed");
  },
);

test("the workflow runs on demand or on a pull request that changes the run itself, on fresh runners, with its logic in the script", () => {
  const yml = fs.readFileSync(path.join(ROOT, ".github", "workflows", "side-by-side.yml"), "utf8");
  const on = yml.slice(yml.indexOf("\non:\n"), yml.indexOf("\npermissions:"));
  assert.match(on, /workflow_dispatch/);
  assert.doesNotMatch(on, /\b(push|schedule|workflow_run|release|pull_request_target):/);
  // A pull request runs it only when it changes the run's own files: a branch can measure itself.
  const paths = on.slice(on.indexOf("paths:")).split("\n").filter((l) => /^\s+- /.test(l)).map((l) => l.replace(/^\s+- /, "").trim());
  assert.match(on, /pull_request:\n\s+paths:/);
  assert.deepEqual(paths.sort(), [".github/workflows/side-by-side.yml", "scripts/side-by-side-checks.mjs", "scripts/side-by-side.mjs", "tests/side-by-side-run.test.mjs"]);
  assert.match(yml, /\npermissions:\n {2}contents: read\n/);
  for (const os_ of ["ubuntu-latest", "macos-latest", "windows-latest"]) assert.ok(yml.includes(os_), os_);
  // macOS runs, but does not gate: its runner has no GUI session for launchd.
  assert.match(yml, /continue-on-error: \$\{\{ matrix\.os == 'macos-latest' \}\}/);
  for (const s of SCENARIOS) assert.ok(yml.includes(s), s);
  assert.match(yml, /persist-credentials: false/);
  assert.doesNotMatch(yml, /secrets\./);
  assert.match(yml, /node scripts\/side-by-side\.mjs/);
  assert.match(yml, /actions\/upload-artifact@v4/);
  assert.match(yml, /if: always\(\)/);
  assert.match(yml, /GITHUB_STEP_SUMMARY|step summary/i);
  // Every run step is short: the logic lives in the script.
  for (const block of yml.split(/\n\s+- (?:name|run|uses):/)) assert.ok(block.split("\n").length < 25, block.slice(0, 80));
});

test("nexus-first waits for the uninstalled Nexus' daemon to retire before Switch takes the service back", () => {
  for (const platform of ["linux", "darwin", "win32"]) {
    const p = plan("nexus-first", platform);
    const ids = p.map((c) => c.id);
    assert.ok(ids.includes("nexus-retired"), platform);
    assert.ok(ids.indexOf("nexus-retired") < ids.indexOf("switch-alone"));
    assert.equal(p.find((c) => c.id === "nexus-retired").service, true);
    assert.match(p.find((c) => c.id === "nexus-retired").name, /^1\.3 .*daemon .*registration/);
  }
});

test("doctor's active-cli check is read with the product the record names", () => {
  const report = (check) => JSON.stringify({ checks: [{ id: "shell-integration", status: "ok" }, ...(check ? [check] : [])] });
  const warn = { id: "active-cli", status: "warn", title: "Terminals call Agent Switch's CLI", detail: "active-cli names /usr/lib/node_modules/@event4u/agent-switch/dist/index.js, which passes …", fix: "agent-nexus activate" };
  assert.deepEqual(doctorActiveCli(report(warn)), { status: "warn", title: warn.title });
  assert.deepEqual(doctorActiveCli(report({ id: "active-cli", status: "ok", title: "Terminals call Agent Nexus directly" })), { status: "ok", title: "Terminals call Agent Nexus directly" });
  assert.equal(doctorActiveCli(report(null)), null);
  assert.equal(doctorActiveCli("not json"), null);
  // The record itself is a bare CLI path; the product is read the same way as from a command line.
  assert.equal(productOfCommandLine("C:\\npm\\node_modules\\@event4u\\agent-switch\\dist\\index.js\r\n"), "agent-switch");
  assert.equal(productOfCommandLine("/usr/local/lib/node_modules/@event4u/agent-nexus/dist/index.js\n"), "agent-nexus");
});

test("a timing is reported as mean and median of the samples, in whole milliseconds", () => {
  assert.deepEqual(timing([100, 120, 110, 130]), { n: 4, mean: 115, median: 115 });
  assert.deepEqual(timing([59.6, 60.4, 300]), { n: 3, mean: 140, median: 60 });
  assert.equal(timing([]), null);
});

test("switch-first also measures the active-cli record on every platform (nexus-beside-switch 5.1)", () => {
  for (const platform of ["linux", "darwin", "win32"]) {
    const p = plan("switch-first", platform);
    const ids = p.map((c) => c.id);
    for (const id of ["active-cli-doctor", "active-cli-repair"]) assert.ok(ids.includes(id), `${platform} ${id}`);
    // Measured after the bridge checks, before Switch is removed.
    assert.ok(ids.indexOf("active-cli-doctor") > ids.indexOf("info-bars"));
    assert.ok(ids.indexOf("active-cli-repair") < ids.indexOf("switch-removed"));
    for (const id of ["active-cli-doctor", "active-cli-repair"]) assert.equal(p.find((c) => c.id === id).service, false);
    assert.match(p.find((c) => c.id === "active-cli-repair").name, /^5\.1 /);
  }
});
