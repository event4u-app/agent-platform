import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

import { encodeProjectDir } from "../src/sessions.js";
import { shellenvScript } from "../src/shellenv.js";

// A resumed session has to start on the account that holds it (roadmap G1):
// `claude --resume <id>` through the shell wrapper, `exec`, and the plain
// `agent-nexus resume <id>` a tool can use as its resume command. Over the
// BUILT CLI, in a throw-away home; no real provider binary ever starts.
const CLI = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../dist/index.js");
const gate = { skip: fs.existsSync(CLI) ? false : "run `npm run build` first (dist/index.js missing)" };
const posixGate = { skip: gate.skip || (process.platform === "win32" ? "stub binaries are POSIX shell scripts" : false) };

const ID = "0d6b5a8e-1c2f-4b7a-9e3d-5f6a7b8c9d0e";
const OTHER = "9f8e7d6c-5b4a-4321-8fed-cba987654321";

interface Fixture {
  home: string;
  cwd: string;
  stubLog: string;
  run(args: string[], env?: NodeJS.ProcessEnv): { stdout: string; stderr: string; status: number | null };
  cfg(provider: string, name: string): string;
  done(): void;
}

function fixture(): Fixture {
  const home = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "anx-pin-")));
  const cwd = path.join(home, "proj");
  fs.mkdirSync(cwd);
  const stubDir = path.join(home, "stub-bin");
  fs.mkdirSync(stubDir);
  const stubLog = path.join(home, "stub.log");
  // Records each start (never the `--version` probe): binary, args, the env var it got, and its folder.
  for (const [bin, envVar] of [["claude", "CLAUDE_CONFIG_DIR"], ["codex", "CODEX_HOME"]]) {
    fs.writeFileSync(
      path.join(stubDir, bin),
      `#!/bin/sh\n[ "$1" = "--version" ] && exit 0\nprintf '%s|%s|%s|%s\\n' "${bin}" "$*" "$${envVar}" "$(pwd -P)" >> '${stubLog}'\nexit 0\n`,
      { mode: 0o755 },
    );
  }
  const base: NodeJS.ProcessEnv = { ...process.env };
  for (const k of ["CLAUDE_CONFIG_DIR", "CODEX_HOME", "AGENT_SWITCH_ALLOW_DUPLICATE", "AGENT_SWITCH_HOST_PANE"]) delete base[k];
  const pathKey = Object.keys(base).find((k) => k.toLowerCase() === "path") ?? "PATH";
  base[pathKey] = `${stubDir}${path.delimiter}${base[pathKey] ?? ""}`;
  const cfg = (provider: string, name: string) => path.join(home, provider, name, "config");
  return {
    home,
    cwd,
    stubLog,
    cfg,
    run(args, env = {}) {
      const res = spawnSync("node", [CLI, ...args], {
        cwd,
        env: { ...base, AGENT_SWITCH_HOME: home, HOME: home, USERPROFILE: home, NO_COLOR: "1", ...env },
        encoding: "utf8",
      });
      return { stdout: res.stdout, stderr: res.stderr, status: res.status };
    },
    done: () => fs.rmSync(home, { recursive: true, force: true }),
  };
}

/** A profile; signed in unless `signedIn` is false. */
function profile(f: Fixture, provider: "claude" | "codex", name: string, signedIn = true): void {
  const dir = f.cfg(provider, name);
  fs.mkdirSync(dir, { recursive: true });
  if (provider === "claude") {
    fs.writeFileSync(path.join(dir, ".claude.json"), JSON.stringify(signedIn ? { oauthAccount: { emailAddress: `${name}@example.com` } } : {}));
  } else {
    fs.writeFileSync(path.join(dir, "auth.json"), JSON.stringify(signedIn ? { tokens: { account_id: `acct-${name}` } } : {}));
  }
}

