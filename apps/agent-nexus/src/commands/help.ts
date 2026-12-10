/**
 * The `help` / usage text.
 */



export function usage(): void {
  console.log(`agent-nexus — switch accounts for Claude Code, Codex, and Antigravity (macOS · Linux · Windows)

Provider defaults to claude; pass --provider codex|antigravity for the others.
Run with no command to launch the tray/menubar GUI (single-instance).

  agent-nexus add [--provider P] <name> [--browser B]   create a profile and sign it in
  agent-nexus login [--provider P] <name> [--browser <id>] [--window browser] [--mail-link|--no-mail-link]   sign an existing profile in again (after a sign-out / expired login); --browser opens the Claude sign-in in that browser; from the app it opens in Agent Nexus's sign-in window unless --window browser; from a plain terminal it hands the sign-in to the app (running, or installed and started) and waits for the outcome (AGENT_NEXUS_APP_SIGNIN=off keeps it in the terminal); the login mail's link opens by itself when a login mailbox is set up (--mail-link: say why when none is; --no-mail-link: never)
  agent-nexus logout [--provider P] <name> [--yes]   sign a profile out: its stored login is removed; the account, settings, sessions and pinned account stay (refused while sessions run or a rebind involves it)
  agent-nexus browsers [--json]               browsers --browser can open (macOS / Linux)
  agent-nexus browser open [--provider P] <name> [url] [--usage] [--new-window] [--browser B]   open the web home as that account, in its own browser seat
  agent-nexus browser list [--json] | link <name> <browser> <profile-dir> | unlink <name> | new-folder <name> [--browser B] [--yes]   browser seats; data separation is a convenience, not a security boundary
  agent-nexus browser agent-seat new|show|remove <name> [--browser B] [--yes] [--json]   the agent's own browser folder for an account, never your profile; remove asks first
  agent-nexus browser agent-seat unlock <name> [--yes] [--json]   clear the seat's lock when its session ended or it cannot be read (never a live one); asks first
  agent-nexus browser agent-seat open <name> [url] | origins add|rm <name> <origin> [--json]   open it for you to sign in (no automation); origins an agent may read on (--act refused: owner decision BQ2 is open)
  agent-nexus browser tool-entry <name> [--leg public|signed-in] [--json]   the browser tool's start entry a session gets for that account
  agent-nexus browser tool-entry --public-leg off|<tool>|status [--json]   the setting that gives sessions Nexus starts the public leg's browser tool (default off)
  agent-nexus import [--provider P] <name>    migrate the default install (no re-login)
  agent-nexus mark-shared [--provider P] <name> [--off]   mark a profile as sharing the default install's login (never refreshed or balanced)
  agent-nexus agent-config-root <name> [own|global|status] [--json]   a Claude profile's own agent-config settings, or the shared ones (default); applies to new sessions and the GUI
  agent-nexus use [--provider P] <name>       set the active profile for a provider
  agent-nexus deactivate [--provider P]       clear the active profile for a provider
  agent-nexus run [--provider P] [name] [--cwd DIR | --project P [--repo R] | --repo R] [--model M] [--effort E] [--advisor M] [--worktree [--base fresh|here] [--name N] | --no-worktree] [--tmux] [--new-window] [..]  launch the provider's CLI (no name = the account a plain start picks for the folder; --worktree = in a tree of its own, <repo>/.worktrees/<name> on branch worktree-<name>, from the remote's default branch fetched (fresh, the default) or this HEAD (here); neither = the repository's worktree-default for a new session, never for a resume; --no-worktree = in the folder itself; --tmux = managed tmux session, POSIX; --new-window = in a new window of the terminal set with open-terminal; --project = in that stored project's main repository, --repo = in another member; inside a member folder the project is found without it, and a folder in several projects or a missing main repository stops the start with its error)
  agent-nexus run -p <prompt|-> [name] [-c | -r <session>] [--output-format text|json|stream-json] [--idempotency-key K] [--cwd DIR] [--model M] [--effort E] [--advisor M] [--force]   one headless turn on Claude or Codex (--provider codex); - reads the prompt from stdin; text = the answer only, json = one result object, stream-json = session contract lines; -r continues that session (no picker), -c the newest at the keyboard only; approvals are denied and reported; exit 0 done, 1 error, 4 approval denied, 86 refused (guard, used idempotency key, session held elsewhere)
  agent-nexus run -c|-r [<session>] [--cwd DIR] [--model M] [--effort E] [--advisor M] [--tmux] [--force] [-- ..]   continue a session of this folder on its own account and tool: -c the newest (at the keyboard only), -r a numbered picker or the session named; already hosted = joins it; open in the app's chat window = refused, naming it
  agent-nexus host start [profile] [--provider P] [--cwd DIR | --project P [--repo R] | --repo R] [--model M] [--effort E] [--advisor M] [--worktree [--base fresh|here] [--name N] | --no-worktree] [--remote-control] [--title T] | list [--json] | attach <session> [--new-window] | adopt <session> [--stop-source] [--force] | respawn <session> [--model M] [--effort E] | end <session|@window> [--yes]   sessions hosted by Agent Nexus that keep running when the window closes (needs tmux; host --help for details); list also shows windows it has no record of, which end ends by window id
  agent-nexus view <session> chat|terminal [--json]   switch a hosted session between its terminal and the chat view, between turns
  agent-nexus chat <session> [--cwd DIR] [--mode default|acceptEdits|plan|auto] [--model M] | chat --new [account] [--cwd DIR] [--provider claude|codex] [--mode M] [--model M]   a plain line view of one session in the terminal, the reference client of the session contract: prints the stream, asks allow once or deny for an approval (always allow stays in the app), sends the lines you type; /quit or end of input closes it, ^C stops a turn. <session> is a key, id prefix, title, or last (at a keyboard only)
  agent-nexus bridge <session> [--mode inherit|default|acceptEdits|plan|auto] [--model M] | bridge --new [profile] --cwd DIR [--worktree [--base fresh|here] [--name N] | --no-worktree]   the chat view's JSON connection to one session (stdin commands, stdout events)
  agent-nexus needs [--json] | needs later <id> | needs seen | needs accept|decline <proposal> | needs shot <id> answered|dismiss | needs allow|deny <session> <approval> | needs questions [--json] | needs question-open --tree <path> --id <OQ-N> [--nth <n>] [--with vscode|cursor|phpstorm|idea] [--dry-run] [--json]   everything waiting for you, most urgent first; questions lists the open owner questions (agents/owner-questions.md) of your projects' repositories and of the checkouts with agent-config installed among the folder it runs in, recent sessions' folders and folder rules, read only and never in the queue; question-open opens one at its heading in an editor (--nth for a repeated id)
  agent-nexus timeline <session> [--subagent ID] [--json] [--limit N] [--before N] [--from N] [--if-rev REV]   a session's history as events (prompts, answers, tool calls, edits); a page is N drawn rows, bookkeeping lines only counted; --json names the transcript's rev, and --if-rev REV answers {unchanged: true} without reading an untouched one; --image ID [--index N] prints one image of a user message as {mediaType, data}
  agent-nexus workflows <session> [--json] [--live] [--line RUN/LINE] [--exchange RUN/MATCH/FILE] [--council RUN --say TEXT|--pause|--resume|--stop|--history] [--arena RUN --name TEXT|--decision TEXT]   what a session orchestrates: its Workflow runs, agent-config arenas (brackets) and councils; --exchange prints one file of a match the judge has decided (refused while the match is open); --council speaks at a live council table (--history: every event of its live.jsonl, for the window's history); --arena names a run or its decision
  agent-nexus arena name|decide <run> <text> [--cwd DIR] [--force]   name an arena run, or the decision it reached, as the agent running it (a name the user set stays unless --force)
  agent-nexus deliberation get|set [off|offer|auto|inherit] [--session <session>]   whether the agent offers (or runs) a council, arena or panel when a question warrants one — globally, or for one session (agent-config owns the setting)
  agent-nexus changes <session> [--json] [--repo TOPLEVEL]   the files a session changed in its worktree against the last commit (--repo: one checkout it reaches)
  agent-nexus worktree-default on|off|status [--cwd DIR] [--all] [--json]   whether new sessions in a repository get a tree of their own (on for a new installation; an installation that already started sessions keeps starting in the folder until it says on); off for one repository or --all restores starting in the folder; status also names the live sessions in the folder's checkout; a claude typed in a terminal is never moved
  agent-nexus project list|show|add|rename|set-main|add-repo|add-folder|remove-member|pin|archive|relink|import-ide|resolve|git|set-default|remove [--json]   projects you name: a set of repositories (and folders), one of them main, stored in projects.json; add on a parent folder scans it (depth 3, at most 100 repositories) and offers one project or one per repository, writing nothing until --one or --separate; every write takes --revision N and refuses a stale one; remove takes the record, never a folder; git <project> [--fetch <member>] reads every member's branch, ahead/behind, changes and last commit now (an unreachable one is unknown, never clean) and fetches one member when asked; set-default <project> [--repo R] [--tool T --model M --effort E --advisor A --account A --tree on|off] [--where terminal|hosted] [--clear] stores what the new-session dialog preselects, only when asked; a repository in no project is its own project, as before
  agent-nexus worktrees [--json] | worktrees remove <path> [--yes] [--json]   the trees of your sessions' repositories: who made each one and whether it can go (agent-config decides when installed); remove takes one clean, merged tree, never its branch
  agent-nexus diff <session> [--scope uncommitted|turn|session|worktree|staged] [--json] [--base REF] [--repo TOPLEVEL] | diff <session> stage|unstage|discard --file F [--hunk HASH | --file-hash HASH] | diff <session> undo | diff <session> commit --message M   review and act on a session's changes (--repo: one checkout it reaches)
  agent-nexus files <session> [--query WORDS] [--json]   files of the session's repository whose path contains every word
  agent-nexus files list|stat|read --root DIR [--path P] [--limit N] [--git] [--max-bytes N] [--json]   the project tree's read half: one folder's entries (folders first, natural order, git marks with --git), one entry's facts, one file's bytes (a credentials file gives no content); a link out of the root, .git and another checkout are refused
  agent-nexus files search --root DIR [--root DIR…] --query Q [--mode name|text|regex] [--path P] [--include-ignored] [--case] [--limit N] [--deadline-ms N] [--json]   find by name, text or regex across roots; ignored, vendor and build folders skipped unless asked, credential files never searched, what the limit or deadline left out counted
  agent-nexus files usages --root DIR --path P [--root DIR…] [--members] [--limit N] [--deadline-ms N] [--json]   find usages of a file or folder without a model: PHP use/FQCN/PHPDoc through composer.json PSR-4, TS/JS imports through tsconfig paths; classes exact, stored in data (morph map), loose and unresolved; --members also searches the stored project's other repositories; reads only, never complete as a claim of every usage
  agent-nexus files move-plan --root DIR [--root DIR…] [--members] [--to-root DIR] FROM TO [--binding TOKEN] [--limit N] [--deadline-ms N] [--json]   preview a move with its references, no model, nothing written: each usage as an edit with the text now and after (PHP names through composer.json PSR-4, TS/JS specifiers in their written style, path strings), exact ticked, loose unticked, stored in data locked, the rest unresolved with the reason; grouped by repository with its HEAD; --binding refuses a stale plan (stale-plan); apply stays closed until the reference gate exists
  agent-nexus files new-file|new-folder|duplicate|rename|move|delete --root DIR --path P [--path P…] [--name N] [--to P|FOLDER] [--to-root DIR] [--anyway] [--json]   change files like a file manager: never over an existing name, a move is a plain rename (Git's index untouched; across volumes or roots: copy, verify, remove), delete goes to the system trash; refused while a session works in that checkout unless --anyway
  agent-nexus files undo [--entry ID] [--anyway] [--json] | files recover [--anyway] [--json] | files journal [drop ID | clear] [--json]   undo a file change from its journal entry (a file changed since is a conflict and stays as it is, the rest is restored); recover what a killed process left (an entry in a checkout where a session works waits unless --anyway); list or remove journal entries
  agent-nexus files open --root DIR [--path P] --with vscode|cursor|phpstorm|idea|finder|terminal [--dry-run] [--json]   open a folder or file of the tree in an editor, reveal it in the file manager, or a terminal there; the path is checked as every file command checks it
  agent-nexus pr status [--json] [--refresh]   each session's PR: lifecycle, conflicts, review and CI (uses gh)
  agent-nexus pr create <session> [--base B] [--title T] [--yes] [--json] [--expect-branch B --expect-head SHA --expect-remote R --expect-ref REF --expect-push-url URL --expect-repo OWNER/NAME]   push the session's branch and open its PR with gh (without --yes: what it would push where; --expect-* refuses when that changed)
  agent-nexus ship <session> [--repo TOPLEVEL] [--message M] [--rename B] [--no-pr] [--base B] [--title T] [--body TEXT] [--yes] [--json] [--expect-branch B --expect-head SHA --expect-remote R --expect-ref REF --expect-push-url URL --expect-repo OWNER/NAME --expect-content HASH --expect-base B --expect-stages commit,push,pr]   commit, push and open the PR in one confirmation (a tree the session owns: every change; a shared checkout: the staged set; without --yes: the plan only; a second run resumes at the first stage not done)
  agent-nexus ship <session> --repos T1:T2… [--message M] [--no-pr] [--body TEXT] [--yes --expect-set HASH] [--json]   ship several reached checkouts in the order given, one preview and one confirmation for the set (";" separates them on Windows; a refusal stops the rest; later PRs link the earlier ones)
  agent-nexus open-targets [<session>] [--json]   what the Open menu offers: installed targets, defaults, terminals
  agent-nexus open-default <target> [--repo DIR]   the default Open target, for every repository or one
  agent-nexus open-terminal <terminal>        the terminal app new windows open in (terminal, iterm, ghostty, warp, wezterm, kitty, alacritty, …)
  agent-nexus focus <session>                 bring the Terminal.app or iTerm2 tab of a Claude session to the front (macOS)
  agent-nexus engine status|restart [--json]   whether the background engine answers; restart moves it onto this install
  agent-nexus engine watch [--topics T,…]    hold the engine's watch: a status line, then one JSON line per notice (sessions, needs, limits; runs only when named)
  agent-nexus agents [--json] | agents suggest | agents install|remove|on|off <id> | agents add <id> [--name N] [--binary B] [-- <args>…]   the coding agents Agent Nexus drives
  agent-nexus remote [--json] | remote rc on|off <account> | remote ssh on|off | remote clips on|off | remote rpc   remote access, all off until turned on (clips: clip send/receive over your own ssh)
  agent-nexus remote door add <name> [--scope view,later,answer,approve,send,start] [--titles] | door list [--json] | door set <name> [--scope a,b] [--titles|--no-titles] | door rm <name>   one SSH key per device, forced to "remote rpc --door <name>.<id>": it answers only its scopes (a new door: view), read anew on every request; "add" prints the authorized_keys line (a door added again gets a new id, so an old line is refused), "rm" closes it
  agent-nexus remote start allow|deny <project> [--production] | start unmark <project> | start production|unknown|elevated on|off | remote notes [--json] | notes clear   what a door with the start scope may start (registered projects only; production targets, unregistered projects and elevated modes each off until turned on; deny keeps a production mark, unmark takes it off) and what it was refused. Turning anything on needs a caller that is not an agent session; turning off always works
  agent-nexus app-visibility visible|hidden   the desktop app says when its window is shown or hidden
  agent-nexus gui-settings [--json] | gui-settings set pet-welcomed | set autostart enabled|disabled --by first-run|user | set autostart-degraded --reason <text>|none   the desktop app's own settings
  agent-nexus list [--provider P] [--json]    list profiles, grouped by provider
  agent-nexus --list --json                   Claude accounts in claude-swap list schema v1 (read-only, cache only; same as list --json --format cswap-v1)
  agent-nexus status [--provider P] [name] [--json]   identity (+ Claude usage); --json = active only
  agent-nexus current [--provider P]          show the active profile(s)
  agent-nexus whoami [--provider P] [name]    show a profile's account identity
  agent-nexus dir [--provider P] [--guard] [--json] [--plain] [--exclude a,b] [-- <args…>]   resolve profile for CWD (session named in args > rule > balanced pick > active); --json adds why
  agent-nexus continue <session> [--text "…"]   type one message into a session Agent Nexus hosts (default: "Continue where you left off."); refused while the session waits for you at a prompt or a question
  agent-nexus send <session> <text|-> [--no-wait] [--answer] [--json]   a message from outside the window: a chat takes it between turns (it waits up to 120 s, then expires, never late); a hosted session gets it typed, but one that waits for you at a prompt or a question only with --answer (your own answer); - reads stdin. Marked as sent from outside, never as typed in the window. Exit 0 delivered or queued, 1 refused, 2 expired
  agent-nexus answer <session> <pending-id> allow|deny [--reason TEXT] [--json]   answer an open approval of a chat from outside: allow once or deny (the reason goes to the agent); always-allow stays in the app. Exit 0 applied, 1 refused, 2 expired
  agent-nexus voice send <session> <text|-> [--json]   text the owner spoke, into a running session: a chat takes it as its next turn marked as spoken, never as seen; a hosted session gets it in its input line without Enter (you submit it there) and refuses while a draft or a question is open there. Never answers an approval. Exit 0 delivered or queued, 1 refused, 2 expired
  agent-nexus voice start --project <name> [--agent <name>] --prompt <text|-> [--confirm <token>] [--json]   start a session by voice: the spoken project is matched against known projects only, the agent against claude and codex; a unique match announces folder, account and agent with a token for 2 minutes, two similar names ask, an unknown one is refused; --confirm with the same words starts it once through run -p (a replay answers the first start). No mode, model or account is taken. Exit 0 announced or started, 1 refused or failed
  agent-nexus voice status [--json]   the ear's owner from its lease (pid, kind, since, beating or stale), whether the CLI muted it, and the stored speech models
  agent-nexus voice doctor [--json]   names device, permission, model and owner; device and permission are checked by the app, not here. Exit 1 when no verified model is stored or the CLI muted voice
  agent-nexus voice mute [on|off] [--json]   raise (default) or remove the CLI mute; a running ear reads it every second and closes the microphone, one started later starts muted. Removing it unmutes nothing: the app's main window does
  agent-nexus voice models [list|rm <id>|rm --all] [--json]   the stored speech models, or remove one or all of them. Exit 1 when rm finds no such model, 2 pending, 3 a question
  agent-nexus voice settings [set <key> <value>|reset] [--json]   what voice may do, every setting off until you turn it on: approvals off|key-held|allowed (allow once by voice in conversation mode, after the approval was read out; key-held only while Talk is held; never "always"), hint on|off (a session started by voice gets one sentence asking for short questions and numbered options; your prompt is unchanged), selfOpen on|off (after a question is read out the mic opens by itself after a tone; the first unanswered window ends conversation mode). Raising one is refused from inside an agent session; reset removes the file. Exit 2 refused
  agent-nexus clip add|list|get|search|star|rm|prune|purge|on|off|settings|collection|alias|stack|marks|transforms|transform|paste [--json]   the clip store (off until "clip on"): "add" keeps text or a file after the secret guard, "paste <clip> --into <session>" puts a text clip into a hosted session's input line without Enter, "purge --yes" removes the whole folder. A picture's text is read on the device where a recognizer is: one showing a credential is never kept or sent; one nothing could read asks for --yes before paste, send or sync. Exit 0 ok, 1 not found, 2 refused or usage
  agent-nexus clip send <ID|ALIAS> <HOST> [--yes] [--json] | clip receive [--json]   a clip to another machine over your own ssh (off on both sides until "remote clips on"): "send" runs "ssh -o BatchMode=yes -- <HOST> agent-nexus clip receive --json" with the clip on stdin; "receive" keeps it after this machine's guard in the "Inbox" collection. Nothing listens
  agent-nexus clip devices [list] | devices add|rm <HOST> | devices show <HOST> [--limit N] | devices sync <HOST> [--yes] [--json]   paired machines over your own ssh (a local list; the other side needs "remote clips on"): "show" asks the host live for its newest clips and keeps nothing, "sync" merges collections through their change log and moves only the clips a collection names, each through the guard; the far side runs "clip remote-list" and "clip sync". Nothing listens
  agent-nexus clip marks get|set|clear <ID|ALIAS> [--stdin] [--json]   the image editor's marks kept with an image clip: "set" reads one JSON line from --stdin (guarded like a clip, at most 1 MB), "clear" removes them; they go with the clip on rm, prune and purge
  agent-nexus strategy [balance|fill|default|ask] [--provider P] [--json]   how a start without a folder rule picks: spread (default), fill the preferred account first, always the preferred account, or ask at the terminal
  agent-nexus exec [--provider P] [--exclude a,b] [--plain] -- <args…>   run the provider's CLI on the account \`dir\` picks — for scripts and tools that spawn it as a subprocess
  agent-nexus resume <session-id> [--provider claude|codex] [-- <args…>]   open a session on the account that holds it (for tools' resume commands)
  agent-nexus guard [block|warn|off]          one profile, one live session (default warn on new installs)
  agent-nexus map [--provider P] <name|pool:<id>> [dir]   map a directory to a profile or a pool
  agent-nexus map --pause|--resume [--provider P] [dir]   pause a folder rule (kept, but skipped) or turn it back on
  agent-nexus map [--provider P] <name|pool:<id>> --remote <host/owner[/repo]>   bind every clone of a git remote
  agent-nexus unmap [--provider P] [dir]      remove a directory mapping
  agent-nexus unmap [--provider P] --remote <host/owner[/repo]>   remove a remote binding
  agent-nexus mappings                        list directory mappings and remote bindings
  agent-nexus share on|sync|off|status [--history] [--source <profile|default>] [--json]   (Claude)
  agent-nexus claude-settings [status|sync|set <path> <json>|unset <path>|rule allow|deny|ask <rule>… on|off] [--json]   manage ~/.claude/settings.json once; every Claude profile gets it (global wins, lists gain what they lack, own values stay)
  agent-nexus config export|import <profile>   config-only cross-machine bundle to stdout / from stdin (settings, keybindings, CLAUDE.md, skills/, commands/, agents/ — NEVER credentials; pipe export | gpg -c)
  <session> = a key, an id, a unique start of an id, a title, or last (the newest of this folder; at the keyboard only); more than one match lists them and exits 1
  agent-nexus sessions [profile] [--recent N] [--json]   recent + live Claude sessions per profile (with context %)
  agent-nexus sessions preview <session> [--provider claude|codex] [--from <profile>]   the first turns of one session (Claude; JSON)
  agent-nexus sessions resume <session> [--how continue|fork|account|brief] [--to <account>] [--json] [--yes [--expect-target same_cwd|worktree|new_worktree]]   the checks and the exact commands to resume a Claude session (without --yes: only shown); --expect-target is the plan you saw: if it differs now, nothing runs
  agent-nexus sessions rm <session-id> --yes [--from <profile>] [--purge] [--json]   move one session to the trash (--purge deletes it for good)
  agent-nexus sessions restore <trash-id|session-id> [--from <profile>]   bring a removed session back
  agent-nexus sessions vault clear <account> [--provider claude|codex] | --all [--yes] [--json]   delete one account's or all vault copies (the sessions' own transcripts stay)
  agent-nexus sessions vault retention [--days N|off] [--max-mb N|off] [--json]   when vault copies of sessions no longer kept are pruned (default: after 90 days)
  agent-nexus hooks install|uninstall|status [profile] [--provider codex]   manage lifecycle push hooks (Claude settings.json, Codex hooks.json)
  agent-nexus statusline on|off|status [profile]   usage from Claude Code's status line instead of polling (opt-in; leaves your own status line alone)
  agent-nexus hooks chat on|off|status [profile]   tell the conversation about a switch request for it (opt-in; silent when agent-config is wired)
  agent-nexus alerts on|off|status [--threshold 80,95]   record context/usage crossings to the notification log (off by default)
  agent-nexus compact <profile|session> [--clear [--confirmed]] [--dry-run] [--force]   type /compact (or /clear: Clear context, the window keeps the conversation) into a managed tmux pane or hosted session; --confirmed answers the clear, --force also skips the running-turn guard; never while the session waits for you at a prompt; a session in your own terminal stays read-only
  agent-nexus takeover <session> --to <profile> [--from <profile>] [--keep-source] [--in-place [--hosted <key>]] [--prompt "…"] [--print-only] [--force]   move a session to another profile and resume it (--prompt: its first message there)
  agent-nexus handoff extract <session> [--from <profile>] --to <target-provider> [--print-only] [--json]   continue a session in another provider (writes a brief; lossy)
  agent-nexus handoff seed --to <profile> --brief <path>   start the target agent on an existing brief
  agent-nexus carry <session> [--json] | carry <session> --prepare --kind handoff|note|none --json   what a clear carries over: the plan (agent-config's handoff where it is installed, else a note the agent writes in one more turn, else nothing; each step with its reason, the pins with their token counts and whether each fits) or, with --prepare, that step's side effects and the carry the chat window hands to the bridge; Nexus writes no summary of its own
  agent-nexus pin <session> <message-id> [--off] [--json]   pin a message of a conversation so every clear copies it word for word (a reference into the transcript, never its text; --off unpins)
  agent-nexus pins <session> [--json]   the pinned messages of a conversation with their token counts
  agent-nexus rebind [<account>] [--profile <p>] [--session <id>]   |   rebind --restore [--profile <p>]   |   rebind --reset   switch a RUNNING profile's account (macOS; no <account> = interactive picker; --restore reverses; --reset re-enables after a circuit-breaker trip)
  agent-nexus rebind <account> --when-idle [--profile <p>] [--session <id>]   |   rebind --cancel [--profile <p>]   arm the switch for when the session's turn ends (runs once, expires after 30 min; --cancel drops it)
  agent-nexus web <name>                      claude.ai as that account (same as browser open)
  agent-nexus remove [--provider P] <name> [--force] [--yes]   delete a profile (asks on a terminal; --yes skips)
  agent-nexus label [--provider P] <name> [Work|Personal|Other|none]   tag a profile
  agent-nexus desktop [--json]                which accounts ran sessions in each Claude Desktop instance
  agent-nexus activate [--auto] [--json]      make this CLI the one terminals and the background service use (--auto: not from a source checkout — what the app runs on start)
  agent-nexus disable|enable [--provider P] <name>   keep a profile but stop using it / turn it back on
  agent-nexus color [--provider P] <name> [orange|red|yellow|green|teal|blue|purple|pink|none]   pick a profile's colour
  agent-nexus autoswitch on|off|status [--provider P] [--threshold <1-100>]   notify + suggest near a usage limit; never switches automatically (default OFF)
  agent-nexus reset <profile> --provider codex [--yes]                        redeem one banked Codex rate-limit reset (asks on a terminal)
  agent-nexus protection [--json] | protection set <provider/name> [--on|--off] [--threshold N]   per-profile limit warning (default on, 98%)
  agent-nexus protection default [--on|--off] [--threshold N] [--json]   what new accounts get; existing accounts keep their own setting
  agent-nexus protection wait on|off|default <claude/name>   Claude Code's own auto-continue at the limit (wait, stop, or Claude's default)
  agent-nexus protection wait on|off|default --all [--yes]  The same for every Claude profile: previews each settings file (shared links once), writes only with --yes
  agent-nexus pool [list|create|rename|delete|add|remove|suggest] [--json]    optional groups a folder rule can point at
  agent-nexus swarm [start|list|status|start-member|bundle|results|evaluate|end|take|lineup|remove]   one task to several hosted agents, then a council, arena or panel over what they changed
  agent-nexus capacity status|settings [--json] | hold on|off|status | set <key> <value|default> | clear   whether this machine has room for another agent (go, hold, unknown and why); the hold is off by default: readout only
  agent-nexus crowd ask|list|show|answer|stop|remove|off|on   replayed visits by up to 20 visitors for up to 300 s on loopback or a declared dev/staging host; asked first, started only by you
  agent-nexus auth-status [--provider P] [--json]   per-profile login state from the provider's store (no tokens)
  agent-nexus activity [--limit N] [--json]   what agent-nexus itself did, and why
  agent-nexus debug-log [--json] | status | on|off|clear | reveal   the app's last 100 actions and errors, for bug reports (no prompts or file contents)
  agent-nexus privacy status [--json] | rearm   every store, its privacy class and guard (no content); rearm checks what the quarantine holds
  agent-nexus picks [--limit N] [--json]      which account each wrapped start chose, and why
  agent-nexus limits [--provider P] [--json]  every account's limits from cache: usable or why not, and how fresh
  agent-nexus switch list|show|request|decide … [--json]   switch requests near a limit: raise one, or record your decision (first decision counts)
  agent-nexus sign-in-request take --json | finish <id> <outcome>   the app's half of a sign-in \`login\` hands over from a plain terminal
  agent-nexus resume-request take --json   the app's half of carrying on after a limit: the chats it holds get the message
  agent-nexus link [on|off|status] [--json]    let agent-config connect (default on)
  agent-nexus link executor [app|service]      who carries out a move answered in the app (default app)
  agent-nexus pace [on|off|status] [--json]    suggest a switch when accounts run at different paces (default on)
  agent-nexus mcp serve [--tier 0-3] [--groups link,sessions,catalog,act,clips,shot] [--read-only] [--scope <folder>]   the local MCP server agent-config starts over stdio
  agent-nexus mcp config --host claude|codex|cursor|ssh [--tier 0-3] [--groups link,sessions,catalog,act,clips,shot] [--scope <folder>] [--read-only] [--json]   print the entry a host takes for \`mcp serve\` (default tier 1); writes nothing
  agent-nexus mcp status [--json] | cap [0|1|2|3|off]   the cap on every MCP server (read on each call), recent servers and their audit counts
  agent-nexus rename <old> <new> [--provider P]                               rename a profile (name & keep its tag)
  agent-nexus providers enable|disable|status [--provider P] [--surface cli|ui]   enable/disable a provider (default: Claude + Codex)
  agent-nexus providers link|unlink --provider P [--path <binary>]   use a provider binary that is not on PATH
  agent-nexus [gui] [--after-pid <pid>]       launch the tray/menubar GUI (the default with no command; won't start a second if one is running; --after-pid waits for that process to quit first — the GUI's restart)
  agent-nexus check-update [--json]           check GitHub Releases for a newer version
  agent-nexus update [<version>]              self-update to the latest version, or exactly <version> (via npm); restarts the service on it, or offers to install one
  agent-nexus apps                            list launchable GUI apps (macOS)
  agent-nexus open <app> [profile]            launch a GUI app on a profile, isolated; focuses it if already open (macOS)
  agent-nexus launcher add|remove <app> <profile> | list [--json] | repair   Dock/Spotlight launcher per account in ~/Applications/Agent Switch (macOS)
  agent-nexus sync [run|status|confirm on|off|approve [<profile>]|follow <profile> [--from <profile|default>]|unfollow <profile>] [--app claude-desktop] [--force] [--quiet] [--json]   bring every profile up to date with its source (settings, plugins, rules, skills, Desktop extensions); agent-config runs it after install/upgrade
  agent-nexus app-settings copy <app> --from <profile|default> --to <profile> [--json]   copy desktop settings (MCP, preferences, extensions) — never logins
  agent-nexus shellenv [--shell zsh|bash|fish|powershell]   shell integration
  agent-nexus shellenv install [--shell S] [--json]   add it to your shell's startup file
  agent-nexus service run|start|stop|status|install|uninstall   background usage daemon
  agent-nexus notifications [clear] [--json]  recent notifications (usage-limit suggestions, fetch failures)
  agent-nexus notify --kind K --title T --message M [--category C] [--json]   record a notification event
  agent-nexus notify-mute [status|none|switch,fetch,threshold,error] [--json]   alert types kept off the desktop (still listed; default fetch)
  agent-nexus os-notify [on|off|status] [--json]   daemon-side OS desktop notifications, Linux/Windows (default off; macOS: the app shows them)
  agent-nexus quiet-hours [off|HH:MM-HH:MM|status] [--json]   no desktop notification in this daily window (still listed)
  agent-nexus keep-signed-in [on|off|status] [--json]   let the service keep unused logins from lapsing (default on)
  agent-nexus terminal-sync [on|off|status] [--json]   a claude or codex typed in your terminal runs in Agent Nexus, so the app types into the same session (default on)
  agent-nexus auto-reset [on|off|status] [--json]   at 100 % the service redeems one banked Codex reset by itself, once per cycle (default off)
  agent-nexus prompt-suggestions [on|off|status] [--json]   a chat in the app asks claude for a predicted next prompt after each turn, greyed in the input (default on)
  agent-nexus launches [list|dismiss|undismiss] [id] [--json]   sessions the app started; a dismissed one leaves the Paused group, its transcript stays
  agent-nexus uninstall [--force] [--keep <parts>]   remove all agent-nexus data + daemon and what it added outside it (parts to keep: shell,autostart,claude,keychain,signing,webview)
  agent-nexus replace [--plan] [--yes] [--recover|--abort] [--json]   take over from Agent Switch, keeping every account (run it as \`npx @event4u/agent-nexus replace\`)
  agent-nexus usage history [--provider P] [--profile <name>] [--json]   daemon-recorded usage samples per profile
  agent-nexus tooling [--json]                ecosystem tool readout (agent-config, rtk, provider CLIs)
  agent-nexus tooling install|upgrade <tool>  install/upgrade an ecosystem tool (agent-config, rtk, claude, codex)
  agent-nexus tooling notes [<tool>] [--latest] [--json]   read an ecosystem tool's release notes (default agent-config; fetches from GitHub)
  agent-nexus doctor [--json]                  per-OS, per-provider self-check
  agent-nexus beside-switch [--json]           whether Agent Switch is installed too (one of the two is enough; both may stay)
  agent-nexus accounts check [--json]          which account each profile is, against its pinned account (e-mails only, no secrets)
  agent-nexus accounts repair [--yes]          plan ending recorded rebinds and the sign-ins that untangle the rest; --yes ends the rebinds
  agent-nexus accounts pin <profile> <e-mail> [--replace]   name a profile's own account; its login stays, the next sign-in is judged against it
  agent-nexus mail status [--json] | add mail-app|imap … | test <id> | remove <id>   login mailboxes (Mail on this Mac, any IMAP); login waits in all of them; only Anthropic's login mail to the account is opened; passwords via stdin, kept in the keychain`);
}
