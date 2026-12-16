import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

import { TmuxHost, HOST_SESSION, hostingMode } from "../src/host/tmux-host.js";
import { HOOK_EVENTS } from "../src/hooks.js";
import { programStatusFile } from "../src/program-status.js";
import { waitForScreen } from "./tmux-wait.js";

const gate = { skip: TmuxHost.available() ? false : "tmux is not installed here" };
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "asw-host-"));

/** A stand-in for `claude`: records argv, cwd and env, then waits for input. */
function stubBin(dir: string): string {
  const bin = path.join(dir, "fake-claude");
  fs.writeFileSync(
    bin,
    `#!/bin/sh
out="$AS_STUB_OUT/$$.json"
node -e 'require("fs").writeFileSync(process.argv[1], JSON.stringify({argv: process.argv.slice(2), cwd: process.cwd(), cfg: process.env.CLAUDE_CONFIG_DIR, pane: process.env.AGENT_SWITCH_HOST_PANE, parent: process.env.AGENT_SWITCH_PARENT_SESSION || null}))' "$out" "$@"
while IFS= read -r line; do echo "got: $line"; done
`,
    { mode: 0o755 },
  );
  return bin;
}

const waitFor = (pred: () => boolean, ms = 3000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (pred()) return true;
    spawnSync("sleep", ["0.05"]);
  }
  return pred();
};

test("programArgv: claude gets a chosen session id and the hook settings; a resume keeps its own id", () => {
  const o = { provider: "claude", account: "work", configDir: "/c", cwd: "/w", bin: "claude" };
  assert.deepEqual(TmuxHost.programArgv(o, "u-1", "/h.json"), ["claude", "--session-id", "u-1", "--settings", "/h.json"]);
  assert.deepEqual(TmuxHost.programArgv({ ...o, args: ["--resume", "old"] }, "u-1", "/h.json"), ["claude", "--settings", "/h.json", "--resume", "old"]);
  assert.deepEqual(TmuxHost.programArgv({ ...o, provider: "codex", bin: "codex" }, "u-1", null), ["codex"]);
});

test("the hosted settings fence the clips folder with deny rules for Read and Edit, next to the hooks (C8)", () => {
  const root = tmp();
  const host = new TmuxHost(root);
  const file = host.ensureHookSettings("agent-nexus");
  const body = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.deepEqual(Object.keys(body.hooks).sort(), [...HOOK_EVENTS].sort());
  const clips = TmuxHost.clipsRulePath(path.join(root, "clips")) ?? "";
  // A root reached through a link (macOS: /var → /private/var) is fenced under its real path too.
  const real = TmuxHost.clipsRulePath(path.join(fs.realpathSync.native(root), "clips")) ?? "";
  assert.ok(clips.startsWith("//") && real.startsWith("//"), `${clips} ${real}`);
  for (const p of [clips, real]) for (const tool of ["Read", "Edit"]) assert.ok(body.permissions.deny.includes(`${tool}(${p}/**)`), `${tool}(${p}) missing: ${body.permissions.deny}`);
  if (process.platform !== "win32") {
    assert.equal(clips, `/${path.join(root, "clips")}`, "the expected path written out, not only derived");
    assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  }
  // Written through a temp file and a rename, so a session starting meanwhile never reads half a file.
  assert.deepEqual(fs.readdirSync(path.dirname(file)).filter((n) => n.includes(".tmp")), []);
});

test("clipsRulePath: POSIX paths get the absolute // form; Windows drive paths become //c/…; rule-breaking characters are refused", () => {
  assert.equal(TmuxHost.clipsRulePath("/Users/a/.agent-switch/clips"), "//Users/a/.agent-switch/clips");
  assert.equal(TmuxHost.clipsRulePath("C:\\Users\\a\\.agent-switch\\clips"), "//c/Users/a/.agent-switch/clips");
  assert.equal(TmuxHost.clipsRulePath("/a/b/"), "//a/b");
  assert.equal(TmuxHost.clipsRulePath("D:/x/clips"), "//d/x/clips");
  // On POSIX a backslash is a file-name character, and an escape in the rule: refused, never turned into a slash.
  for (const bad of ["/a/b)", "/a/(b", "/a/*", "/a/b?", "/a/[b]", "/a/b\n", "relative/clips", "/srv/team\\west/clips"]) assert.equal(TmuxHost.clipsRulePath(bad), null, bad);
});

test("programArgv: an env file is sourced and removed by sh, which then becomes the program", () => {
  const o = { provider: "claude", account: "work", configDir: "/c", cwd: "/w", bin: "claude", args: ["hi"], envFile: "/as/host/env/x.sh" };
  const argv = TmuxHost.programArgv(o, "u-1", "/h.json");
  assert.deepEqual(argv.slice(0, 2), ["/bin/sh", "-c"]);
  assert.deepEqual(argv.slice(3), ["sh", "/as/host/env/x.sh", "claude", "--session-id", "u-1", "--settings", "/h.json", "hi"]);
  // The env file's path and the program's argv are arguments to the script, never part of its text.
  assert.doesNotMatch(argv[2], /x\.sh|claude/);
  assert.match(argv[2], /exec "\$@"$/);
});

test("start refuses names that could break out of argv or env", () => {
  const host = new TmuxHost(tmp(), { socket: "never-used" });
  const base = { provider: "claude", account: "work", configDir: "/c", cwd: "/w", bin: "claude" };
  assert.throws(() => host.start({ ...base, account: "a/b" }));
  assert.throws(() => host.start({ ...base, provider: "x;y" }));
  assert.throws(() => host.start({ ...base, sessionId: "$(rm -rf ~)" }));
  assert.throws(() => host.start({ ...base, env: { "A=B": "x" } }));
});