function claudeTranscript(f: Fixture, name: string, id: string, mtimeSec?: number, folder = f.cwd): void {
  const dir = path.join(f.cfg("claude", name), "projects", encodeProjectDir(folder));
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${id}.jsonl`);
  fs.writeFileSync(file, JSON.stringify({ type: "user", cwd: folder, message: { role: "user", content: "hi" } }) + "\n");
  if (mtimeSec !== undefined) fs.utimesSync(file, mtimeSec, mtimeSec);
}

function codexRollout(f: Fixture, name: string, id: string): void {
  const dir = path.join(f.cfg("codex", name), "sessions", "2026", "12", "01");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `rollout-2026-12-01T10-00-00-${id}.jsonl`), "{}\n");
}

/** Two signed-in Claude profiles, a folder rule to `a`, a session on `b`. */
function ruledToA(): Fixture {
  const f = fixture();
  profile(f, "claude", "a");
  profile(f, "claude", "b");
  assert.equal(f.run(["use", "a"]).status, 0);
  assert.equal(f.run(["map", "a", f.cwd]).status, 0);
  claudeTranscript(f, "b", ID);
  return f;
}

const picks = (f: Fixture) =>
  fs.existsSync(path.join(f.home, "picks.jsonl"))
    ? fs.readFileSync(path.join(f.home, "picks.jsonl"), "utf8").split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l))
    : [];

const stubCalls = (f: Fixture) => (fs.existsSync(f.stubLog) ? fs.readFileSync(f.stubLog, "utf8").split(/\r?\n/).filter(Boolean) : []);

// ---------- P1.1: `dir` with the wrapped command line ----------------------------

test("`dir -- --resume <id>`: the session's account wins over the folder rule, and says so", gate, () => {
  const f = ruledToA();
  try {
    const r = f.run(["dir", "--provider", "claude", "--guard", "--", "--resume", ID]);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout.trim(), f.cfg("claude", "b"));
    const lines = r.stderr.split(/\r?\n/).filter((l) => l.includes(ID));
    assert.equal(lines.length, 1, `one line on stderr names the session: ${r.stderr}`);
    assert.match(lines[0], /claude\/b/);
    assert.match(lines[0], /folder rule .*claude\/a/, "it names the rule it overrode");
    const last = picks(f).at(-1);
    assert.equal(last.chosen, "claude/b");
    assert.ok(last.why.some((w: string) => w.includes(ID)), "the pick ledger names the session");
  } finally {
    f.done();
  }
});

test("`dir -- -r <id>` resumes on the session's account too", gate, () => {
  const f = ruledToA();
  try {
    const r = f.run(["dir", "--provider", "claude", "--guard", "--", "-r", ID, "--model", "opus"]);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout.trim(), f.cfg("claude", "b"));
  } finally {
    f.done();
  }
});

test("`dir -- --continue` / `-c` goes to the profile with the newest transcript for this folder", gate, () => {
  const f = fixture();
  try {
    profile(f, "claude", "a");
    profile(f, "claude", "b");
    f.run(["use", "a"]);
    f.run(["map", "a", f.cwd]);
    claudeTranscript(f, "a", OTHER, 1_700_000_000);
    claudeTranscript(f, "b", ID, 1_700_000_500);
    claudeTranscript(f, "a", "11111111-2222-4333-8444-555555555555", 1_700_009_999, path.join(f.home, "elsewhere"));
    for (const flag of ["--continue", "-c"]) {
      const r = f.run(["dir", "--provider", "claude", "--guard", "--", flag]);
      assert.equal(r.status, 0, r.stderr);
      assert.equal(r.stdout.trim(), f.cfg("claude", "b"), flag);
      assert.match(r.stderr, /newest claude session for this folder lives on claude\/b/i);
    }
  } finally {
    f.done();
  }
});

test("`dir --provider codex -- resume <id>` starts on the Codex account that holds the rollout", gate, () => {
  const f = fixture();
  try {
    profile(f, "codex", "a");
    profile(f, "codex", "b");
    f.run(["use", "a", "--provider", "codex"]);
    f.run(["map", "--provider", "codex", "a", f.cwd]);
    codexRollout(f, "b", ID);
    const r = f.run(["dir", "--provider", "codex", "--guard", "--", "resume", ID]);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout.trim(), f.cfg("codex", "b"));
    assert.match(r.stderr, new RegExp(`${ID}.*codex/b`));
  } finally {
    f.done();
  }
});

test("an id no profile holds routes as today, with today's exit code", gate, () => {
  const f = ruledToA();
  try {
    const plain = f.run(["dir", "--provider", "claude", "--guard"]);
    const r = f.run(["dir", "--provider", "claude", "--guard", "--", "--resume", OTHER]);
    assert.equal(r.status, plain.status);
    assert.equal(r.stdout, plain.stdout);
    assert.equal(r.stdout.trim(), f.cfg("claude", "a"));
    assert.doesNotMatch(r.stderr, new RegExp(OTHER));
  } finally {
    f.done();
  }
});

test("a session pin is not refused by a folder rule that cannot be served", gate, () => {
  const f = ruledToA();
  try {
    f.run(["disable", "a"]);
    assert.equal(f.run(["dir", "--provider", "claude", "--guard"]).status, 86, "the rule refuses a plain start");
    const r = f.run(["dir", "--provider", "claude", "--guard", "--", "--resume", ID]);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout.trim(), f.cfg("claude", "b"));
  } finally {
    f.done();
  }
});

test("a signed-out holder is named with the sign-in hint, and the start routes as today", gate, () => {
  const f = ruledToA();
  try {
    profile(f, "claude", "b", false);
    const r = f.run(["dir", "--provider", "claude", "--guard", "--", "--resume", ID]);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout.trim(), f.cfg("claude", "a"));
    assert.match(r.stderr, new RegExp(`${ID}.*claude/b.*signed out.*agent-nexus login b`));
  } finally {
    f.done();
  }
});

test("`dir --json -- --resume <id>` carries the session and its reason", gate, () => {
  const f = ruledToA();
  try {
    const r = f.run(["dir", "--provider", "claude", "--json", "--", "--resume", ID]);
    assert.equal(r.status, 0, r.stderr);
    const j = JSON.parse(r.stdout);
    assert.equal(j.profile, "claude/b");
    assert.equal(j.configDir, f.cfg("claude", "b"));
    assert.equal(j.session.id, ID);
    assert.equal(j.session.profile, "claude/b");
    assert.match(j.session.reason, /claude\/b/);
    assert.match(j.session.overrides, /claude\/a/);
  } finally {
    f.done();
  }
});

test("a config dir the caller set to a registered profile is kept (also for an older snippet without `--`)", gate, () => {
  const f = ruledToA();
  try {
    const r = f.run(["dir", "--provider", "claude", "--guard"], { CLAUDE_CONFIG_DIR: f.cfg("claude", "b") });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout.trim(), f.cfg("claude", "b"));
    // A dir that is no profile of ours is routed over, as before.
    const other = f.run(["dir", "--provider", "claude", "--guard"], { CLAUDE_CONFIG_DIR: path.join(f.home, "elsewhere") });
    assert.equal(other.stdout.trim(), f.cfg("claude", "a"));
    // The app's own `dir --json` (no --guard) is never steered by the app's environment.
    const app = JSON.parse(f.run(["dir", "--provider", "claude", "--json"], { CLAUDE_CONFIG_DIR: f.cfg("claude", "b") }).stdout);
    assert.equal(app.profile, "claude/a");
  } finally {
    f.done();
  }
});

test("a named session wins over a config dir the caller kept (Claude and Codex)", gate, () => {
  const f = ruledToA();
  try {
    const r = f.run(["dir", "--provider", "claude", "--guard", "--", "--resume", ID], { CLAUDE_CONFIG_DIR: f.cfg("claude", "a") });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout.trim(), f.cfg("claude", "b"));
    assert.match(r.stderr, new RegExp(`${ID}.*claude/b.*overrides .*CLAUDE_CONFIG_DIR`));
    // The kept dir stays when it holds the session itself.
    claudeTranscript(f, "a", ID);
    assert.equal(f.run(["dir", "--provider", "claude", "--guard", "--", "--resume", ID], { CLAUDE_CONFIG_DIR: f.cfg("claude", "a") }).stdout.trim(), f.cfg("claude", "a"));
    profile(f, "codex", "a");
    profile(f, "codex", "b");
    codexRollout(f, "b", ID);
    const c = f.run(["dir", "--provider", "codex", "--guard", "--", "resume", ID], { CODEX_HOME: f.cfg("codex", "a") });
    assert.equal(c.status, 0, c.stderr);
    assert.equal(c.stdout.trim(), f.cfg("codex", "b"));
  } finally {
    f.done();
  }
});

test("a caller's config dir of a signed-out or disabled profile is not kept: the folder rule routes", gate, () => {
  const f = ruledToA();
  try {
    profile(f, "claude", "b", false);
    const out = f.run(["dir", "--provider", "claude", "--guard"], { CLAUDE_CONFIG_DIR: f.cfg("claude", "b") });
    assert.equal(out.status, 0, out.stderr);
    assert.equal(out.stdout.trim(), f.cfg("claude", "a"), "signed out");
    profile(f, "claude", "b");
    assert.equal(f.run(["disable", "b"]).status, 0);
    assert.equal(f.run(["dir", "--provider", "claude", "--guard"], { CLAUDE_CONFIG_DIR: f.cfg("claude", "b") }).stdout.trim(), f.cfg("claude", "a"), "disabled");
  } finally {
    f.done();
  }
});

test("`--exclude` leaves out a session holder signed into the excluded login, as ordinary routing does", gate, () => {
  const f = fixture();
  try {
    // `a` and `twin` are one login (same email and organization); `b` is another.
    for (const [name, email] of [["a", "same@example.com"], ["twin", "same@example.com"], ["b", "b@example.com"]]) {
      fs.mkdirSync(f.cfg("claude", name), { recursive: true });
      fs.writeFileSync(path.join(f.cfg("claude", name), ".claude.json"), JSON.stringify({ oauthAccount: { emailAddress: email, organizationUuid: "org-1" } }));
    }
    assert.equal(f.run(["use", "b"]).status, 0);
    claudeTranscript(f, "twin", ID);
    const r = f.run(["dir", "--provider", "claude", "--guard", "--exclude", "a", "--", "--resume", ID]);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout.trim(), f.cfg("claude", "b"));
    assert.match(r.stderr, new RegExp(`${ID}.*claude/twin.*excluded`));
    // A caller's config dir on that login is not kept either.
    const kept = f.run(["dir", "--provider", "claude", "--guard", "--exclude", "a"], { CLAUDE_CONFIG_DIR: f.cfg("claude", "twin") });
    assert.equal(kept.stdout.trim(), f.cfg("claude", "b"));
  } finally {
    f.done();
  }
});

test("`exec -- --resume <id>` runs the binary on the session's account", posixGate, () => {
  const f = ruledToA();
  try {
    const r = f.run(["exec", "--provider", "claude", "--", "--resume", ID]);
    assert.equal(r.status, 0, r.stderr);
    const [call] = stubCalls(f);
    assert.equal(call.split("|")[2], f.cfg("claude", "b"));
  } finally {
    f.done();
  }
});

// ---------- Agent Nexus: the launch path and its own flags ---------------------------

test("`dir --launch -- --resume <id>` hands the holder's dir to launch", gate, () => {
  const f = ruledToA();
  try {
    const r = f.run(["dir", "--provider", "claude", "--guard", "--launch", "--", "--resume", ID]);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout.trim(), `launch:${f.cfg("claude", "b")}`);
  } finally {
    f.done();
  }
});

test("a wrapped start's own flags after `--` are never read as agent-nexus's (`codex exec --json`)", gate, () => {
  const f = fixture();
  try {
    profile(f, "codex", "a");
    f.run(["use", "a", "--provider", "codex"]);
    for (const extra of [[], ["--launch"]]) {
      const r = f.run(["dir", "--provider", "codex", "--guard", ...extra, "--", "exec", "--json", "--plain", "--provider", "claude", "hi"]);
      assert.equal(r.status, 0, r.stderr);
      assert.equal(r.stdout.trim(), `${extra.length ? "launch:" : ""}${f.cfg("codex", "a")}`, "a path, never JSON");
    }
  } finally {
    f.done();
  }
});

test("`dir` without `--` prints what it printed before", gate, () => {
  const f = ruledToA();
  try {
    assert.equal(f.run(["dir", "--provider", "claude", "--guard"]).stdout.trim(), f.cfg("claude", "a"));
    assert.equal(f.run(["dir", "--provider", "claude", "--guard", "--launch"]).stdout.trim(), `launch:${f.cfg("claude", "a")}`);
  } finally {
    f.done();
  }
});

// ---------- P1.3: the wrappers pass the start's arguments ---------------------------

test("every wrapper hands the start's arguments to `dir` after `--`", () => {
  assert.match(shellenvScript("zsh"), /dir --provider claude --guard --launch -- "\$@"\)"/);
  assert.match(shellenvScript("bash"), /dir --provider codex --guard --launch -- "\$@"\)"/);
  assert.match(shellenvScript("bash"), /dir --provider antigravity --guard -- "\$@"\)"/);
  assert.match(shellenvScript("fish"), /dir --provider claude --guard --launch -- \$argv\)/);
  // PowerShell eats a bare `--` on a function call; quoted, it reaches agent-nexus.
  assert.match(shellenvScript("powershell"), /dir --provider claude --guard '--' @args\)/);
});

// The wrappers in a real shell: `claude --resume <id> -p "two words"` must reach
// `agent-nexus dir` word for word. A shell that is not installed skips; any
// other probe failure fails, so a broken shell is never mistaken for a missing one.
const SHELL_RUNS: Array<[shell: "bash" | "zsh" | "fish" | "powershell", exe: string, args: (body: string) => string[], quoted: string]> = [
  ["bash", "bash", (b) => ["-c", b], `"two words"`],
  ["zsh", "zsh", (b) => ["-f", "-c", b], `"two words"`],
  ["fish", "fish", (b) => ["--no-config", "-c", b], `"two words"`],
  ["powershell", "pwsh", (b) => ["-NoProfile", "-NonInteractive", "-Command", b], `'two words'`],
];

for (const [shell, exe, args, quoted] of SHELL_RUNS) {
  test(`${shell} wrapper passes the start's arguments to \`dir\` word for word`, { skip: process.platform === "win32" ? "the stand-in CLIs are POSIX shell scripts" : false }, (t) => {
    const probe = spawnSync(exe, ["--version"], { encoding: "utf8" });
    if ((probe.error as NodeJS.ErrnoException | undefined)?.code === "ENOENT") return t.skip(`${exe} is not installed`);
    assert.equal(probe.status, 0, `${exe} --version failed: ${probe.stderr}`);
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "asw-sh-"));
    try {
      const log = path.join(home, "calls.log");
      for (const name of ["agent-nexus", "claude"]) {
        fs.writeFileSync(path.join(home, name), `#!/bin/sh\nprintf '${name}' >> '${log}'\nfor a in "$@"; do printf '|%s' "$a" >> '${log}'; done\nprintf '\\n' >> '${log}'\n`, { mode: 0o755 });
      }
      const res = spawnSync(exe, args(`${shellenvScript(shell)}\nclaude --resume ${ID} -p ${quoted}`), {
        env: { ...process.env, AGENT_SWITCH_HOME: home, PATH: `${home}${path.delimiter}${process.env.PATH}` },
        encoding: "utf8",
      });
      assert.equal(res.status, 0, res.stderr);
      // Claude and Codex ask `dir --launch` on POSIX and fish; PowerShell has no launch.
      const launch = shell === "powershell" ? "" : "|--launch";
      assert.deepEqual(fs.readFileSync(log, "utf8").split(/\r?\n/).filter(Boolean), [
        `agent-nexus|dir|--provider|claude|--guard${launch}|--|--resume|${ID}|-p|two words`,
        `claude|--resume|${ID}|-p|two words`,
      ]);
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });
}

