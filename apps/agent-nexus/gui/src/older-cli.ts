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
 * field an older CLI lacks that is not listed here.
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
  { readout: "needs", field: "items[].session", since: "next", absent: "a CI item's subject is its session key, as older CLIs wrote it" },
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
  // which ipc.ts reads as CliLacksCommand. Each place shows its own absent state, never an error.
  { readout: "terminal-sync status", since: "next", absent: "Settings › Open in leaves the terminal-sync switch out" },
  { readout: "sync status", since: "next", absent: "the updates card is not shown" },
  { readout: "sync run", since: "next", absent: "not offered: Sync now sits on the updates card" },
  { readout: "sync approve", since: "next", absent: "not offered: Approve sits on the updates card" },
  { readout: "debug-log status", since: "next", absent: "the debug-log row is not offered" },
  { readout: "debug-log reveal", since: "next", absent: "not offered: its button sits on the debug-log row" },
  { readout: "beside-switch", since: "next", absent: "Agent Switch counts as not installed: no hint bar" },
  { readout: "browser list", since: "next", absent: "no web button (opening came with it)" },
  { readout: "notify-mute status", since: "next", absent: "the app's own mutes hold; nothing is written to the CLI" },
  { readout: "quiet-hours status", since: "next", absent: "the quiet-hours switch stays disabled" },
  { readout: "mail status", since: "next", absent: "Login mail says the CLI does not read login mail yet; no mailbox can be added" },
  { readout: "resume-request take", since: "next", absent: "no carry-on request arrives" },
  { readout: "sign-in-request take", since: "next", absent: "no sign-in request arrives" },
  { readout: "pace status", since: "next", absent: "the pace switch stays disabled" },
  { readout: "privacy status", since: "next", absent: "Stored data says the list of stores could not be read" },
  { readout: "prompt-suggestions status", since: "next", absent: "the prompt-suggestions switch stays disabled" },
  { readout: "protection default", since: "next", absent: "Protect new accounts says the default was not read; its controls stay disabled" },
  { readout: "swarm list", since: "next", absent: "Swarms says a newer CLI is needed; New swarm is not offered" },
  { readout: "swarm list", field: "modes", since: "next", absent: "every comparison mode is offered, as before", as: undefined },
  { readout: "swarm list", field: "modeReasons", since: "next", absent: "an unavailable mode shows no reason", as: undefined },
  { readout: "swarm status", field: "taken", since: "next", absent: "no Take this one button on the swarm's card", hidden: true },
  { readout: "swarm status", field: "modeReasons", since: "next", absent: "an unavailable mode shows no reason", as: undefined },
  { readout: "swarm list", field: "modeMissing", since: "next", absent: "an unavailable mode's reason is shown in the CLI's English", as: undefined },
  { readout: "swarm status", field: "modeMissing", since: "next", absent: "an unavailable mode's reason is shown in the CLI's English", as: undefined },
  { readout: "swarm list", field: "swarms[].compare", since: "next", absent: "a swarm's card opens on the first offered comparison mode", as: undefined },
  { readout: "swarm take", field: "steps", since: "next", absent: "the plan of ending the others is shown in the CLI's English lines", as: undefined },
  { readout: "swarm end", field: "steps", since: "next", absent: "the plan of ending the others is shown in the CLI's English lines", as: undefined },
  { readout: "swarm take", since: "next", absent: "no Take this one button; should a call reach an older CLI nothing is said" },
  { readout: "swarm lineup list", since: "next", absent: "New swarm has no line-ups section: nothing to pick, no Save as line-up" },
  { readout: "crowd list", since: "next", absent: "Crowd runs says a newer CLI is needed; the page is not offered, nor New crowd run" },
  { readout: "project list", since: "next", absent: "no stored project: no header switcher, the Projects page says there is none, the dialog offers folders only" },
  { readout: "project git", since: "next", absent: "the project's Git view says the CLI cannot read it yet" },
];

/** The rows for one readout's fields. Pure. */
export const olderCliFields = (readout: string): OlderCliRow[] => OLDER_CLI.filter((r) => r.readout === readout && r.field);
