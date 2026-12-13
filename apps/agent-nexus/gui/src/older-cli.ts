/**
 * What the GUI reads that an older CLI may not print (road-to-parts-that-say-what-they-can-do 1.4).
 * The app and the CLI update on different days, so each reader copes with an absent
 * field or command; this is the one list of those places, instead of a note at each.
 *
 * `field` is a path inside one row of the readout's answer (`a.b`; `xs[].c` for a
 * list inside it); no field means the whole command. `since` is the first CLI
 * version that printed it, found with `git log -S`; `next` means added after 2.12.0
 * while the version stayed 2.12.0, so the first release after it carries it.
 * `as`: the value the screen treats an absent field like — removing the field shows
 * exactly what that value shows. `hidden`: what needs it is not offered. Otherwise
 * the field changes nothing on screen.
 *
 * gui/src/older-cli.test.ts feeds the loaders an old-CLI fixture and fails on a
 * field an older CLI lacks that is not listed here. A command is lacking when the CLI
 * answers with its whole usage text, or with the usage line of a parent command whose
 * alternatives do not name the subcommand (ipc.ts, parentUsageLacks).
 */

import { PROVIDER_CAPABILITIES } from "./provider-capabilities.js";

export interface OlderCliRow {
  /** The CLI call as the GUI makes it, without its values: `list`, `share status`. */
  readout: string;
  field?: string;
  since: string;
  /** What the GUI does without it. */
  absent: string;
  as?: unknown;
  /** What needs the field is not offered without it: the screen loses exactly that and nothing else. */
  hidden?: true;
  /** The older answer had another shape (`absent` says which); the loader reads both. */
  reshaped?: true;
}