test("the host runs several sessions per account by argv, on its own server, and finds them again after a restart", gate, () => {
  const root = tmp();
  const out = path.join(root, "out");
  fs.mkdirSync(out);
  const bin = stubBin(root);
  const socket = `as-test-${process.pid}`;
  const host = new TmuxHost(root, { socket });
  const before = spawnSync("tmux", ["ls"], { encoding: "utf8" }).stdout;
  try {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "asw-cwd-"));
    const env = { AS_STUB_OUT: out, AGENT_SWITCH_PARENT_SESSION: "claude/work/parent" };
    const a = host.start({ provider: "claude", account: "work", configDir: "/cfg/work", cwd, bin, env }, "asw-test-hook");
    const b = host.start({ provider: "claude", account: "work", configDir: "/cfg/work", cwd, bin, env: { AS_STUB_OUT: out } }, "asw-test-hook");
    const c = host.start({ provider: "claude", account: "side", configDir: "/cfg/side", cwd, bin, env: { AS_STUB_OUT: out } }, "asw-test-hook");
    assert.notEqual(a.sessionId, b.sessionId);
    assert.ok(waitFor(() => fs.readdirSync(out).length === 3), "three programs started");

    const seen = fs.readdirSync(out).map((f) => JSON.parse(fs.readFileSync(path.join(out, f), "utf8")));
    const ofA = seen.find((s) => s.argv.includes(a.sessionId))!;
    assert.deepEqual(ofA.argv, ["--session-id", a.sessionId, "--settings", host.settingsFile]);
    assert.equal(fs.realpathSync(ofA.cwd), fs.realpathSync(cwd));
    assert.equal(ofA.cfg, "/cfg/work");
    assert.equal(ofA.pane, a.key, "the window knows its own session key");
    assert.equal(ofA.parent, "claude/work/parent", "lineage env reaches the program");
    assert.equal(seen.find((s) => s.argv.includes(c.sessionId))!.cfg, "/cfg/side");

    const settings = JSON.parse(fs.readFileSync(host.settingsFile, "utf8"));
    assert.deepEqual(Object.keys(settings.hooks).sort(), [...HOOK_EVENTS].sort());
    assert.equal(settings.hooks.Stop[0].hooks[0].command, "asw-test-hook __hook-event");
    if (process.platform !== "win32") assert.equal(fs.statSync(host.settingsFile).mode & 0o777, 0o600);

    // "App restart": a fresh Host object on the same root sees all three, alive.
    const again = new TmuxHost(root, { socket });
    assert.deepEqual(again.list().map((s) => [s.account, s.alive]).sort(), [["side", true], ["work", true], ["work", true]]);
    assert.equal(spawnSync("tmux", ["-L", socket, "list-windows", "-t", `=${HOST_SESSION}`], { encoding: "utf8" }).stdout.trim().split("\n").length, 3);

    // Ending is explicit and touches only that session.
    assert.equal(again.end(b.key), true);
    assert.deepEqual(again.list().map((s) => s.key).sort(), [a.key, c.key].sort());
    assert.equal(again.end(b.key), false);
  } finally {
    host.killServer();
  }
  assert.equal(spawnSync("tmux", ["ls"], { encoding: "utf8" }).stdout, before, "the user's default server is untouched");
});

test("respawn keeps the window and the session id, moves the key to the new account; a view never ends the session", gate, () => {
  const root = tmp();
  const out = path.join(root, "out");
  fs.mkdirSync(out);
  const bin = stubBin(root);
  const socket = `as-test-r-${process.pid}`;
  const host = new TmuxHost(root, { socket });
  try {
    const s = host.start({ provider: "claude", account: "work", configDir: "/cfg/work", cwd: root, bin, env: { AS_STUB_OUT: out } }, "h");
    assert.ok(waitFor(() => fs.readdirSync(out).length === 1));
    fs.rmSync(out, { recursive: true });
    fs.mkdirSync(out);
    const moved = host.respawn(s.key, { provider: "claude", account: "side", configDir: "/cfg/side", cwd: root, bin, args: ["--resume", s.sessionId, "--model", "sonnet"], env: { AS_STUB_OUT: out } }, "h");
    assert.equal(moved.key, `claude/side/${s.sessionId}`);
    assert.equal(moved.window, s.window, "same window");
    assert.ok(waitFor(() => fs.readdirSync(out).length === 1), "the new program started");
    const seen = JSON.parse(fs.readFileSync(path.join(out, fs.readdirSync(out)[0]), "utf8"));
    assert.deepEqual(seen.argv, ["--settings", host.settingsFile, "--resume", s.sessionId, "--model", "sonnet"]);
    assert.equal(seen.cfg, "/cfg/side");
    assert.equal(seen.pane, moved.key);
    assert.deepEqual(host.list().map((r) => r.key), [moved.key]);

    const attach = host.view(moved.key, "app1");
    assert.deepEqual(attach.slice(-9), ["attach-session", "-t", "=view-app1", ";", "set-option", "-t", "=view-app1:", "destroy-unattached", "on"]);
    const viewWin = spawnSync("tmux", ["-L", socket, "display-message", "-p", "-t", "=view-app1:", "#{window_id}"], { encoding: "utf8" }).stdout.trim();
    assert.equal(viewWin, moved.window, "the view shows that session's window");
    // Read back from the real server: set-option takes a pane target, so a bare `=view-app1` is refused there.
    const opts = spawnSync("tmux", ["-L", socket, "show-options", "-t", "=view-app1:"], { encoding: "utf8" }).stdout;
    for (const line of ["status off", "prefix None", "prefix2 None"]) assert.match(opts, new RegExp(`^${line}$`, "m"), `the view has ${line}: ${opts}`);
    // A view larger than the window shows blank space, not rows of dots, and a window sizes to the views that show it.
    const win = spawnSync("tmux", ["-L", socket, "show-options", "-g", "-w"], { encoding: "utf8" }).stdout;
    assert.match(win, /^fill-character " "$/m, win);
    assert.match(win, /^aggressive-resize on$/m, win);
    const shell = spawnSync("tmux", ["-L", socket, "show-options", "-g", "default-shell"], { encoding: "utf8" }).stdout;
    assert.doesNotMatch(shell, /\btrue\b/, `later panes get the person's shell as SHELL again: ${shell}`);
    spawnSync("tmux", ["-L", socket, "kill-session", "-t", "=view-app1"]);
    assert.equal(host.list()[0].alive, true, "closing the view leaves the session running");
    assert.throws(() => host.view(moved.key, "../x"));
  } finally {
    host.killServer();
  }
});

test("a finished program is reported as not alive and its last screen stays readable", gate, () => {
  const root = tmp();
  const bin = path.join(root, "quick");
  fs.writeFileSync(bin, "#!/bin/sh\necho bye from the program\n", { mode: 0o755 });
  const host = new TmuxHost(root, { socket: `as-test-q-${process.pid}` });
  try {
    const s = host.start({ provider: "codex", account: "work", configDir: "/cfg", cwd: root, bin });
    assert.ok(waitFor(() => host.list()[0]?.alive === false), "pane is dead after exit");
    assert.match(host.capture(s.key) ?? "", /bye from the program/);
  } finally {
    host.killServer();
  }
});

