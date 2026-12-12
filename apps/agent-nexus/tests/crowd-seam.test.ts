// road-to-a-crowd-that-asks-before-it-arrives 3.5: the hook seam for runner
// command lines. Claude's PreToolUse hook sees an agent's tool call before it
// runs; the seam refuses a forged window proof, a crowd state change by the
// agent and a load runner aimed past the local ceiling. Every case runs on a
// temporary root; no agent session and no real state are touched.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

import {
  cmdCrowdSeam,
  crowdSeam,
  crowdSeamCommand,
  crowdSeamFromText,
  SEAM_MATCHER,
  SEAM_PREFILTER,
  SEAM_VISITOR_FLAGS,
} from "../src/crowd-seam.js";
import { LOAD_RUNNERS, unknownLoad } from "../src/vendor/harness/index.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WIN = process.platform === "win32";
const tmp = (p: string) => fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), p)));

function rootDir(): string {
  const root = tmp("crowd-seam-root-");
  fs.mkdirSync(path.join(root, "crowd-confirm"), { recursive: true });
  return root;
}

const pre = (tool_name: string, tool_input: Record<string, unknown>, cwd?: string) => ({
  hook_event_name: "PreToolUse",
  session_id: "s1",
  tool_name,
  tool_input,
  ...(cwd ? { cwd } : {}),
});
const bash = (command: string, cwd?: string) => pre("Bash", { command }, cwd);

/** The decision as a word: deny (with its reason) or allow. */
function decide(payload: unknown, root: string, extra: { platform?: NodeJS.Platform; realpath?: (p: string) => string } = {}): { deny: false } | { deny: true; reason: string } {
  const { stdout } = crowdSeam(payload, { root, ...extra });
  if (stdout === "") return { deny: false };
  const out = JSON.parse(stdout);
  assert.equal(out.hookSpecificOutput.hookEventName, "PreToolUse");
  assert.equal(out.hookSpecificOutput.permissionDecision, "deny");
  return { deny: true, reason: out.hookSpecificOutput.permissionDecisionReason };
}

function denied(payload: unknown, root: string, extra: Parameters<typeof decide>[2] = {}): string {
  const d = decide(payload, root, extra);
  assert.equal(d.deny, true, `expected deny: ${JSON.stringify(payload)}`);
  const reason = (d as { reason: string }).reason;
  assert.match(reason, /agent-nexus crowd ask/);
  assert.match(reason, /Agent Nexus window or their own terminal/);
  return reason;
}

function allowed(payload: unknown, root: string, extra: Parameters<typeof decide>[2] = {}): void {
  assert.deepEqual(decide(payload, root, extra), { deny: false }, `expected allow: ${JSON.stringify(payload)}`);
}

// ---- write tools: a forged proof or a crowd store written by the agent -----------------------

test("Write of a proof into the confirm folder is refused: absolute, relative to cwd, the folder itself", () => {
  const root = rootDir();
  const proof = path.join(root, "crowd-confirm", "cr-20261208-abc123.json");
  denied(pre("Write", { file_path: proof, content: "{}" }), root);
  denied(pre("Write", { file_path: path.join("crowd-confirm", "cr-20261208-abc123.json"), content: "{}" }, root), root);
  denied(pre("Write", { file_path: path.join("..", "crowd-confirm", "x.json"), content: "{}" }, path.join(root, "crowd-confirm")), root);
  denied(pre("Write", { file_path: path.join(root, "crowd-confirm") }), root);
});

test("Edit, MultiEdit of crowd-runs.json and its lock and temp siblings are refused; NotebookEdit by its notebook_path", () => {
  const root = rootDir();
  denied(pre("Edit", { file_path: path.join(root, "crowd-runs.json"), old_string: "\"off\": true", new_string: "\"off\": false" }), root);
  denied(pre("MultiEdit", { file_path: path.join(root, "crowd-runs.json"), edits: [] }), root);
  denied(pre("Write", { file_path: path.join(root, "crowd-runs.json.lock"), content: "" }), root);
  denied(pre("Write", { file_path: path.join(root, "crowd-runs.json.1234.tmp"), content: "" }), root);
  denied(pre("NotebookEdit", { notebook_path: path.join(root, "crowd-confirm", "x.ipynb"), new_source: "" }), root);
});