export const OLDER_CLI: readonly OlderCliRow[] = [
  { readout: "engine status", field: "capabilities", since: "next", absent: "the window cannot tell an older engine and shows no line" },
  { readout: "list", field: "color", since: "2.1.0", absent: "the default identity colour", as: null },
  { readout: "list", field: "disabled", since: "2.1.0", absent: "the account counts as enabled", as: false },
  { readout: "list", field: "agentConfigRoot", since: "next", absent: "the own/shared agent-config switch is not offered", hidden: true },
  { readout: "sessions", field: "origin", since: "next", absent: "nothing on screen reads it yet" },
  { readout: "sessions", field: "git.repoRoot", since: "next", absent: "the checkout's own toplevel stands for the repository" },
  { readout: "sessions", field: "conversation", since: "next", absent: "the row is its own one-part conversation: no earlier parts, no clear count" },
  { readout: "sessions", field: "project", since: "next", absent: "the window derives the project from the folder, as before" },
  { readout: "sessions", field: "git.defaultBranch", since: "next", absent: "main or master count as the base branch", as: null },
  { readout: "app-visibility", since: "2.11.0", absent: "nothing pauses while the window is hidden" },
  { readout: "share status", field: "profiles[].prompts", since: "2.1.0", absent: "a linked profile is not linked again", as: true },
  { readout: "usage history", since: "1.6.1", absent: "the 30-day chart shows its empty state" },
  { readout: "apps", field: "copiesSettings", since: "2.2.0", absent: "the app does not copy settings", as: false },
  { readout: "protection", field: "hostWaits", since: "2.6.3", absent: "Claude Code's own wait is not shown", as: null },
  { readout: "mappings", field: "paused", since: "2.1.0", absent: "the folder rule is on", as: false },
  { readout: "diff", field: "files[].layers", since: "next", absent: "a file's layers are read from its hunks" },
  { readout: "diff", field: "bases", since: "next", absent: "Branch vs main shows no base picker and compares with the CLI's own base" },
  { readout: "diff", field: "baseDefault", since: "next", absent: "the first listed base counts as the default" },
  { readout: "remote", field: "doors", since: "next", absent: "no door is listed; Settings › Remote shows the paired-devices placeholder" },
  { readout: "remote", field: "start", since: "next", absent: "remote starts read as off with no registered project" },
  { readout: "needs", field: "items[].session", since: "next", absent: "a CI item's subject is its session key, as older CLIs wrote it" },
  { readout: "needs questions", since: "next", absent: "the Needs-you tab shows no Owner questions section" },
  { readout: "space status", since: "next", absent: "the Space page shows one row: this Agent Nexus is too old to reach Agent Space; File in Space says the same" },
  { readout: "worktrees", field: "worktrees[].taskFolder", since: "next", absent: "a task folder's trees are listed under their members' repositories, not grouped by task, and a start from one names the environment's tree by its folder", as: null },
  { readout: "environment status", since: "next", absent: "the window has no Environments page and shows no environment card anywhere" },
  { readout: "environment status", field: "environments[].services", since: "next", absent: "a card names its parts from the trees, without their state (`status <env> --services` answers without it)" },
  { readout: "environment status", field: "environments[].switchValues", since: "next", absent: "a switch offers the values its state implies (on and off, built and watch, off, shared and own)" },
  { readout: "environment status", field: "environments[].weight", since: "next", absent: "the overview's Memory column reads unknown" },
  { readout: "environment plan", field: "plan.weight", since: "next", absent: "the start dialog shows no expected memory" },
  { readout: "auth-status", field: "schema", since: "next", absent: "nothing reads it" },
  { readout: "auth-status", field: "profiles", since: "next", absent: "the answer is the bare list of rows", reshaped: true },
  { readout: "auth-status", field: "profiles[].ending", since: "next", absent: "no reason is given for a login that ended" },
  { readout: "doctor", field: "schema", since: "next", absent: "nothing reads it" },
  { readout: "activity", field: "schema", since: "next", absent: "nothing reads it" },
  // What a provider can do: without the record each built-in provider reads as its own (capsFromStatus).
  { readout: "providers status", field: "claude.capabilities", since: "next", absent: "Claude's built-in record", as: PROVIDER_CAPABILITIES.claude },
  { readout: "providers status", field: "codex.capabilities", since: "next", absent: "Codex's built-in record", as: PROVIDER_CAPABILITIES.codex },
  { readout: "providers status", field: "antigravity.capabilities", since: "next", absent: "Antigravity's built-in record", as: PROVIDER_CAPABILITIES.antigravity },
  { readout: "agents", field: "agents[].capabilities", since: "next", absent: "nothing reads it: the GUI takes capabilities from providers status" },
  // The foundation readouts (vm/load.ts): each degrades its own area to unknown, never fakes it.
  { readout: "protection", since: "2.1.0", absent: "protection reads as unknown" },
  { readout: "auth-status", since: "2.1.0", absent: "sign-in health reads as unknown" },
  { readout: "pool list", since: "2.1.0", absent: "no pools are shown" },
  { readout: "mappings", since: "1.0.0", absent: "no folder rules are shown" },
  { readout: "doctor", since: "2.1.0", absent: "no checks are shown" },
  { readout: "activity", since: "2.1.0", absent: "no activity is shown" },
  { readout: "guard", since: "2.0.0", absent: "the guard reads as unknown" },
  { readout: "desktop", since: "2.1.0", absent: "no Claude Desktop is shown as foreign" },
  { readout: "launcher list", since: "2.2.0", absent: "no launchers are shown" },
  { readout: "switch list", since: "2.12.0", absent: "no switch requests are shown" },
  // Commands the 2.12.0 CLI did not have at all: it answers with its usage text and exit 1,
  // which ipc.ts reads as CliLacksCommand. A CLI that has the parent but not the subcommand (`clip`
  // before `clip marks`, `browser` before `browser agent-seat`, 2.12.0's `protection` before
  // `protection default`) answers with the parent's usage line on stderr, read the same way
  // (parentUsageLacks). Each place shows its own absent state, never an error.
  { readout: "terminal-sync status", since: "next", absent: "Settings › Open in leaves the terminal-sync switch out" },
  { readout: "sync status", since: "next", absent: "the updates card is not shown" },
  { readout: "sync run", since: "next", absent: "not offered: Sync now sits on the updates card" },
  { readout: "sync approve", since: "next", absent: "not offered: Approve sits on the updates card" },
  { readout: "sync confirm", since: "next", absent: "not offered: its switch sits on the updates card" },
  { readout: "debug-log status", since: "next", absent: "the debug-log row is not offered" },
  { readout: "debug-log reveal", since: "next", absent: "not offered: its button sits on the debug-log row" },
  { readout: "beside-switch", since: "next", absent: "Agent Switch counts as not installed: no hint bar" },
  { readout: "browser list", since: "next", absent: "no web button (opening came with it)" },
  { readout: "browser open", since: "next", absent: "not offered: the web button is not drawn, and Settings › Open in leaves out the switch for links in the account's browser (a link then opens as always)" },
  { readout: "browser link", since: "next", absent: "not offered: the seat sheet opens only from the web button" },
  { readout: "browser new-folder", since: "next", absent: "not offered: the seat sheet opens only from the web button" },
  { readout: "browser agent-seat", since: "next", absent: "not offered: the agent's browser section sits in the seat sheet, and draws nothing of its own when asked" },
  { readout: "notify-mute status", since: "next", absent: "the app's own mutes hold; nothing is written to the CLI" },
  { readout: "quiet-hours status", since: "next", absent: "the quiet-hours switch stays disabled" },
  { readout: "mail status", since: "next", absent: "Login mail says the CLI does not read login mail yet; no mailbox can be added" },
  { readout: "mail add", since: "next", absent: "not offered: the add form is left out with the mailbox list" },
  { readout: "mail test", since: "next", absent: "not offered: Test sits on a mailbox row" },
  { readout: "mail remove", since: "next", absent: "not offered: Remove sits on a mailbox row" },
  { readout: "resume-request take", since: "next", absent: "no carry-on request arrives" },
  { readout: "sign-in-request take", since: "next", absent: "no sign-in request arrives" },
  { readout: "sign-in-request finish", since: "next", absent: "never asked: it answers a request `sign-in-request take` handed over, and none arrives" },
  { readout: "pace status", since: "next", absent: "the pace switch stays disabled" },
  // The machine's capacity readout (road-to-a-spawn-the-machine-can-carry 3.8).
  { readout: "capacity status", since: "next", absent: "no machine-load chip, tray line or Settings switch: the window reads the machine as not known" },
  { readout: "capacity hold", since: "next", absent: "not offered: its switch sits in Settings beside the readout `capacity status` gives, which is not drawn" },
  { readout: "swarm start-member", since: "next", absent: "not offered: a waiting member's Start anyway button needs a CLI that holds members, and an older one never shows a member as waiting" },
  { readout: "privacy status", since: "next", absent: "Stored data says the list of stores could not be read" },
  { readout: "privacy rearm", since: "next", absent: "not offered: its button sits on the quarantine row of the list `privacy status` draws" },
  { readout: "prompt-suggestions status", since: "next", absent: "the prompt-suggestions switch stays disabled" },
  { readout: "worktree-branch-offer status", since: "next", absent: "the Offer to delete the branch too switch stays disabled, and Remove and Clean up never offer a branch" },
  { readout: "environment-notices status", since: "next", absent: "the Warning notices switch in Settings › Environments stays disabled, and the window keeps showing Agent Environment's warnings as notices" },
  { readout: "environment session status", since: "next", absent: "the Session variables switch in Settings › Environments stays disabled; sessions start without their environment's variables, as before" },
  { readout: "environment autosweep status", since: "next", absent: "the Sweep from the Agent Nexus service switch in Settings › Environments stays disabled, and no sweep runs from the service" },
  { readout: "active-cli-repair status", since: "next", absent: "the Point terminals at Agent Nexus switch stays disabled" },
  { readout: "protection default", since: "next", absent: "Protect new accounts says the default was not read; its controls stay disabled" },
  { readout: "swarm list", since: "next", absent: "Swarms says a newer CLI is needed; New swarm is not offered" },
  { readout: "swarm list", field: "modes", since: "next", absent: "every comparison mode is offered, as before", as: undefined },
  { readout: "swarm list", field: "modeReasons", since: "next", absent: "an unavailable mode shows no reason", as: undefined },
  { readout: "swarm status", field: "taken", since: "next", absent: "no Take this one button on the swarm's card", hidden: true },
  { readout: "swarm status", field: "modeReasons", since: "next", absent: "an unavailable mode shows no reason", as: undefined },
  { readout: "swarm list", field: "modeMissing", since: "next", absent: "an unavailable mode's reason is shown in the CLI's English", as: undefined },
  { readout: "swarm status", field: "modeMissing", since: "next", absent: "an unavailable mode's reason is shown in the CLI's English", as: undefined },
  { readout: "swarm list", field: "swarms[].compare", since: "next", absent: "a swarm's card opens on the first offered comparison mode", as: undefined },
  { readout: "swarm list", field: "swarms[].target", since: "next", absent: "an explorers swarm's card shows no target line", as: undefined },
  { readout: "swarm list", field: "swarms[].members[].role", since: "next", absent: "an explorer's row shows no area", as: undefined },
  { readout: "swarm take", field: "steps", since: "next", absent: "the plan of ending the others is shown in the CLI's English lines", as: undefined },
  { readout: "swarm end", field: "steps", since: "next", absent: "the plan of ending the others is shown in the CLI's English lines", as: undefined },
  { readout: "swarm take", since: "next", absent: "no Take this one button; should a call reach an older CLI nothing is said" },
  { readout: "swarm start", since: "next", absent: "New swarm is not offered, so no swarm is started or previewed" },
  { readout: "swarm evaluate", since: "next", absent: "no swarm card is drawn, so there is no comparison to start" },
  { readout: "swarm status", since: "next", absent: "no swarm card is drawn, so no member state is read" },
  { readout: "swarm results", since: "next", absent: "no window screen reads a swarm's results; no swarm card is drawn" },
  { readout: "swarm bundle", since: "next", absent: "no window screen writes a swarm bundle; no swarm card is drawn" },
  { readout: "swarm end", since: "next", absent: "no swarm card is drawn, so there is nothing to end" },
  { readout: "swarm remove", since: "next", absent: "no swarm card is drawn, so there is nothing to remove" },
  { readout: "swarm lineup list", since: "next", absent: "New swarm has no line-ups section: nothing to pick, no Save as line-up" },
  { readout: "crowd list", since: "next", absent: "Crowd runs says a newer CLI is needed; the page is not offered, nor New crowd run" },
  { readout: "crowd list", field: "cards[].generator", since: "next", absent: "a question card shows no generator line" },
  { readout: "crowd list", field: "cards[].targetMachine", since: "next", absent: "a card shows no target-machine line" },
  { readout: "crowd list", field: "cards[].timings", since: "next", absent: "a question card shows no timings line" },
  { readout: "crowd list", field: "cards[].ramp", since: "next", absent: "a child run's card shows no ramp row" },
  { readout: "crowd ask", since: "next", absent: "New crowd run is not offered: it shows only once crowd list answered" },
  { readout: "crowd show", since: "next", absent: "no window screen reads one crowd run; the page that lists them is not offered" },
  { readout: "crowd answer", since: "next", absent: "the page that holds the question card says a newer CLI is needed; no answer is offered" },
  { readout: "crowd stop", since: "next", absent: "the page that lists runs says a newer CLI is needed; no Stop is offered" },
  { readout: "crowd on", since: "next", absent: "the page says a newer CLI is needed; no Turn on is offered" },
  { readout: "crowd off", since: "next", absent: "the page says a newer CLI is needed; no Turn off is offered" },
  { readout: "crowd ramp list", since: "next", absent: "the Ramps section says this CLI has no ramps; the rest of the page works (a CLI without `crowd` is never asked: the page itself says a newer CLI is needed)" },
  { readout: "crowd ramp ask", since: "next", absent: "New crowd run offers Ask as a ramp, and a CLI without ramps refuses it with its own words; New crowd run itself is offered only once crowd list answered" },
  { readout: "crowd ramp decline", since: "next", absent: "the Ramps section is not drawn without crowd ramp list, so no Decline is offered" },
  { readout: "crowd ramp off", since: "next", absent: "the Ramps section is not drawn without crowd ramp list, so no Turn ramps off is offered" },
  { readout: "project list", since: "next", absent: "no stored project: no header switcher, the Projects page says there is none, the dialog offers folders only" },
  { readout: "project show", since: "next", absent: "no window screen reads one project; the projects come from the list, which is empty" },
  { readout: "project resolve", since: "next", absent: "no stored project, so a start never goes through a project's resolution" },
  { readout: "project set-default", since: "next", absent: "no stored project, so no Set as default is offered" },
  { readout: "project relink", since: "next", absent: "the offer to re-link a project is made by the CLI's needs, which an older one never lists" },
  { readout: "project import-ide", since: "next", absent: "the offer to import a project's IDE folders is made by the CLI's needs, which an older one never lists" },
  { readout: "project import-environment", since: "next", absent: "the offer to import a project's environment repository is made by the CLI's needs, which an older one never lists" },
  { readout: "project git", since: "next", absent: "the project's Git view says the CLI cannot read it yet" },
  { readout: "clip settings", since: "next", absent: "Settings › Clips says this CLI cannot keep a clip history yet and to update it; no switch or limit is shown" },
  { readout: "carry", since: "next", absent: "the clear dialog says this CLI cannot clear a conversation yet and to update it, and offers no clear: its chat bridge has no `clear` either (both reached main in one merge), so a clear sent to it would do nothing" },
  { readout: "pins", since: "next", absent: "no pin control on a message: nothing is drawn that cannot be stored" },
  { readout: "clip marks", since: "next", absent: "the editor starts with no marks and its first save says once that this CLI cannot keep marks yet and to update it; later saves are not sent" },
  { readout: "agent-config-root", since: "next", absent: "not offered: its switch sits on an account whose `list` row names agentConfigRoot, which the CLI that has the command prints" },
  { readout: "logout", since: "next", absent: "Sign out … is offered (an older CLI cannot be told apart beforehand); its confirm says this CLI cannot sign out yet and to update it, no error" },
  { readout: "voice", since: "next", absent: "the window calls `voice start` (a spoken start, step 2.7) and `voice send` (only with sendOthers on, step 2.6); against an older CLI both throw CliLacksCommand, the window says so, and nothing is sent or started" },
  { readout: "voice settings", field: "sendOthers", since: "next", absent: "reads as off: the window never sends to another session", as: false },
  { readout: "pin", since: "next", absent: "no pin control on a message; a pin the CLI refuses as unknown is taken back" },
  { readout: "launches", since: "next", absent: "no session reads as paused (no launch record), so no Dismiss is drawn" },
  { readout: "worktree-default", since: "next", absent: "New session shows no repository default line; no one-time offer arrives (its `needs` item is the CLI's); the project settings sit on the Projects page, hidden by `project list`" },
  { readout: "worktree-default task-folders", since: "next", absent: "the Task folders switch in Settings › Environments stays disabled, and every tree stays in its own repository" },
  { readout: "ship", since: "next", absent: "Ship says this CLI cannot ship yet and to update it; no sheet opens, nothing is sent" },
  { readout: "workflows", field: "brackets[].cwd", since: "next", absent: "a match's exchange text is read from the session row's folder" },
  { readout: "workflows", field: "brackets[].matches[].exchange", since: "next", absent: "a match shows no step strip, no exchange in its flyout and no exchange marks" },
  { readout: "workflows", since: "next", absent: "the session board says this CLI cannot read what a session orchestrates yet and to update it; no tab, no council say, no arena rename and no line output is offered" },
  { readout: "deliberation", since: "next", absent: "Settings › Agents says this CLI cannot set the council, arena and panel offer yet and to update it, with the choice disabled; a chat's status bar shows no chip" },
];