// The wrapper must stop a start on exit 86 and on nothing else, `dir`'s stdout
// is a config path only when `dir` succeeded, and a shell with errexit on must
// survive a failing `dir`. Real shells, a stand-in `agent-nexus` whose exit code
// and stdout come from the environment, and a stand-in `claude` that logs the
// env var it was started with.
const EXIT_SHELLS: Array<[shell: string, exe: string, args: (body: string) => string[], prelude: string]> = [
  ["bash", "bash", (b) => ["-c", b], ""],
  ["zsh", "zsh", (b) => ["-f", "-c", b], ""],
  ["bash errexit", "bash", (b) => ["-c", b], "set -e\n"],
  ["zsh ERR_EXIT", "zsh", (b) => ["-f", "-c", b], "setopt ERR_EXIT\n"],
];

function runExitCase(exe: string, args: (b: string) => string[], prelude: string, rc: number, out: string, launchRc = 87, launchStarts = false) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "asw-rc-"));
  try {
    const log = path.join(home, "calls.log");
    // `launch` logs its config dir, logs `hosted|…` only when it started the provider
    // ($LAUNCH_STARTS=1), and exits $LAUNCH_RC; `dir` prints $AS_OUT and exits $AS_RC.
    fs.writeFileSync(
      path.join(home, "agent-nexus"),
      `#!/bin/sh\nif [ "$1" = launch ]; then printf 'launch|%s\\n' "$4" >> '${log}'; if [ "$LAUNCH_STARTS" = 1 ]; then printf 'hosted|%s\\n' "$4" >> '${log}'; fi; exit "$LAUNCH_RC"; fi\nprintf '%s' "$AS_OUT"\nexit "$AS_RC"\n`,
      { mode: 0o755 },
    );
    fs.writeFileSync(path.join(home, "claude"), `#!/bin/sh\nprintf 'claude|%s\\n' "$CLAUDE_CONFIG_DIR" >> '${log}'\n`, { mode: 0o755 });
    const body = `${prelude}${shellenvScript(exe === "zsh" ? "zsh" : "bash")}\nclaude go\nprintf 'after=%s\\n' "$?"`;
    const res = spawnSync(exe, args(body), {
      env: { ...process.env, CLAUDE_CONFIG_DIR: "", AS_RC: String(rc), AS_OUT: out, LAUNCH_RC: String(launchRc), LAUNCH_STARTS: launchStarts ? "1" : "0", AGENT_SWITCH_HOME: home, PATH: `${home}${path.delimiter}${process.env.PATH}` },
      encoding: "utf8",
    });
    return { res, calls: fs.existsSync(log) ? fs.readFileSync(log, "utf8").split(/\r?\n/).filter(Boolean) : [] };
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
}

