import { test } from "node:test";
import assert from "node:assert/strict";

import * as path from "node:path";
import { detectShell, powershellOrder, rcFileFor, shellenvScript } from "../src/shellenv.js";

// Shell detection is pure over (requested, env, platform), so it is fully
// unit-testable without a real shell. The generated snippets are syntax-checked
// against real bash/zsh/fish in CI; here we pin the routing + shape.

test("detectShell honors an explicit request over the environment", () => {
  assert.equal(detectShell("fish", { SHELL: "/bin/zsh" }, "linux"), "fish");
  assert.equal(detectShell("bash", {}, "win32"), "bash");
  assert.equal(detectShell("pwsh", {}, "linux"), "powershell"); // alias
});

test("detectShell defaults to PowerShell on win32", () => {
  assert.equal(detectShell(undefined, {}, "win32"), "powershell");
});

test("detectShell reads $SHELL on POSIX and falls back to zsh", () => {
  assert.equal(detectShell(undefined, { SHELL: "/usr/bin/fish" }, "linux"), "fish");
  assert.equal(detectShell(undefined, { SHELL: "/bin/bash" }, "darwin"), "bash");
  assert.equal(detectShell(undefined, { SHELL: "/bin/zsh" }, "linux"), "zsh");
  assert.equal(detectShell(undefined, {}, "linux"), "zsh"); // unset $SHELL
});

test("detectShell rejects an unknown shell", () => {
  assert.throws(() => detectShell("tcsh", {}, "linux"), /unknown shell/);
});

test("each snippet defines a claude wrapper and asw, in that shell's grammar", () => {
  const posix = shellenvScript("zsh");
  assert.ok(posix.includes("claude() {") && posix.includes("asw() {"));
  assert.ok(posix.includes('command claude "$@"')); // POSIX escapes recursion via `command`

  const fish = shellenvScript("fish");
  assert.ok(fish.includes("function claude") && fish.includes("function asw"));
  assert.ok(fish.includes("$argv")); // fish argument list, not "$@"

  const ps = shellenvScript("powershell");
  assert.ok(ps.includes("function claude {") && ps.includes("function asw {"));
  assert.ok(ps.includes("Get-Command claude -CommandType Application")); // avoids recursion
  assert.ok(ps.includes("@args"));
});

test("bash and zsh share the POSIX snippet", () => {
  assert.equal(shellenvScript("bash"), shellenvScript("zsh"));
});

// ---------- single-load guard wiring ----------------------------------------
//
// The wrapper is the only place every interactive start funnels through, so
// these pin the three properties the guard depends on: it is asked, it can
// speak, and it can only ever block on its own exit code.

test("every wrapper asks the guard on the same command that resolves the dir", () => {
  for (const shell of ["zsh", "bash", "fish", "powershell"] as const) {
    const script = shellenvScript(shell);
    for (const binary of ["claude", "codex", "agy"]) {
      const provider = binary === "claude" ? "claude" : binary === "codex" ? "codex" : "antigravity";
      assert.ok(
        new RegExp(`(\\$as"?|__agent_switch) dir --provider ${provider} --guard`).test(script),
        `${shell}/${binary} must resolve the dir and the guard in ONE invocation`,
      );
    }
  }
});

test("no wrapper swallows stderr — the guard has to be able to speak", () => {
  // The old snippets redirected `dir` output with 2>/dev/null, which would
  // eat the guard's message. Only the binary-existence probe may redirect.
  for (const shell of ["zsh", "bash", "fish", "powershell"] as const) {
    const script = shellenvScript(shell);
    for (const line of script.split("\n")) {
      if (!line.includes("agent-nexus dir")) continue;
      assert.doesNotMatch(line, /2>\/dev\/null|2>\$null/, `${shell}: ${line.trim()}`);
    }
  }
});

test("wrappers block on the guard's exit code and on nothing else", () => {
  const posix = shellenvScript("zsh");
  assert.match(posix, /else rc=\$\?; fi/);
  assert.match(posix, /if \[ \$rc -eq 86 \]; then return \$rc; fi/);
  // No generic failure branch — a broken/missing agent-nexus must fall through.
  assert.doesNotMatch(posix, /\$rc -ne 0/);

  assert.match(shellenvScript("fish"), /test \$rc -eq 86/);
  assert.match(shellenvScript("powershell"), /\$rc -eq 86/);
});

test("an uninstalled agent-nexus falls straight through to the real binary", () => {
  assert.match(shellenvScript("zsh"), /as="\$\(__agent_switch_bin\)"\n\s*\[ -n "\$as" \] \|\| \{ command claude "\$@"; return; \}/);
  assert.match(shellenvScript("fish"), /if test -z "\$as"/);
  assert.match(shellenvScript("powershell"), /if \(-not \$as\) \{ & \$exe\.Source @args; return \}/);
});

test("wrappers call the CLI the running app activated, else agent-nexus on PATH", () => {
  assert.match(shellenvScript("zsh"), /active-cli/);
  assert.match(shellenvScript("zsh"), /command -v agent-nexus >\/dev\/null 2>&1/);
  assert.match(shellenvScript("fish"), /active-cli/);
  assert.match(shellenvScript("powershell"), /active-cli/);
});