test("a program that ends before tmux is told to keep its window still leaves its last screen", gate, () => {
  const root = tmp();
  const bin = path.join(root, "quick");
  fs.writeFileSync(bin, "#!/bin/sh\necho bye from the program\n", { mode: 0o755 });
  const real = spawnSync("sh", ["-c", "command -v tmux"], { encoding: "utf8" }).stdout.trim();
  // A stand-in tmux that holds back a per-window "keep this window" until the
  // program has ended — the order a busy CI runner can produce on its own.
  const slowTmux = path.join(root, "tmux");
  fs.writeFileSync(
    slowTmux,
    `#!/bin/sh
case " $* " in
  *" remain-on-exit "*" -t "*|*" -t "*" remain-on-exit "*)
    for _ in $(seq 1 100); do
      "${real}" "$1" "$2" "$3" "$4" list-windows -a -F '#{pane_dead}' 2>/dev/null | grep -q '^0$' || break
      sleep 0.03
    done ;;
esac
exec "${real}" "$@"
`,
    { mode: 0o755 },
  );
  const host = new TmuxHost(root, { socket: `as-test-q2-${process.pid}`, tmux: slowTmux });
  try {
    const s = host.start({ provider: "codex", account: "work", configDir: "/cfg", cwd: root, bin });
    assert.ok(waitFor(() => host.list()[0]?.alive === false), "pane is dead after exit");
    assert.match(host.capture(s.key) ?? "", /bye from the program/);
  } finally {
    host.killServer();
  }
});

test("2.x per-profile tmux names are listed, read-only", () => {
  const host = new TmuxHost(tmp(), { socket: "never-used" });
  assert.deepEqual(host.legacy({ "asw-claude-work": { provider: "claude", profile: "work" } }), [{ name: "asw-claude-work", provider: "claude", profile: "work", legacy: true }]);
});

test("CLI: compact reaches a hosted session through the lease; host end asks first", gate, async () => {
  const { execFileSync, spawnSync: run } = await import("node:child_process");
  const CLI = path.resolve(path.dirname(new URL(import.meta.url).pathname), "../../dist/index.js");
  if (!fs.existsSync(CLI)) return;
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "h-"));
  const cfg = path.join(home, "codex", "work", "config");
  fs.mkdirSync(cfg, { recursive: true });
  fs.writeFileSync(path.join(cfg, "auth.json"), "{}");
  const bin = path.join(home, "echoer");
  fs.writeFileSync(bin, '#!/bin/sh\nwhile printf "> "; IFS= read -r l; do echo "got: $l"; done\n', { mode: 0o755 });
  const socket = `as-test-cli-${process.pid}`;
  const host = new TmuxHost(home, { socket });
  const s = host.start({ provider: "codex", account: "work", configDir: cfg, cwd: home, bin });
  // compact types only into an empty input line: wait until the program draws it.
  try {
    const ready = waitForScreen(() => host.capture(s.key), (x) => x.includes(">"));
    assert.ok(ready.includes(">"), `the program never drew its input line: ${ready}`);
    const env = { ...process.env, AGENT_SWITCH_HOME: home, AGENT_SWITCH_HOST_SOCKET: socket };
    execFileSync("node", [CLI, "compact", s.key], { env, encoding: "utf8" });
    const screen = waitForScreen(() => host.capture(s.key), (x) => x.includes("got: /compact"));
    assert.match(screen, /got: \/compact/);

    const { InputLeases } = await import("../src/host/lease.js");
    new InputLeases(home).acquire(s.key, { id: "app-x", pid: process.pid, kind: "app" });
    const refused = run("node", [CLI, "compact", s.key], { env, encoding: "utf8" });
    assert.notEqual(refused.status, 0);
    assert.match(refused.stderr, /being typed into by app/);

    const noYes = run("node", [CLI, "host", "end", s.key], { env, encoding: "utf8", input: "" });
    assert.notEqual(noYes.status, 0, "no terminal, no --yes: not ended");
    assert.equal(host.list().length, 1);
    assert.equal(run("node", [CLI, "host", "end", s.key, "--yes"], { env, encoding: "utf8" }).status, 0);
    assert.equal(host.list().length, 0);
  } finally {
    host.killServer();
  }
});

test("hostingMode: persistent only with tmux and not on Windows; everything else is ephemeral", () => {
  assert.equal(hostingMode("darwin", true), "persistent");
  assert.equal(hostingMode("linux", true), "persistent");
  assert.equal(hostingMode("linux", false), "ephemeral");
  assert.equal(hostingMode("win32", true), "ephemeral");
});

test("an Antigravity account reaches its hosted window through HOME", () => {
  const args = TmuxHost.envArgs({ provider: "antigravity", configDir: "/as/antigravity/work/config" }, "antigravity/work/x1234");
  assert.deepEqual(args.slice(0, 2), ["-e", "HOME=/as/antigravity/work/config"]);
});

