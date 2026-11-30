/**
 * The `help` / usage text.
 */



export function usage(): void {
  console.log(`agent-switch — switch accounts for Claude Code, Codex, and Antigravity (macOS · Linux · Windows)

Provider defaults to claude; pass --provider codex|antigravity for the others.
Run with no command to launch the tray/menubar GUI (single-instance).

  agent-switch add [--provider P] <name> [--browser B]   create a profile and sign it in
  agent-switch login [--provider P] <name> [--browser <id>] [--window browser] [--mail-link|--no-mail-link]   sign an existing profile in again (after a sign-out / expired login); --browser opens the Claude sign-in in that browser; from the app it opens in Agent Switch's sign-in window unless --window browser; the login mail's link opens by itself when a login mailbox is set up (--mail-link: say why when none is; --no-mail-link: never)
  agent-switch browsers [--json]               browsers --browser can open (macOS / Linux)
  agent-switch browser open [--provider P] <name> [url] [--usage] [--new-window] [--browser B]   open the web home as that account, in its own browser seat
  agent-switch browser list [--json] | link <name> <browser> <profile-dir> | unlink <name> | new-folder <name> [--browser B] [--yes]   browser seats; data separation is a convenience, not a security boundary
  agent-switch import [--provider P] <name>    migrate the default install (no re-login)
  agent-switch mark-shared [--provider P] <name> [--off]   mark a profile as sharing the default install's login (never refreshed or balanced)
  agent-switch agent-config-root <name> [own|global|status] [--json]   a Claude profile's own agent-config settings, or the shared ones (default); applies to new sessions and the GUI
  agent-switch use [--provider P] <name>       set the active profile for a provider
  agent-switch deactivate [--provider P]       clear the active profile for a provider
  agent-switch run [--provider P] [name] [--cwd DIR] [--model M] [--effort E] [--worktree] [--tmux] [--new-window] [..]  launch the provider's CLI (no name = the account a plain start picks for the folder; --worktree = in a new worktree; --tmux = managed tmux session, POSIX; --new-window = in a new window of the terminal set with open-terminal)
  agent-switch host start [profile] [--provider P] [--cwd DIR] [--model M] [--effort E] [--worktree] [--remote-control] [--title T] | list [--json] | attach <session> [--new-window] | adopt <session> [--stop-source] [--force] | respawn <session> [--model M] [--effort E] | end <session> [--yes]   sessions hosted by Agent Switch that keep running when the window closes (needs tmux; host --help for details)
  agent-switch view <session> chat|terminal [--json]   switch a hosted session between its terminal and the chat view, between turns
  agent-switch bridge <session> [--mode inherit|default|acceptEdits|plan|auto] [--model M] | bridge --new [profile] --cwd DIR   the chat view's JSON connection to one session (stdin commands, stdout events)
  agent-switch needs [--json] | needs later <id> | needs seen | needs allow|deny <session> <approval>   everything waiting for you, most urgent first
  agent-switch timeline <session> [--subagent ID] [--json] [--limit N] [--before N] [--from N]   a session's history as events (prompts, answers, tool calls, edits); a page is N drawn rows, bookkeeping lines only counted; --image ID [--index N] prints one image of a user message as {mediaType, data}
  agent-switch workflows <session> [--json] [--live] [--line RUN/LINE] [--council RUN --say TEXT|--pause|--resume|--stop] [--arena RUN --name TEXT|--decision TEXT]   what a session orchestrates: its Workflow runs, agent-config arenas (brackets) and councils; --council speaks at a live council table; --arena names a run or its decision
  agent-switch arena name|decide <run> <text> [--cwd DIR] [--force]   name an arena run, or the decision it reached, as the agent running it (a name the user set stays unless --force)
  agent-switch deliberation get|set [off|offer|auto|inherit] [--session <session>]   whether the agent offers (or runs) a council, arena or panel when a question warrants one — globally, or for one session (agent-config owns the setting)
  agent-switch changes <session> [--json]       the files a session changed in its worktree against the last commit
  agent-switch diff <session> [--scope uncommitted|turn|session|worktree|staged] [--json] | diff <session> stage|unstage|discard --file F [--hunk HASH | --file-hash HASH] | diff <session> undo | diff <session> commit --message M   review and act on a session's changes
  agent-switch files <session> [--query WORDS] [--json]   files of the session's repository whose path contains every word
  agent-switch pr status [--json] [--refresh]   each session's PR: lifecycle, conflicts, review and CI (uses gh)
  agent-switch pr create <session> [--base B] [--title T] [--yes] [--json] [--expect-branch B --expect-head SHA --expect-remote R --expect-ref REF --expect-push-url URL --expect-repo OWNER/NAME]   push the session's branch and open its PR with gh (without --yes: what it would push where; --expect-* refuses when that changed)
  agent-switch open-targets [<session>] [--json]   what the Open menu offers: installed targets, defaults, terminals
  agent-switch open-default <target> [--repo DIR]   the default Open target, for every repository or one
  agent-switch open-terminal <terminal>        the terminal app new windows open in (terminal, iterm, ghostty, warp, wezterm, kitty, alacritty, …)
  agent-switch focus <session>                 bring the Terminal.app or iTerm2 tab of a Claude session to the front (macOS)
  agent-switch engine status|restart [--json]   whether the background engine answers; restart moves it onto this install
  agent-switch agents [--json] | agents suggest | agents install|remove|on|off <id> | agents add <id> [--name N] [--binary B] [-- <args>…]   the coding agents Agent Switch drives
  agent-switch remote [--json] | remote rc on|off <account> | remote ssh on|off | remote rpc   remote access, all off until turned on
  agent-switch app-visibility visible|hidden   the desktop app says when its window is shown or hidden
  agent-switch gui-settings [--json] | gui-settings set pet-welcomed | set autostart enabled|disabled --by first-run|user | set autostart-degraded --reason <text>|none   the desktop app's own settings
  agent-switch list [--provider P] [--json]    list profiles, grouped by provider
  agent-switch --list --json                   Claude accounts in claude-swap list schema v1 (read-only, cache only; same as list --json --format cswap-v1)
  agent-switch status [--provider P] [name] [--json]   identity (+ Claude usage); --json = active only
  agent-switch current [--provider P]          show the active profile(s)
  agent-switch whoami [--provider P] [name]    show a profile's account identity
  agent-switch dir [--provider P] [--guard] [--json] [--plain] [--exclude a,b]   resolve profile for CWD (rule > balanced pick > active); --json adds why
  agent-switch continue <provider/account/session> [--text "…"]   type one message into a session Agent Switch hosts (default: "Continue where you left off.")
  agent-switch strategy [balance|fill|default|ask] [--provider P] [--json]   how a start without a folder rule picks: spread (default), fill the preferred account first, always the preferred account, or ask at the terminal
  agent-switch exec [--provider P] [--exclude a,b] [--plain] -- <args…>   run the provider's CLI on the account \`dir\` picks — for scripts and tools that spawn it as a subprocess
  agent-switch guard [block|warn|off]          one profile, one live session (default warn on new installs)
  agent-switch map [--provider P] <name|pool:<id>> [dir]   map a directory to a profile or a pool
  agent-switch map --pause|--resume [--provider P] [dir]   pause a folder rule (kept, but skipped) or turn it back on
  agent-switch map [--provider P] <name|pool:<id>> --remote <host/owner[/repo]>   bind every clone of a git remote
  agent-switch unmap [--provider P] [dir]      remove a directory mapping
  agent-switch unmap [--provider P] --remote <host/owner[/repo]>   remove a remote binding
  agent-switch mappings                        list directory mappings and remote bindings
  agent-switch share on|sync|off|status [--history] [--source <profile|default>] [--json]   (Claude)
  agent-switch claude-settings [status|sync|set <path> <json>|unset <path>|rule allow|deny|ask <rule>… on|off] [--json]   manage ~/.claude/settings.json once; every Claude profile gets it (global wins, lists gain what they lack, own values stay)
  agent-switch config export|import <profile>   config-only cross-machine bundle to stdout / from stdin (settings, keybindings, CLAUDE.md, skills/, commands/, agents/ — NEVER credentials; pipe export | gpg -c)
  agent-switch sessions [profile] [--recent N] [--json]   recent + live Claude sessions per profile (with context %)
  agent-switch sessions preview <session-id> [--provider claude|codex] [--from <profile>]   the first turns of one session (Claude; JSON)
  agent-switch sessions rm <session-id> --yes [--from <profile>] [--purge] [--json]   move one session to the trash (--purge deletes it for good)
  agent-switch sessions restore <trash-id|session-id> [--from <profile>]   bring a removed session back
  agent-switch hooks install|uninstall|status [profile] [--provider codex]   manage lifecycle push hooks (Claude settings.json, Codex hooks.json)
  agent-switch statusline on|off|status [profile]   usage from Claude Code's status line instead of polling (opt-in; leaves your own status line alone)
  agent-switch hooks chat on|off|status [profile]   tell the conversation about a switch request for it (opt-in; silent when agent-config is wired)
  agent-switch alerts on|off|status [--threshold 80,95]   record context/usage crossings to the notification log (off by default)
  agent-switch compact <profile> [--clear] [--dry-run] [--force]   type /compact (or /clear) into the profile's managed tmux pane
  agent-switch takeover <id> --to <profile> [--from <profile>] [--keep-source] [--in-place [--hosted <key>]] [--prompt "…"] [--print-only] [--force]   move a session to another profile and resume it (--prompt: its first message there)
  agent-switch handoff extract <session-id> --from <profile> --to <target-provider> [--print-only] [--json]   continue a session in another provider (writes a brief; lossy)
  agent-switch handoff seed --to <profile> --brief <path>   start the target agent on an existing brief
  agent-switch rebind [<account>] [--profile <p>] [--session <id>]   |   rebind --restore [--profile <p>]   |   rebind --reset   switch a RUNNING profile's account (macOS; no <account> = interactive picker; --restore reverses; --reset re-enables after a circuit-breaker trip)
  agent-switch rebind <account> --when-idle [--profile <p>] [--session <id>]   |   rebind --cancel [--profile <p>]   arm the switch for when the session's turn ends (runs once, expires after 30 min; --cancel drops it)
  agent-switch web <name>                      claude.ai as that account (same as browser open)
  agent-switch remove [--provider P] <name> [--force] [--yes]   delete a profile (asks on a terminal; --yes skips)
  agent-switch label [--provider P] <name> [Work|Personal|Other|none]   tag a profile
  agent-switch desktop [--json]                which accounts ran sessions in each Claude Desktop instance
  agent-switch activate [--auto] [--json]      make this CLI the one terminals and the background service use (--auto: not from a source checkout — what the app runs on start)
  agent-switch disable|enable [--provider P] <name>   keep a profile but stop using it / turn it back on
  agent-switch color [--provider P] <name> [orange|red|yellow|green|teal|blue|purple|pink|none]   pick a profile's colour
  agent-switch autoswitch on|off|status [--provider P] [--threshold <1-100>]   notify + suggest near a usage limit; never switches automatically (default OFF)
  agent-switch reset <profile> --provider codex [--yes]                        redeem one banked Codex rate-limit reset (asks on a terminal)
  agent-switch protection [--json] | protection set <provider/name> [--on|--off] [--threshold N]   per-profile limit warning (default on, 98%)
  agent-switch protection default [--on|--off] [--threshold N] [--json]   what new accounts get; existing accounts keep their own setting
  agent-switch protection wait on|off|default <claude/name>   Claude Code's own auto-continue at the limit (wait, stop, or Claude's default)
  agent-switch protection wait on|off|default --all [--yes]  The same for every Claude profile: previews each settings file (shared links once), writes only with --yes
  agent-switch pool [list|create|rename|delete|add|remove|suggest] [--json]    optional groups a folder rule can point at
  agent-switch auth-status [--provider P] [--json]   per-profile login state from the provider's store (no tokens)
  agent-switch activity [--limit N] [--json]   what agent-switch itself did, and why
  agent-switch debug-log [--json] | status | on|off|clear | reveal   the app's last 100 actions and errors, for bug reports (no prompts or file contents)
  agent-switch picks [--limit N] [--json]      which account each wrapped start chose, and why
  agent-switch limits [--provider P] [--json]  every account's limits from cache: usable or why not, and how fresh
  agent-switch switch list|show|request|decide … [--json]   switch requests near a limit: raise one, or record your decision (first decision counts)
  agent-switch link [on|off|status] [--json]    let agent-config connect (default on)
  agent-switch link executor [app|service]      who carries out a move answered in the app (default app)
  agent-switch pace [on|off|status] [--json]    suggest a switch when accounts run at different paces (default on)
  agent-switch mcp serve                        the local MCP server agent-config starts over stdio
  agent-switch rename <old> <new> [--provider P]                               rename a profile (name & keep its tag)
  agent-switch providers enable|disable|status [--provider P] [--surface cli|ui]   enable/disable a provider (default: Claude + Codex)
  agent-switch providers link|unlink --provider P [--path <binary>]   use a provider binary that is not on PATH
  agent-switch [gui] [--after-pid <pid>]       launch the tray/menubar GUI (the default with no command; won't start a second if one is running; --after-pid waits for that process to quit first — the GUI's restart)
  agent-switch check-update [--json]           check GitHub Releases for a newer version
  agent-switch update [<version>]              self-update to the latest version, or exactly <version> (via npm); restarts the service on it, or offers to install one
  agent-switch apps                            list launchable GUI apps (macOS)
  agent-switch open <app> [profile]            launch a GUI app on a profile, isolated; focuses it if already open (macOS)
  agent-switch launcher add|remove <app> <profile> | list [--json] | repair   Dock/Spotlight launcher per account in ~/Applications/Agent Switch (macOS)
  agent-switch sync [run|status|confirm on|off|approve [<profile>]|follow <profile> [--from <profile|default>]|unfollow <profile>] [--app claude-desktop] [--force] [--quiet] [--json]   bring every profile up to date with its source (settings, plugins, rules, skills, Desktop extensions); agent-config runs it after install/upgrade
  agent-switch app-settings copy <app> --from <profile|default> --to <profile> [--json]   copy desktop settings (MCP, preferences, extensions) — never logins
  agent-switch shellenv [--shell zsh|bash|fish|powershell]   shell integration
  agent-switch shellenv install [--shell S] [--json]   add it to your shell's startup file
  agent-switch service run|start|stop|status|install|uninstall   background usage daemon
  agent-switch notifications [clear] [--json]  recent notifications (usage-limit suggestions, fetch failures)
  agent-switch notify --kind K --title T --message M [--category C] [--json]   record a notification event
  agent-switch notify-mute [status|none|switch,fetch,threshold,error] [--json]   alert types kept off the desktop (still listed; default fetch)
  agent-switch os-notify [on|off|status] [--json]   daemon-side OS desktop notifications, Linux/Windows (default off; macOS: the app shows them)
  agent-switch quiet-hours [off|HH:MM-HH:MM|status] [--json]   no desktop notification in this daily window (still listed)
  agent-switch keep-signed-in [on|off|status] [--json]   let the service keep unused logins from lapsing (default on)
  agent-switch terminal-sync [on|off|status] [--json]   a claude or codex typed in your terminal runs in Agent Switch, so the app types into the same session (default on)
  agent-switch auto-reset [on|off|status] [--json]   at 100 % the service redeems one banked Codex reset by itself, once per cycle (default off)
  agent-switch prompt-suggestions [on|off|status] [--json]   a chat in the app asks claude for a predicted next prompt after each turn, greyed in the input (default on)
  agent-switch launches [list|dismiss|undismiss] [id] [--json]   sessions the app started; a dismissed one leaves the Paused group, its transcript stays
  agent-switch uninstall [--force]             remove all agent-switch data + daemon
  agent-switch replace [--plan] [--yes] [--recover|--abort] [--json]   take over from Agent Switch, keeping every account (run it as \`npx @event4u/agent-nexus replace\`)
  agent-switch usage history [--provider P] [--profile <name>] [--json]   daemon-recorded usage samples per profile
  agent-switch tooling [--json]                ecosystem tool readout (agent-config, rtk, provider CLIs)
  agent-switch tooling install|upgrade <tool>  install/upgrade an ecosystem tool (agent-config, rtk, claude, codex)
  agent-switch tooling notes [<tool>] [--latest] [--json]   read an ecosystem tool's release notes (default agent-config; fetches from GitHub)
  agent-switch doctor [--json]                  per-OS, per-provider self-check
  agent-switch accounts check [--json]          which account each profile is, against its pinned account (e-mails only, no secrets)
  agent-switch accounts repair [--yes]          plan ending recorded rebinds and the sign-ins that untangle the rest; --yes ends the rebinds
  agent-switch mail status [--json] | add mail-app|imap … | test <id> | remove <id>   login mailboxes (Mail on this Mac, any IMAP); login waits in all of them; only Anthropic's login mail to the account is opened; passwords via stdin, kept in the keychain`);
}