test("D29: the PowerShell asw has no POSIX `command` builtin", () => {
  const ps = shellenvScript("powershell");
  const asw = ps.slice(ps.indexOf("function asw {"));
  assert.doesNotMatch(asw, /\bcommand agent-nexus\b/, "`command` is not a PowerShell builtin");
  assert.match(asw, /__agent_switch list/);
});

test("PowerShell: the profile the shell itself reports wins over the guessed Documents path", () => {
  const home = "/h";
  // OneDrive-redirected Documents, or Windows PowerShell 5.1 — only the shell knows.
  const asked = "C:\\Users\\x\\OneDrive\\Documents\\WindowsPowerShell\\Microsoft.PowerShell_profile.ps1";
  assert.equal(rcFileFor("powershell", home, "win32", () => asked), asked);
  assert.equal(rcFileFor("powershell", home, "win32", () => null), path.join(home, "Documents", "PowerShell", "Microsoft.PowerShell_profile.ps1"));
  // Other shells never ask.
  assert.equal(rcFileFor("zsh", home, "darwin", () => "/nope"), path.join(home, ".zshrc"));
});

test("PowerShell: the shell the user runs is asked first", () => {
  const v51 = { PSModulePath: "C:\\Users\\x\\Documents\\WindowsPowerShell\\Modules;C:\\Windows\\system32\\WindowsPowerShell\\v1.0\\Modules" };
  const v7 = { PSModulePath: "C:\\Users\\x\\Documents\\PowerShell\\Modules;C:\\Program Files\\PowerShell\\7\\Modules;C:\\Windows\\system32\\WindowsPowerShell\\v1.0\\Modules" };
  assert.deepEqual(powershellOrder(v51), ["powershell", "pwsh"]);
  assert.deepEqual(powershellOrder(v7), ["pwsh", "powershell"]);
  assert.deepEqual(powershellOrder({}), ["pwsh", "powershell"]);
});

test("POSIX: claude runs through launch when dir says it can, and falls back to the plain start on 87 or an older agent-nexus", { skip: process.platform === "win32" ? "POSIX shell" : false }, async () => {
  const fs = await import("node:fs");
  const os = await import("node:os");
  const { spawnSync } = await import("node:child_process");
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "asw-wrap-"));
  const bin = path.join(root, "bin");
  fs.mkdirSync(bin);
  const log = path.join(root, "log");
  // agent-nexus stand-in: `dir` answers per $DIR_OUT, `launch` logs its argv and exits $LAUNCH_RC.
  fs.writeFileSync(path.join(bin, "agent-nexus"), `#!/bin/sh
case "$1" in
  dir) echo "dir $*" >> "${log}"; printf '%s\\n' "$DIR_OUT" ;;
  launch) echo "launch $*" >> "${log}"; exit "$LAUNCH_RC" ;;
esac
`, { mode: 0o755 });
  fs.writeFileSync(path.join(bin, "claude"), `#!/bin/sh\necho "claude cfg=$CLAUDE_CONFIG_DIR args=$*" >> "${log}"\n`, { mode: 0o755 });
  const run = (dirOut: string, launchRc: number) => {
    fs.writeFileSync(log, "");
    const r = spawnSync("bash", ["-c", `${shellenvScript("bash")}\nclaude -p "two words"; echo "rc=$?" >> "${log}"`], {
      env: { PATH: `${bin}:/usr/bin:/bin`, HOME: root, AGENT_SWITCH_HOME: root, DIR_OUT: dirOut, LAUNCH_RC: String(launchRc) },
      encoding: "utf8",
    });
    assert.equal(r.status, 0, r.stderr);
    return fs.readFileSync(log, "utf8").trim().split("\n");
  };
  // Hosted: launch ran the session; the plain binary never starts.
  assert.deepEqual(run("launch:/as/cfg", 3), ["dir dir --provider claude --guard --launch -- -p two words", "launch launch claude --config-dir /as/cfg -- -p two words", "rc=3"]);
  // Plain plan: the old start, on the same config dir.
  assert.deepEqual(run("launch:/as/cfg", 87).slice(1), ["launch launch claude --config-dir /as/cfg -- -p two words", "claude cfg=/as/cfg args=-p two words", "rc=0"]);
  // An older agent-nexus ignores --launch and prints the bare dir: launch is never called.
  assert.deepEqual(run("/as/cfg", 0).slice(1), ["claude cfg=/as/cfg args=-p two words", "rc=0"]);
  fs.rmSync(root, { recursive: true, force: true });
});

test("only claude and codex go through launch; fish follows the same protocol", () => {
  const posix = shellenvScript("zsh");
  assert.match(posix, /claude\(\) \{[\s\S]*?launch claude --config-dir[\s\S]*?\n\}/);
  assert.match(posix, /codex\(\) \{[\s\S]*?launch codex --config-dir[\s\S]*?\n\}/);
  assert.doesNotMatch(posix.slice(posix.indexOf("agy() {")), /launch/);
  const fish = shellenvScript("fish");
  assert.match(fish, /dir --provider claude --guard --launch -- \$argv/);
  assert.match(fish, /command \$as launch claude --config-dir \$dir -- \$argv/);
  // 87 (plain start), 126 and 127 (launch could not run) all start the binary itself.
  assert.match(fish, /if not contains -- \$rc 87 126 127/);
  assert.doesNotMatch(shellenvScript("powershell"), /launch/);
});