test("CLI host respawn: same window, same session, the next turn on another model; never typed as /model", gate, async () => {
  const { execFileSync } = await import("node:child_process");
  const CLI = path.resolve(path.dirname(new URL(import.meta.url).pathname), "../../dist/index.js");
  if (!fs.existsSync(CLI)) return;
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "h-"));
  const out = path.join(home, "out");
  fs.mkdirSync(out);
  const bin = stubBin(home);
  fs.writeFileSync(path.join(home, "state.json"), JSON.stringify({ binaryPaths: { claude: bin } }));
  const cfg = path.join(home, "claude", "work", "config");
  fs.mkdirSync(cfg, { recursive: true });
  const socket = `as-test-rs-${process.pid}`;
  const host = new TmuxHost(home, { socket });
  try {
    const s = host.start({ provider: "claude", account: "work", configDir: cfg, cwd: home, bin, env: { AS_STUB_OUT: out } });
    assert.ok(waitFor(() => fs.readdirSync(out).length === 1));
    const respawn = (extra: Record<string, string> = {}) => {
      fs.rmSync(out, { recursive: true });
      fs.mkdirSync(out);
      execFileSync("node", [CLI, "host", "respawn", s.key, "--model", "sonnet", "--effort", "low"], { env: { ...process.env, AGENT_SWITCH_HOME: home, AGENT_SWITCH_HOST_SOCKET: socket, AS_STUB_OUT: out, ...extra }, stdio: ["ignore", "pipe", "pipe"] });
      assert.ok(waitFor(() => fs.readdirSync(out).length === 1), "restarted");
      return JSON.parse(fs.readFileSync(path.join(out, fs.readdirSync(out)[0]), "utf8")).argv as string[];
    };
    // Before the first turn there is no transcript: resuming would end the program, so it starts again under its id.
    const fresh = respawn();
    assert.ok(fresh.includes("--session-id") && fresh[fresh.indexOf("--session-id") + 1] === s.sessionId && !fresh.includes("--resume"), fresh.join(" "));
    assert.deepEqual(fresh.slice(-4), ["--model", "sonnet", "--effort", "low"]);
    fs.mkdirSync(path.join(cfg, "projects", "-w"), { recursive: true });
    fs.writeFileSync(path.join(cfg, "projects", "-w", `${s.sessionId}.jsonl`), "{}\n");
    const seen = { argv: respawn() };
    assert.deepEqual(seen.argv.slice(-6), ["--resume", s.sessionId, "--model", "sonnet", "--effort", "low"]);
    assert.equal(host.list()[0].window, s.window);
    const screen = host.capture(s.key) ?? "";
    assert.doesNotMatch(screen, /\/model|\/effort/, "nothing was typed into the session");
    // 4.8: restarted from inside an agent session (a `default` ceiling), an account that defaults to
    // bypassPermissions does not lift it: the mode is pinned on the command line, at the ceiling.
    fs.writeFileSync(path.join(cfg, "settings.json"), JSON.stringify({ permissions: { defaultMode: "bypassPermissions" } }));
    const held = respawn({ CLAUDECODE: "1" });
    assert.equal(held[held.indexOf("--permission-mode") + 1], "default", held.join(" "));
    assert.ok(!held.includes("bypassPermissions") && !held.includes("--dangerously-skip-permissions"), held.join(" "));
    // Its own recorded mode, at or below the ceiling, is the one kept.
    fs.appendFileSync(path.join(cfg, "projects", "-w", `${s.sessionId}.jsonl`), `${JSON.stringify({ type: "user", permissionMode: "plan" })}\n`);
    const own = respawn({ CLAUDECODE: "1" });
    assert.equal(own[own.indexOf("--permission-mode") + 1], "plan", own.join(" "));
  } finally {
    host.killServer();
  }
});

test("4.8 review item 3: host respawn before the first turn keeps the plan its start pinned, not the account's bypassPermissions", gate, async () => {
  const { execFileSync } = await import("node:child_process");
  const CLI = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../dist/index.js");
  if (!fs.existsSync(CLI)) return;
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "h-"));
  const out = path.join(home, "out");
  fs.mkdirSync(out);
  const bin = stubBin(home);
  fs.writeFileSync(path.join(home, "state.json"), JSON.stringify({ binaryPaths: { claude: bin } }));
  const cfg = path.join(home, "claude", "work", "config");
  fs.mkdirSync(cfg, { recursive: true });
  fs.writeFileSync(path.join(cfg, "settings.json"), JSON.stringify({ permissions: { defaultMode: "bypassPermissions" } }));
  const socket = `as-test-rp-${process.pid}`;
  const host = new TmuxHost(home, { socket });
  try {
    const s = host.start({ provider: "claude", account: "work", configDir: cfg, cwd: home, bin, args: ["--permission-mode", "plan"], env: { AS_STUB_OUT: out } });
    assert.ok(waitFor(() => fs.readdirSync(out).length === 1));
    fs.rmSync(out, { recursive: true });
    fs.mkdirSync(out);
    execFileSync("node", [CLI, "host", "respawn", s.key, "--model", "sonnet"], { env: { ...process.env, AGENT_SWITCH_HOME: home, AGENT_SWITCH_HOST_SOCKET: socket, AS_STUB_OUT: out }, stdio: ["ignore", "pipe", "pipe"] });
    assert.ok(waitFor(() => fs.readdirSync(out).length === 1), "restarted");
    const argv = JSON.parse(fs.readFileSync(path.join(out, fs.readdirSync(out)[0]), "utf8")).argv as string[];
    assert.equal(argv[argv.indexOf("--permission-mode") + 1], "plan", argv.join(" "));
    assert.equal(host.record(s.key)?.startMode, "plan", "the restart pinned it again");
  } finally {
    host.killServer();
  }
});

test("pinnedMode: the permission mode a start's own command line pins, read back on Nexus's order; anything else is null", () => {
  assert.equal(TmuxHost.pinnedMode("claude", ["--permission-mode", "plan", "--resume", "x"]), "plan");
  assert.equal(TmuxHost.pinnedMode("claude", ["--resume", "x"]), null);
  // Text after `--` is a prompt, never a flag.
  assert.equal(TmuxHost.pinnedMode("claude", ["--", "--permission-mode", "bypassPermissions"]), null);
  assert.equal(TmuxHost.pinnedMode("codex", ["resume", "--sandbox", "read-only", "--ask-for-approval", "never", "t1"]), "plan");
  assert.equal(TmuxHost.pinnedMode("codex", ["--sandbox", "read-only", "--ask-for-approval", "untrusted"]), "default");
  assert.equal(TmuxHost.pinnedMode("codex", ["--sandbox", "workspace-write", "--ask-for-approval", "on-request"]), "auto");
  assert.equal(TmuxHost.pinnedMode("codex", ["--dangerously-bypass-approvals-and-sandbox"]), "bypassPermissions");
  assert.equal(TmuxHost.pinnedMode("codex", ["--sandbox", "read-only"]), null, "half a pair says nothing sure");
  assert.equal(TmuxHost.pinnedMode("antigravity", ["--permission-mode", "plan"]), null);
});

test("the hosted record keeps the mode its start pinned; a restart pins it anew or drops it (review item 1)", { skip: process.platform === "win32" ? "the recording tmux stand-in is a shell script" : false }, () => {
  const root = tmp();
  const t = recordingTmux(root);
  const host = new TmuxHost(root, { socket: "rec", tmux: t.bin });
  const c = host.start({ provider: "claude", account: "work", configDir: "/cfg", cwd: root, bin: "claude", args: ["--permission-mode", "plan"] }, "agent-nexus");
  assert.equal(host.record(c.key)?.startMode, "plan");
  const x = host.start({ provider: "codex", account: "work", configDir: "/cfg", cwd: root, bin: "codex", args: ["--sandbox", "read-only", "--ask-for-approval", "never"] }, "agent-nexus");
  assert.equal(host.record(x.key)?.startMode, "plan");
  const free = host.start({ provider: "claude", account: "work", configDir: "/cfg", cwd: root, bin: "claude" }, "agent-nexus");
  assert.equal(host.record(free.key)?.startMode, undefined);
  host.respawn(c.key, { provider: "claude", account: "work", configDir: "/cfg", cwd: root, bin: "claude", args: ["--permission-mode", "default", "--resume", c.sessionId] }, "agent-nexus");
  assert.equal(host.record(c.key)?.startMode, "default");
  host.respawn(c.key, { provider: "claude", account: "work", configDir: "/cfg", cwd: root, bin: "claude", args: ["--resume", c.sessionId] }, "agent-nexus");
  assert.equal(host.record(c.key)?.startMode, undefined, "a restart that pins nothing runs under the account; the old pin no longer says what it runs in");
  assert.equal(host.record("claude/work/none"), null);
});

