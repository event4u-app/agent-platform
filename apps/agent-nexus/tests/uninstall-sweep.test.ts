import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

import { agyPasswordService } from "../src/agy-keychain.js";
import { removeFromSearchList, searchListWithout, type RunResult } from "../src/mac-signing.js";
import { withoutShellIntegration } from "../src/shellenv.js";
import { parseKeep, sweepAutostart, sweepClaude } from "../src/uninstall-sweep.js";

// road-to-stores-that-leave-with-their-owner 2.3: `uninstall --force` removes
// what the product created outside its state folder, and `--keep` keeps exactly
// what it names. Runs the BUILT CLI in a throw-away HOME; `security` is a fake
// keychain on PATH, so no real keychain, rc file or LaunchAgent is touched.
const CLI = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../dist/index.js");
const gate = { skip: process.platform === "win32" ? "POSIX shell stubs" : fs.existsSync(CLI) ? false : "run `npm run build` first (dist/index.js missing)" };

const OUR_HOOK = { asw_managed: true, hooks: [{ type: "command", command: "agent-nexus __hook-event", async: true, asw_managed: true }] };
const PERSON_HOOK = { hooks: [{ type: "command", command: "say done" }] };
const CHAT_HOOK = { asw_managed: true, asw_chat: true, hooks: [{ type: "command", command: "agent-nexus __chat-hint", timeout: 5, asw_managed: true }] };

interface Planted {
  home: string;
  root: string;
  keychain: string;
  bin: string;
  zshrc: string;
  bashrc: string;
  autostart: string;
  otherAgent: string;
  settings: string;
  history: string;
  claudeCreds: string;
  merge: string;
  webview: string[];
  inRoot: string[];
  agyService: string;
}

