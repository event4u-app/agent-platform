/**
 * Shell integration snippets, per shell — a wrapper for each provider binary
 * (`claude`, `codex`, `agy`) plus `asw`.
 *
 * Each binary wrapper injects that provider's isolation env var from the
 * resolved profile (`agent-nexus dir --provider <id>`: mapping >
 * active-for-provider > default). The wrapper must call the REAL binary, not
 * recurse — each shell has its own escape (`command` on POSIX/fish,
 * `Get-Command -CommandType Application` on PowerShell). cmd.exe has no clean
 * function-wrapper story, so there is no cmd snippet — `agent-nexus run <name>
 * [--provider p]` is the cmd.exe path.
 *
 * `asw` convenience: bare `asw` lists all providers' profiles; `asw <name>`
 * switches the active Claude profile; `asw <provider> <name>` switches that
 * provider's.
 *
 * SINGLE-LOAD GUARD. The wrapper is the one place every interactive start
 * funnels through, so it is where the guard has to sit. `dir --guard` keeps the
 * config path on stdout (unchanged) and writes the human message to stderr, so
 * one invocation both feeds the wrapper and talks to the user — no second
 * process launch per command.
 *
 * The wrapper blocks on EXACTLY ONE exit code (86, GUARD_REFUSED_EXIT) and on
 * nothing else. That asymmetry is deliberate and load-bearing: a missing,
 * older, or broken `agent-nexus` exits 127 / 1 / 2 and the wrapper carries on
 * to the real binary. This tool must never become the reason a user cannot
 * reach their assistant.
 *
 * Each wrapper first checks that `agent-nexus` exists at all and otherwise
 * calls the real binary straight away. That check replaces the old
 * `2>/dev/null`: the guard has to be able to SPEAK on stderr, so the blanket
 * redirect had to go, and without the existence check an uninstalled
 * `agent-nexus` would print "command not found" on every single invocation.
 * A side effect worth having: a genuinely broken agent-nexus now surfaces its
 * error instead of silently degrading the shell onto the default config dir.
 *
 * THE START'S ARGUMENTS. Each wrapper hands its own arguments to `dir` after
 * `--`, so a start that names a session (`claude --resume <id>`, `-c`, `codex
 * resume <id>`) goes to the account that holds it — in the plain start and in
 * the `--launch` one, which hands that same dir to `launch`. PowerShell drops a
 * bare `--` from a function call, so its wrapper passes it quoted. A config dir
 * the caller already set to a profile of ours is kept by `dir` itself, so an
 * older installed snippet (no `--`) gets that too.
 *
 * `dir`'s output is used only when it exited 0, and every wrapper survives a
 * shell running with `set -e` / zsh `ERR_EXIT`: a failing `dir` or `launch` is
 * read in an `if`, never left to stop the shell.
 *
 * ONLY A PATH IS A PATH. A newer wrapper can reach an older CLI through
 * active-cli; that one reads a provider's own `--json` after `--` as its own and
 * prints a JSON object with exit 0. So each wrapper uses `dir`'s answer only when
 * it is one line that does not start with `{`, and otherwise starts the real
 * binary on its own default.
 *
 * A `launch` that exits 87 (plain start), 126 or 127 (it could not run at all:
 * not executable, or the CLI vanished since `dir`) started nothing, so the
 * wrapper starts the binary itself on `dir`'s path. Any other code is the hosted
 * session's own and is returned as is.
 */

import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { allProviders } from "./providers.js";
import { GUARD_REFUSED_EXIT } from "./single-load.js";
import { LAUNCH_PLAIN_EXIT } from "./terminal-sync.js";

export type Shell = "zsh" | "bash" | "fish" | "powershell";

export const SHELLS: readonly Shell[] = ["zsh", "bash", "fish", "powershell"];

/** Resolve the target shell: explicit request wins, else detect from the
 *  environment / platform. Windows defaults to PowerShell; POSIX reads $SHELL. */
export function detectShell(
  requested?: string,
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): Shell {
  if (requested) {
    const r = requested.toLowerCase();
    if (r === "pwsh" || r === "powershell") return "powershell";
    if ((SHELLS as readonly string[]).includes(r)) return r as Shell;
    throw new Error(`unknown shell "${requested}" (choose: ${SHELLS.join(", ")})`);
  }
  if (platform === "win32") return "powershell";
  const sh = env.SHELL ?? "";
  if (sh.includes("fish")) return "fish";
  if (sh.includes("bash")) return "bash";
  if (sh.includes("zsh")) return "zsh";
  return "zsh"; // sensible POSIX default when $SHELL is unset
}