/** A stand-in for tmux that records every argv and answers with a window id. */
function recordingTmux(dir: string): { bin: string; calls: () => string[][]; at: (verb: string) => number | undefined } {
  const log = path.join(dir, "tmux-calls.jsonl");
  const bin = path.join(dir, "fake-tmux");
  fs.writeFileSync(bin, `#!/bin/sh\nnode -e 'require("fs").appendFileSync(process.argv[1], JSON.stringify([Date.now(), ...process.argv.slice(2)]) + "\\n")' "${log}" "$@"\necho @7\n`, { mode: 0o755 });
  return { bin, calls: () => (fs.existsSync(log) ? fs.readFileSync(log, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l).slice(1)) : []), at: (verb: string) => (fs.existsSync(log) ? fs.readFileSync(log, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)).find((a) => a.includes(verb))?.[0] : undefined) };
}

test("a view of a hosted session shows only that session: no status line, and Ctrl-B stays the agent's (arena r3 01 F3)", { skip: process.platform === "win32" ? "the recording tmux stand-in is a shell script" : false }, () => {
  const root = tmp();
  const t = recordingTmux(root);
  const host = new TmuxHost(root, { socket: "rec", tmux: t.bin });
  const s = host.start({ provider: "claude", account: "work", configDir: "/cfg", cwd: root, bin: "claude" }, "agent-nexus");
  const before = t.calls().length;
  const attach = host.view(s.key, "app1");
  const calls = t.calls().slice(before);
  // Agent Nexus's own server never reads the user's ~/.tmux.conf; the options live on the view session.
  for (const c of calls) assert.deepEqual(c.slice(0, 4), ["-L", "rec", "-f", "/dev/null"]);
  assert.deepEqual(attach.slice(1, 5), ["-L", "rec", "-f", "/dev/null"]);
  const set = calls.flatMap((c) => c.slice(4).join(" ").split(" ; ")).filter((x) => x.startsWith("set-option"));
  for (const opt of ["status off", "prefix None", "prefix2 None"]) assert.ok(set.includes(`set-option -t =view-app1: ${opt}`), `the view sets ${opt}: ${JSON.stringify(set)}`);
});

test("no tmux call starts a default login shell: every new session, window or respawn names its program", { skip: process.platform === "win32" ? "the recording tmux stand-in is a shell script" : false }, () => {
  // A window without a program runs the person's login shell. A view's grouped `new-session -t` spawns one
  // and drops it at once; on macOS that shell then hangs for good opening its closed pty and holds a tty.
  const root = tmp();
  const t = recordingTmux(root);
  // No session exists on this stand-in, so every start and the view create one.
  fs.writeFileSync(t.bin, fs.readFileSync(t.bin, "utf8").replace("echo @7", 'for a; do [ "$a" = has-session ] && exit 1; done\necho @7'));
  const host = new TmuxHost(root, { socket: "rec", tmux: t.bin });
  const opts = { provider: "claude" as const, account: "work", configDir: "/cfg", cwd: root, bin: "claude" };
  const s = host.start(opts, "agent-nexus");
  host.start(opts, "agent-nexus");
  host.view(s.key, "app1");
  host.respawn(s.key, { ...opts, account: "side" }, "agent-nexus");
  host.park(`claude/side/${s.sessionId}`, ["sh", "-c", "read x"]);
  const invocations = t.calls().map((c) => c.slice(4).join("\u0000").split("\u0000;\u0000").map((part) => part.split("\u0000")));
  const spawning = invocations.flatMap((inv) => inv.map((c, i) => ({ c, before: inv.slice(0, i) }))).filter(({ c }) => ["new-session", "new-window", "split-window", "respawn-pane", "respawn-window"].includes(c[0]!));
  const grouped = spawning.filter(({ c }) => c[0] === "new-session" && c.includes("-t"));
  assert.ok(grouped.some(({ c }) => c.includes("view-app1")), `the view's grouped session is checked: ${JSON.stringify(spawning)}`);
  for (const { c, before } of spawning) {
    if (grouped.some((g) => g.c === c)) {
      // tmux refuses a program with -t, and still spawns a first window: its default-shell must be one that exits.
      const set = before.find((b) => b[0] === "set-option" && b.includes("default-shell"));
      assert.ok(set && fs.existsSync(set.at(-1)!) && path.basename(set.at(-1)!) === "true", `a grouped session spawns no login shell: ${JSON.stringify([...before, c])}`);
      continue;
    }
    const dash = c.indexOf("--");
    // Two or more words: tmux runs them itself, not through `$SHELL -c`.
    assert.ok(dash >= 0 && c.length - dash - 1 >= 2, `names its program directly: ${JSON.stringify(c)}`);
  }
  // tmux exports default-shell as SHELL into every later pane: an agent's `$SHELL -c` must not become `true`.
  const commands = invocations.flat();
  const unsets = (c: string[]) => c.some((a) => a.startsWith("-") && a.includes("u"));
  const last = (pred: (c: string[]) => boolean) => commands.map((c, i) => (pred(c) ? i : -1)).reduce((a, b) => Math.max(a, b), -1);
  const lastSet = last((c) => c[0] === "set-option" && c.includes("default-shell") && !unsets(c));
  const lastUnset = last((c) => c[0] === "set-option" && c.includes("default-shell") && unsets(c));
  assert.ok(lastSet >= 0 && lastUnset > lastSet, `the quiet default-shell is taken back after the view: ${JSON.stringify(commands.filter((c) => c.includes("default-shell")))}`);
});

