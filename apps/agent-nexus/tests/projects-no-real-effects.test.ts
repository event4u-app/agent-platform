// road-to-projects-that-know-their-repositories AC8, the permanent half: none of this
// roadmap's tests can start a real agent, push to a real remote or open a real PR.
// The files are read as text (no build, CRLF-safe) and four shapes are refused:
//
//   process   a spawn/exec whose command is not git, node, sh, tmux, agent-config (a probe that must
//             find nothing) or this node
//             (a provider binary, gh, anything else)
//   agent     a test that calls `cmdRun`, `host start`, or runs the built CLI with `run` or
//             `host start` (all of which launch the agent binary) without pointing `binaryPaths` at a fake
//   push      a real `push` call in a file that sets up a remote on https:// , git@ or ssh://
//   pr        `gh pr create` in a file with no injected runner (`PrRunner`) to answer it
//
// Limits, stated plainly (a text scan cannot decide them):
//   - `pr` is satisfied by any mention of `PrRunner` in the file; it cannot tell that the `pr create`
//     call itself goes through that runner. A file that mentions a runner and also shells out to a
//     real `gh pr create` would pass. The process check still refuses `gh` as a command.
//   - `push` only sees a remote whose URL is a literal in the `remote add` call. A URL held in a
//     variable or built elsewhere is not seen; nothing here proves such a remote is local.
//   - `agent` is satisfied by any mention of `binaryPaths`, not by it being set for the call made.
//
// Each check is a pure function of one file's text; the sensitivity tests plant each
// violation in a copy and expect exactly that finding, and the clean shapes the real
// files use (local bare remote, in-memory runner, fake claude) stay silent.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const TESTS = path.dirname(fileURLToPath(import.meta.url));
const SRC_TESTS = path.resolve(TESTS, "../../tests");
const here = fs.existsSync(path.join(SRC_TESTS, "projects.test.ts")) ? SRC_TESTS : TESTS;

/** The test files this roadmap added or leans on for AC8 (its done lines). */
const FILES = [
  "projects.test.ts",
  "project-cli.test.ts",
  "project-resolve.test.ts",
  "project-offers.test.ts",
  "project-defaults.test.ts",
  "project-start.test.ts",
  "projects-without-ac.test.ts",
  "launch-reach.test.ts",
  "launch-reach-audit.test.ts",
  "launch-carry.test.ts",
  "approvals-reach.test.ts",
  "mcp-projects.test.ts",
  "project-git.test.ts",
  "checkouts.test.ts",
  "ship-set.test.ts",
  "tree-set.test.ts",
  "changes.test.ts",
  "diff-review.test.ts",
  "ship.test.ts",
  "ship-mcp.test.ts",
  "no-project-record.test.ts",
];

const ALLOWED_COMMANDS = new Set(['"git"', '"agent-config"', '"node"', '"sh"', '"tmux"', "process.execPath"]);
const CALL = /(?<![.\w])(spawnSync|execFileSync|execFile|execSync|spawn)\(\s*([^,)]+)/g;

type Finding = { check: "process" | "agent" | "push" | "pr"; detail: string };