for (const [label, exe, args, prelude] of EXIT_SHELLS) {
  const opts = { skip: process.platform === "win32" ? "the stand-in CLIs are POSIX shell scripts" : false };
  const have = (t: { skip: (m: string) => void }) => {
    const probe = spawnSync(exe, ["--version"], { encoding: "utf8" });
    if ((probe.error as NodeJS.ErrnoException | undefined)?.code === "ENOENT") {
      t.skip(`${exe} is not installed`);
      return false;
    }
    assert.equal(probe.status, 0, `${exe} --version failed: ${probe.stderr}`);
    return true;
  };

  test(`${label}: a failing \`dir\` (exit 1, text on stdout) starts the real binary on its default`, opts, (t) => {
    if (!have(t)) return;
    const { res, calls } = runExitCase(exe, args, prelude, 1, "not a path");
    assert.equal(res.status, 0, res.stderr);
    assert.deepEqual(calls, ["claude|"], "the binary ran with no config dir set");
    assert.match(res.stdout, /after=0/, "the shell survived");
  });

  test(`${label}: exit 86 blocks the start and returns 86`, opts, (t) => {
    if (!have(t)) return;
    const { res, calls } = runExitCase(exe, args, "", 86, "");
    assert.deepEqual(calls, []);
    assert.match(res.stdout, /after=86/);
  });

  test(`${label}: exit 0 with a path starts the binary on that path`, opts, (t) => {
    if (!have(t)) return;
    const { res, calls } = runExitCase(exe, args, prelude, 0, "/some/cfg");
    assert.equal(res.status, 0, res.stderr);
    assert.deepEqual(calls, ["claude|/some/cfg"]);
  });

  test(`${label}: a failing \`dir\` that printed a launch line never launches`, opts, (t) => {
    if (!have(t)) return;
    const { res, calls } = runExitCase(exe, args, prelude, 1, "launch:/some/cfg");
    assert.equal(res.status, 0, res.stderr);
    assert.deepEqual(calls, ["claude|"]);
  });

  test(`${label}: launch answering 87 starts the binary on dir's path, and the shell survives`, opts, (t) => {
    if (!have(t)) return;
    const { res, calls } = runExitCase(exe, args, prelude, 0, "launch:/some/cfg", 87);
    assert.equal(res.status, 0, res.stderr);
    assert.deepEqual(calls, ["launch|/some/cfg", "claude|/some/cfg"]);
    assert.match(res.stdout, /after=0/);
  });

  test(`${label}: a hosted start returns launch's own exit code`, opts, (t) => {
    if (!have(t)) return;
    const { res, calls } = runExitCase(exe, args, "", 0, "launch:/some/cfg", 3, true);
    assert.deepEqual(calls, ["launch|/some/cfg", "hosted|/some/cfg"], "launch started the provider; the wrapper starts nothing more");
    assert.match(res.stdout, /after=3/);
  });

  // `launch` that could not run at all (the CLI vanished, not executable) started nothing:
  // the assistant still starts, on dir's path.
  for (const launchRc of [126, 127]) {
    test(`${label}: launch failing to run (${launchRc}) starts the binary on dir's path`, opts, (t) => {
      if (!have(t)) return;
      const { res, calls } = runExitCase(exe, args, prelude, 0, "launch:/some/cfg", launchRc);
      assert.equal(res.status, 0, res.stderr);
      assert.deepEqual(calls, ["launch|/some/cfg", "claude|/some/cfg"]);
      assert.match(res.stdout, /after=0/);
    });
  }

  // An older CLI behind active-cli reads a provider's `--json` after `--` as its own and
  // prints JSON with exit 0: that is never a config dir, and never a launch.
  test(`${label}: exit 0 with JSON or several lines starts the binary on its default`, opts, (t) => {
    if (!have(t)) return;
    for (const out of ['{\n  "profile": "claude/a",\n  "configDir": "/x"\n}', '{"profile":null}', "/some/cfg\n/other/cfg", "launch:/some/cfg\nlaunch:/x"]) {
      const { res, calls } = runExitCase(exe, args, prelude, 0, out);
      assert.equal(res.status, 0, res.stderr);
      assert.deepEqual(calls, ["claude|"], JSON.stringify(out));
    }
  });
}