test("a hosted Codex window gets a read-only pipe to the program-status reader; Claude does not", { skip: process.platform === "win32" ? "the recording tmux stand-in is a shell script" : false }, () => {
  const root = tmp();
  const t = recordingTmux(root);
  const host = new TmuxHost(root, { socket: "rec", tmux: t.bin });
  const s = host.start({ provider: "codex", account: "work", configDir: "/cfg", cwd: root, bin: "codex" }, "'/usr/bin/node' '/opt/as/index.js'");
  const pipes = t.calls().filter((a) => a.includes("pipe-pane"));
  assert.equal(pipes.length, 1, "one pipe per hosted Codex window");
  assert.ok(Date.parse(s.startedAt) <= (t.at("pipe-pane") ?? 0), "the start is stamped before the pipe can deliver a report");
  const args = pipes[0].slice(pipes[0].indexOf("pipe-pane"));
  assert.deepEqual(args.slice(0, 4), ["pipe-pane", "-O", "-t", s.window]);
  assert.ok(!args.includes("-I") && !args.includes("-o"), "output direction only, never input");
  assert.equal(args[4], `'/usr/bin/node' '/opt/as/index.js' __program-status '${programStatusFile(root, s.sessionId)}'`);

  host.respawn(s.key, { provider: "codex", account: "side", configDir: "/cfg2", cwd: root, bin: "codex", args: ["resume", s.sessionId] }, "'/usr/bin/node' '/opt/as/index.js'");
  assert.equal(t.calls().filter((a) => a.includes("pipe-pane")).length, 2, "a respawned Codex window is piped again");

  const t2 = recordingTmux(fs.mkdtempSync(path.join(os.tmpdir(), "asw-host-")));
  new TmuxHost(root, { socket: "rec2", tmux: t2.bin }).start({ provider: "claude", account: "work", configDir: "/cfg", cwd: root, bin: "claude" }, "agent-nexus");
  assert.equal(t2.calls().filter((a) => a.includes("pipe-pane")).length, 0);
});

test("CLI: a hosted Codex window's own OSC 7501 report reaches sessions --json as runtime source program", gate, () => {
  const root = fs.realpathSync(tmp());
  const cli = path.resolve(path.dirname(new URL(import.meta.url).pathname), "../src/index.js");
  const cfg = path.join(root, "codex", "work", "config");
  fs.mkdirSync(cfg, { recursive: true });
  const bin = path.join(root, "fake-codex");
  fs.writeFileSync(
    bin,
    `#!/bin/sh
d="$CODEX_HOME/sessions/2026/11/23"; mkdir -p "$d"
printf '{"type":"session_meta","payload":{"cwd":"%s","thread_source":"user"}}\\n' "$(pwd -P)" > "$d/rollout-2026-11-23T10-00-00-0199a1b2-c3d4-4e5f-8a9b-0c1d2e3f4a5b.jsonl"
sleep 0.5
printf '\\033]0;codex\\007\\033]7501;state=idle:app=codex\\007hello\\r\\n'
printf '\\033]7501;state=working:app=codex\\033\\\\'
sleep 30
`,
    { mode: 0o755 },
  );
  const socket = `as-test-p-${process.pid}`;
  const host = new TmuxHost(root, { socket });
  try {
    const q = (s: string) => `'${s}'`;
    const s = host.start({ provider: "codex", account: "work", configDir: cfg, cwd: root, bin }, `${q(process.execPath)} ${q(cli)}`);
    const file = programStatusFile(root, s.sessionId);
    assert.ok(waitFor(() => fs.existsSync(file) && fs.readFileSync(file, "utf8").includes("working"), 5000), "the reader wrote the state");
    const r = spawnSync(process.execPath, [cli, "sessions", "--provider", "codex", "--json"], { env: { ...process.env, AGENT_SWITCH_HOME: root, AGENT_SWITCH_HOST_SOCKET: socket }, encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    const rows = JSON.parse(r.stdout);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].live, true, "live by its host record");
    assert.equal(rows[0].runtime?.state, "working");
    assert.equal(rows[0].runtime?.source, "program");
    assert.equal(rows[0].hostKey, s.key, "the matched rollout names the window it belongs to");

    host.end(s.key);
    assert.equal(fs.existsSync(file), false, "ending the window drops its state");
  } finally {
    host.killServer();
  }
});

test("a terminal start in the real host: the env file reaches the program and is gone, the exit status is read, closing the view keeps the session", gate, () => {
  const root = tmp();
  const socket = `as-test-env-${process.pid}`;
  const host = new TmuxHost(root, { socket });
  const seen = path.join(root, "seen");
  const bin = path.join(root, "fake-claude");
  // Writes what it got, then ends with status 3 — a program typed in a terminal that the person exits.
  fs.writeFileSync(bin, `#!/bin/sh\nprintf '%s|%s' "$FROM_SHELL" "$CLAUDE_CONFIG_DIR" > "${seen}"\nexit 3\n`, { mode: 0o755 });
  const envFile = path.join(root, "env.sh");
  fs.writeFileSync(envFile, "export FROM_SHELL='it'\\''s mine'\n", { mode: 0o600 });
  try {
    const s = host.start({ provider: "claude", account: "work", configDir: "/cfg/work", cwd: root, bin, envFile }, "h");
    assert.ok(waitFor(() => host.paneState(s.key)?.dead === true), "the program ended");
    assert.equal(fs.readFileSync(seen, "utf8"), "it's mine|/cfg/work", "the shell's variable and the host's own config dir");
    assert.equal(fs.existsSync(envFile), false, "the window removed its env file");
    assert.deepEqual(host.paneState(s.key), { dead: true, status: 3 });
    host.view(s.key, "term1");
    host.closeView("term1");
    assert.equal(spawnSync("tmux", ["-L", socket, "has-session", "-t", "=view-term1"]).status === 0, false, "the view is closed");
    assert.deepEqual(host.list().map((r) => r.key), [s.key], "closing a view never ends the session");
    host.end(s.key);
    assert.equal(host.paneState(s.key), null);
  } finally {
    host.killServer();
  }
});

test("a view never shows tmux's dots and a window follows the views that show it; an old tmux without the option still attaches", { skip: process.platform === "win32" ? "the recording tmux stand-in is a shell script" : false }, () => {
  const root = tmp();
  const t = recordingTmux(root);
  const host = new TmuxHost(root, { socket: "rec", tmux: t.bin });
  const s = host.start({ provider: "claude", account: "work", configDir: "/cfg", cwd: root, bin: "claude" }, "agent-nexus");
  const before = t.calls().length;
  const attach = host.view(s.key, "app1");
  const calls = t.calls().slice(before).map((c) => c.slice(4));
  const fill = calls.find((c) => c.includes("fill-character"));
  assert.deepEqual(fill, ["set-option", "-g", "-w", "fill-character", " "], "set in a call of its own, so a tmux that refuses it changes nothing else");
  assert.ok(calls.some((c) => c.join(" ") === "set-option -g -w aggressive-resize on"));
  assert.ok(attach.includes("attach-session"));
});