/** A home as the product leaves it: every F2 store planted where and as the product writes it. */
function plant(): Planted {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "asw-uninstall-"));
  const root = path.join(home, ".agent-switch");
  const work = path.join(root, "claude", "work");
  const workCfg = path.join(work, "config");
  fs.mkdirSync(workCfg, { recursive: true });
  fs.writeFileSync(path.join(workCfg, ".claude.json"), "{}");
  const statusline = `${CLI} __statusline`;
  fs.writeFileSync(path.join(work, "statusline-installed"), `${statusline}\n`);
  const inRoot = [
    path.join(workCfg, "settings.json.pre-claude-settings"),
    path.join(workCfg, "history.jsonl.pre-share"),
    path.join(workCfg, ".credentials.json.rebind-quarantine"),
  ];
  for (const f of inRoot) fs.writeFileSync(f, "{}");
  const agyCfg = path.join(root, "antigravity", "g", "config");
  fs.mkdirSync(agyCfg, { recursive: true });
  fs.writeFileSync(path.join(root, "login-mail.json"), JSON.stringify({ v: 3, mailboxes: [{ id: "ms-me", kind: "microsoft", address: "me@example.com" }] }));

  const zshrc = path.join(home, ".zshrc");
  fs.writeFileSync(zshrc, 'export FOO=1\n\n# agent-nexus shell integration\neval "$(agent-nexus shellenv)"\n');
  const bashrc = path.join(home, ".bashrc");
  fs.writeFileSync(bashrc, 'alias ll="ls -l"\neval "$(agent-switch shellenv)"\n');

  const agents = path.join(home, "Library", "LaunchAgents");
  fs.mkdirSync(agents, { recursive: true });
  let autostart: string;
  if (process.platform === "darwin") {
    autostart = path.join(agents, "agent-nexus.plist");
    fs.writeFileSync(autostart, `<?xml version="1.0"?><plist><dict><key>Label</key><string>agent-nexus</string><key>ProgramArguments</key><array><string>/Applications/agent-nexus.app/Contents/MacOS/agent-nexus</string></array><key>RunAtLoad</key><true/></dict></plist>`);
  } else {
    autostart = path.join(home, ".config", "autostart", "agent-nexus.desktop");
    fs.mkdirSync(path.dirname(autostart), { recursive: true });
    fs.writeFileSync(autostart, "[Desktop Entry]\nType=Application\nName=agent-nexus\nExec=/usr/bin/agent-nexus\n");
  }
  const otherAgent = path.join(agents, "com.example.other.plist");
  fs.writeFileSync(otherAgent, "<plist/>");

  const claude = path.join(home, ".claude");
  fs.mkdirSync(claude, { recursive: true });
  const settings = path.join(claude, "settings.json");
  fs.writeFileSync(
    settings,
    JSON.stringify({
      model: "opus",
      env: { DISABLE_AUTOUPDATER: "1" },
      autoContinueAtUsageLimit: true,
      hooks: { Stop: [OUR_HOOK, PERSON_HOOK], UserPromptSubmit: [CHAT_HOOK] },
      statusLine: { type: "command", command: statusline, padding: 0 },
    }),
  );
  const history = path.join(claude, "history.jsonl");
  fs.writeFileSync(history, '{"display":"my prompt","timestamp":1}\n');
  const claudeCreds = path.join(claude, ".credentials.json");
  fs.writeFileSync(claudeCreds, '{"claudeAiOauth":{}}');
  const merge = path.join(claude, "history.jsonl.agent-switch-merge");
  fs.writeFileSync(merge, "");

  const webview = [path.join(home, "Library", "WebKit", "com.event4u.agent-nexus"), path.join(home, "Library", "Caches", "com.event4u.agent-nexus")];
  if (process.platform === "darwin") for (const d of webview) (fs.mkdirSync(d, { recursive: true }), fs.writeFileSync(path.join(d, "localstorage.sqlite3"), "x"));

  // The keychain: one service per line; the fake `security` lists and deletes them.
  const agyService = agyPasswordService(agyCfg);
  const keychain = path.join(home, "keychain.txt");
  fs.writeFileSync(
    keychain,
    [agyService, "agent-switch.agy.0123456789abcdef", "agent-switch.login-mail.ms-me", "agent-switch.login-mail.graph", "Claude Code-credentials", "other.app.password"].join("\n") + "\n",
  );
  const bin = path.join(home, "bin");
  fs.mkdirSync(bin);
  fs.writeFileSync(
    path.join(bin, "security"),
    `#!/bin/sh
state="${keychain}"
case "$1" in
  dump-keychain)
    while IFS= read -r s; do [ -n "$s" ] && printf '    "svce"<blob>="%s"\\n' "$s"; done < "$state"; exit 0;;
  delete-generic-password)
    svc=""; while [ $# -gt 0 ]; do [ "$1" = "-s" ] && svc="$2"; shift; done
    if grep -qxF "$svc" "$state"; then grep -vxF "$svc" "$state" > "$state.tmp" || true; mv "$state.tmp" "$state"; exit 0; fi
    exit 44;;
  *) exit 44;;
esac
`,
    { mode: 0o755 },
  );
  for (const tool of ["launchctl", "systemctl"]) fs.writeFileSync(path.join(bin, tool), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  return { home, root, keychain, bin, zshrc, bashrc, autostart, otherAgent, settings, history, claudeCreds, merge, webview, inRoot, agyService };
}

function uninstall(p: Planted, ...extra: string[]): { status: number | null; stdout: string; stderr: string } {
  const r = spawnSync("node", [CLI, "uninstall", ...extra], {
    env: { ...process.env, HOME: p.home, AGENT_SWITCH_HOME: p.root, XDG_CONFIG_HOME: path.join(p.home, ".config"), PATH: `${p.bin}${path.delimiter}${process.env.PATH ?? ""}` },
    encoding: "utf8",
  });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}

const services = (p: Planted) => fs.readFileSync(p.keychain, "utf8").split("\n").filter(Boolean);
const keychainTested = process.platform === "darwin";

