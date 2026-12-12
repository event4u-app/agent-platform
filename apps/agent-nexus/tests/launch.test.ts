import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { LAUNCH_PLAIN_EXIT, accountHoldingSession, envScript, launch, type LaunchDeps } from "../src/commands/launch.js";
import { ROOT, setDisabled } from "../src/profiles.js";
import type { HostedSession, StartOptions } from "../src/host/tmux-host.js";

const ID = "0755915b-4a83-438b-8ca5-0cffe5a5993d";

function fake(over: Partial<LaunchDeps> = {}) {
  const envDir = fs.mkdtempSync(path.join(os.tmpdir(), "asw-launch-"));
  const calls: { started: StartOptions[]; ended: string[]; closed: string[]; attached: string[][]; logs: string[]; envSeen: string[] } = { started: [], ended: [], closed: [], attached: [], logs: [], envSeen: [] };
  let dead: { dead: boolean; status: number | null } = { dead: true, status: 3 };
  const deps: LaunchDeps = {
    ctx: { enabled: true, platform: "darwin", tmux: true, stdinTty: true, stdoutTty: true, insideHost: false },
    cwd: "/w/app",
    env: { PATH: "/usr/bin:/opt/bin", PROJECT_TOKEN_NAME: "it's here", TMUX: "/tmp/tmux-1/default,1,0", TERM: "xterm-256color", CLAUDE_CONFIG_DIR: "/somewhere/else", AGENT_NEXUS_CHAT_SESSION: "claude/work/chat-1", PWD: "/w/app", "BAD-NAME": "x" },
    accountOfDir: (_p, dir) => (dir === "/as/claude/work/config" ? "work" : null),
    accountHolding: () => null,
    newestInFolder: () => null,
    configDir: (_p, a) => `/as/claude/${a}/config`,
    bin: () => "/bin/claude",
    extraArgs: () => [],
    extraEnv: () => ({ AGENT_CONFIG_HOME: "/ac" }),
    envDir,
    host: {
      start: (o) => {
        calls.started.push(o);
        if (o.envFile) calls.envSeen.push(fs.readFileSync(o.envFile, "utf8"), (fs.statSync(o.envFile).mode & 0o777).toString(8));
        return { key: `${o.provider}/${o.account}/${o.sessionId ?? "new-id"}`, provider: o.provider, account: o.account, sessionId: o.sessionId ?? "new-id", window: "@7", cwd: o.cwd, startedAt: "t" } satisfies HostedSession;
      },
      view: (key, viewer) => [`attach ${key} ${viewer}`],
      paneState: () => dead,
      closeView: (v) => void calls.closed.push(v),
      end: (k) => void calls.ended.push(k),
    },
    attach: async (argv, watch) => {
      calls.attached.push(argv);
      return watch() ? "ended" : "detached";
    },
    log: (m) => void calls.logs.push(m),
    ...over,
  };
  return { deps, calls, envDir, setDead: (d: typeof dead) => void (dead = d) };
}