test("a start that fails after the window is up says the program started, so its worktree is never taken back", { skip: process.platform === "win32" ? "the recording tmux stand-in is a shell script" : false }, () => {
  const root = tmp();
  const t = recordingTmux(root);
  // The registry cannot be written: a folder stands where its file goes.
  fs.mkdirSync(path.join(root, "host", "sessions.json", "x"), { recursive: true });
  const host = new TmuxHost(root, { socket: "rec", tmux: t.bin });
  let err: unknown;
  try {
    host.start({ provider: "claude", account: "work", configDir: "/cfg", cwd: root, bin: "claude" }, "agent-nexus");
  } catch (e) {
    err = e;
  }
  assert.ok(err instanceof Error, "the start fails");
  assert.equal((err as Error & { started?: boolean }).started, true, String(err));
  assert.match((err as Error & { key?: string }).key ?? "", /^claude\/work\//);
});

test("a start tmux refuses is not a started program", { skip: process.platform === "win32" ? "the stand-in is a shell script" : false }, () => {
  const root = tmp();
  const bin = path.join(root, "failing-tmux");
  fs.writeFileSync(bin, "#!/bin/sh\necho refused >&2\nexit 1\n", { mode: 0o755 });
  const host = new TmuxHost(root, { socket: "rec", tmux: bin });
  let err: unknown;
  try {
    host.start({ provider: "claude", account: "work", configDir: "/cfg", cwd: root, bin: "claude" }, "agent-nexus");
  } catch (e) {
    err = e;
  }
  assert.ok(err instanceof Error);
  assert.notEqual((err as Error & { started?: boolean }).started, true);
});

test("two concurrent host starts both land in sessions.json: the registry is changed under its file lock (swarm 1.2)", { skip: process.platform === "win32" ? "the tmux stand-in is a shell script" : false }, async () => {
  const { spawn } = await import("node:child_process");
  const { pathToFileURL, fileURLToPath } = await import("node:url");
  const root = tmp();
  const tmuxBin = path.join(root, "fast-tmux");
  fs.writeFileSync(tmuxBin, "#!/bin/sh\necho @7\n", { mode: 0o755 });
  const mod = pathToFileURL(path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../src/host/tmux-host.js")).href;
  const child = path.join(root, "starter.mjs");
  fs.writeFileSync(child, `import { TmuxHost } from ${JSON.stringify(mod)};\nconst host = new TmuxHost(process.argv[2], { socket: "rec", tmux: process.argv[3] });\nfor (let i = 0; i < 25; i++) host.start({ provider: "codex", account: process.argv[4], configDir: "/cfg", cwd: process.argv[2], bin: "codex" }, "agent-nexus");\n`);
  const run = (account: string) =>
    new Promise<number>((resolve) => spawn(process.execPath, [child, root, tmuxBin, account], { stdio: "ignore" }).on("exit", (code) => resolve(code ?? -1)));
  assert.deepEqual(await Promise.all([run("one"), run("two")]), [0, 0]);
  const reg = JSON.parse(fs.readFileSync(path.join(root, "host", "sessions.json"), "utf8")) as Record<string, { account: string }>;
  const byAccount = (a: string) => Object.values(reg).filter((s) => s.account === a).length;
  assert.deepEqual([byAccount("one"), byAccount("two")], [25, 25], "no start overwrote another");
});

// Swarm 4.5: a judge that cannot write (docs/evidence/swarm-spikes-2026-12-16.md (b)).
test("readOnlySettings: Write/Edit/NotebookEdit denied next to the clips rules, a closed sandbox over the folder and its real path, the same hooks", () => {
  const root = tmp();
  const host = new TmuxHost(root);
  const base = host.hookSettings("agent-nexus");
  const ro = TmuxHost.readOnlySettings(base, "/work/link", "/work/real");
  for (const tool of ["Write", "Edit", "NotebookEdit"]) assert.ok(ro.permissions.deny.includes(tool), `${tool} missing: ${ro.permissions.deny}`);
  for (const rule of base.permissions.deny) assert.ok(ro.permissions.deny.includes(rule), `clips rule ${rule} dropped`);
  assert.ok(base.permissions.deny.length > 0, "the base carries the clips rules");
  assert.deepEqual(ro.hooks, base.hooks);
  assert.deepEqual(ro.sandbox, { enabled: true, failIfUnavailable: true, autoAllowBashIfSandboxed: true, allowUnsandboxedCommands: false, filesystem: { denyWrite: ["/work/link", "/work/real"] } });
  // The base is not changed: the shared hooks file never gets the judge's restrictions, nor the judge the shared file.
  assert.ok(!base.permissions.deny.includes("Write"));
  assert.deepEqual(TmuxHost.readOnlySettings(base, "/same", "/same").sandbox.filesystem.denyWrite, ["/same"]);
});

test("programArgv: a read-only Claude start runs on its own settings file only, with --strict-mcp-config and plan; a normal start is unchanged", () => {
  const o = { provider: "claude", account: "work", configDir: "/c", cwd: "/w", bin: "claude" };
  const argv = TmuxHost.programArgv({ ...o, readOnly: true, args: ["--permission-mode", "bypassPermissions", "--", "--permission-mode x"] }, "u-1", "/ro/u-1.json");
  assert.equal(argv.filter((a) => a === "--settings").length, 1, "exactly one --settings: two do not merge");
  assert.equal(argv[argv.indexOf("--settings") + 1], "/ro/u-1.json");
  assert.ok(argv.includes("--strict-mcp-config"));
  const end = argv.indexOf("--");
  const flags = argv.slice(0, end);
  assert.deepEqual(flags.filter((a, i) => flags[i - 1] === "--permission-mode"), ["plan"], "no other mode survives in front of the prompt");
  assert.deepEqual(argv.slice(end), ["--", "--permission-mode x"], "the prompt is left as it is");
  assert.deepEqual(TmuxHost.programArgv(o, "u-1", "/h.json"), ["claude", "--session-id", "u-1", "--settings", "/h.json"]);
  // Nothing a caller adds may undo it: a later --settings replaces the earlier one, an MCP file adds tools, a skip flag lifts every check.
  const loose = TmuxHost.programArgv({ ...o, readOnly: true, args: ["--settings", "/open.json", "--mcp-config", "/m.json", "--mcp-config=/n.json", "--setting-sources", "user", "--dangerously-skip-permissions", "--allow-dangerously-skip-permissions", "--model", "opus"] }, "u-1", "/ro/u-1.json");
  assert.deepEqual(loose, ["claude", "--session-id", "u-1", "--settings", "/ro/u-1.json", "--strict-mcp-config", "--setting-sources", "", "--permission-mode", "plan", "--model", "opus"]);
});

test("a read-only Claude start writes <root>/host/read-only/<id>.json (0600, folder 0700) and starts on it; host end removes it", { skip: process.platform === "win32" ? "the recording tmux stand-in is a shell script" : false }, () => {
  const root = tmp();
  const t = recordingTmux(root);
  const host = new TmuxHost(root, { socket: "rec", tmux: t.bin });
  const s = host.start({ provider: "claude", account: "work", configDir: "/cfg", cwd: root, bin: "claude", readOnly: true }, "agent-nexus");
  const file = path.join(root, "host", "read-only", `${s.sessionId}.json`);
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.equal(fs.statSync(path.dirname(file)).mode & 0o777, 0o700);
  const body = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.ok(body.sandbox.filesystem.denyWrite.includes(root));
  assert.ok(body.sandbox.filesystem.denyWrite.includes(fs.realpathSync.native(root)));
  const started = t.calls().find((c) => c.includes("new-session") || c.includes("new-window"))!;
  assert.equal(started[started.indexOf("--settings") + 1], file);
  assert.ok(!started.includes(host.settingsFile), "never the shared hooks file");
  assert.equal(host.record(s.key)?.readOnly, true);
  assert.equal(host.record(s.key)?.startMode, "plan");
  host.end(s.key);
  assert.equal(fs.existsSync(file), false);
});

test("fail closed: a read-only settings file that cannot be written stops the start before tmux makes a window", { skip: process.platform === "win32" ? "the recording tmux stand-in is a shell script" : false }, () => {
  const root = tmp();
  const t = recordingTmux(root);
  // A file stands where the folder goes.
  fs.mkdirSync(path.join(root, "host"), { recursive: true });
  fs.writeFileSync(path.join(root, "host", "read-only"), "");
  const host = new TmuxHost(root, { socket: "rec", tmux: t.bin });
  assert.throws(() => host.start({ provider: "claude", account: "work", configDir: "/cfg", cwd: root, bin: "claude", readOnly: true }, "agent-nexus"));
  assert.equal(t.calls().some((c) => c.includes("new-session") || c.includes("new-window")), false, "no window");
  assert.equal(fs.existsSync(path.join(root, "host", "sessions.json")), false);
});

test("a read-only start of a tool that cannot be held read-only is refused; a Codex one must pin plan", { skip: process.platform === "win32" ? "the recording tmux stand-in is a shell script" : false }, () => {
  const root = tmp();
  const t = recordingTmux(root);
  const host = new TmuxHost(root, { socket: "rec", tmux: t.bin });
  assert.throws(() => host.start({ provider: "antigravity", account: "work", configDir: "/cfg", cwd: root, bin: "agy", readOnly: true }, "agent-nexus"), /read-only/);
  assert.throws(() => host.start({ provider: "codex", account: "work", configDir: "/cfg", cwd: root, bin: "codex", readOnly: true, args: ["--sandbox", "workspace-write", "--ask-for-approval", "never"] }, "agent-nexus"), /read-only/);
  assert.equal(t.calls().some((c) => c.includes("new-session") || c.includes("new-window")), false);
  const x = host.start({ provider: "codex", account: "work", configDir: "/cfg", cwd: root, bin: "codex", readOnly: true, args: ["--sandbox", "read-only", "--ask-for-approval", "never"] }, "agent-nexus");
  assert.equal(host.record(x.key)?.readOnly, true);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(root, "host", "read-only", `${x.sessionId}.json`), "utf8")), { readOnly: true, provider: "codex" }, "Codex gets a marker, no settings");
});