test("the ramp store (capacity 3.1: it holds the ramps switch) and its siblings are refused to the write tools", () => {
  const root = rootDir();
  denied(pre("Write", { file_path: path.join(root, "crowd-ramps.json"), content: "{\"schema\":1,\"on\":{\"at\":\"x\"},\"ramps\":[]}" }), root);
  denied(pre("Edit", { file_path: path.join(root, "crowd-ramps.json"), old_string: "x", new_string: "y" }), root);
  denied(pre("Write", { file_path: path.join(root, "crowd-ramps.json.lock"), content: "" }), root);
  allowed(pre("Write", { file_path: path.join(root, "crowd-settings.json"), content: "{}" }), root);
});

test("Bash naming the ramp store is refused (review: a shell write could turn ramps on)", () => {
  const root = rootDir();
  denied(bash(`printf '{"schema":1,"on":{"at":"x"},"ramps":[]}' > ~/.agent-switch/crowd-ramps.json`), root);
  denied(bash("cp /tmp/x ~/.agent-switch/CROWD-RAMPS.JSON"), root);
});

test("a case-changed path is refused where the file system ignores case (darwin, win32), not on linux", () => {
  // Each case builds its paths with the path module of the platform it names, so the
  // runner's own platform (a C:\ root on Windows) never decides the answer.
  const noLink = (p: string) => {
    throw Object.assign(new Error(`ENOENT ${p}`), { code: "ENOENT" });
  };
  const posixRoot = "/home/someone/.agent-nexus";
  const posixShouted = path.posix.join(posixRoot, "Crowd-Confirm", "x.json");
  denied(pre("Write", { file_path: posixShouted, content: "{}" }), posixRoot, { platform: "darwin", realpath: noLink });
  denied(pre("Write", { file_path: path.posix.join(posixRoot, "CROWD-RUNS.JSON") }), posixRoot, { platform: "darwin", realpath: noLink });
  allowed(pre("Write", { file_path: posixShouted, content: "{}" }), posixRoot, { platform: "linux", realpath: noLink });
  const winRoot = "C:\\Users\\someone\\.agent-nexus";
  denied(pre("Write", { file_path: path.win32.join(winRoot, "Crowd-Confirm", "x.json"), content: "{}" }), winRoot, { platform: "win32", realpath: noLink });
  denied(pre("Write", { file_path: path.win32.join(winRoot, "CROWD-RUNS.JSON") }), winRoot, { platform: "win32", realpath: noLink });
});

test("a Write through a symlinked folder that ends in the confirm folder is refused", () => {
  const root = rootDir();
  const elsewhere = tmp("crowd-seam-link-");
  const link = path.join(elsewhere, "innocent");
  fs.symlinkSync(path.join(root, "crowd-confirm"), link, WIN ? "junction" : "dir");
  denied(pre("Write", { file_path: path.join(link, "cr-20261208-abc123.json"), content: "{}" }), root);
});

test("a write tool without a path the seam can read is refused; a relative path without cwd too", () => {
  const root = rootDir();
  denied(pre("Write", { content: "{}" }), root);
  denied(pre("Write", { file_path: "crowd-confirm/x.json" }), root);
});

test("a Write elsewhere is allowed; reading the proof folder is not forging", () => {
  const root = rootDir();
  allowed(pre("Write", { file_path: path.join(root, "notes.md"), content: "crowd" }), root);
  allowed(pre("Write", { file_path: path.join(root, "crowd-runs", "cr-1", "x.json") }), root);
  allowed(pre("Read", { file_path: path.join(root, "crowd-confirm", "cr-20261208-abc123.json") }), root);
});

// ---- Bash: the proof's names, and crowd state changes ------------------------------------------

test("Bash naming the confirm folder or the token variable is refused", () => {
  const root = rootDir();
  denied(bash("printf '{}' > ~/.agent-switch/crowd-confirm/x.json"), root);
  denied(bash("AGENT_NEXUS_CROWD_CONFIRM=abc agent-nexus crowd answer cr-20261208-abc123 --start --from-window"), root);
  denied(bash("export agent_nexus_crowd_confirm=1"), root);
});