test("a hosted start: routed account, the shell's own environment, this terminal as its view; the program's end ends it", async () => {
  const { deps, calls, envDir } = fake();
  const code = await launch("claude", "/as/claude/work/config", ["--model", "opus", "fix it"], deps);
  assert.equal(code, 3);
  const o = calls.started[0];
  assert.equal(o.account, "work");
  assert.equal(o.configDir, "/as/claude/work/config");
  assert.equal(o.cwd, "/w/app");
  assert.deepEqual(o.args, ["--model", "opus", "fix it"]);
  assert.deepEqual(o.env, { AGENT_CONFIG_HOME: "/ac" });
  const [script, mode] = calls.envSeen;
  // Windows has no POSIX modes (and never hosts a terminal start); everywhere else only the owner reads it.
  if (process.platform !== "win32") assert.equal(mode, "600");
  assert.match(script, /^export PATH='\/usr\/bin:\/opt\/bin'$/m);
  assert.match(script, /^export PROJECT_TOKEN_NAME='it'\\''s here'$/m);
  // The host's own variables and the outer terminal's are not carried over; nor a chat's session (started from inside a chat).
  for (const k of ["TMUX", "TERM", "CLAUDE_CONFIG_DIR", "AGENT_NEXUS_CHAT_SESSION", "PWD", "BAD-NAME", "AGENT_CONFIG_HOME"]) assert.doesNotMatch(script, new RegExp(`^export ${k}=`, "m"), k);
  assert.equal(calls.attached.length, 1);
  assert.deepEqual(calls.ended, ["claude/work/new-id"]);
  assert.equal(calls.closed.length, 1);
  assert.deepEqual(fs.readdirSync(envDir), [], "the window removes its env file; a test host does not, so launch must not leave one behind either");
});

test("detaching leaves it running and says how to come back", async () => {
  const { deps, calls, setDead } = fake();
  setDead({ dead: false, status: null });
  assert.equal(await launch("claude", "/as/claude/work/config", [], deps), 0);
  assert.deepEqual(calls.ended, []);
  assert.match(calls.logs.join("\n"), /agent-nexus host attach claude\/work\/new-id/);
});

test("a resume keeps its id and goes to the account that holds the transcript; -c resumes the folder's newest", async () => {
  const a = fake({ accountHolding: (_p, id) => (id === ID ? "side" : null) });
  await launch("claude", "/as/claude/work/config", ["--resume", ID], a.deps);
  assert.equal(a.calls.started[0].account, "side");
  assert.equal(a.calls.started[0].sessionId, ID);
  assert.deepEqual(a.calls.started[0].args, ["--resume", ID]);

  const b = fake({ newestInFolder: (_p, acct, cwd) => (acct === "work" && cwd === "/w/app" ? ID : null) });
  await launch("claude", "/as/claude/work/config", ["-c"], b.deps);
  assert.equal(b.calls.started[0].sessionId, ID);
  assert.deepEqual(b.calls.started[0].args, ["--resume", ID]);

  const c = fake();
  await launch("claude", "/as/claude/work/config", ["--continue"], c.deps);
  assert.equal(c.calls.started[0].sessionId, undefined, "nothing to continue: a new session");
  assert.deepEqual(c.calls.started[0].args, []);
});

test("a resume stays on the routed account when that one holds the session too (one history shared by two profiles)", async () => {
  const both = new Set(["work", "side"]);
  const a = fake({ accountHolding: (_p, id, prefer) => (id !== ID ? null : prefer && both.has(prefer) ? prefer : "side") });
  await launch("claude", "/as/claude/work/config", ["--resume", ID], a.deps);
  assert.equal(a.calls.started[0].account, "work");
});

// The real holder lookup, over profiles in the test's own state folder: a holder that cannot
// take the start (disabled, signed out) is no holder, so launch keeps the account `dir` chose.
test("the real holder lookup skips a disabled or signed-out holder; launch then stays on dir's account", async () => {
  const cfg = (n: string) => path.join(ROOT, "claude", n, "config");
  const signIn = (n: string, on: boolean) => {
    fs.mkdirSync(cfg(n), { recursive: true });
    fs.writeFileSync(path.join(cfg(n), ".claude.json"), JSON.stringify(on ? { oauthAccount: { emailAddress: `${n}@example.com` } } : {}));
  };
  signIn("hold-a", true);
  signIn("hold-b", true);
  const project = path.join(cfg("hold-b"), "projects", "-w-app");
  fs.mkdirSync(project, { recursive: true });
  fs.writeFileSync(path.join(project, `${ID}.jsonl`), "{}\n");
  assert.equal(accountHoldingSession("claude", ID, "hold-a"), "hold-b", "a usable holder is found");

  setDisabled("claude", "hold-b", true);
  assert.equal(accountHoldingSession("claude", ID, "hold-a"), null, "disabled");
  const { deps, calls } = fake({ accountOfDir: () => "hold-a", accountHolding: accountHoldingSession });
  await launch("claude", cfg("hold-a"), ["--resume", ID], deps);
  assert.equal(calls.started[0].account, "hold-a");

  setDisabled("claude", "hold-b", false);
  signIn("hold-b", false);
  assert.equal(accountHoldingSession("claude", ID, "hold-a"), null, "signed out");
  signIn("hold-b", true);
  fs.mkdirSync(path.join(cfg("hold-a"), "projects", "-w-app"), { recursive: true });
  fs.writeFileSync(path.join(cfg("hold-a"), "projects", "-w-app", `${ID}.jsonl`), "{}\n");
  assert.equal(accountHoldingSession("claude", ID, "hold-a"), "hold-a", "the preferred account stays when it holds the session too");
  assert.equal(accountHoldingSession("codex", ID, "hold-a"), null, "only Claude is looked up");
});

test("a plain plan, an unknown config dir or a failed start fall back to the plain start and leave nothing behind", async () => {
  const off = fake();
  off.deps.ctx = { ...off.deps.ctx, enabled: false };
  assert.equal(await launch("claude", "/as/claude/work/config", [], off.deps), LAUNCH_PLAIN_EXIT);
  assert.equal(off.calls.started.length, 0);

  const unknown = fake();
  assert.equal(await launch("claude", "/elsewhere", [], unknown.deps), LAUNCH_PLAIN_EXIT);
  assert.equal(unknown.calls.started.length, 0);

  const failing = fake();
  failing.deps.host.start = () => {
    throw new Error("tmux could not start the session: boom");
  };
  assert.equal(await launch("claude", "/as/claude/work/config", [], failing.deps), LAUNCH_PLAIN_EXIT);
  assert.deepEqual(fs.readdirSync(failing.envDir), []);
  assert.match(failing.calls.logs.join("\n"), /boom/);
  assert.equal(failing.calls.attached.length, 0);
});

test("envScript quotes every value for sh and drops names a shell cannot take", () => {
  const s = envScript({ A: "x y", B: "$(rm -rf ~)", C: "line1\nline2", "D-E": "no", _: "/usr/bin/env", F: undefined }, new Set());
  assert.equal(s, "export A='x y'\nexport B='$(rm -rf ~)'\nexport C='line1\nline2'\n");
});

test("a claude typed into a terminal is never moved: with the repository default on, it starts in its own folder, no tree (ADR-012 3, W13)", async () => {
  const { execFileSync } = await import("node:child_process");
  const { setTreeDefault, repoKey } = await import("../src/worktree-default.js");
  const repo = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "asw-launch-repo-")));
  execFileSync("git", ["-C", repo, "init", "-q"]);
  setTreeDefault("on", { repo: repoKey(repo)! });
  const { deps, calls } = fake({ cwd: repo });
  await launch("claude", "/as/claude/work/config", ["fix it"], deps);
  assert.equal(calls.started[0]!.cwd, repo);
  assert.equal(fs.existsSync(path.join(repo, ".worktrees")), false);
});