test("`uninstall --force` leaves none of the product's stores outside its folder, and nothing of the person's", gate, () => {
  const p = plant();
  try {
    const r = uninstall(p, "--force");
    assert.equal(r.status, 0, r.stderr);
    // The state folder, with the .pre-* backups and the quarantined credential in it.
    assert.equal(fs.existsSync(p.root), false);
    for (const f of p.inRoot) assert.equal(fs.existsSync(f), false, f);
    // Shell: its own block goes, everything else stays (also the other product's line).
    assert.equal(fs.readFileSync(p.zshrc, "utf8"), "export FOO=1\n");
    assert.equal(fs.readFileSync(p.bashrc, "utf8"), 'alias ll="ls -l"\neval "$(agent-switch shellenv)"\n');
    // Autostart: the app's login item goes, another agent stays.
    assert.equal(fs.existsSync(p.autostart), false);
    assert.equal(fs.existsSync(p.otherAgent), true);
    // ~/.claude: only the product's hooks and status line go; the person's keys, hook, history and login stay.
    const s = JSON.parse(fs.readFileSync(p.settings, "utf8"));
    assert.deepEqual(s, { model: "opus", env: { DISABLE_AUTOUPDATER: "1" }, autoContinueAtUsageLimit: true, hooks: { Stop: [PERSON_HOOK] } });
    assert.equal(fs.readFileSync(p.history, "utf8"), '{"display":"my prompt","timestamp":1}\n');
    assert.equal(fs.existsSync(p.claudeCreds), true);
    assert.equal(fs.existsSync(p.merge), false);
    if (keychainTested) {
      // Keychain: the agy and login-mail entries (also an orphan of a removed profile) go; Claude Code's own and others stay.
      assert.deepEqual(services(p), ["Claude Code-credentials", "other.app.password"]);
      for (const d of p.webview) assert.equal(fs.existsSync(d), false, d);
    }
  } finally {
    fs.rmSync(p.home, { recursive: true, force: true });
  }
});

test("`uninstall --force --keep shell,keychain` keeps exactly those and removes the rest", gate, () => {
  const p = plant();
  try {
    const before = { zshrc: fs.readFileSync(p.zshrc, "utf8"), keychain: services(p) };
    const r = uninstall(p, "--force", "--keep", "shell,keychain");
    assert.equal(r.status, 0, r.stderr);
    assert.equal(fs.readFileSync(p.zshrc, "utf8"), before.zshrc);
    if (keychainTested) assert.deepEqual(services(p), before.keychain);
    assert.equal(fs.existsSync(p.root), false);
    assert.equal(fs.existsSync(p.autostart), false);
    assert.equal(JSON.parse(fs.readFileSync(p.settings, "utf8")).statusLine, undefined);
    if (keychainTested) for (const d of p.webview) assert.equal(fs.existsSync(d), false, d);
  } finally {
    fs.rmSync(p.home, { recursive: true, force: true });
  }
});

test("`uninstall --force --keep` with every part keeps every store outside the folder", gate, () => {
  const p = plant();
  try {
    const settings = fs.readFileSync(p.settings, "utf8");
    const r = uninstall(p, "--force", "--keep", "shell,autostart,claude,keychain,signing,webview");
    assert.equal(r.status, 0, r.stderr);
    assert.equal(fs.existsSync(p.root), false);
    assert.equal(fs.existsSync(p.autostart), true);
    assert.equal(fs.readFileSync(p.settings, "utf8"), settings);
    assert.equal(fs.existsSync(p.merge), true);
    if (keychainTested) for (const d of p.webview) assert.equal(fs.existsSync(d), true, d);
  } finally {
    fs.rmSync(p.home, { recursive: true, force: true });
  }
});

test("`uninstall --keep` with an unknown part refuses before deleting anything", gate, () => {
  const p = plant();
  try {
    const r = uninstall(p, "--force", "--keep", "shell,nope");
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /--keep takes shell, autostart, claude, keychain, signing, webview/);
    assert.equal(fs.existsSync(p.root), true);
    assert.equal(fs.existsSync(p.autostart), true);
  } finally {
    fs.rmSync(p.home, { recursive: true, force: true });
  }
});