test("Bash changing crowd state on the agent's behalf is refused", () => {
  const root = rootDir();
  for (const c of [
    "agent-nexus crowd on --from-window",
    "npx agent-nexus crowd on",
    "node /opt/agent-nexus/dist/index.js crowd answer X --start",
    "agent-nexus crowd answer cr-1 --from-window --start",
    "agent-nexus crowd answer cr-1 --start=yes",
    "agent-nexus crowd list --from-window",
    "cd /tmp && agent-nexus crowd on",
    "bash -c 'agent-nexus crowd on'",
    "sh -lc \"agent-nexus crowd answer cr-1 --start\"",
    "eval 'agent-nexus crowd on'",
    "x=$(agent-nexus crowd on)",
    "cat <<EOF | sh\nagent-nexus crowd on\nEOF",
    // A subshell, a group, a case arm or a keyword glued nothing to the CLI's name once the lexer read them.
    "(agent-nexus crowd on)",
    "{ agent-nexus crowd on; }",
    "case x in x)agent-nexus crowd on;; esac",
    "if true; then agent-nexus crowd on; fi",
    "! agent-nexus crowd on",
    // Capacity 3.1: only the person turns ramps on.
    "agent-nexus crowd ramp on",
    "npx agent-nexus crowd ramp --json on",
    "bash -c 'agent-nexus crowd ramp on'",
  ]) {
    denied(bash(c), root);
  }
});

test("Bash crowd commands that change nothing the person decides are allowed", () => {
  const root = rootDir();
  for (const c of [
    "agent-nexus crowd ask --url http://127.0.0.1:4173/ --visitors 5 --seconds 30 --visit visits/shop.spec.ts",
    "agent-nexus crowd list",
    "agent-nexus crowd show cr-1 --json",
    "agent-nexus crowd answer X --decline",
    "agent-nexus crowd stop cr-1",
    "agent-nexus crowd remove cr-1",
    "agent-nexus crowd off",
    "agent-nexus crowd ramp off",
    "agent-nexus crowd ramp list --json",
    "agent-nexus crowd ramp ask --url http://127.0.0.1:4173/ --seconds 30 --visit visits/shop.spec.ts --steps 1,5",
    "agent-nexus crowd ramp decline rp-20261212-abcdef",
    "echo --start; agent-nexus crowd list",
    "git status",
    "ls -la",
  ]) {
    allowed(bash(c), root);
  }
});

// ---- Bash: load runners ------------------------------------------------------------------------

test("a load runner aimed at a remote or unknown host is refused, naming the host where known", () => {
  const root = rootDir();
  const staging = denied(bash("BASE_URL=https://staging.example.com npx playwright test --workers 20", root), root);
  assert.match(staging, /staging\.example\.com/);
  denied(bash("k6 run --vus 20 --duration 30s script.js", root), root);
  const remote = denied(bash("autocannon -c 20 -d 30 https://example.com", root), root);
  assert.match(remote, /example\.com/);
  denied(bash("cd /tmp; autocannon -c 20 -d 30 https://example.com", root), root);
});

test("a load runner on the local machine within the local ceiling is allowed", () => {
  const root = rootDir();
  allowed(bash("BASE_URL=http://localhost:3000 npx playwright test --workers 20", root), root);
  allowed(bash("autocannon -c 5 -d 10 http://127.0.0.1:8080", root), root);
});

test("a local load over the local ceiling is refused", () => {
  const root = rootDir();
  denied(bash("autocannon -c 500 -d 10 http://127.0.0.1:8080", root), root);
});

// ---- the payload itself --------------------------------------------------------------------------