/**
 * The top-level commands of the 2.12.0 CLI, with their aliases: the `case` labels of its dispatcher (the same
 * commit older-cli.test.ts writes OLD from, 1582c34b9, `src/index.ts`). A command ipc.ts runs that is not in this
 * list and has no row above is one an older CLI answers with its usage text (CliLacksCommand).
 */
export const CLI_2_12_0_COMMANDS: readonly string[] = [
  "activate", "activity", "add", "agents", "alerts", "app-settings", "app-visibility", "apps", "auth-status", "auto-reset", "autoswitch", "bridge",
  "browsers", "changes", "check-update", "check-updates", "claude-settings", "color", "colour", "compact", "config", "continue", "current", "deactivate",
  "desktop", "diff", "dir", "disable", "doctor", "enable", "engine", "exec", "files", "focus", "guard", "gui", "gui-settings", "handoff", "help",
  "hooks", "host", "import", "keep-signed-in", "label", "launcher", "launchers", "limits", "link", "list", "ls", "login", "map", "mappings", "mark-shared",
  "mcp", "needs", "notifications", "notify", "open", "open-default", "open-targets", "open-terminal", "os-notify", "picks", "pool", "pools", "pr",
  "protection", "providers", "rebind", "remote", "remove", "rename", "reset", "rm", "run", "service", "sessions", "share", "shellenv", "sign-in-browser",
  "status", "store", "strategy", "switch", "takeover", "timeline", "tooling", "uninstall", "unmap", "update", "upgrade", "usage", "use", "version",
  "view", "web", "whoami", "worktrees",
];

/**
 * Commands ipc.ts runs that the 2.12.0 CLI lacked and whose places do not yet show an absent state of their own:
 * an older CLI's usage text reaches them as a failed call. Listed so the check in older-cli.test.ts names every
 * command the GUI depends on a newer CLI for; a row above (with its case in LACKS) replaces an entry here. Where rows name
 * subcommands of a command (`clip settings`), an entry names a subcommand the same way (`clip marks`).
 */
export const CLI_ABSENCE_PENDING: readonly { command: string; since: string; places: string }[] = [
];

/** The rows for one readout's fields. Pure. */
export const olderCliFields = (readout: string): OlderCliRow[] => OLDER_CLI.filter((r) => r.readout === readout && r.field);