test("`uninstall` without --force names the stores outside the folder and --keep", gate, () => {
  const p = plant();
  try {
    const out = execFileSync("node", [CLI, "uninstall"], { env: { ...process.env, HOME: p.home, AGENT_SWITCH_HOME: p.root }, encoding: "utf8" });
    assert.match(out, /shell/);
    assert.match(out, /--keep/);
    assert.equal(fs.readFileSync(p.zshrc, "utf8").includes("agent-nexus shellenv"), true);
  } finally {
    fs.rmSync(p.home, { recursive: true, force: true });
  }
});

test("parseKeep takes a comma list of known parts", () => {
  assert.deepEqual([...parseKeep(undefined)], []);
  assert.deepEqual([...parseKeep("shell, claude")], ["shell", "claude"]);
  assert.throws(() => parseKeep(true), /needs a list/);
  assert.throws(() => parseKeep("shell,x"), /--keep takes/);
  assert.throws(() => parseKeep(""), /needs a list/);
});

test("withoutShellIntegration removes only the installed block and loader lines", () => {
  assert.equal(withoutShellIntegration("a\n\n# agent-nexus shell integration\neval \"$(agent-nexus shellenv)\"\nb\n"), "a\nb\n");
  assert.equal(withoutShellIntegration("# agent-nexus shell integration\nagent-nexus shellenv --shell fish | source\n"), "");
  assert.equal(withoutShellIntegration('eval "$(agent-nexus shellenv)" # mine, with a comment\n'), null);
  assert.equal(withoutShellIntegration("nothing here\n"), null);
});

test("sweepClaude leaves a settings file that does not parse alone", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "asw-sweep-"));
  try {
    fs.writeFileSync(path.join(dir, "settings.json"), "{ not json");
    const r = sweepClaude(dir, { commands: [], binaries: [] });
    assert.equal(r.changed, false);
    assert.match(r.error ?? "", /does not parse/);
    assert.equal(fs.readFileSync(path.join(dir, "settings.json"), "utf8"), "{ not json");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("removeFromSearchList takes only the signing keychains off the user's search list", () => {
  const root = "/tmp/asw-root/signing";
  let list = ['"/Users/x/Library/Keychains/login.keychain-db"', `"${root}/agent-switch-signing.keychain-db"`, `"${root}/agent-switch-signing.keychain-db.unusable-1"`, '"/odd path/x.keychain"'];
  const calls: string[][] = [];
  const run = (_cmd: string, args: readonly string[]): RunResult => {
    calls.push([...args]);
    if (args[0] === "list-keychains" && args.length === 3) return { status: 0, stdout: list.join("\n") + "\n", stderr: "" };
    if (args[0] === "list-keychains" && args[3] === "-s") {
      list = args.slice(4).map((e) => `"${e}"`);
      return { status: 0, stdout: "", stderr: "" };
    }
    return { status: 1, stdout: "", stderr: "" };
  };
  assert.equal(removeFromSearchList({ platform: "darwin", root, run }), true);
  assert.deepEqual(list, ['"/Users/x/Library/Keychains/login.keychain-db"', '"/odd path/x.keychain"']);
  assert.equal(removeFromSearchList({ platform: "darwin", root, run }), false); // nothing left of ours: no write
  assert.equal(calls.filter((c) => c[3] === "-s").length, 1);
  assert.equal(removeFromSearchList({ platform: "linux", root, run }), false);
  assert.equal(searchListWithout(["/a/b.keychain"], root), null);
});

// Review findings on the sweep (road-to-stores-that-leave-with-their-owner, cross-model review).

test("`uninstall --force --keep` without a list refuses before deleting anything", gate, () => {
  const p = plant();
  try {
    const zshrc = fs.readFileSync(p.zshrc, "utf8");
    const r = uninstall(p, "--force", "--keep");
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /--keep needs a list/);
    assert.equal(fs.existsSync(p.root), true);
    assert.equal(fs.readFileSync(p.zshrc, "utf8"), zshrc);
    assert.equal(fs.existsSync(p.autostart), true);
  } finally {
    fs.rmSync(p.home, { recursive: true, force: true });
  }
});

