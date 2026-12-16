// road-to-projects-that-know-their-repositories 2.3 (probe 0.2): Claude drops added folders on resume, so
// each continuation route passes the session's recorded reach again — `agent-nexus resume <id>`, a takeover,
// `run -p -r` and `host adopt` — leaving out a reached folder that is gone by now. Codex never gets
// `--add-dir`, whatever its record says. Built CLI, temp homes and fake agents that log their argv only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

import { TmuxHost } from "../src/host/tmux-host.js";
import { LaunchWriter } from "../src/launches.js";
import { encodeProjectDir } from "../src/sessions.js";
import { openDriver, StoreUnavailable } from "../src/store/driver.js";
import { storeFile } from "../src/store/store.js";

const CLI = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../dist/index.js");
const built = fs.existsSync(CLI) ? false : "run `npm run build` first (dist/index.js missing)";
const noStore = await openDriver(":memory:").then(
  (d) => (d.close(), false as const),
  (e) => (e instanceof StoreUnavailable ? e.message : (() => { throw e; })()),
);
// No `.cmd` shim either: the CLI spawns the agent binary without a shell, and Node refuses to start a `.cmd` that way.
const noShebang = process.platform === "win32" ? "the fake agents are scripts with a shebang" : false;
const skip = built || noStore || noShebang;
const noTmux = TmuxHost.available() ? false : "tmux is not installed here";

const SID = "5e5e5e5e-0000-4000-8000-00000000aa01";
const CID = "5e5e5e5e-0000-4000-8000-00000000cc01";

interface Ran { tool: string; argv: string[] }

function world() {
  const home = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "asw-routes-")));
  const work = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "asw-routes-w-")));
  const [api, web, gone] = ["api", "web", "gone"].map((d) => path.join(work, d)) as [string, string, string];
  fs.mkdirSync(api);
  fs.mkdirSync(web);
  const log = path.join(home, "ran.jsonl");
  const fake = (tool: string) => {
    const bin = path.join(home, `fake-${tool}.mjs`);
    fs.writeFileSync(bin, `#!${process.execPath}\nimport * as fs from "node:fs";\nif (process.argv[2] === "plugin") process.exit(0);\nfs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({ tool: ${JSON.stringify(tool)}, argv: process.argv.slice(2) }) + "\\n");\n`, { mode: 0o755 });
    return bin;
  };
  for (const [provider, account] of [["claude", "work"], ["claude", "side"], ["codex", "work"], ["codex", "side"]] as const) {
    const cfg = path.join(home, provider, account, "config");
    fs.mkdirSync(cfg, { recursive: true });
    // Signed in, as `login` leaves it: an account without an identity refuses to resume.
    if (provider === "claude") {
      fs.writeFileSync(path.join(cfg, ".claude.json"), JSON.stringify({ hasCompletedOnboarding: true, oauthAccount: { emailAddress: `${account}@example.com`, organizationUuid: "org-1" } }));
      fs.writeFileSync(path.join(cfg, ".credentials.json"), '{"claudeAiOauth":{"accessToken":"t","refreshToken":"r","expiresAt":4102444800000}}');
    } else {
      const idToken = `x.${Buffer.from(JSON.stringify({ email: `${account}@example.com` })).toString("base64url")}.y`;
      fs.writeFileSync(path.join(cfg, "auth.json"), JSON.stringify({ tokens: { access_token: "t", refresh_token: "r", id_token: idToken } }));
    }
  }
  fs.writeFileSync(path.join(home, "state.json"), JSON.stringify({ active: {}, binaryPaths: { claude: fake("claude"), codex: fake("codex") } }));
  // The Claude session, held by claude/work, started in api.
  const proj = path.join(home, "claude", "work", "config", "projects", encodeProjectDir(api));
  fs.mkdirSync(proj, { recursive: true });
  fs.writeFileSync(path.join(proj, `${SID}.jsonl`), `${JSON.stringify({ cwd: api, sessionId: SID, type: "user", message: { role: "user", content: "hi" } })}\n`);
  // The Codex session, held by codex/work, started in api.
  const day = path.join(home, "codex", "work", "config", "sessions", "2026", "12", "16");
  fs.mkdirSync(day, { recursive: true });
  fs.writeFileSync(path.join(day, `rollout-2026-12-16T02-00-00-${CID}.jsonl`), `${JSON.stringify({ type: "session_meta", id: CID, payload: { id: CID, cwd: api } })}\n`);
  // Both launch records reach api, web and a folder that is gone by now.
  const reach = { projectId: "p-1", projectRevision: 1, reach: [api, web, gone] };
  const at = new Date().toISOString();
  new LaunchWriter(storeFile(home), { id: "l-claude", provider: "claude", account: "work", sessionId: SID, origin: "as-terminal", cwd: api, startedAt: at, reach }).write({});
  new LaunchWriter(storeFile(home), { id: "l-codex", provider: "codex", account: "work", sessionId: CID, origin: "as-terminal", cwd: api, startedAt: at, reach }).write({});
  const env = { ...process.env, AGENT_SWITCH_HOME: home, HOME: home, USERPROFILE: home, NO_COLOR: "1" } as NodeJS.ProcessEnv;
  for (const k of ["AGENT_SWITCH_HOST_PANE", "AGENT_NEXUS_REACH", "TMUX"]) delete env[k];
  const cli = (args: string[], extra: Record<string, string> = {}) => spawnSync(process.execPath, [CLI, ...args], { cwd: api, env: { ...env, ...extra }, encoding: "utf8", timeout: 30_000, input: "" });
  const ran = (): Ran[] => (fs.existsSync(log) ? fs.readFileSync(log, "utf8").split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l) as Ran) : []);
  const waitRan = (n: number): Ran[] => {
    const until = Date.now() + 10_000;
    while (ran().length < n && Date.now() < until) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
    return ran();
  };
  return { home, api, web, gone, cli, ran, waitRan };
}