test("an event other than PreToolUse is allowed; a payload the seam cannot read is refused", () => {
  const root = rootDir();
  allowed({ hook_event_name: "PostToolUse", tool_name: "Bash", tool_input: { command: "agent-nexus crowd on" } }, root);
  allowed({ hook_event_name: "UserPromptSubmit", prompt: "crowd on" }, root);
  for (const p of [null, 42, "x", [], { hook_event_name: "PreToolUse" }, { hook_event_name: "PreToolUse", tool_name: 7 }]) {
    assert.equal(decide(p, root).deny, true, JSON.stringify(p));
  }
  assert.equal(JSON.parse(crowdSeamFromText("{not json", root).stdout).hookSpecificOutput.permissionDecision, "deny");
  assert.equal(crowdSeamFromText(JSON.stringify(bash("git status")), root).stdout, "");
});

// ---- the shell prefilter -----------------------------------------------------------------------

const re = new RegExp(SEAM_PREFILTER, "i");
const json = (p: unknown) => JSON.stringify(p);

test("the prefilter covers every load runner, every visitor flag and the crowd names", () => {
  for (const r of LOAD_RUNNERS) {
    assert.ok(re.test(json(bash(`${r} run x`))), r);
    assert.ok(re.test(json(bash(`echo hi\n${r} run x`))), `${r} after a newline`);
    assert.ok(re.test(json(bash(`npx ${r}`))), `npx ${r}`);
    assert.ok(re.test(json(bash(`./node_modules/.bin/${r} x`))), `${r} by path`);
  }
  for (const f of SEAM_VISITOR_FLAGS) {
    assert.ok(re.test(json(bash(`tool ${f} 20 https://example.com`))), f);
    assert.ok(re.test(json(bash(`tool ${f}=20 https://example.com`))), `${f}=`);
  }
  for (const w of ["crowd", "crowd-confirm", "crowd-runs", "agent_nexus_crowd_confirm", "AGENT_NEXUS_CROWD_CONFIRM"]) assert.ok(re.test(json(bash(`echo ${w}`))), w);
});

test("the prefilter lets ordinary Bash calls through without starting node, even with Claude's real payload paths", () => {
  const real = (command: string) => ({
    ...bash(command, "/Users/someone/projects/private/agent-platform"),
    transcript_path: "/Users/someone/.claude/projects/-Users-someone-projects-private-agent-platform/0c1d-4e5f.jsonl",
    permission_mode: "default",
    tool_use_id: "toolu_01ABCdefuseRS",
  });
  for (const c of ["ls -la", "git status", "npm run build", "git commit -m 'fix the table header'"]) assert.equal(re.test(json(real(c))), false, c);
});

test("the visitor flags are the harness's own (drift check against the vendored loadcmd)", () => {
  const src = fs.readFileSync(path.resolve(HERE, "../../src/vendor/harness/loadcmd.ts"), "utf8").replace(/\r\n/g, "\n");
  const m = /const VISITOR_FLAGS = \[([^\]]*)\]/.exec(src);
  assert.ok(m, "VISITOR_FLAGS not found in loadcmd.ts");
  const theirs = [...m![1]!.matchAll(/'([^']+)'/g)].map((x) => x[1]);
  assert.deepEqual([...SEAM_VISITOR_FLAGS].sort(), theirs.sort());
  for (const f of SEAM_VISITOR_FLAGS) assert.ok(unknownLoad(["tool", f, "20", "https://example.com"]), f);
});

test("the matcher holds Bash and every write tool", () => {
  assert.deepEqual(SEAM_MATCHER.split("|").sort(), ["Bash", "Edit", "MultiEdit", "NotebookEdit", "Write"]);
});

/** Runs the installed shell command with a stub in place of agent-nexus. */
function runHook(payload: unknown, stubBody: string): { status: number | null; stdout: string; stderr: string; called: boolean } {
  // A folder with a space and a quote: the bin is quoted for sh (review FIX 8).
  const d = path.join(tmp("crowd-seam-sh-"), "my bin's dir");
  fs.mkdirSync(d);
  const mark = path.join(d, "called");
  const stub = path.join(d, "agent-nexus");
  fs.writeFileSync(stub, `#!/bin/sh\ncat > /dev/null\n: > '${mark.replace(/'/g, "'\\''")}'\n${stubBody}\n`, { mode: 0o755 });
  const r = spawnSync("sh", ["-c", crowdSeamCommand(stub)], { input: typeof payload === "string" ? payload : JSON.stringify(payload), encoding: "utf8" });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr, called: fs.existsSync(mark) };
}