export function scan(text: string): Finding[] {
  const out: Finding[] = [];
  for (const m of text.matchAll(CALL)) {
    const cmd = m[2].trim();
    if (!ALLOWED_COMMANDS.has(cmd)) out.push({ check: "process", detail: `${m[1]}(${cmd}` });
  }
  const launches = /\bcmdRun\(|"host",\s*"start"|host start|\[\s*CLI\s*,\s*"run"/.test(text.replace(/\/\/.*$/gm, ""));
  if (launches && !/binaryPaths/.test(text)) out.push({ check: "agent", detail: "starts the agent binary without binaryPaths pointing at a fake" });
  const nonLocalRemote = /"remote",\s*"add",\s*"[^"]+",\s*[`"](?:https?:\/\/|git@|ssh:\/\/)/.test(text);
  const realPush = /(?<![.\w])(?:git|g|execFileSync|spawnSync|spawn)\([^\n]*?,\s*"push"/.test(text);
  if (nonLocalRemote && realPush) out.push({ check: "push", detail: "a push call in a file whose remote is not local" });
  if (/"pr",\s*"create"/.test(text) && !/PrRunner/.test(text)) out.push({ check: "pr", detail: "gh pr create with no injected runner" });
  return out;
}

const read = (f: string) => fs.readFileSync(path.join(here, f), "utf8").replace(/\r\n/g, "\n");

test("AC8: every named test file exists and carries no real agent, push or PR", () => {
  for (const f of FILES) {
    assert.ok(fs.existsSync(path.join(here, f)), `${f}: not found (renamed? update the list)`);
    assert.deepEqual(scan(read(f)), [], f);
  }
});

test("AC8: the scan is not vacuous: it sees the spawns, the fake runner and the local bare remote the real files use", () => {
  const all = FILES.map(read).join("\n");
  assert.match(all, /spawnSync\("git"/);
  assert.match(all, /PrRunner/);
  assert.match(read("project-git.test.ts"), /"init", "-q", "--bare"/);
  assert.match(read("project-start.test.ts"), /binaryPaths/);
});

test("AC8 sensitivity: a provider binary, gh or an unknown command is refused", () => {
  for (const cmd of ['"claude"', '"codex"', '"agy"', '"antigravity"', '"gh"', "bin"]) {
    assert.deepEqual(scan(`spawnSync(${cmd}, ["x"]);`).map((f) => f.check), ["process"], cmd);
  }
  assert.deepEqual(scan('execFileSync("git", ["-C", d, "init"]); spawnSync(process.execPath, []); spawnSync("node", [CLI]);'), []);
  assert.deepEqual(scan("host.spawn(s.key); child.spawn(x)"), [], "a method named spawn is not a process start");
});

test("AC8 sensitivity: a run or host start without a fake binary is refused, with one it is not", () => {
  assert.deepEqual(scan('cmdRun("claude", "work", [], cwd, {});').map((f) => f.check), ["agent"]);
  assert.deepEqual(scan('spawnSync("node", [CLI, "host", "start", "work"]);').map((f) => f.check), ["agent"]);
  assert.deepEqual(scan('spawnSync(process.execPath, [CLI, "run", "work"]);').map((f) => f.check), ["agent"]);
  assert.deepEqual(scan('spawnSync(process.execPath, [CLI, "run", "work", "--no-worktree"], { cwd });').map((f) => f.check), ["agent"]);
  assert.deepEqual(scan('const bin = { binaryPaths: { claude: fake } }; spawnSync(process.execPath, [CLI, "run", "work"]);'), []);
  assert.deepEqual(scan('spawnSync(process.execPath, [CLI, "sessions", "--json"]);'), [], "a read-only command is not a launch");
  assert.deepEqual(scan('state.json = { binaryPaths: { claude: bin } }; cmdRun("claude", "work", [], cwd, {});'), []);
});

test("AC8 sensitivity: a push in a file with a remote on the network is refused; a local bare remote or a runner is not", () => {
  const net = 'git(r, "remote", "add", "origin", "https://github.com/o/r.git"); git(r, "push", "-q", "origin", "main");';
  assert.deepEqual(scan(net).map((f) => f.check), ["push"]);
  assert.deepEqual(scan(net.replace("https://github.com", "git@github.com:o").replace('"https://', '"git@')).map((f) => f.check), ["push"]);
  assert.deepEqual(scan('g(seed, "remote", "add", "origin", bare); g(seed, "push", "-q", "origin", "main");'), []);
  assert.deepEqual(scan('git(r, "remote", "add", "origin", `https://${host}/o/${name}.git`); if (args[0] === "push") return fake;'), []);
});

test("AC8 sensitivity: gh pr create needs the injected runner", () => {
  assert.deepEqual(scan('const args = ["pr", "create", "--fill"];').map((f) => f.check), ["pr"]);
  assert.deepEqual(scan('const run: PrRunner = (cmd, cwd, args) => ok; const args = ["pr", "create"];'), []);
});
