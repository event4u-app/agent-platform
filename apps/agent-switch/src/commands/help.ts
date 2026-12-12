/**
 * The `help` / usage text.
 */



export function usage(): void {
  console.log(`agent-switch — switch accounts for Claude Code, Codex, and Antigravity (macOS · Linux · Windows)

Provider defaults to claude; pass --provider codex|antigravity for the others.
Run with no command to launch the tray/menubar GUI (single-instance).

  agent-switch add [--provider P] <name> [--browser B]   create a profile and sign it in
  agent-switch login [--provider P] <name> [--browser <id>]   sign an existing profile in again (after a sign-out / expired login); --browser opens the Claude sign-in in that browser
  agent-switch browsers [--json]               browsers --browser can open (macOS / Linux)
  agent-switch import [--provider P] <name>    migrate the default install (no re-login)
  agent-switch mark-shared [--provider P] <name> [--off]   mark a profile as sharing the default install's login (never refreshed or balanced)
  agent-switch use [--provider P] <name>       set the active profile for a provider
  agent-switch deactivate [--provider P]       clear the active profile for a provider
  agent-switch run [--provider P] <name> [--tmux] [..]  launch the provider's CLI (--tmux = managed tmux session, POSIX)
  agent-switch list [--provider P] [--json]    list profiles, grouped by provider
  agent-switch --list --json                   Claude accounts in claude-swap list schema v1 (read-only, cache only; same as list --json --format cswap-v1)
  agent-switch status [--provider P] [name] [--json]   identity (+ Claude usage); --json = active only
  agent-switch current [--provider P]          show the active profile(s)
  agent-switch whoami [--provider P] [name]    show a profile's account identity
  agent-switch dir [--provider P] [--guard] [--json] [--plain] [--exclude a,b] [-- <args…>]   resolve profile for CWD (session named in args > rule > balanced pick > active); --json adds why
  agent-switch strategy [balance|fill] [--provider P] [--json]   how a start without a folder rule picks: spread (default) or fill the preferred account first
  agent-switch exec [--provider P] [--exclude a,b] [--plain] -- <args…>   run the provider's CLI on the account \`dir\` picks — for scripts and tools that spawn it as a subprocess
  agent-switch resume <session-id> [--provider claude|codex] [-- <args…>]   open a session on the account that holds it (for tools' resume commands)
  agent-switch guard [block|warn|off]          one profile, one live session (default warn on new installs)
  agent-switch map [--provider P] <name|pool:<id>> [dir]   map a directory to a profile or a pool
  agent-switch map --pause|--resume [--provider P] [dir]   pause a folder rule (kept, but skipped) or turn it back on
  agent-switch unmap [--provider P] [dir]      remove a directory mapping
  agent-switch mappings                        list directory mappings
  agent-switch share on|sync|off|status [--history] [--source <profile|default>] [--json]   (Claude)
  agent-switch config export|import <profile>   config-only cross-machine bundle to stdout / from stdin (settings, keybindings, CLAUDE.md, skills/, commands/, agents/ — NEVER credentials; pipe export | gpg -c)
  agent-switch sessions [profile] [--recent N] [--json]   recent + live Claude sessions per profile (with context %)
  agent-switch sessions preview <session-id> [--provider claude|codex] [--from <profile>]   the first turns of one session (Claude; JSON)
  agent-switch sessions rm <session-id> --yes [--from <profile>] [--purge] [--json]   move one session to the trash (--purge deletes it for good)
  agent-switch sessions restore <trash-id|session-id> [--from <profile>]   bring a removed session back
  agent-switch hooks install|uninstall|status [profile]   manage lifecycle push hooks in Claude settings.json
  agent-switch hooks chat on|off|status [profile]   tell the conversation about a switch request for it (opt-in; silent when agent-config is wired)
  agent-switch alerts on|off|status [--threshold 80,95]   record context/usage crossings to the notification log (off by default)
  agent-switch compact <profile> [--clear] [--dry-run] [--force]   type /compact (or /clear) into the profile's managed tmux pane
  agent-switch takeover <id> --to <profile> [--from <profile>] [--keep-source] [--in-place] [--prompt "…"] [--print-only] [--force]   move a session to another profile and resume it (--prompt: its first message there)
  agent-switch handoff extract <session-id> --from <profile> --to <target-provider> [--print-only] [--json]   continue a session in another provider (writes a brief; lossy)
  agent-switch handoff seed --to <profile> --brief <path>   start the target agent on an existing brief
  agent-switch rebind [<account>] [--profile <p>]   |   rebind --restore [--profile <p>]   |   rebind --reset   switch a RUNNING profile's account (macOS; no <account> = interactive picker; --restore reverses; --reset re-enables after a circuit-breaker trip)
  agent-switch rebind <account> --when-idle [--profile <p>] [--session <id>]   |   rebind --cancel [--profile <p>]   arm the switch for when the session's turn ends (runs once, expires after 30 min; --cancel drops it)
  agent-switch web <name>                      claude.ai in a persistent browser (Claude)
  agent-switch remove [--provider P] <name> [--force] [--yes]   delete a profile (asks on a terminal; --yes skips)
  agent-switch label [--provider P] <name> [Work|Personal|Other|none]   tag a profile
  agent-switch desktop [--json]                which accounts ran sessions in each Claude Desktop instance
  agent-switch activate [--auto] [--json]      make this CLI the one terminals and the background service use (--auto: not from a source checkout — what the app runs on start)
  agent-switch disable|enable [--provider P] <name>   keep a profile but stop using it / turn it back on
  agent-switch color [--provider P] <name> [orange|red|yellow|green|teal|blue|purple|pink|none]   pick a profile's colour
  agent-switch autoswitch on|off|status [--provider P] [--threshold <1-100>]   notify + suggest near a usage limit; never switches automatically (default OFF)
  agent-switch reset <profile> --provider codex [--yes]                        redeem one banked Codex rate-limit reset (asks on a terminal)
  agent-switch protection [--json] | protection set <provider/name> [--on|--off] [--threshold N]   per-profile limit warning (default on, 98%)
  agent-switch protection wait on|off|default <claude/name>   Claude Code's own auto-continue at the limit (wait, stop, or Claude's default)
  agent-switch pool [list|create|rename|delete|add|remove|suggest] [--json]    optional groups a folder rule can point at
  agent-switch auth-status [--provider P] [--json]   per-profile login state from the provider's store (no tokens)
  agent-switch activity [--limit N] [--json]   what agent-switch itself did, and why
  agent-switch privacy status [--json] | rearm   every store, its privacy class and guard (no content); rearm checks what the quarantine holds
  agent-switch picks [--limit N] [--json]      which account each wrapped start chose, and why
  agent-switch limits [--provider P] [--json]  every account's limits from cache: usable or why not, and how fresh
  agent-switch switch list|show|request|decide|finish … [--json]   switch requests near a limit: raise one, record your decision (first decision counts), or claim a move and finish it
  agent-switch link [on|off|status] [--json]    let agent-config connect (default off)
  agent-switch nexus-bridge [status] [--json]   beside Agent Nexus every command goes to agent-nexus (AGENT_SWITCH_BRIDGE=off keeps them here)
  agent-switch pace [on|off|status] [--json]    suggest a switch when accounts run at different paces (default on)
  agent-switch mcp serve                        the local MCP server agent-config starts over stdio
  agent-switch rename <old> <new> [--provider P]                               rename a profile (name & keep its tag)
  agent-switch providers enable|disable|status [--provider P] [--surface cli|ui]   enable/disable a provider (default: Claude + Codex)
  agent-switch providers link|unlink --provider P [--path <binary>]   use a provider binary that is not on PATH
  agent-switch [gui] [--after-pid <pid>]       launch the tray/menubar GUI (the default with no command; won't start a second if one is running; --after-pid waits for that process to quit first — the GUI's restart)
  agent-switch check-update [--json]           check GitHub Releases for a newer version
  agent-switch update                          self-update to the latest version (via npm); restarts the service on it, or offers to install one
  agent-switch apps                            list launchable GUI apps (macOS)
  agent-switch open <app> [profile]            launch a GUI app on a profile, isolated; focuses it if already open (macOS)
  agent-switch launcher add|remove <app> <profile> | list [--json] | repair   Dock/Spotlight launcher per account in ~/Applications/Agent Switch (macOS)
  agent-switch sync [run|status|confirm on|off|approve [<profile>]|follow <profile> [--from <profile|default>]|unfollow <profile>] [--app claude-desktop] [--force] [--quiet] [--json]   bring every profile up to date with its source (settings, plugins, rules, skills, Desktop extensions); agent-config runs it after install/upgrade
  agent-switch app-settings copy <app> --from <profile|default> --to <profile> [--json]   copy desktop settings (MCP, preferences, extensions) — never logins
  agent-switch shellenv [--shell zsh|bash|fish|powershell]   shell integration
  agent-switch shellenv install [--shell S] [--json]   add it to your shell's startup file
  agent-switch service run|start|stop|status|install|uninstall   background usage daemon
  agent-switch service return [status|on|off|dismiss] [--json]   offer the service again once Agent Nexus is gone, after its step-down removed it (default on; only asks)
  agent-switch service return release [--confirm --offer <token>] [--json]   release the owner record Agent Nexus left behind, once its CLI is not found and its service is not running (explains without --confirm; the token comes from service return status)
  agent-switch notifications [clear] [--json]  recent notifications (usage-limit suggestions, fetch failures)
  agent-switch notify --kind K --title T --message M [--json]   record a notification event
  agent-switch os-notify [on|off|status] [--json]   daemon-side OS desktop notifications, Linux/Windows (default off; macOS: the app shows them)
  agent-switch keep-signed-in [on|off|status] [--json]   let the service keep unused logins from lapsing (default on)
  agent-switch auto-reset [on|off|status] [--json]   at 100 % the service redeems one banked Codex reset by itself, once per cycle (default off)
  agent-switch uninstall [--force] [--keep <parts>]   remove all agent-switch data + daemon and what it added outside it (parts to keep: shell,autostart,claude,keychain,webview)
  agent-switch replace [--plan] [--yes] [--recover|--abort] [--json]   take over from Agent Nexus, keeping every account (run it as \`npx @event4u/agent-switch replace\`)
  agent-switch usage history [--provider P] [--profile <name>] [--json]   daemon-recorded usage samples per profile
  agent-switch tooling [--json]                ecosystem tool readout (agent-config, rtk, provider CLIs)
  agent-switch tooling install|upgrade <tool>  install/upgrade an ecosystem tool (agent-config, rtk, claude, codex)
  agent-switch tooling notes [<tool>] [--latest] [--json]   read an ecosystem tool's release notes (default agent-config; fetches from GitHub)
  agent-switch doctor [--json]                  per-OS, per-provider self-check`);
}