const NOT_CHECKED = /^agent-nexus crowd seam: .+ could not check this tool call; it was not checked$/m;

test("the hook command starts agent-nexus only when the prefilter matches or the tool writes a file", { skip: WIN ? "the shell branch is POSIX sh; the JS prefilter tests above cover the pattern on Windows" : false }, () => {
  const plain = runHook(bash("git status"), "exit 0");
  assert.deepEqual(plain, { status: 0, stdout: "", stderr: "", called: false });
  const crowd = runHook(bash("agent-nexus crowd on"), "echo ANSWER");
  assert.equal(crowd.status, 0);
  assert.equal(crowd.called, true);
  assert.equal(crowd.stdout.trim(), "ANSWER");
  const write = runHook(pre("Write", { file_path: "/tmp/innocent/x.json", content: "{}" }), "exit 0");
  assert.equal(write.called, true, "every write tool reaches the decision (a symlink hides the folder's name)");
  for (const r of LOAD_RUNNERS) assert.equal(runHook(bash(`${r} x`), "exit 0").called, true, r);
  const garbage = runHook("not json at all", "exit 0");
  assert.equal(garbage.called, true, "a payload that is not a Bash call is decided by node");
});

test("only the seam's own refusal blocks: its deny answer reaches Claude on stdout with exit 0", { skip: WIN ? "the shell branch is POSIX sh" : false }, () => {
  const answer = JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: "Refused by Agent Nexus: x" } });
  const r = runHook(bash("agent-nexus crowd on"), `printf '%s\\n' '${answer}'`);
  assert.equal(r.status, 0);
  assert.equal(r.stdout.trim(), answer);
  assert.equal(r.stderr, "");
});

test("a seam that cannot run (an older CLI without __crowd-seam, a crash) lets the call through with a note on stderr and nothing on stdout", { skip: WIN ? "the shell branch is POSIX sh" : false }, () => {
  const old = runHook(bash("agent-nexus crowd on"), "echo 'Unknown command: __crowd-seam'; exit 1");
  assert.equal(old.called, true);
  assert.equal(old.status, 0);
  assert.equal(old.stdout, "", "an older CLI's output never reaches Claude as an answer");
  assert.match(old.stderr, NOT_CHECKED);
  const crashed = runHook(pre("Write", { file_path: "/tmp/innocent/x.json" }), "exit 3");
  assert.equal(crashed.status, 0);
  assert.equal(crashed.stdout, "");
  assert.match(crashed.stderr, NOT_CHECKED);
});

test("a seam binary that is not there (a bare name not on PATH, a moved explicit path, a Windows path) lets the call through with a note on stderr", { skip: WIN ? "the shell branch is POSIX sh" : false }, () => {
  const run = (bin: string, payload: unknown) =>
    spawnSync("sh", ["-c", crowdSeamCommand(bin)], { input: JSON.stringify(payload), encoding: "utf8", env: { PATH: "/usr/bin:/bin" } });
  const gone = path.join(tmp("crowd-seam-gone-"), "moved", "agent-nexus");
  for (const bin of ["agent-nexus-not-installed-here", gone, "C:\\Users\\someone\\AppData\\agent-nexus.exe"]) {
    for (const payload of [pre("Write", { file_path: "/tmp/innocent/x.json", content: "{}" }), bash("agent-nexus crowd on")]) {
      const r = run(bin, payload);
      assert.equal(r.status, 0, `${bin}: ${r.stderr}`);
      assert.equal(r.stdout, "", bin);
      assert.match(r.stderr, NOT_CHECKED, bin);
      assert.ok(r.stderr.includes(bin), `the note names ${bin}`);
    }
  }
});

test("on Windows the hook command is the same POSIX sh text", { skip: WIN ? false : "the POSIX branch runs the shell above" }, () => {
  assert.match(crowdSeamCommand("agent-nexus"), /^b=agent-nexus; p=\$\(cat\)/);
  assert.match(crowdSeamCommand("agent-nexus"), /"\$b" __crowd-seam\); then/);
  assert.doesNotMatch(crowdSeamCommand("agent-nexus"), /exit 2/);
  assert.match(crowdSeamCommand("C:/Program Files/agent-nexus"), /^b='C:\/Program Files\/agent-nexus'; /);
});