// The CLI the running app activated (`agent-nexus activate` writes its path to
// <home>/active-cli), so a dev build and an installed app each bring their own;
// a missing or vanished path falls back to agent-nexus on PATH.
const POSIX_BIN = `__agent_switch_bin() {
  local p
  p="$(cat "\${AGENT_SWITCH_HOME:-$HOME/.agent-switch}/active-cli" 2>/dev/null)" || p=""
  if [ -n "$p" ] && [ -x "$p" ]; then printf '%s\\n' "$p"
  elif command -v agent-nexus >/dev/null 2>&1; then printf 'agent-nexus\\n'
  fi
  return 0
}
__agent_switch() {
  local as
  as="$(__agent_switch_bin)"
  command "\${as:-agent-nexus}" "$@"
}`;

const FISH_BIN = `function __agent_switch_bin
    set -l home $HOME/.agent-switch
    set -q AGENT_SWITCH_HOME; and set home $AGENT_SWITCH_HOME
    if test -r $home/active-cli
        set -l p (cat $home/active-cli)
        if test -x "$p"
            echo $p
            return
        end
    end
    type -q agent-nexus; and echo agent-nexus
end
function __agent_switch
    set -l as (__agent_switch_bin)
    test -n "$as"; or set as agent-nexus
    command $as $argv
end`;

const POWERSHELL_BIN = `function __agent_switch_bin {
    $home_ = if ($env:AGENT_SWITCH_HOME) { $env:AGENT_SWITCH_HOME } else { Join-Path $HOME '.agent-switch' }
    $p = Get-Content -LiteralPath (Join-Path $home_ 'active-cli') -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($p -and (Test-Path -LiteralPath $p)) { return $p }
    if (Get-Command agent-nexus -ErrorAction SilentlyContinue) { return 'agent-nexus' }
    return $null
}
function __agent_switch {
    $as = __agent_switch_bin
    if (-not $as) { $as = 'agent-nexus' }
    if ($as -like '*.js') { & node $as @args } else { & $as @args }
}`;

/** Providers whose terminal starts can run in Agent Nexus's host (src/commands/launch.ts). */
const LAUNCHED = new Set(["claude", "codex"]);

// `dir --launch` answers `launch:<dir>` when this agent-nexus has `launch`; an older one ignores
// the flag and prints the bare dir, so launch is only ever asked of a CLI that has it.
function posixLaunch(id: string): string {
  return `
  case "$dir" in
    launch:*)
      dir="\${dir#launch:}"
      if command "$as" launch ${id} --config-dir "$dir" -- "$@"; then rc=0; else rc=$?; fi
      case $rc in ${LAUNCH_PLAIN_EXIT}|126|127) ;; *) return $rc ;; esac
      ;;
  esac`;
}

function posixWrapper(binary: string, envVar: string, id: string): string {
  const launch = LAUNCHED.has(id);
  return `${binary}() {
  local dir rc as
  as="$(__agent_switch_bin)"
  [ -n "$as" ] || { command ${binary} "$@"; return; }
  if dir="$(command "$as" dir --provider ${id} --guard${launch ? " --launch" : ""} -- "$@")"; then rc=0; else rc=$?; fi
  if [ $rc -eq ${GUARD_REFUSED_EXIT} ]; then return $rc; fi
  [ $rc -eq 0 ] || dir=""
  case "$dir" in *"
"*|"{"*) dir="" ;; esac${launch ? posixLaunch(id) : ""}
  if [ -n "$dir" ]; then
    ${envVar}="$dir" command ${binary} "$@"
  else
    command ${binary} "$@"
  fi
}`;
}

function fishWrapper(binary: string, envVar: string, id: string): string {
  const launch = LAUNCHED.has(id);
  return `function ${binary}
    set -l as (__agent_switch_bin)
    if test -z "$as"
        command ${binary} $argv
        return
    end
    set -l dir (command $as dir --provider ${id} --guard${launch ? " --launch" : ""} -- $argv)
    set -l rc $status
    if test $rc -eq ${GUARD_REFUSED_EXIT}
        return $rc
    end
    test $rc -eq 0; or set dir ""
    if test (count $dir) -ne 1; or string match -q -- '{*' "$dir"
        set dir ""
    end${launch ? `
    if string match -q 'launch:*' -- "$dir"
        set dir (string replace -r '^launch:' '' -- "$dir")
        command $as launch ${id} --config-dir $dir -- $argv
        set rc $status
        if not contains -- $rc ${LAUNCH_PLAIN_EXIT} 126 127
            return $rc
        end
    end` : ""}
    if test -n "$dir"
        ${envVar}=$dir command ${binary} $argv
    else
        command ${binary} $argv
    end
end`;
}