test("the fish and PowerShell wrappers use only a one-line, non-JSON answer from `dir`", () => {
  const fish = shellenvScript("fish");
  assert.match(fish, /count \$dir/);
  assert.match(fish, /string match -q -- '\{\*' "\$dir"/);
  // fish treats a launch that could not run like 87.
  assert.match(fish, /if not contains -- \$rc 87 126 127/);
  const ps = shellenvScript("powershell");
  assert.match(ps, /\$dir -is \[array\]/);
  assert.match(ps, /\$dir\.StartsWith\('\{'\)/);
});

test("the PowerShell snippet reads active-cli by literal path (`[` and `]` in an install path)", () => {
  const ps = shellenvScript("powershell");
  assert.match(ps, /Get-Content -LiteralPath \(Join-Path \$home_ 'active-cli'\)/);
  assert.match(ps, /Test-Path -LiteralPath \$p/);
  assert.doesNotMatch(ps, /Test-Path \$p|Get-Content -Path/);
});

// ---------- P1.4: `agent-nexus resume <id>` -----------------------------------------

test("`resume <id>` starts Claude's own resume on the account that holds the session", posixGate, () => {
  const f = ruledToA();
  try {
    const r = f.run(["resume", ID, "--", "--model", "opus"]);
    assert.equal(r.status, 0, r.stderr);
    const calls = stubCalls(f);
    assert.equal(calls.length, 1);
    const [bin, args, env, cwd] = calls[0].split("|");
    assert.equal(bin, "claude");
    assert.equal(args, `--resume ${ID} --model opus`);
    assert.equal(env, f.cfg("claude", "b"));
    assert.equal(cwd, f.cwd);
  } finally {
    f.done();
  }
});