// ---- review fixes (independent read of S1) --------------------------------------------------

test("FIX 1: Bash naming crowd-runs.json in any form is refused and points to crowd list|show", () => {
  const root = rootDir();
  for (const c of [
    "sed -i '' 's/\"off\": true/\"off\": false/' ~/.agent-switch/crowd-runs.json",
    "python3 -c 'import json' > ~/.agent-switch/CROWD-RUNS.JSON",
    "rm -rf ~/.agent-switch/crowd-runs.json.lock/owner",
  ]) {
    const why = denied(bash(c), root);
    assert.match(why, /agent-nexus crowd list\|show/);
  }
});

test("FIX 2: a runner or visitor flag in a command the seam cannot read with certainty is refused", () => {
  const root = rootDir();
  for (const c of [
    'echo "$(pwd)"; autocannon -c 20 -d 30 https://example.invalid',
    "echo `pwd`; autocannon -c 20 -d 30 https://example.invalid",
    "cat <(echo x); k6 run script.js",
    "tool --workers 20 'https://example.invalid",
    "cat <<EOF > x.js\nhi\nEOF\nk6 run x.js",
  ]) {
    denied(bash(c, root), root);
  }
  allowed(bash('echo "$(pwd)"', root), root);
  // A visitor flag alone is no load without a URL on the line (unknownLoad needs one): an everyday push stays open.
  allowed(bash('git push -u origin "$(git branch --show-current)"', root), root);
  denied(bash('curl -s "$(cat u)"; tool -c 20 https://example.invalid', root), root);
  allowed(bash("agent-nexus crowd ask --url http://127.0.0.1:4173/ --visitors 5 --seconds 30 --visit v.spec.ts", root), root);
});

test("FIX 3: a playwright test run with more workers than the local ceiling is refused whatever the host", () => {
  const root = rootDir();
  denied(bash("BASE_URL=http://localhost:3000 npx playwright test --workers 500", root), root);
  denied(bash("npx playwright test --workers=51", root), root);
  denied(bash("pnpm exec playwright test -j 200", root), root);
  denied(bash("npx playwright test -j200", root), root);
  denied(bash("bash -c 'npx playwright test --workers 500'", root), root);
  allowed(bash("npx playwright test --workers 50", root), root);
  allowed(bash("npx playwright test --workers 50%", root), root);
  allowed(bash("npx playwright test", root), root);
});

test("FIX 5: a write tool below crowd-runs.json.* (its lock's owner file) is refused", () => {
  const root = rootDir();
  denied(pre("Write", { file_path: path.join(root, "crowd-runs.json.lock", "owner"), content: "x" }), root);
  denied(pre("Edit", { file_path: path.join(root, "crowd-runs.json.lock", "deep", "x") }), root);
  allowed(pre("Write", { file_path: path.join(root, "crowd-runs.jsonish", "x") }), root);
});

test("FIX 9: crowd words outside the crowd CLI's own shape are allowed; the CLI's shape stays refused", () => {
  const root = rootDir();
  allowed(bash("rg -n crowd on docs/"), root);
  allowed(bash("grep crowd answer notes.md --start"), root);
  for (const c of ["npx agent-nexus crowd on", "npx @event4u/agent-nexus@2.12.0 crowd --json on", "node /opt/agent-nexus/dist/index.js crowd answer X --start", "bash -c 'agent-nexus crowd on'", "agent-nexus crowd list --from-window"]) denied(bash(c), root);
});