function powershellWrapper(binary: string, envVar: string, id: string): string {
  return `function ${binary} {
    $exe = Get-Command ${binary} -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if (-not $exe) { Write-Error '${binary} not found on PATH.'; return }
    $as = __agent_switch_bin
    if (-not $as) { & $exe.Source @args; return }
    $dir = (__agent_switch dir --provider ${id} --guard '--' @args)
    $rc = $LASTEXITCODE
    if ($rc -eq ${GUARD_REFUSED_EXIT}) { return }
    if ($dir -is [array] -or ($dir -and $dir.StartsWith('{'))) { $dir = $null }
    if ($rc -eq 0 -and $dir) {
        $prev = Get-Item -Path Env:\\${envVar} -ErrorAction SilentlyContinue
        $env:${envVar} = $dir
        try { & $exe.Source @args } finally { if ($prev) { $env:${envVar} = $prev.Value } else { Remove-Item Env:\\${envVar} -ErrorAction SilentlyContinue } }
    } else {
        & $exe.Source @args
    }
}`;
}

function build(header: string, bin: string, wrappers: string[], asw: string): string {
  return [header, bin, ...wrappers, asw].join("\n");
}

export function shellenvScript(shell: Shell): string {
  const providers = allProviders();

  if (shell === "fish") {
    const header = `# agent-nexus shell integration — add to ~/.config/fish/config.fish:  agent-nexus shellenv --shell fish | source`;
    const asw = `# Convenience: "asw" lists all; "asw work" switches claude; "asw codex work" switches a provider
function asw
    if test (count $argv) -eq 0
        __agent_switch list
    else if contains -- $argv[1] claude codex antigravity
        __agent_switch use $argv[2] --provider $argv[1]
    else
        __agent_switch use $argv
    end
end`;
    return build(header, FISH_BIN, providers.map((p) => fishWrapper(p.binary, p.envVar, p.id)), asw);
  }

  if (shell === "powershell") {
    const header = `# agent-nexus shell integration — add to $PROFILE:  agent-nexus shellenv --shell powershell | Out-String | Invoke-Expression`;
    const asw = `# Convenience: "asw" lists all; "asw work" switches claude; "asw codex work" switches a provider
function asw {
    if ($args.Count -eq 0) { __agent_switch list; return }
    if (@('claude','codex','antigravity') -contains $args[0]) { __agent_switch use $args[1] --provider $args[0] }
    else { __agent_switch use @args }
}`;
    return build(header, POWERSHELL_BIN, providers.map((p) => powershellWrapper(p.binary, p.envVar, p.id)), asw);
  }

  // zsh + bash share the POSIX snippet.
  const header = `# agent-nexus shell integration — add to your rc file:  eval "$(agent-nexus shellenv)"`;
  const asw = `# Convenience: "asw" lists all; "asw work" switches claude; "asw codex work" switches a provider
asw() {
  if [ $# -eq 0 ]; then __agent_switch list; return; fi
  case "$1" in
    claude|codex|antigravity) __agent_switch use "$2" --provider "$1" ;;
    *) __agent_switch use "$@" ;;
  esac
}`;
  return build(header, POSIX_BIN, providers.map((p) => posixWrapper(p.binary, p.envVar, p.id)), asw);
}

/** The line that loads the integration, per shell (same as the docs table). */
export const SHELLENV_LINE: Record<Shell, string> = {
  zsh: 'eval "$(agent-nexus shellenv)"',
  bash: 'eval "$(agent-nexus shellenv)"',
  fish: "agent-nexus shellenv --shell fish | source",
  powershell: "agent-nexus shellenv --shell powershell | Out-String | Invoke-Expression",
};

/** The startup file `shellenv install` writes to. macOS opens login shells,
 *  which read ~/.bash_profile rather than ~/.bashrc. For PowerShell only the
 *  shell knows its profile — Windows PowerShell 5.1 and a Documents folder
 *  redirected to OneDrive both live elsewhere — so it is asked first. */