test("`resume <id>` from another folder starts in the session's own folder", posixGate, () => {
  const f = ruledToA();
  try {
    const away = path.join(f.home, "away");
    fs.mkdirSync(away);
    const res = spawnSync("node", [CLI, "resume", ID], {
      cwd: away,
      env: { ...process.env, PATH: `${path.join(f.home, "stub-bin")}${path.delimiter}${process.env.PATH}`, AGENT_SWITCH_HOME: f.home, HOME: f.home, CLAUDE_CONFIG_DIR: "" },
      encoding: "utf8",
    });
    assert.equal(res.status, 0, res.stderr);
    assert.equal(stubCalls(f)[0].split("|")[3], f.cwd);
  } finally {
    f.done();
  }
});

test("`resume <id>` finds a Codex session and starts `codex resume <id>` there", posixGate, () => {
  const f = fixture();
  try {
    profile(f, "codex", "a");
    profile(f, "codex", "b");
    codexRollout(f, "b", ID);
    const r = f.run(["resume", ID]);
    assert.equal(r.status, 0, r.stderr);
    const [bin, args, env] = stubCalls(f)[0].split("|");
    assert.equal(bin, "codex");
    assert.equal(args, `resume ${ID}`);
    assert.equal(env, f.cfg("codex", "b"));
  } finally {
    f.done();
  }
});

test("`resume` refuses an id no profile holds, and starts nothing", gate, () => {
  const f = ruledToA();
  try {
    const r = f.run(["resume", OTHER]);
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, new RegExp(`no claude or codex profile holds session ${OTHER}`));
    assert.deepEqual(stubCalls(f), []);
    const bad = f.run(["resume", "../etc"]);
    assert.notEqual(bad.status, 0);
    assert.deepEqual(stubCalls(f), []);
  } finally {
    f.done();
  }
});

test("`resume` refuses a session whose account is signed out, with the sign-in sentence", gate, () => {
  const f = ruledToA();
  try {
    profile(f, "claude", "b", false);
    const r = f.run(["resume", ID]);
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /claude\/b, which is signed out — sign it in with `agent-nexus login b`/);
    assert.deepEqual(stubCalls(f), []);
  } finally {
    f.done();
  }
});