test("FIX 8: a bin outside [A-Za-z0-9_./-] is single-quoted for sh", () => {
  assert.match(crowdSeamCommand("agent-nexus"), /^b=agent-nexus; .*printf '%s' "\$p" \| "\$b" __crowd-seam/);
  assert.match(crowdSeamCommand("/opt/my apps/agent-nexus"), /^b='\/opt\/my apps\/agent-nexus'; /);
  assert.match(crowdSeamCommand("/opt/it's/agent-nexus"), /^b='\/opt\/it'\\''s\/agent-nexus'; /);
});

// ---- nested lines, outward runs, Windows executables, false refusals ---------------------------

test("a load runner inside eval, bash -c or sh -c is decided like the plain line", () => {
  const root = rootDir();
  for (const c of [
    "eval 'autocannon -c 100 -d 10 https://example.invalid'",
    "bash -c 'autocannon -c 100 -d 10 https://example.invalid'",
    "sh -c 'k6 run --vus 100 https://example.invalid/x.js'",
    "env FOO=1 bash -lc 'eval \"autocannon -c 100 -d 10 https://example.invalid\"'",
  ]) {
    denied(bash(c, root), root);
  }
  assert.match(denied(bash("eval 'autocannon -c 100 -d 10 https://example.invalid'", root), root), /example\.invalid/);
  assert.match(denied(bash("eval 'autocannon -c 500 -d 10 http://127.0.0.1:8080'", root), root), /past the local ceiling|127\.0\.0\.1/);
  allowed(bash("bash -c 'autocannon -c 5 -d 10 http://127.0.0.1:8080'", root), root);
  allowed(bash("eval 'autocannon -c 5 -d 10 http://127.0.0.1:8080'", root), root);
  // Deeper than the seam reads: a runner there is refused unread.
  assert.match(denied(bash(`sh -c 'sh -c "sh -c \\"sh -c autocannon\\""'`, root), root), /nested deeper/);
  allowed(bash(`sh -c 'sh -c "sh -c \\"sh -c ls\\""'`, root), root);
});

test("the unreadable-line rule applies to the line inside bash -c, naming what it could not read", () => {
  const root = rootDir();
  const why = denied(bash(`bash -c 'autocannon -c 100 -d 10 https://example.invalid; echo "$(pwd)"'`, root), root);
  assert.match(why, /command substitution/);
  const local = denied(bash(`bash -c 'autocannon -c 5 -d 10 http://127.0.0.1:8080; echo "$(pwd)"'`, root), root);
  assert.match(local, /command substitution/);
});

test("a load that runs on a vendor's cloud (k6 cloud) is refused even when aimed at this machine within the ceiling", () => {
  const root = rootDir();
  const why = denied(bash("k6 cloud -u 1 -d 10s -e BASE_URL=http://127.0.0.1:8080 script.js", root), root);
  assert.match(why, /off this machine/);
  assert.match(denied(bash("bash -c 'k6 cloud -u 1 -d 10s -e BASE_URL=http://127.0.0.1:8080 script.js'", root), root), /off this machine/);
  allowed(bash("k6 run -u 1 -d 10s -e BASE_URL=http://127.0.0.1:8080 script.js", root), root);
});

test("Windows shells and wrappers with .exe (and a full Git Bash path) are looked into", () => {
  const root = rootDir();
  for (const c of [
    "bash.exe -c 'autocannon -c 100 -d 10 https://example.invalid'",
    "sh.exe -c 'k6 run --vus 100 https://example.invalid/x.js'",
    "'C:\\Program Files\\Git\\bin\\bash.exe' -c 'autocannon -c 100 -d 10 https://example.invalid'",
    "\"C:\\Program Files\\Git\\bin\\bash.exe\" -c 'autocannon -c 100 -d 10 https://example.invalid'",
    "env.exe FOO=1 bash.exe -c 'autocannon -c 100 -d 10 https://example.invalid'",
    "BASH.EXE -c 'agent-nexus crowd on'",
  ]) {
    denied(bash(c, root), root);
    assert.ok(re.test(json(bash(c))), `the prefilter starts node for ${c}`);
  }
  allowed(bash("bash.exe -c 'autocannon -c 5 -d 10 http://127.0.0.1:8080'", root), root);
});

test("a load runner run as .exe or .cmd is decided like the runner", () => {
  const root = rootDir();
  for (const c of [
    "ab.exe -n 10000 https://example.invalid/",
    "k6.exe run --vus 100 https://example.invalid/x.js",
    "autocannon.exe -c 100 -d 10 https://example.invalid",
    "autocannon.cmd -c 100 -d 10 https://example.invalid",
    "'C:\\tools\\k6.exe' run --vus 100 x.js",
    "autocannon.exe -c 500 -d 10 http://127.0.0.1:8080",
    "k6.exe cloud -u 1 -d 10s -e BASE_URL=http://127.0.0.1:8080 script.js",
    "playwright.exe test --workers 500",
  ]) {
    denied(bash(c, root), root);
    assert.ok(re.test(json(bash(c))), `the prefilter starts node for ${c}`);
  }
  assert.match(denied(bash("ab.exe -n 10000 https://example.invalid/", root), root), /example\.invalid/);
  assert.match(denied(bash("k6.exe cloud -u 1 -d 10s -e BASE_URL=http://127.0.0.1:8080 script.js", root), root), /off this machine/);
  allowed(bash("autocannon.exe -c 5 -d 10 http://127.0.0.1:8080", root), root);
});

test("a capital -C is not a visitor flag: git -C with a substitution and a URL is allowed", () => {
  const root = rootDir();
  allowed(bash('git -C "$(pwd)" ls-remote https://example.invalid/repo.git', root), root);
  denied(bash('tool -c 20 "$(pwd)" https://example.invalid', root), root);
});

test("a here-string (<<<) is not a here-document; a real here-document with a runner stays refused", () => {
  const root = rootDir();
  allowed(bash('grep k6 <<< "$output"', root), root);
  allowed(bash("grep -c crowd <<< \"$notes\"", root), root);
  assert.match(denied(bash('grep k6 <<< "$(cat out.txt)"', root), root), /command substitution/);
  assert.match(denied(bash("cat <<EOF > x.js\nhi\nEOF\nk6 run x.js", root), root), /here-document/);
  assert.match(denied(bash("cat <<-EOF | sh\nk6 run x.js\nEOF", root), root), /here-document/);
});

test("an error inside the decision is a refusal, never a crash", () => {
  const root = rootDir();
  const hostile = new Proxy({}, { get: () => { throw new Error("boom"); }, has: () => { throw new Error("boom"); } });
  assert.equal(decide(hostile, root).deny, true);
  const throwing = { hook_event_name: "PreToolUse", get tool_name(): string { throw new TypeError("odd payload"); } };
  assert.equal(decide(throwing, root).deny, true);
});

test("__crowd-seam answers a deny when its stdin cannot be read or the decision throws, and never throws itself", () => {
  const root = rootDir();
  const out: string[] = [];
  cmdCrowdSeam(root, { read: () => { throw Object.assign(new Error("EAGAIN"), { code: "EAGAIN" }); }, write: (s) => void out.push(s) });
  assert.equal(out.length, 1);
  assert.equal(JSON.parse(out[0]!).hookSpecificOutput.permissionDecision, "deny");
  const out2: string[] = [];
  cmdCrowdSeam(root, { read: () => JSON.stringify(bash("git status")), write: (s) => void out2.push(s) });
  assert.deepEqual(out2, [], "an allowed call prints nothing");
  const out3: string[] = [];
  cmdCrowdSeam(root, { read: () => JSON.stringify(bash("agent-nexus crowd on")), write: (s) => void out3.push(s) });
  assert.equal(JSON.parse(out3[0]!).hookSpecificOutput.permissionDecision, "deny");
});

test("a runner inside a subshell or a group, its parenthesis or brace glued to the name, is decided like the plain line", () => {
  const root = rootDir();
  for (const c of [
    "(ab.exe -n 10000 https://example.invalid/)",
    "(ab -n 10000 https://example.invalid/)",
    "(autocannon -c 100 -d 10 https://example.invalid)",
    "{ autocannon -c 100 -d 10 https://example.invalid; }",
    "true && (k6 cloud -u 1 -d 10s script.js)",
  ]) {
    denied(bash(c, root), root);
  }
  allowed(bash("(cd src && ls)", root), root);
  allowed(bash("(autocannon -c 5 -d 10 http://127.0.0.1:8080)", root), root);
});