test("a hosted start names the folder's environment and never carries another session's from the outer shell (environments 5.1)", async () => {
  const seen: string[] = [];
  const { deps, calls } = fake({
    env: { PATH: "/usr/bin", AGENT_NEXUS_ENVIRONMENT: "other.env", AGENT_NEXUS_ENVIRONMENT_URL: "http://127.0.0.1:1/", AGENT_NEXUS_ENVIRONMENT_STATUS: "x" },
    sessionEnvironment: (cwd) => (seen.push(cwd), { AGENT_NEXUS_ENVIRONMENT: "shop.feat-a", AGENT_NEXUS_ENVIRONMENT_URL: "http://127.0.0.1:47101/", AGENT_NEXUS_ENVIRONMENT_STATUS: "agent-environment status shop.feat-a --json" }),
  });
  await launch("claude", "/as/claude/work/config", ["fix it"], deps);
  assert.deepEqual(seen, ["/w/app"]);
  assert.equal(calls.started[0].env?.AGENT_NEXUS_ENVIRONMENT, "shop.feat-a");
  const [script] = calls.envSeen;
  for (const k of ["AGENT_NEXUS_ENVIRONMENT", "AGENT_NEXUS_ENVIRONMENT_URL", "AGENT_NEXUS_ENVIRONMENT_STATUS"]) assert.doesNotMatch(script, new RegExp(`^export ${k}=`, "m"), k);
  // Without the dependency (the setting's reader absent): still never carried.
  const plain = fake({ env: { PATH: "/usr/bin", AGENT_NEXUS_ENVIRONMENT: "other.env" } });
  await launch("claude", "/as/claude/work/config", ["fix it"], plain.deps);
  assert.doesNotMatch(plain.calls.envSeen[0], /^export AGENT_NEXUS_ENVIRONMENT=/m);
});

test("the real terminal start reads the folder's environment (environments 5.1 wiring)", async () => {
  const { realLaunchDeps } = await import("../src/commands/launch.js");
  const d = realLaunchDeps();
  assert.equal(typeof d.sessionEnvironment, "function");
  // The setting ships off: every key is present and empty, so a window never keeps an inherited value.
  assert.deepEqual(d.sessionEnvironment!(d.cwd), { AGENT_NEXUS_ENVIRONMENT: "", AGENT_NEXUS_ENVIRONMENT_URL: "", AGENT_NEXUS_ENVIRONMENT_STATUS: "" });
});