test("a read-only session restarts read-only: its own file, --strict-mcp-config and plan again", { skip: process.platform === "win32" ? "the recording tmux stand-in is a shell script" : false }, () => {
  const root = tmp();
  const t = recordingTmux(root);
  const host = new TmuxHost(root, { socket: "rec", tmux: t.bin });
  const s = host.start({ provider: "claude", account: "work", configDir: "/cfg", cwd: root, bin: "claude", readOnly: true }, "agent-nexus");
  host.respawn(s.key, { provider: "claude", account: "work", configDir: "/cfg", cwd: root, bin: "claude", args: ["--permission-mode", "default", "--resume", s.sessionId] }, "agent-nexus");
  const re = t.calls().find((c) => c.includes("respawn-pane"))!;
  assert.equal(re[re.indexOf("--settings") + 1], path.join(root, "host", "read-only", `${s.sessionId}.json`));
  assert.ok(re.includes("--strict-mcp-config"));
  assert.equal(re[re.indexOf("--permission-mode") + 1], "plan");
  assert.equal(re.filter((a) => a === "--permission-mode").length, 1);
  assert.equal(host.record(s.key)?.readOnly, true);
  assert.equal(host.record(s.key)?.startMode, "plan");
});

test("sweepReadOnlySettings removes an old file no session owns and keeps a live session's and a young one", { skip: process.platform === "win32" ? "the recording tmux stand-in is a shell script" : false }, () => {
  const root = tmp();
  const t = recordingTmux(root);
  const host = new TmuxHost(root, { socket: "rec", tmux: t.bin });
  const s = host.start({ provider: "claude", account: "work", configDir: "/cfg", cwd: root, bin: "claude", readOnly: true }, "agent-nexus");
  const dir = path.join(root, "host", "read-only");
  fs.writeFileSync(path.join(dir, "orphan-1.json"), "{}");
  fs.writeFileSync(path.join(dir, "young-1.json"), "{}");
  const old = new Date(Date.now() - 3_600_000);
  fs.utimesSync(path.join(dir, "orphan-1.json"), old, old);
  fs.utimesSync(path.join(dir, `${s.sessionId}.json`), old, old);
  const gone = host.sweepReadOnlySettings(new Set([s.sessionId]), 60_000);
  assert.deepEqual(gone, ["orphan-1.json"]);
  assert.deepEqual(fs.readdirSync(dir).sort(), [`${s.sessionId}.json`, "young-1.json"].sort());
});