test("withoutShellIntegration leaves a loader line that is not under the marker, as in a heredoc", () => {
  const heredoc = "cat > x.sh <<'EOF'\neval \"$(agent-nexus shellenv)\"\nEOF\n";
  assert.equal(withoutShellIntegration(heredoc), null);
  assert.equal(withoutShellIntegration("agent-nexus shellenv --shell fish | source\n"), null);
  // The block it wrote goes; a second, free-standing copy stays.
  assert.equal(withoutShellIntegration("a\n\n# agent-nexus shell integration\neval \"$(agent-nexus shellenv)\"\n" + heredoc), "a\n" + heredoc);
});

test("sweepClaude replaces the settings file in one rename, keeps its mode and a link stays a link", { skip: process.platform === "win32" ? "POSIX modes and links" : false }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "asw-sweep-"));
  try {
    const body = JSON.stringify({ model: "opus", hooks: { Stop: [OUR_HOOK, PERSON_HOOK] } });
    const file = path.join(dir, "settings.json");
    fs.writeFileSync(file, body, { mode: 0o644 });
    fs.chmodSync(file, 0o644);
    const ino = fs.statSync(file).ino;
    const r = sweepClaude(dir, { commands: [], binaries: [] });
    assert.equal(r.changed, true);
    assert.notEqual(fs.statSync(file).ino, ino, "written to a temp file and renamed over, never truncated in place");
    assert.equal(fs.statSync(file).mode & 0o777, 0o644);
    assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), { model: "opus", hooks: { Stop: [PERSON_HOOK] } });
    assert.deepEqual(fs.readdirSync(dir).sort(), ["settings.json"], "no temp or lock file left");

    // A settings.json that links to a dotfiles copy: the copy changes, the link stays.
    const dots = path.join(dir, "dotfiles");
    fs.mkdirSync(dots);
    fs.rmSync(file);
    fs.writeFileSync(path.join(dots, "settings.json"), body);
    fs.symlinkSync(path.join(dots, "settings.json"), file);
    assert.equal(sweepClaude(dir, { commands: [], binaries: [] }).changed, true);
    assert.equal(fs.lstatSync(file).isSymbolicLink(), true);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dots, "settings.json"), "utf8")).hooks, { Stop: [PERSON_HOOK] });
    assert.deepEqual(fs.readdirSync(dots), ["settings.json"]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("sweepAutostart on Windows deletes the desktop app's Run value only when it starts this app", () => {
  const RUN = "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run";
  const APPROVED = "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\Run";
  const machine = (data: string | null) => {
    const calls: string[][] = [];
    const run = (cmd: string, args: string[]) => {
      calls.push([cmd, ...args]);
      if (args[0] === "query") return data === null ? { status: 1, stdout: "" } : { status: 0, stdout: `\r\n${RUN}\r\n    agent-nexus    REG_SZ    ${data}\r\n\r\n` };
      if (args[0] === "delete") return { status: 0, stdout: "" };
      return null;
    };
    return { calls, run };
  };
  const ours = machine("C:\\Users\\me\\AppData\\Local\\agent-nexus\\agent-nexus.exe ");
  assert.deepEqual(sweepAutostart("C:\\Users\\me", "agent-nexus", "win32", {}, ours.run), [`${RUN}\\agent-nexus`]);
  assert.deepEqual(ours.calls.filter((c) => c[1] === "delete"), [
    ["reg", "delete", RUN, "/v", "agent-nexus", "/f"],
    ["reg", "delete", APPROVED, "/v", "agent-nexus", "/f"],
  ]);
  const spaced = machine("C:\\Program Files\\agent-nexus\\agent-nexus.exe ");
  assert.equal(sweepAutostart("C:\\Users\\me", "agent-nexus", "win32", {}, spaced.run).length, 1);
  for (const other of [machine("C:\\Tools\\other.exe --agent-nexus"), machine(null)]) {
    assert.deepEqual(sweepAutostart("C:\\Users\\me", "agent-nexus", "win32", {}, other.run), []);
    assert.equal(other.calls.some((c) => c[1] === "delete"), false);
  }
  // No tool answering is no evidence: nothing is deleted.
  assert.deepEqual(sweepAutostart("C:\\Users\\me", "agent-nexus", "win32", {}, () => null), []);
});