export function rcFileFor(
  shell: Shell,
  home: string,
  platform: NodeJS.Platform = process.platform,
  askProfile: () => string | null = powershellProfile,
): string {
  if (shell === "zsh") return path.join(home, ".zshrc");
  if (shell === "bash") return path.join(home, platform === "darwin" ? ".bash_profile" : ".bashrc");
  if (shell === "fish") return path.join(home, ".config", "fish", "config.fish");
  return askProfile() ?? path.join(home, "Documents", "PowerShell", "Microsoft.PowerShell_profile.ps1");
}

/** Which PowerShell to ask first: the one this command runs under. Windows
 *  PowerShell 5.1 puts only `WindowsPowerShell` paths on PSModulePath; pwsh adds
 *  its own `PowerShell\7` (or `Documents\PowerShell`) ones. */
export function powershellOrder(env: NodeJS.ProcessEnv = process.env): ["pwsh", "powershell"] | ["powershell", "pwsh"] {
  const p = env.PSModulePath ?? "";
  const pwsh = /[\\/]PowerShell[\\/](7|Modules)/i.test(p);
  return !pwsh && /WindowsPowerShell/i.test(p) ? ["powershell", "pwsh"] : ["pwsh", "powershell"];
}

/** `$PROFILE` from the PowerShell the user runs, then the other one; null when
 *  neither answers. */
export function powershellProfile(): string | null {
  for (const exe of powershellOrder()) {
    const r = spawnSync(exe, ["-NoProfile", "-NonInteractive", "-Command", "$PROFILE"], { encoding: "utf8", timeout: 5000, windowsHide: true });
    const out = r.status === 0 ? r.stdout.trim() : "";
    if (out) return out;
  }
  return null;
}

export interface ShellenvInstall {
  shell: Shell;
  file: string;
  alreadyInstalled: boolean;
}

/** The comment `shellenv install` writes above its loader line. */
const SHELLENV_MARKER = "# agent-nexus shell integration";

/** Append the loader line to the shell's startup file, once. `present` says
 *  whether any known startup file already loads it (the doctor check). */
export function installShellIntegration(shell: Shell, home: string, present: boolean): ShellenvInstall {
  const file = rcFileFor(shell, home);
  if (present) return { shell, file, alreadyInstalled: true };
  const before = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
  const sep = before === "" || before.endsWith("\n") ? "" : "\n";
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${before}${sep}\n${SHELLENV_MARKER}\n${SHELLENV_LINE[shell]}\n`);
  return { shell, file, alreadyInstalled: false };
}


/** The startup files the integration can be loaded from (the doctor checks the same). */
export function shellStartupFiles(home: string): string[] {
  return [
    path.join(home, ".zshrc"),
    path.join(home, ".bashrc"),
    path.join(home, ".bash_profile"),
    path.join(home, ".profile"),
    path.join(home, ".config", "fish", "config.fish"),
    path.join(home, "Documents", "PowerShell", "Microsoft.PowerShell_profile.ps1"),
    path.join(home, "Documents", "WindowsPowerShell", "Microsoft.PowerShell_profile.ps1"),
  ];
}

/** Pure: `text` without the block `installShellIntegration` adds — its marker
 *  comment with the agent-nexus loader line directly under it (exactly as the docs
 *  give it), and the blank line before the marker. A loader line anywhere else
 *  (one a person typed, or inside a heredoc) and a marker without its loader
 *  stay, as does every other line. Null when no block matched. */
export function withoutShellIntegration(text: string): string | null {
  const loaders = new Set(Object.values(SHELLENV_LINE));
  const lines = text.split("\n");
  const out: string[] = [];
  let removed = false;
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].trim() === SHELLENV_MARKER && i + 1 < lines.length && loaders.has(lines[i + 1].trim())) {
      if (out.length > 0 && out[out.length - 1].trim() === "") out.pop();
      removed = true;
      i++;
      continue;
    }
    out.push(lines[i]);
  }
  return removed ? out.join("\n") : null;
}

/** Remove the integration from every startup file that loads it; returns the files changed. */
export function removeShellIntegration(home: string): string[] {
  const changed: string[] = [];
  for (const file of shellStartupFiles(home)) {
    let text: string;
    try {
      text = fs.readFileSync(file, "utf8");
    } catch {
      continue;
    }
    const next = withoutShellIntegration(text);
    if (next === null) continue;
    fs.writeFileSync(file, next);
    changed.push(file);
  }
  return changed;
}