const addDirs = (argv: readonly string[]) => argv.flatMap((a, i) => (a === "--add-dir" && argv[i + 1] !== undefined ? [argv[i + 1]!] : []));
const lastOf = (rows: Ran[], tool: string) => rows.filter((r) => r.tool === tool).at(-1);
// Codex resumes through its `resume` subcommand, options allowed before the id (`resume [opts] <id>`, `exec … resume <id> -`).
const resumesWith = (argv: readonly string[], id: string) => argv.includes("resume") && argv.indexOf("resume") < argv.indexOf(id);

test("route `agent-nexus resume <id>`: Claude gets the recorded reach again, without the gone folder; Codex none", { skip }, () => {
  const w = world();
  const r = w.cli(["resume", SID]);
  const claude = lastOf(w.ran(), "claude");
  assert.ok(claude, `claude ran: ${r.stderr}`);
  assert.ok(claude.argv.includes("--resume"));
  assert.deepEqual(addDirs(claude.argv), [w.web]);
  const c = w.cli(["resume", CID, "--provider", "codex"]);
  const codex = lastOf(w.ran(), "codex");
  assert.ok(codex, `codex ran: ${c.stderr}`);
  assert.ok(resumesWith(codex.argv, CID), codex.argv.join(" "));
  assert.deepEqual(addDirs(codex.argv), []);
});

test("route takeover: the moved Claude session's resume carries its source's recorded reach, without the gone folder; Codex none", { skip }, () => {
  const w = world();
  const r = w.cli(["takeover", SID, "--from", "work", "--to", "side", "--print-only", "--json"]);
  assert.equal(r.status, 0, r.stderr);
  const cmd = String(JSON.parse(r.stdout).resumeCommand);
  assert.match(cmd, new RegExp(`--resume ${SID}`));
  assert.equal((cmd.match(/--add-dir/g) ?? []).length, 1, cmd);
  assert.ok(cmd.includes(`--add-dir ${w.web}`), cmd);
  assert.ok(!cmd.includes(w.gone), cmd);
  const c = w.cli(["takeover", CID, "--provider", "codex", "--from", "work", "--to", "side", "--print-only", "--json"]);
  assert.equal(c.status, 0, c.stderr);
  const codexCmd = JSON.parse(c.stdout).resumeCommand;
  assert.equal(typeof codexCmd, "string", c.stdout);
  assert.match(codexCmd, new RegExp(`--provider codex -- resume ${CID}`));
  assert.doesNotMatch(codexCmd, /--add-dir/);
});

test("route `run -p -r`: the headless Claude turn gets the recorded reach again, without the gone folder; Codex none", { skip }, () => {
  const w = world();
  const r = w.cli(["run", "-p", "go on", "-r", SID]);
  const claude = lastOf(w.ran(), "claude");
  assert.ok(claude, `claude ran: ${r.stderr}`);
  assert.ok(claude.argv.includes("--resume"));
  assert.deepEqual(addDirs(claude.argv), [w.web]);
  const c = w.cli(["run", "-p", "go on", "-r", CID]);
  const codex = lastOf(w.ran(), "codex");
  assert.ok(codex, `codex ran: ${c.stderr}`);
  assert.ok(resumesWith(codex.argv, CID), codex.argv.join(" "));
  assert.deepEqual(addDirs(codex.argv), []);
});

test("route `host adopt`: the hosted Claude window gets the recorded reach again, without the gone folder; Codex none", { skip: skip || noTmux }, () => {
  const w = world();
  const socket = `as-routes-${process.pid}`;
  try {
    const r = w.cli(["host", "adopt", `claude/work/${SID}`, "--json"], { AGENT_SWITCH_HOST_SOCKET: socket });
    assert.equal(r.status, 0, r.stderr);
    const claude = lastOf(w.waitRan(1), "claude");
    assert.ok(claude, "the hosted claude ran");
    assert.ok(claude.argv.includes("--resume"));
    assert.deepEqual(addDirs(claude.argv), [w.web]);
    const c = w.cli(["host", "adopt", `codex/work/${CID}`, "--json"], { AGENT_SWITCH_HOST_SOCKET: socket });
    assert.equal(c.status, 0, c.stderr);
    const codex = lastOf(w.waitRan(2), "codex");
    assert.ok(codex, "the hosted codex ran");
    assert.ok(resumesWith(codex.argv, CID), codex.argv.join(" "));
    assert.deepEqual(addDirs(codex.argv), []);
  } finally {
    spawnSync("tmux", ["-L", socket, "kill-server"]);
  }
});
