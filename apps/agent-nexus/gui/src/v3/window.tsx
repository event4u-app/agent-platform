/**
 * The v3 Sessions window, assembled (spec §4–§10): frame, the three zones,
 * the workbench with page and session tabs, the right tool windows and the
 * overlays. Data comes in as `V3Data`, the 2.11 screens that v3 keeps come in
 * as `slots`, and every action leaves through one `act` callback, so the
 * window owns layout state only — never a session, an account or a file.
 */

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { cn } from "../lib/utils.js";
import { Activity, BookMarked, Boxes, Container, FolderGit2, Gauge, Network, ArrowLeftRight, ArrowLeftToLine, ArrowRightToLine, ChevronLeft, ChevronRight, ClipboardCopy, Copy, Ellipsis, FileCode, FileText, Hand, Layers, Library, ListTree, ListX, Square, SquareX, Minimize2, Pencil, Pin, PinOff, Plus, Power, RotateCcw, Send, Settings, SquareTerminal, Swords, Unplug, Users, Gavel, Wrench, X } from "lucide-react";
import { Button, IconButton } from "../ui/Button.js";
import { Kbd } from "../ui/Typography.js";
import type { ActivityEvent, IdentityColor, ToolEntry } from "../vm/types.js";
import type { PlaceSwarm, SwarmLineups, SwarmStart } from "./swarm.js";
import { t, tp, type TKey } from "../i18n/index.js";
import { tx } from "../i18n/react.js";
import { v3window as v3windowEn } from "../i18n/en/v3window.js";
import type { CrowdAsk, CrowdRampAsk, OwnerQuestions, ProjectJson } from "../ipc.js";
import { OwnerQuestionsSection } from "./owner-questions.js";
import type { ProjectsPageNav } from "./projects.js";
import { DecisionSheet, EndDialog, NewSessionDialog, planInProject, thinkingFor, type MoveHow, type NewSessionFacts, type NewSessionPlan, type SheetMove, type SheetSession } from "./dialogs.js";
import { Shell, useFrame, type LeftWindow, type PageId } from "./frame.js";
import type { FilesNav } from "./files-tree.js";
import { LimitsPopover, LimitsStrip, RoomLeft, type LimitAccount } from "./limits.js";
import { RunningOn, runningOn } from "./running-on.js";

/** The model popover opened from the limits popover sits to its right (352 + 320 + 12 + 11). */
const LIMITS_MODEL_X = 695;
import { answeredThere, NeedsZone, PROJECT_DRIFT, PROJECT_ENVIRONMENT, PROJECT_RELINK, type AwayDigest, type NeedItem } from "./needs.js";
import { limitToOpen, markLimitOpened, openedLimits, wasOpened } from "./adapter/limit-auto.js";
import { accountOfKey } from "../vm/switch-requests.js";
import { HistorySheet } from "./history.js";
import { RunsPage, runningCounts, type RunRow } from "./runs.js";
import { LivePage } from "./live.js";
import type { AsEvent } from "./timeline.js";
import { InboxPopover, Palette, PeekCard, type DoneItem, type PaletteEntry } from "./overlays.js";
import { AccountsPage, AllSessionsPage, LibraryPage, type AccountsView, type LibraryRow, type PageAccount, type TableSession, type StatusTab } from "./pages.js";
import { ChildrenWindow, SummaryWindow, type ChangedFile, type SummaryFacts } from "./panels.js";
import { ChangesPane, ChangesWindow, WithoutPr, type ChangesOp, type ChangesSource, type ShelfEntry, type StashEntry } from "./changes.js";
import { ChangesCheckouts } from "./checkout-sections.js";
import { checkoutKey, type Checkout } from "./checkouts.js";
import type { ReviewFocus } from "./review.js";
import { DEFAULT_SORT, SessionsZone, statusGroup, sortLive, childNoun, childOpens, findChild, kindName, type RowSession } from "./sessions.js";
import { Segmented } from "../ui/Segmented.js";
import { SubagentView } from "./subagent-view.js";
import type { CapacityStatusJson } from "../ipc.js";
import { AgentsSettings, AppearanceSettings, OpenInSettings, RemoteSettings, SettingsPage, type AgentRowView, type AgentSuggestionView, type OpenTarget, type RemoteDoorView, type RemoteStartSwitch, type RemoteStartView, type SettingsSection } from "./settings.js";
import type { Appearance } from "./themes/resolve.js";
import { allNeeds } from "./tools.js";
import { useHeldUpdates } from "./update-later.js";
import { conversationKey } from "./adapter/data.js";
import { dropShotLinks, linkShot, requestPick, setShotAnswer } from "./shot-link.js";
import { chatHandleOf, contextAction, refusalOf, refusalText, useChatHandle } from "./clear-context.js";
import { EnvironmentChip } from "./environment-chip.js";
import { afterTurnDownWhy, BlockerStrip, terminalLockedWhy, HintStrip, ModelPopover, SessionBar, StatusBar, SubviewBar, SystemBanner, TabStrip, engineDownText, olderEngineText, hostedHint, type BarChipId, type BarSession, type ModelChoices, type TabItem } from "./workbench.js";
import { AccountMark, Act, CountBadge, inShell, type BatchActions } from "./kit.js";
import { Anchored, Menu, OpenInButton, OpenInMenu, POPOVER_TRIGGER, monogram, type MenuItem, type OpenFacts, type OpenPick } from "./menus.js";
import { useLayerFocus } from "./focus.js";
import { startTabs, type LayoutStore } from "./layout.js";
import { decorateSessions, paletteCommands, resumeOf } from "./palette-commands.js";
import { actionFor, DEFAULT_KEYS, label as keyLabel, type Action, type Binding } from "./keys.js";
import { EMPTY_TABS, canReopen, canShift, closable, closeOthers, closeTab, closeToLeft, closeToRight, closeUnpinned, shiftTab, isPageTab, mainTab, moveTab, nextActive, openAnother, openInDefault, openTab, pinTab, reopenTab, repointTab, seedTabs, sessionOf, unpinTab, type TabState } from "./tabs.js";
import { hasReach, NeedRow, needSession, nextFocus } from "./needs.js";
import { canCopy, copyConversation } from "./copy-source.js";
import { stopTurn } from "./turn-stop.js";
import { setMoveOpener } from "./brake.js";
import { Switcher } from "./overlays.js";
import { DEFAULT_GROUP, GROUP_LABEL, SORT_LABEL, liveOrder, type GroupBy, type SortBy } from "./sessions.js";
import { clearsInTerminal } from "./hints.js";


/** A session quiet up to this long still counts as Current in the Sessions window (owner, 2026-11-29). */
const CURRENT_MS = 3_600_000;
export interface V3Data {
  nowMs: number;
  /** `older`: the running engine is older than this version and cannot do all it expects (1.6). */
  health: { state: "ready"; older?: { missing: string[] | null } } | { state: "down"; sinceMs: number; hostedRunning: number; elsewhere?: true };
  needs: NeedItem[];
  away: AwayDigest | null;
  history: DoneItem[];
  /** `needs questions`: the owner questions, in memory only; shown after the attention zone, never counted as needs. */
  ownerQuestions?: OwnerQuestions | null;
  /** The CLI's activity log, newest first: the History sheet (as v2). Absent = none read. */
  activity?: ActivityEvent[];
  sessions: RowSession[];
  /** Sessions the app started that stopped without being closed (the app quit, a crash): each with `paused`. */
  paused?: RowSession[];
  /** Every arena, council and panel the listed sessions ran (`runRows`), for the run pages and their badges. */
  runs: RunRow[];
  limits: LimitAccount[];
  accounts: PageAccount[];
  table: TableSession[];
  library: LibraryRow[];
  vaultBytes: number;
  autoKeep: boolean;
  tools: ToolEntry[];
  palette: PaletteEntry[];
  appearance: Appearance;
  prefersDark: boolean;
  openIn: { targets: OpenTarget[]; defaultTarget: string | null; lastUsed: string | null; perRepo: Record<string, string>; focusTerminal: boolean; /** A session's links open in its account's browser (default off). */ linksAsAccount?: boolean; /** `terminal-sync`; null before the first read. */ terminalSync?: boolean | null; agentApps: { id: string; label: string; tool: string }[]; terminal?: string | null; terminals?: { id: string; name: string; installed: boolean }[] };
  /** Settings › Agents (v3.2). */
  agents: { rows: AgentRowView[]; suggestions: AgentSuggestionView[] };
  /** Settings › Remote (v3.2): R1 accounts and the SSH stage. */
  /** `doors`/`start`/`refused` absent: a CLI from before the SSH doors (voice roadmap 6.3). */
  remote: { remoteControl: string[]; ssh: boolean; doors?: RemoteDoorView[]; start?: RemoteStartView; refused?: number };
  newSession: { initial: NewSessionPlan; facts: NewSessionFacts };
  /** The stored projects (`project list --json`, road-to-projects-that-know-their-repositories J1); absent: not read, no switcher. */
  projects?: ProjectJson[];
  /** The question shared with agent-config (road-to-the-agent-config-link):
   *  open requests it raised, and accounts ("claude/work") whose limit was
   *  already answered outside the app this cycle. */
  link?: { asked: { id: string; account: string }[]; answered: string[] };
  /** The near-limit decision, by account key ("claude/work") or by session key — a limit item's subject is either. */
  decision: (subject: string) => { account: string; tool?: string; nearLimit?: boolean; targets?: { name: string; color: IdentityColor }[]; pctUsed: number; window: string; resetsIn: string; sessions: SheetSession[]; alsoOn?: { key: string; title: string }[]; suggestion: string; suggestionWhy?: string; askedByAgentConfig?: boolean } | null;
  bar: (key: string) => BarSession | null;
  /** The session's chat runs in this window, so its approvals may be answered "always" here. */
  chatHere?: (key: string) => boolean;
  /** What the model popover offers for a session; absent: the chips stay closed. */
  models?: (key: string) => ModelChoices | null;
  summary: (key: string) => SummaryFacts | null;
  changes: (key: string) => ChangedFile[];
  /** Changed files past the Changes list's cap (it names them as a count). */
  changesMore?: (key: string) => number;
  /** The checkouts the session reaches when several, or when its folder holds repositories (4.2, 4.4); null: one. */
  checkouts?: (key: string) => Checkout[] | null;
  /** Commits pushed without a PR: a dot on the Changes button and Create PR in that window. */
  withoutPr?: (key: string) => { ahead: number; branch: string } | null;
  /** Where a session's changes come from: git (vs HEAD) or a folder without git (vs its last local snapshot); git when absent. */
  changesSource?: (key: string) => ChangesSource;
  /** The git stashes of the session's repository. */
  stashes?: (key: string) => StashEntry[];
  /** The Shelf of the session's folder: local copies Agent Nexus keeps. */
  shelves?: (key: string) => ShelfEntry[];
  /** Rollback, Shelve, Stash… can run; when false the toolbar says they arrive later. */
  changesOps?: boolean;
  next:(key: string) => { text: string; action: string } | null;
  /** The session is open in the window: its last reply counts as read (6.3). */
  markSeen?: (key: string) => void;
  /** The session-menu entries that do something for this session; all when absent. */
  menu?: (key: string) => readonly SessionMenuItem[];
  /** "Commit…" in the Changes window; disabled with its reason when false. */
  commitAvailable?: boolean;
  /** The first read has not settled yet: empty lists are "not read yet", so no empty state is shown. */
  loading?: boolean;
}

export interface V3Slots {
  /** The session body: the hosted terminal or the user's-own-terminal view. */
  body: (key: string) => ReactNode;
  usageHistory: ReactNode;
  pools: ReactNode;
  poolCount: number;
  /** Accounts › MCP & plugins (v3.1). */
  mcp?: ReactNode;
  tools: ReactNode;
  /** 7.7: one subagent's transcript, read-only, opened from its row. Absent: subagent rows do not open. */
  subagent?: (parent: string, agentId: string) => ReactNode;
  /** v3.1: the Review page of one session (spec §10.9), opened at `focus` when a file was picked. Absent: Review and Commit stay disabled. */
  review?: (key: string, focus?: ReviewFocus) => ReactNode;
  /** The board of one session: its arenas, councils and workflow runs, opened at `focus` ("arena:<run>", "council", "workflow:<runId>"). Absent: those rows do not open. */
  /** A session's whole conversation as events (the Live sessions info sums it); absent: the info leaves those numbers out. */
  conversation?: (key: string) => Promise<readonly AsEvent[]>;
  /** Council, arena, panel: the global setting (Settings › Agents) and one chat's control (its status bar). */
  deliberation?: { global: () => ReactNode; chip: (key: string) => ReactNode };
  /** `onSession`: back to the session the board belongs to (its chat or terminal). */
  board?: (key: string, focus?: string, onSession?: () => void) => ReactNode;
  /** The Swarms page (owner, 2026-12-02): it reads and compares swarms itself. Absent: no Swarms page and no New swarm view. */
  swarms?: (nav: { onNew: () => void; open: (key: string) => void; exists: (key: string) => boolean }) => ReactNode;
  /** The Crowd runs page (road-to-a-crowd-that-asks-before-it-arrives 2.3): it reads, asks and stops runs itself. Absent: no Crowd runs page. */
  crowds?: () => ReactNode;
  /** New crowd run's ask (`crowd ask --json`, crowd 2.4): records the run and its card, starts nothing. With `crowds`, the dialog offers it. */
  crowdAsk?: (a: CrowdAsk) => Promise<unknown>;
  /** The same as a ramp (`crowd ramp ask --json`): the dialog then offers "Ask as a ramp". Absent: it does not. */
  crowdRampAsk?: (a: CrowdRampAsk) => Promise<unknown>;
  /** False: the CLI has no `swarm` (older-cli.ts), so New session offers no New swarm. */
  newSwarm?: boolean;
  /** New swarm's placement before start (swarm roadmap 1.8): `swarm start --dry-run`. Absent: the dialog shows none. */
  swarmPlace?: PlaceSwarm;
  /** New swarm's saved line-ups (road-to-a-swarm-judged-by-its-work 6.3). Absent: no section. */
  swarmLineups?: SwarmLineups;
  /** The Worktrees page (road-to-a-tree-of-its-own-and-one-step-to-ship 4.4): it reads and removes trees itself. Absent: no Worktrees page. */
  worktrees?: (nav: { open: (key: string) => void; /** The repositories of the project in scope (J13); absent: every one. */ only?: string[] }) => ReactNode;
  /** The project tree (road-to-a-project-tree-that-keeps-its-references 1.2): a left tool window like Sessions (R15). Absent: no Files button. */
  files?: (nav: FilesNav) => ReactNode;
  /** The Space page (road-to-a-memory-that-travels-with-its-owner 3.1): Agent Space's entries, read when it opens. Absent: no Space page. */
  space?: (nav: { open: (key: string) => void }) => ReactNode;
  /** The Environments page (road-to-environments-started-from-nexus 2.4): present only while Agent Environment answers. Absent: no Environments page and no stripe button. */
  environments?: () => ReactNode;
  /** The Projects page (road-to-projects-that-know-their-repositories 3.1): it reads the projects itself. Absent: no Projects page. */
  projects?: (nav: ProjectsPageNav) => ReactNode;
  /** One file, read-only, in the main tab (1.3); `nav` carries Settings › Open in's targets for its Open in…. */
  fileView?: (ref: { root: string; path: string; line?: number; seq?: number }, nav: { targets: OpenTarget[]; defaultTarget: string | null }) => ReactNode;
  /** The 2.11 settings screens v3 keeps, by section. */
  /** `nav.accountsPools` opens Accounts › pools from a settings section. */
  settings: (section: SettingsSection, nav: { accountsPools: () => void }) => ReactNode;
}

export type V3Action =
  | { type: "need"; item: NeedItem }
  | { type: "reveal" }
  | { type: "need-more" }
  /** `version`: the version a tool-update item offers, held until a newer one. */
  | { type: "need-later"; id: string; version?: string }
  | { type: "need-answer"; item: NeedItem; decision: "allow" | "always" | "deny" }
  /** An MCP proposal accepted or declined (road-to-one-session-behind-every-door 7.5). */
  | { type: "need-decide"; item: NeedItem; decision: "accept" | "decline" }
  /** A screenshot request closed (road-to-one-bar 9.2): dismissed, or answered by the send from its composer. */
  | { type: "need-shot"; id: string; op: "answered" | "dismiss" }
  /** An owner question opened in the editor (3.4): the worktree's path and the entry's id, never its title. */
  | { type: "owner-question-open"; tree: string; id: string; nth?: number }
  | { type: "away" }
  /** `updates`: the tool-update items in the queue, held by the app (the CLI does not know them). */
  | { type: "needs-later-all"; updates?: { id: string; version: string }[] }
  | { type: "start"; plan: NewSessionPlan }
  /** "Set as default" in the New-session dialog: the plan becomes its project's start default (projects 2.1). */
  | { type: "project-default"; plan: NewSessionPlan; revision: number }
  /** New swarm: every member starts hosted with the message. */
  | { type: "swarm-start"; swarm: SwarmStart }
  /** The New-session dialog changed (null: it closed without starting). */
  | { type: "start-draft"; plan: NewSessionPlan | null }
  | { type: "move"; how: MoveHow; moves: SheetMove[] }
  | { type: "keep-account"; account: string; tool?: string }
  | { type: "session-menu"; key: string; item: SessionMenuItem }
  /** A hosted terminal session's Compact, or its Clear context after the dialog confirmed it. */
  | { type: "context"; key: string; kind: "clear" | "compact" }
  /** Confirmed in the End dialog: the program stops, the transcript stays. */
  | { type: "end"; key: string }
  | { type: "batch"; op: keyof BatchActions; keys: string[] }
  | { type: "clean-up" }
  | { type: "view"; key: string; view: "terminal" | "chat" }
  | { type: "open-in"; key: string; pick: Exclude<OpenPick, { kind: "configure" }> | { kind: "default" } }
  | { type: "set-model"; key: string; model: string }
  | { type: "set-thinking"; key: string; level: string }
  | { type: "blocker"; key: string }
  | { type: "create-pr" | "open-pr" | "review" | "commit" | "ship"; key: string; /** One checkout's Review of a session that reaches several (4.2). */ repo?: string }
  /** The Changes window's toolbar, Shelf and Stash (owner, 2026-11-27). */
  | ({ type: "changes"; key: string; /** One checkout of a session that reaches several (4.2). */ repo?: string } & ChangesOp)
  | { type: "account"; op: "add" | "refresh" | "use" | "sign-in" | "terminal" | "more"; key?: string }
  | { type: "library"; op: "auto-keep"; value: boolean }
  | { type: "library"; op: "pin" | "archive"; key: string; value: boolean }
  | { type: "launch"; op: "dismiss"; id: string }
  /** `fromVault`: the transcript is gone; it is restored from the vault before the resume. */
  | { type: "library"; op: "resume"; key: string; fromVault?: boolean }
  | { type: "palette"; entry: PaletteEntry; newTab: boolean }
  | { type: "appearance"; value: Appearance }
  | { type: "open-default"; target: string; repo?: string }
  | { type: "open-terminal"; id: string }
  | { type: "focus-terminal-setting"; value: boolean }
  | { type: "links-as-account-setting"; value: boolean }
  /** "End now" on a lease: the borrowing profile goes back to its own account. */
  | { type: "end-lease"; borrower: string }
  | { type: "agent-enabled"; id: string; value: boolean }
  | { type: "agent-install"; id: string }
  | { type: "remote-rc"; account: string; value: boolean }
  | { type: "remote-ssh"; value: boolean }
  | { type: "remote-door-rm"; name: string }
  | { type: "remote-door-titles"; name: string; value: boolean }
  | { type: "remote-start-project"; id: string; value: boolean }
  | { type: "remote-start-switch"; which: RemoteStartSwitch; value: boolean }
  | { type: "remote-notes-clear" }
  | { type: "terminal-sync"; value: boolean }
  | { type: "restart-engine" };

export const SESSION_MENU = ["Rename…", "Pin", "Move to another account…", "Take over here…", "Hand off…", "Stop turn", "Compact", "Detach", "End…"] as const;
export type SessionMenuItem = (typeof SESSION_MENU)[number];

type Page = PageId | "sessions-table" | `review:${string}` | `board:${string}` | `file:${string}`;
/** A file page's id: its root and path, never a bare absolute path (R3). Pure. */
const filePage = (root: string, path: string): Page => `file:${JSON.stringify([root, path])}`;
function fileOf(p: string): { root: string; path: string } | null {
  try {
    const v = JSON.parse(p.slice(5)) as unknown;
    return Array.isArray(v) && typeof v[0] === "string" && typeof v[1] === "string" ? { root: v[0], path: v[1] } : null;
  } catch {
    return null;
  }
}
/** A page tab whose label is read when drawn, so a language switch reaches the tab too. */
const pageTab = (key: TKey, icon: ReactNode) => ({
  get label() {
    return t(key);
  },
  icon,
});
const PAGE_TAB: Record<PageId | "sessions-table", { label: string; icon: ReactNode }> = {
  accounts: pageTab("v3window.page.accounts", <Layers className="size-3.5" />),
  library: pageTab("v3window.page.library", <Library className="size-3.5" />),
  tools: pageTab("v3window.page.tools", <Wrench className="size-3.5" />),
  settings: pageTab("v3window.page.settings", <Settings className="size-3.5" />),
  "sessions-table": pageTab("v3window.page.allSessions", <ListTree className="size-3.5" />),
  live: pageTab("v3window.page.live", <Activity className="size-3.5" />),
  arenas: pageTab("v3window.page.arenas", <Swords className="size-3.5" />),
  councils: pageTab("v3window.page.councils", <Users className="size-3.5" />),
  panels: pageTab("v3window.page.panels", <Gavel className="size-3.5" />),
  worktrees: {
    get label() {
      return t("worktrees.stripe");
    },
    icon: <FolderGit2 className="size-3.5" />,
  },
  projects: {
    get label() {
      return t("projects.stripe");
    },
    icon: <Boxes className="size-3.5" />,
  },
  environments: {
    get label() {
      return t("environments.page.stripe");
    },
    icon: <Container className="size-3.5" />,
  },
  space: {
    get label() {
      return t("space.stripe");
    },
    icon: <BookMarked className="size-3.5" />,
  },
  // Read when drawn, so a language switch reaches the tab too.
  swarms: {
    get label() {
      return t("swarm.stripe");
    },
    icon: <Network className="size-3.5" />,
  },
  crowds: {
    get label() {
      return t("crowd.stripe");
    },
    icon: <Gauge className="size-3.5" />,
  },
};
const RUN_KIND = { arenas: "arena", councils: "council", panels: "panel" } as const;

/** A page id the window can (re)open: a known page, or the review of a session that still exists. */
function isKnownPage(p: string, sessions: ReadonlySet<string>): boolean {
  return p in PAGE_TAB || (p.startsWith("review:") && sessions.has(p.slice(7))) || (p.startsWith("board:") && sessions.has(p.slice(6))) || (p.startsWith("file:") && !!fileOf(p));
}

/** A window point in the shell's coordinates, kept so a menu `width` wide stays inside. */
function shellPoint(at: { x: number; y: number }, width = 260): { x: number; y: number } {
  const el = typeof document !== "undefined" ? (document.querySelector("[data-v3-shell]") as HTMLElement | null) : null;
  const r = el?.getBoundingClientRect();
  // In the shell's own pixels: a zoomed view scales the screen point, not the layer (see inShell).
  const k = el && r && el.offsetWidth ? r.width / el.offsetWidth || 1 : 1;
  const x = (at.x - (r?.left ?? 0)) / k;
  const y = (at.y - (r?.top ?? 0)) / k;
  const w = el?.offsetWidth ?? 0;
  return { x: w ? Math.max(4, Math.min(x, w - width - 4)) : x, y };
}

/** Where a menu opens under its trigger, in shell coordinates: its top and its distance from the right edge. */
type Anchor = { top: number; right: number };
/** Under `trigger`, right edges aligned, so the menu follows its button wherever the bar puts it. */
function anchorUnder(trigger: Element): Anchor | undefined {
  if (!trigger.closest("[data-v3-shell]")) return undefined;
  const r = inShell(trigger);
  return { top: Math.round(r.bottom + 4), right: Math.max(4, Math.round(r.width - r.right)) };
}

/** One icon per session action, the same in the ⋯ menu and the tab's menu. */
const SESSION_ICON: Record<SessionMenuItem, ReactNode> = {
  "Rename…": <Pencil />,
  Pin: <Pin />,
  "Move to another account…": <ArrowLeftRight />,
  "Take over here…": <Hand />,
  "Hand off…": <Send />,
  "Stop turn": <Square />,
  Compact: <Minimize2 />,
  Detach: <Unplug />,
  "End…": <Power />,
};
/** A session-menu item in the person's language; the item itself stays the id the app acts on. */
const SESSION_MENU_KEY: Record<SessionMenuItem, TKey> = {
  "Rename…": "v3window.sessionMenu.rename",
  Pin: "v3window.sessionMenu.pin",
  "Move to another account…": "v3window.sessionMenu.move",
  "Take over here…": "v3window.sessionMenu.takeOver",
  "Hand off…": "v3window.sessionMenu.handOff",
  "Stop turn": "v3window.sessionMenu.stopTurn",
  Compact: "v3window.sessionMenu.compact",
  Detach: "v3window.sessionMenu.detach",
  "End…": "v3window.sessionMenu.end",
};
/** Why "Move to another account" has nothing to show (the decision sheet is built from the account's usage), in English: the shown text is `t("v3window.noSessionWhy")`. */
export const NO_SESSION_WHY = v3windowEn["v3window.noSessionWhy"];

/** The palette's own commands: pages the window can open (spec §7.1). */
/** A palette command whose title (and meta) are read when the palette draws it. */
const pageCommand = (id: string, title: TKey, more: { meta?: TKey; hint?: string } = {}): PaletteEntry => {
  const entry: PaletteEntry = {
    id,
    group: "commands",
    get title() {
      return t(title);
    },
    ...(more.hint ? { hint: more.hint } : {}),
  };
  const meta = more.meta;
  if (meta) Object.defineProperty(entry, "meta", { get: () => t(meta), enumerable: true, configurable: true });
  return entry;
};
export const PAGE_COMMANDS: PaletteEntry[] = [
  pageCommand("page:sessions-table", "v3window.page.allSessions", { meta: "v3window.page.allSessionsMeta" }),
  pageCommand("page:accounts", "v3window.page.accounts"),
  pageCommand("page:library", "v3window.page.library"),
  pageCommand("page:tools", "v3window.page.tools"),
  pageCommand("page:settings", "v3window.page.settings", { hint: "⌘," }),
];

/** ⌘ on macOS, Ctrl elsewhere (spec §12). */
export const PLATFORM: "mac" | "other" = typeof navigator !== "undefined" && /Mac/i.test(navigator.platform || navigator.userAgent) ? "mac" : "other";

export function V3Window({
  data,
  slots,
  act,
  focus,
  needFocus,
  newSession,
  inbox,
  layout,
  keys = DEFAULT_KEYS,
  platform = PLATFORM,
  autoOpenLimits = false,
  cleared,
  pressure = null,
}: {
  /** `capacity status`, read by the app: the session list shows a chip while the machine holds starts. */
  pressure?: CapacityStatusJson | null;
  data: V3Data;
  slots: V3Slots;
  act: (a: V3Action) => void;
  focus?: { key: string; n: number };
  /** Focus one Needs-you item (a tray verb); `n` is the request, so the same item can be asked for again. */
  needFocus?: { id: string; n: number };
  /** Open the New-session dialog (the tray's Start session); `n` is the request, so each opens it once. */
  newSession?: { n: number };
  /** Open the Needs-you sheet (the tray's "N more" and Away); `n` is the request, so each opens it once. */
  inbox?: { n: number };
  layout?: LayoutStore;
  keys?: Record<Action, Binding>;
  platform?: "mac" | "other";
  /** Open a limit's decision sheet by itself (the app passes the user's setting;
   *  spec §11's "never automatic" stays the component default). */
  autoOpenLimits?: boolean;
  /** Clears the chats went through (session left, successor now): a tab on the old key keeps its place, title and pin and runs the successor. */
  cleared?: readonly { from: string; key: string }[];
}) {
  const saved = useMemo(() => layout?.load() ?? null, [layout]);
  // Tab order, pins and the recently closed tabs (tabs.ts); page tabs are `page:<id>`.
  const [strip, setStrip] = useState<TabState>(EMPTY_TABS);
  const sessionTabs = strip.order.filter((id) => !isPageTab(id));
  const [active, setActive] = useState<string | null>(null);
  // Which view the New-session dialog opens on: New swarm from the Swarms page.
  const [newMode, setNewMode] = useState<"session" | "swarm">("session");
  const [overlay, setOverlay] = useState<null | "palette" | "inbox" | "history" | "new" | "sessions-menu" | { listView: number } | { switcher: number } | { limits: string } | { model: string; x: number; chip: "model" | "thinking"; at?: "limits" } | { decide: string } | { menu: string; at?: Anchor; moved?: BarChipId[] } | { end: string } | { openin: string; at?: Anchor } | { tabMenu: string; x: number; y: number } | { rowMenu: string; x: number; y: number } | { pageMenu: string; x: number; y: number }>(null);
  const [accountsView, setAccountsView] = useState<AccountsView>("accounts");
  // The start dialog opened from an account's New session (owner, 2026-11-26): that account and its tool picked.
  const [startPreset, setStartPreset] = useState<NewSessionPlan | null>(null);
  // The header's project scope (J13): it scopes Sessions, All sessions, search, Worktrees and Runs, never Needs you.
  const [scopeProject, setScopeProject] = useState<string | null>(null);
  const scoped = scopeProject && data.projects?.some((p) => p.id === scopeProject) ? scopeProject : null;
  const projectIdOf = useMemo(() => new Map(data.table.map((x) => [x.key, x.projectId ?? null])), [data.table]);
  const inScope = (key: string) => !scoped || projectIdOf.get(key) === scoped;
  // A project picked in the search (3.5): the Projects page opens on it.
  const [projectFocus, setProjectFocus] = useState<{ id: string; n: number } | null>(null);
  const [section, setSection] = useState<SettingsSection>("General");
  const [selection, setSelection] = useState<Set<string> | null>(null);
  const [openKids, setOpenKids] = useState<Set<string>>(new Set());
  const [dismissed, setDismissed] = useState<Set<string>>(new Set());
  const [hintsDismissed, setHintsDismissed] = useState<Set<string>>(new Set());
  const [moreOpen, setMoreOpen] = useState(false);
  /** The line a reference opened a file page at; a plain open of the file drops it. */
  const [fileFocus, setFileFocus] = useState<ReadonlyMap<string, { line: number; seq: number }>>(new Map());
  const [reviewFocus, setReviewFocus] = useState<ReadonlyMap<string, ReviewFocus>>(new Map());
  // Two-line rows are the default (5.2); a saved choice wins.
  const [comfortable, setComfortable] = useState(saved?.comfortable ?? true);
  const [sortBy, setSortBy] = useState<SortBy>(saved?.sort ?? DEFAULT_SORT);
  // An older layout's "group by project" comes back as the project grouping.
  // Status groups are the default (proposal B); a grouping picked in the menu wins.
  const [groupBy, setGroupByState] = useState<GroupBy>(saved?.groupSet && saved.group ? saved.group : saved?.group && saved.group !== "none" ? saved.group : saved?.groupByProject ? "project" : DEFAULT_GROUP);
  const [groupSet, setGroupSet] = useState(!!saved?.groupSet);
  const setGroupBy = (g: GroupBy) => (setGroupByState(g), setGroupSet(true));
  // All sessions keeps its own List or Projects once switched there (owner, 2026-11-24); until then it follows the sidebar.
  const [tableGroup, setTableGroup] = useState<"none" | "project" | undefined>(saved?.tableGroup);
  const [pinnedOnly, setPinnedOnly] = useState(saved?.pinnedOnly ?? false);
  const [focusedNeed, setFocusedNeed] = useState<string | null>(null);
  /** The Needs-you sheet filtered to one session, from its terminal's button; null: everything. */
  // Opens on Running, as alternative B shows it (owner, 2026-11-25); ⌘J brings Needs you to the front.
  const [paneTab, setPaneTab] = useState<"you" | "running" | "other">("running");
  // Needs you splits into what a session asks and what the app asks (limits, sign-ins, updates) (owner, 2026-11-25).
  // Opens on Sessions while a session waits on you, else on System; a pick stays.
  const [needsKindPick, setNeedsKind] = useState<"sessions" | "system" | null>(null);

  /** Any part of a conversation names its row: a clear leaves the chat on a successor the list files under its root. */
  const sessionFor = (k: string) => data.sessions.find((x) => x.key === conversationKey(data.sessions, k));
  const tableFor = (k: string) => data.table.find((x) => x.key === conversationKey(data.sessions, k));
  const barOf = (k: string) => data.bar(conversationKey(data.sessions, k));
  const lastActiveOf = (k: string) => tableFor(k)?.lastActiveMs ?? null;
  const [focusChild, setFocusChild] = useState<string | null>(null);
  // Hover peek (spec §5.2): after 400 ms on a row, one card at a time, never while a layer is open.
  const [peek, setPeek] = useState<{ key: string; y: number } | null>(null);
  const peekTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const activeRef = useRef<string | null>(null);
  activeRef.current = active && sessionOf(active);
  const onPeek = (key: string | null, y: number) => {
    if (peekTimer.current) clearTimeout(peekTimer.current);
    // The active row already shows its facts in the workbench.
    if (!key || key === activeRef.current) return setPeek(null);
    peekTimer.current = setTimeout(() => setPeek({ key, y }), 400);
  };
  useEffect(() => () => void (peekTimer.current && clearTimeout(peekTimer.current)), []);

  // Pages open in the main tab too (owner, 2026-11-26): Arenas, Settings, a review…; a page already open goes
  // to its tab. A tab of its own only when asked: ⌘/Ctrl-click, middle click, or the right-click menu.
  const openPage = useCallback((p: Page, newTab = false) => {
    const id = `page:${p}`;
    setStrip((cur) => (newTab ? openTab(cur, id) : openInDefault(cur, id).state));
    setActive(id);
  }, []);
  // Last 7 days and Older in the stripe open All sessions on that tab (owner, 2026-11-25).
  const frame = useFrame((p, newTab) => (p === ("last-7-days" as PageId) || p === ("older" as PageId) ? (setTableTab((t) => ({ status: p === ("older" as PageId) ? "older" : "week", n: t.n + 1 })), openPage("sessions-table", newTab)) : openPage(p, newTab)));
  // 6.1: a narrow window keeps the terminal usable. The left tool window collapses there and opens over the
  // workbench instead of beside it; it closes with Esc, a click outside, a pick, or its own button.
  const narrow = useNarrowWindow();
  const hideLeft = () => {
    // A Needs-you item focused in the layer goes with it: its keys (Y, ⌫) must not answer an item nobody sees.
    if (overlay !== "inbox") setFocusedNeed(null);
    return frame.left === "files" ? frame.selectLeft("files") : frame.setSessionsShown(false);
  };
  /** The left window the narrow window collapsed, brought back when the window is wide again. */
  const collapsedLeft = useRef<LeftWindow | null>(null);
  useLayoutEffect(() => {
    if (narrow) {
      if (frame.left) (collapsedLeft.current = frame.left, hideLeft());
      // A menu or card anchored to the sidebar would stay behind, detached from what it belongs to.
      setOverlay((o) => (leftAnchored(o) ? null : o));
      setPeek(null);
    } else if (collapsedLeft.current) {
      if (!frame.left) frame.showLeft(collapsedLeft.current);
      collapsedLeft.current = null;
    }
    // The width is the trigger; the left window is read as it is.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [narrow]);
  // A tab picked from the layer (a session, a page) puts the workbench back in front.
  useEffect(() => {
    if (narrow && frame.left) hideLeft();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active]);
  const leftLayer = (node: ReactNode) => (narrow ? <LeftLayer onClose={hideLeft} paused={overlay !== null}>{node}</LeftLayer> : node);
  /** The tab All sessions opens on, and a counter that remounts it when Last 7 days or Older asks again. */
  const [tableTab, setTableTab] = useState<{ status: StatusTab; n: number }>({ status: "all", n: 0 });
  /** The session's Review tab, at `file` when one was picked; every open is new, so the review goes back to Uncommitted. */
  const openReview = (key: string, file?: string, repo?: string) => {
    setReviewFocus((m) => new Map(m).set(key, { ...(file ? { file } : {}), ...(repo ? { repo } : {}), seq: (m.get(key)?.seq ?? 0) + 1 }));
    openPage(`review:${key}`);
  };
  /** The board of a session, at the row that opened it; the tab is the session's one board. */
  const [boardFocus, setBoardFocus] = useState<ReadonlyMap<string, string>>(new Map());
  const openBoard = slots.board
    ? (id: string) => {
        const m = /^board:([^|]+)\|(.+)$/.exec(id);
        if (!m) return;
        setBoardFocus((cur) => new Map(cur).set(m[1], m[2]));
        openPage(`board:${m[1]}`);
      }
    : undefined;
  // Everything opens in the default tab, the first unpinned session tab (owner, 2026-11-25);
  // a session that already has a tab goes to it. A new tab is asked for: the right-click menus.
  const openSession = (key: string) => {
    const r = openInDefault(strip, key);
    setStrip(r.state);
    setActive(r.id);
  };
  /** The start dialog with this account picked, on its tool: model and thinking follow the tool as in the dialog itself. */
  const startOnAccount = (key: string) => {
    const a = data.accounts.find((x) => x.key === key);
    if (!a) return;
    const init = data.newSession.initial;
    const tool = a.tool as NewSessionPlan["tool"];
    const plan: NewSessionPlan = { ...init, tool, account: a.name, model: tool === init.tool ? init.model : "", thinking: thinkingFor(data.newSession.facts.thinkingLevels[tool] ?? [], init.thinking) };
    setStartPreset(plan);
    // The facts (the account box, the preview) follow the plan as the dialog shows it.
    act({ type: "start-draft", plan });
    setOverlay("new");
  };
  /** The New-session dialog, on `projectId`'s main repository (or `repo`) when one is given or picked in the header (J4). */
  const openNew = (projectId: string | null = scoped, repo?: string) => {
    const choice = projectId ? data.newSession.facts.projects?.find((x) => x.id === projectId) : undefined;
    if (choice) {
      const { treeDefault: _t, remembered: _r, ...init } = data.newSession.initial;
      act({ type: "start-draft", plan: planInProject(init, choice, repo) });
    }
    setOverlay("new");
  };
  /** One click from the Projects page (2.5): a start in the main repository (or `repo`) with the dialog's current choices;
   *  where the start needs an answer first (an account to choose), the dialog opens on it instead. */
  const quickStart = (p: ProjectJson, repo?: string) => {
    const choice = data.newSession.facts.projects?.find((x) => x.id === p.id);
    if (!choice || data.newSession.facts.ask || data.newSession.facts.noAccount) return openNew(p.id, repo);
    const { treeDefault: _t, remembered: _r, gitState: _g, ...init } = data.newSession.initial;
    act({ type: "start", plan: planInProject({ ...init, gitState: null }, choice, repo) });
  };
  const openInNewTab = (key: string, after?: string) => {
    const r = openAnother(strip, key, after);
    setStrip(r.state);
    setActive(r.id);
  };
  /** A new tab for the session, pinned right away (owner, 2026-11-26, as elvau's "open as pinned tab"). */
  const openInPinnedTab = (key: string) => {
    const r = openAnother(strip, key);
    setStrip(pinTab(r.state, r.id));
    setActive(r.id);
  };
  // 7.7: a subagent opens read-only in place of its parent's body, until Back or another session.
  const [subView, setSubView] = useState<{ parent: string; agentId: string } | null>(null);
  const openSubagent = slots.subagent
    ? (parent: string, agentId: string) => {
        openSession(parent);
        // The session's children stay unfolded, so the open subagent's row shows as selected (owner, 2026-11-25).
        setOpenKids(new Set([parent]));
        setSubView({ parent, agentId });
      }
    : undefined;
  // Another session, or the parent's tab closed: the subagent view ends.
  useEffect(() => {
    if (subView && subView.parent !== (active && sessionOf(active))) setSubView(null);
  }, [active, subView]);
  // The window opens where the user left off, else on the first live session;
  // once, when the sessions are first known (they arrive after the first paint).
  const started = useRef(false);
  useEffect(() => {
    if (started.current || !data.sessions.length) return;
    started.current = true;
    if (active) return;
    const s = startTabs(saved, data.sessions);
    // Pinned tabs come back too, pages included; a pinned session that ended does not.
    const known = new Set(data.sessions.map((x) => x.key));
    const pins = (s.pinned ?? saved?.pinned ?? []).filter((id) => (isPageTab(id) ? isKnownPage(id.slice(5), known) : s.tabs.includes(id)));
    setStrip((cur) => seedTabs(cur, [...pins.filter(isPageTab), ...s.tabs], pins));
    // A pick made before this effect ran (its commit and a click can interleave) wins.
    setActive((cur) => cur ?? s.active);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data.sessions]);
  useEffect(() => {
    if (started.current) layout?.save({ tabs: sessionTabs, pinned: strip.pinned, active: active?.startsWith("page:") ? null : active, comfortable, pinnedOnly, sort: sortBy, group: groupBy, groupSet, ...(tableGroup ? { tableGroup } : {}) });
    // sessionTabs is derived from strip.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [layout, strip, active, comfortable, pinnedOnly, sortBy, groupBy, groupSet, tableGroup]);

  // A clear moved a chat to its successor (AC1): the tab stays where it is, only the key it names changes.
  const clearedSig = (cleared ?? []).map((c) => `${c.from}>${c.key}`).join("|");
  useEffect(() => {
    let next = strip;
    let at = active;
    for (const c of cleared ?? []) {
      const moved = repointTab(next, c.from, c.key);
      if (moved === next) continue;
      const i = at ? next.order.indexOf(at) : -1;
      if (i >= 0) at = moved.order[i] ?? at;
      next = moved;
    }
    if (next === strip) return;
    setStrip(next);
    setActive(at);
    // The clears are the trigger; the strip is read as it is.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clearedSig]);

  /** Apply a change to the strip; when the active tab leaves, its neighbour takes over. */
  const changeStrip = (f: (s: TabState) => TabState) => {
    const next = f(strip);
    if (next === strip) return;
    setStrip(next);
    // Only a close of the active tab hands over to its neighbour.
    setActive(active && next.order.includes(active) ? active : nextActive(strip.order, next.order, active ?? "", active));
  };
  /** A closed tab that can open again: its page, or its session among every row (the palette opens any). */
  const reopenable = (id: string): boolean => {
    const known = new Set([...data.sessions.map((x) => x.key), ...data.table.map((x) => x.key)]);
    return isPageTab(id) ? isKnownPage(id.slice(5), known) : known.has(sessionOf(id));
  };
  const reopenClosed = (): boolean => {
    const r = reopenTab(strip, reopenable);
    setStrip(r.state);
    if (r.id) setActive(r.id);
    return !!r.id;
  };
  /** Right click on a tab (owner request 2026-11-05): pin, the close family, reopen, and the session's own actions. */
  const tabMenuItems = (id: string): MenuItem[] => {
    const pinnedTab = strip.pinned.includes(id);
    const isMain = id === mainTab(strip);
    const before = strip.order.slice(0, strip.order.indexOf(id));
    const after = strip.order.slice(strip.order.indexOf(id) + 1);
    const run = (f: () => void) => () => (setOverlay(null), f());
    // The main tab (owner, 2026-11-25/26): always first and open, never pinned, never moved.
    const place: MenuItem[] = isMain
      ? [{ label: "", note: t("v3window.tabMenu.mainNote") }]
      : [
          pinnedTab
            ? { id: "unpin", label: t("v3window.tabMenu.unpin"), icon: <PinOff />, onClick: run(() => setStrip((s) => unpinTab(s, id))) }
            : { id: "pin", label: t("v3window.tabMenu.pin"), icon: <Pin />, onClick: run(() => setStrip((s) => pinTab(s, id))) },
          { id: "move-left", label: t("v3window.tabMenu.moveLeft"), icon: <ChevronLeft />, disabled: !canShift(strip, id, -1), onClick: run(() => setStrip((s) => shiftTab(s, id, -1))) },
          { id: "move-right", label: t("v3window.tabMenu.moveRight"), icon: <ChevronRight />, disabled: !canShift(strip, id, 1), onClick: run(() => setStrip((s) => shiftTab(s, id, 1))) },
        ];
    const items: MenuItem[] = [
      ...place,
      ...(isPageTab(id) ? [] : [{ id: "duplicate", label: t("v3window.tabMenu.duplicate"), icon: <Copy />, onClick: run(() => openInNewTab(sessionOf(id), id)) }]),
      { divider: true, label: "" },
      // The main tab has no Close and nothing to its left (owner, 2026-11-26, as elvau).
      ...(isMain ? [] : [{ id: "close", label: pinnedTab ? t("v3window.tabMenu.closePinned") : t("v3window.tabMenu.close"), icon: <X />, onClick: run(() => changeStrip((s) => closeTab(s, id, true))) }]),
      { id: "close-others", label: t("v3window.tabMenu.closeOthers"), icon: <ListX />, disabled: !closable(strip, strip.order.filter((x) => x !== id)).length, onClick: run(() => changeStrip((s) => closeOthers(s, id))) },
      ...(isMain ? [] : [{ id: "close-left", label: t("v3window.tabMenu.closeLeft"), icon: <ArrowLeftToLine />, disabled: !closable(strip, before).length, onClick: run(() => changeStrip((s) => closeToLeft(s, id))) }]),
      { id: "close-right", label: t("v3window.tabMenu.closeRight"), icon: <ArrowRightToLine />, disabled: !closable(strip, after).length, onClick: run(() => changeStrip((s) => closeToRight(s, id))) },
      { id: "close-unpinned", label: t("v3window.tabMenu.closeUnpinned"), icon: <SquareX />, disabled: !closable(strip, strip.order).length, onClick: run(() => changeStrip(closeUnpinned)) },
      { divider: true, label: "" },
      { id: "reopen", label: t("v3window.tabMenu.reopen"), icon: <RotateCcw />, kbd: keyLabel(keys.reopenTab, platform), disabled: !canReopen(strip, reopenable), onClick: run(() => void reopenClosed()) },
    ];
    if (isPageTab(id)) return items;
    return [...items, { divider: true, label: "" }, ...sessionMenuItems(sessionOf(id))];
  };
  /** The session's own actions, one list for the ⋯ menu and the tab's menu: Pin reads Unpin when pinned, End… comes last. */
  const sessionMenuItems = (key: string): MenuItem[] => {
    const offered = data.menu ? data.menu(key) : SESSION_MENU;
    const pinned = !!data.library.find((l) => l.key === key)?.pinned;
    const run = (f: () => void) => () => (setOverlay(null), f());
    const row = (item: SessionMenuItem): MenuItem =>
      item === "Pin"
        ? { id: "session:Pin", label: pinned ? t("v3window.sessionMenu.unpin") : t("v3window.sessionMenu.pin"), icon: pinned ? <PinOff /> : <Pin />, onClick: run(() => (pinned ? act({ type: "library", op: "pin", key, value: false }) : sessionItem(key, "Pin"))) }
        : {
            id: `session:${item}`,
            label: t(SESSION_MENU_KEY[item]),
            icon: SESSION_ICON[item],
            danger: item === "End…",
            ...(itemWhy(key, item) ? { disabled: true, why: itemWhy(key, item)! } : {}),
            onClick: run(() => sessionItem(key, item)),
          };
    // Proposal C: what used to be a strip over the session — Focus terminal, Take over, Copy conversation — leads the menu.
    const b = barOf(key);
    const elsewhere = !!b && !b.hosted;
    const where = b?.where ?? t("v3window.sessionMenu.yourTerminal");
    const lead: MenuItem[] = [
      ...(elsewhere && openFacts(key).focusable ? [{ id: "session:focus", label: t("v3window.sessionMenu.focusTerminal"), icon: <SquareTerminal />, hint: where, onClick: run(() => act({ type: "open-in", key, pick: { kind: "focus" } })) }] : []),
      ...(elsewhere && offered.includes("Take over here…") ? [row("Take over here…"), { label: "", note: t("v3window.sessionMenu.takeOverNote", { where }) }] : []),
      ...(canCopy(key) ? [{ id: "session:copy", label: t("v3window.sessionMenu.copyConversation"), icon: <ClipboardCopy />, hint: t("v3window.sessionMenu.markdown"), onClick: run(() => void copyConversation(key).catch(() => undefined)) }] : []),
    ];
    return [
      ...lead,
      ...(lead.length ? [{ divider: true, label: "" }] : []),
      ...offered.filter((item) => item !== "End…" && !(elsewhere && item === "Take over here…")).map(row),
      { id: "copy-key", label: t("v3window.sessionMenu.copyKey"), icon: <Copy />, onClick: run(() => void navigator.clipboard?.writeText(key).catch(() => undefined)) },
      ...(offered.includes("End…") ? [{ divider: true, label: "" }, row("End…")] : []),
    ];
  };

  /** 8.6: the bar's chips that did not fit, at the top of ⋯ — the same actions, locked ones disabled with the chip's reason. */
  const movedChipItems = (key: string, moved: readonly BarChipId[], at?: Anchor): MenuItem[] => {
    const b = barOf(key);
    if (!b || !moved.length) return [];
    const run = (f: () => void) => () => (setOverlay(null), f());
    // The model popover opens where the menu was, under ⋯.
    const shellW = document.querySelector("[data-v3-shell]")?.getBoundingClientRect().width ?? 0;
    const x = Math.max(8, shellW - (at?.right ?? 0) - 320) + 11;
    const locked = b.respawnWhy ?? (b.hosted ? null : terminalLockedWhy());
    const why = (w: string | null) => (w ? { disabled: true, why: w } : {});
    const items: MenuItem[] = [];
    if (moved.includes("account")) items.push({ id: "chip:account", label: t("v3window.chip.account"), icon: <AccountMark color={b.account.color} />, hint: `${b.account.name}${b.account.fiveH != null ? ` · ${b.account.fiveH}%` : ""}`, ...why(moveWhy(key)), onClick: run(() => openMove(key)) });
    if (moved.includes("model")) items.push({ id: "chip:model", label: t("v3window.chip.model"), hint: [b.model, b.thinking && b.thinking[0].toUpperCase() + b.thinking.slice(1)].filter(Boolean).join(" · ") || undefined, ...why(locked && (b.hosted ? locked : t("v3window.chip.modelLocked"))), onClick: () => setOverlay({ model: key, x, chip: "model" }) });
    if (moved.includes("ctx") && b.contextPct != null) items.push({ label: "", note: t("v3window.chip.context", { pct: Math.round(b.contextPct) }) });
    if (moved.includes("where")) items.push({ label: "", note: b.hosted ? t("v3window.chip.hosted", { hint: hostedHint() }) : t("v3window.chip.readOnly", { where: b.where ?? t("v3window.chip.yourTerminal") }) });
    return [...items, { divider: true, label: "" }];
  };

  // The app opens a tab itself: a new chat, a Needs-you item that lives in a chat.
  useEffect(() => {
    if (focus) openSession(focus.key);
    // focus.n is the request; the key alone repeats.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focus?.n]);

  // Tool updates join the queue (spec §10.4); limit items open the decision sheet.
  const heldUpdates = useHeldUpdates();
  const needs = useMemo(() => allNeeds({ needs: data.needs, tools: data.tools, nowMs: data.nowMs, held: heldUpdates }), [data.needs, data.tools, data.nowMs, heldUpdates]);
  // A screenshot request that left the queue (dismissed, expired, its session ended) takes its composer link with it.
  useEffect(() => {
    if (!data.loading) dropShotLinks(new Set(data.needs.flatMap((n) => (n.kind === "shot" && n.shot ? [n.shot.id] : []))));
  }, [data.needs, data.loading]);
  const needsKind = needsKindPick ?? (needs.some((n) => !!needSession(n)) || data.sessions.some((x) => statusGroup(x) === "Needs you") ? "sessions" : "system");
  // The tray's Start session opens the same New-session dialog as ⌘N, once per request.
  const newSessionDone = useRef<number | null>(null);
  useEffect(() => {
    if (!newSession || newSessionDone.current === newSession.n) return;
    newSessionDone.current = newSession.n;
    setOverlay("new");
  }, [newSession]);
  // The sheet opens on its first item, so ↵ and L answer the row it shows focused (its head says so).
  const inboxShown = overlay === "inbox";
  const openInbox = () => (setFocusedNeed(needs[0]?.id ?? null), setOverlay("inbox"));
  const inboxDone = useRef<number | null>(null);
  useEffect(() => {
    if (!inbox || inboxDone.current === inbox.n) return;
    inboxDone.current = inbox.n;
    openInbox();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [inbox]);
  // A tray verb points at one Needs-you item: the window shows it focused, with its keys (as ⌘J does).
  // The window's own read may lag the tray's by a poll: the request waits until the item is here.
  const needFocusDone = useRef<number | null>(null);
  useEffect(() => {
    if (!needFocus || needFocusDone.current === needFocus.n || !needs.some((n) => n.id === needFocus.id)) return;
    needFocusDone.current = needFocus.n;
    frame.setSessionsShown(true);
    setFocusedNeed(needFocus.id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [needFocus?.n, needs]);
  // 8.6: a focused item takes DOM focus, so ↵, ⌫, L and Y answer it and never reach a
  // focused terminal; when no item is focused any more, focus goes back where it was.
  // An item about a child focuses the child row instead (3.4); the window's keys answer the item there too.
  const needOpener = useRef<HTMLElement | null>(null);
  const zoneHolds = (el: Element) => !!el.closest("[data-needs-zone], [data-child-row]");
  /** Where focus goes back to: what had it before the first item took it. */
  const holdNeedOpener = () => {
    const now = document.activeElement as HTMLElement | null;
    if (!needOpener.current && now && now !== document.body && !zoneHolds(now)) needOpener.current = now;
  };
  useEffect(() => {
    const now = document.activeElement as HTMLElement | null;
    if (focusedNeed) {
      holdNeedOpener();
      // ⌘J walks the Needs you items: that tab comes to the front first, then the item takes focus.
      // An item about a child focuses the child's row in the tree instead: the tab that lists its session.
      const root = focusChild ? findChild(data.sessions, focusChild)?.root : undefined;
      const want = focusChild ? (root && !isCurrent(root) ? "other" : "running") : "you";
      // In the sheet the item is shown there: the panes behind it stay as they are.
      if (overlay === "inbox") return void [...document.querySelectorAll<HTMLElement>('[role="dialog"][data-needs-zone] [data-need]')].find((el) => el.dataset.need === focusedNeed)?.focus();
      if (paneTab !== want) return setPaneTab(want);
      const item = needs.find((n) => n.id === focusedNeed);
      const kind = item && needSession(item) ? "sessions" : "system";
      if (!focusChild && item && needsKind !== kind) return setNeedsKind(kind);
      if (!focusChild) [...document.querySelectorAll<HTMLElement>("[data-need]")].find((el) => el.dataset.need === focusedNeed)?.focus();
      return;
    }
    const opener = needOpener.current;
    needOpener.current = null;
    const lost = !now || now === document.body || !now.isConnected || zoneHolds(now);
    if (opener?.isConnected && lost) opener.focus();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusedNeed, paneTab, needsKind, inboxShown]);
  // A session at its limit opens its decision sheet by itself (once per item
  // version) and brings the window forward — the user still confirms the move.
  // agent-config's question opens it too (once per request), and a limit it
  // already answered stays closed: one question, one answer for both tools.
  const answered = data.link?.answered ?? [];
  useEffect(() => {
    if (!autoOpenLimits || overlay !== null) return;
    const hasSessions = (subject: string) => (data.decision(subject)?.sessions.length ?? 0) > 0;
    const opened = openedLimits();
    const n = limitToOpen(needs, opened, (subject) => !answered.includes(accountOfKey(subject)) && hasSessions(subject));
    const asked = n ? null : (data.link?.asked ?? []).find((r) => !wasOpened(opened, { id: "request", version: r.id }) && hasSessions(r.account));
    if (!n && !asked) return;
    markLimitOpened(n ?? { id: "request", version: asked!.id });
    setOverlay({ decide: n ? n.subject : asked!.account });
    act({ type: "reveal" });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [needs, overlay, autoOpenLimits, data.link]);
  // Answered in agent-config while the sheet is open: the sheet has nothing left to ask.
  useEffect(() => {
    if (typeof overlay === "object" && overlay !== null && "decide" in overlay && answered.includes(accountOfKey(overlay.decide))) setOverlay(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data.link, overlay]);

  const down = data.health.state === "down";
  /** Why a move of `key` cannot open its decision sheet now: there is no usage to decide on. A
   *  stopped engine does not stop a move — a switch now, a take-over and a send are CLI calls;
   *  only "After this turn" waits for the background service, and the sheet says so there. */
  const moveWhy = (key: string): string | null => {
    const d = data.decision(key);
    if (!d) return t("v3window.noUsageWhy");
    // An account with nothing running would open a sheet with nothing to move.
    return d.sessions.length ? null : t("v3window.noSessionWhy");
  };
  /** Every entry point to the decision sheet (menu, chip, ⌘⇧M, hint, Limits) goes through here. */
  const openMove = (key: string) => {
    if (!moveWhy(key)) setOverlay({ decide: key });
  };
  // A paused session's brake bar (brake.tsx) opens the sheet for just that session.
  const openMoveRef = useRef(openMove);
  openMoveRef.current = openMove;
  useEffect(() => {
    setMoveOpener((key) => openMoveRef.current(key));
    return () => setMoveOpener(null);
  }, []);
  /** Why a session-menu item is off: the account move needs usage. */
  const itemWhy = (key: string, item: SessionMenuItem): string | null => (item === "Move to another account…" ? moveWhy(key) : null);
  /** A session-menu pick: the moves open the decision sheet, End… its dialog, the rest are actions. */
  const sessionItem = (key: string, item: SessionMenuItem) => {
    if (itemWhy(key, item)) return;
    if (item === "Move to another account…") return openMove(key);
    if (item === "End…") return setOverlay({ end: key });
    act({ type: "session-menu", key, item });
  };
  const onVerb = (n: NeedItem) => {
    if (n.kind === "limit" || n.kind === "pace") setOverlay({ decide: n.subject });
    // "N trees can go" (CLI `needs`, subject `worktrees`) opens the Worktrees page; a tool update the Tools page.
    else if (n.kind === "update" && n.subject === "worktrees" && slots.worktrees) openPage("worktrees");
    // The one-time offer of a tree of its own for new sessions (CLI `needs`, subject `worktree-default`): Turn on acts.
    else if (n.kind === "update" && n.subject === "worktree-default") act({ type: "need", item: n });
    // A stored project's offer to re-link a moved member, import IDE-linked folders or its environment repository's members (CLI `needs`, projects 1.4/1.5, environment-repository 4.1): acts.
    else if (n.kind === "update" && (n.subject.startsWith(PROJECT_RELINK) || n.subject.startsWith(PROJECT_DRIFT) || n.subject.startsWith(PROJECT_ENVIRONMENT))) act({ type: "need", item: n });
    // Requests a door was refused (CLI `needs`, subject `remote-refused`, voice roadmap 6.2): shown under Settings › Remote.
    else if (n.kind === "update" && n.subject === "remote-refused") (setSection("Remote"), openPage("settings"));
    else if (n.kind === "update") openPage("tools");
    else if ((n.kind === "approval" || n.kind === "question") && barOf(n.subject)?.hosted) openSession(n.subject);
    // A result that departs from the order (harness 5.8): its session holds the closing card.
    else if (n.kind === "order" && barOf(n.subject)) openSession(n.subject);
    // A screenshot request is answered in its session's chat (road-to-one-bar 9.2): its one button opens that session.
    else if (n.kind === "shot") {
      const key = needSession(n);
      if (key) openSession(key);
    } else act({ type: "need", item: n });
  };
  // An MCP proposal is answered in its row: Accept or Decline, never "always" (7.5).
  const onDecide = (n: NeedItem, decision: "accept" | "decline") => act({ type: "need-decide", item: n, decision });
  // A screenshot request (road-to-one-bar 9.2): the app's label of its session (never the MCP client's name), and
  // Attach only where that session runs as a chat in this window, so its composer exists to answer through:
  // `hosted` is not that fact (it is also true for a session in an Agent Nexus terminal, which has no composer).
  const sessionLabel = (key: string) => sessionFor(key)?.title || key;
  const shotAttachable = (n: NeedItem) => {
    const key = n.kind === "shot" ? needSession(n) : null;
    return !!key && [key, conversationKey(data.sessions, key)].some((k) => !!data.chatHere?.(k));
  };
  const onShot = (n: NeedItem, op: "attach" | "dismiss") => {
    if (n.kind !== "shot" || !n.shot) return;
    if (op === "dismiss") return act({ type: "need-shot", id: n.shot.id, op: "dismiss" });
    const key = needSession(n);
    if (!key || !shotAttachable(n)) return;
    const keys = [...new Set([key, conversationKey(data.sessions, key)])];
    linkShot(keys, { shot: n.shot.id, label: sessionLabel(key) });
    openSession(key);
    // Within the click: a composer already shown opens its picker now; one about to mount opens it as it does.
    requestPick(keys);
  };
  // The send that answers a request closes it through the queue, which is then read again.
  const actRef = useRef(act);
  actRef.current = act;
  useEffect(() => {
    setShotAnswer((id) => actRef.current({ type: "need-shot", id, op: "answered" }));
    return () => setShotAnswer(null);
  }, []);

  const activeSession = active && !active.startsWith("page:") ? sessionOf(active) : null;
  const activeHandle = useChatHandle(activeSession ?? "");
  // The ⌃Tab switcher's order: the sessions shown most recently first (spec §7.2).
  const [mru, setMru] = useState<string[]>([]);
  useEffect(() => {
    if (activeSession) setMru((m) => (m[0] === activeSession ? m : [activeSession, ...m.filter((k) => k !== activeSession)]));
  }, [activeSession]);
  // 6.3: the open session's last reply is read — when it is opened, and when a reply arrives while it is open —
  // but only while the person can see it: a hidden, minimised or background window reads nothing, and showing
  // or focusing it again reads the open session then. Live and paused rows both carry a reply.
  const attending = useAttending();
  const activeRow = activeSession ? [...data.sessions, ...(data.paused ?? [])].find((x) => x.key === activeSession || x.key === conversationKey(data.sessions, activeSession)) : undefined;
  const activeReplyAt = activeRow?.replyAt ?? null;
  useEffect(() => {
    if (activeSession && attending) data.markSeen?.(activeRow?.key ?? activeSession);
  }, [activeSession, activeRow?.key, activeReplyAt, attending]);
  /** A session's title and state: the sidebar's row, else any row the window knows. */
  const rowOf = (key: string): { title: string; state: RowSession["state"] } | undefined => sessionFor(key) ?? tableFor(key);
  // The tree's scope (R2): a session tab puts it on that session's checkout, another page on the project; a file
  // opened from the tree leaves it where it is, and so does the chip's own switch until the next tab change.
  const [treeScope, setTreeScope] = useState<{ kind: "session"; key: string } | { kind: "project" }>({ kind: "project" });
  const [lastSession, setLastSession] = useState<string | null>(null);
  useEffect(() => {
    if (activeSession) (setTreeScope({ kind: "session", key: activeSession }), setLastSession(activeSession));
    else if (!active || !active.startsWith("page:file:")) setTreeScope({ kind: "project" });
  }, [active, activeSession]);
  // The chip switches back to the last session shown while it still exists.
  const scopeSession = treeScope.kind === "session" ? treeScope.key : (activeSession ?? (lastSession && data.sessions.some((x) => x.key === lastSession) ? lastSession : null));
  const scopeCwd = scopeSession ? (barOf(scopeSession)?.place?.cwd ?? null) : null;
  const filesWindow = slots.files?.({
    scope: treeScope.kind === "session" && scopeCwd ? { kind: "session", key: treeScope.key, title: rowOf(treeScope.key)?.title ?? treeScope.key, cwd: scopeCwd } : { kind: "project" },
    onScope: scopeSession && scopeCwd ? (kind) => setTreeScope(kind === "session" ? { kind: "session", key: scopeSession } : { kind: "project" }) : undefined,
    folders: [...new Set(data.sessions.map((x) => { const pl = barOf(x.key)?.place; return pl?.projectRoot ?? pl?.cwd ?? null; }).filter((x): x is string => !!x))],
    // The stored project in scope (road-to-projects-that-know-their-repositories J1/J2): in a session's checkout its own
    // (`sessions --json` `project.id`); else the header's pick, else the last session's; none keeps the derived roots.
    project: (() => {
      const id = treeScope.kind === "session" ? (projectIdOf.get(treeScope.key) ?? null) : (scoped ?? (scopeSession ? (projectIdOf.get(scopeSession) ?? null) : null));
      return id ? (data.projects?.find((x) => x.id === id) ?? null) : null;
    })(),
    targets: data.openIn.targets,
    openFile: (root, path, line) => {
      const id = filePage(root, path);
      setFileFocus((m) => {
        const next = new Map(m);
        if (line != null) next.set(id, { line, seq: (m.get(id)?.seq ?? 0) + 1 });
        else next.delete(id);
        return next;
      });
      openPage(filePage(root, path));
    },
    // New session here (1.5): the start dialog on that folder, through the same start as every other — in a stored
    // project resolved there first (J14), so the start lands where the resolution said.
    newSessionHere: (folder, project) => {
      const { treeDefault: _t, remembered: _r, project: _p, repo: _q, ...init } = data.newSession.initial;
      const plan: NewSessionPlan = { ...init, folder, gitState: null, ...(project ? { project: { id: project.id, name: project.name }, repo: project.repo } : {}) };
      setStartPreset(plan);
      act({ type: "start-draft", plan });
      setOverlay("new");
    },
  });
  const runs = data.runs;
  const bar = activeSession ? barOf(activeSession) : null;
  const next = activeSession && !dismissed.has(activeSession) ? data.next(activeSession) : null;
  const withoutPr = activeSession ? (data.withoutPr?.(activeSession) ?? null) : null;
  const tabs: TabItem[] = strip.order.map((id): TabItem => {
    if (isPageTab(id)) {
      const p = id.slice(5) as Page;
      return {
        kind: "page" as const,
        id,
        ...(p.startsWith("review:")
          ? { label: t("v3window.tab.review", { title: sessionFor(p.slice(7))?.title ?? p.slice(7) }), icon: <FileCode className="size-3.5" />, bar: true }
          : p.startsWith("board:")
            ? { label: t("v3window.tab.board", { title: sessionFor(p.slice(6))?.title ?? p.slice(6) }), icon: <Swords className="size-3.5" /> }
            : p.startsWith("file:")
              ? { label: (fileOf(p)?.path ?? "").split("/").pop() ?? "", icon: <FileText className="size-3.5" /> }
              : PAGE_TAB[p as PageId | "sessions-table"]),
      };
    }
    // The sidebar lists today's roots; a tab opened from the palette can be any row.
    const s = rowOf(sessionOf(id));
    return { kind: "session" as const, id, title: s?.title ?? sessionOf(id), state: s?.state ?? "idle" };
  });
  const batch = (keys: string[]): BatchActions => ({
    onClear: () => setSelection(null),
    // Done with them: the selection ends, the list goes back to normal.
    onPin: () => (act({ type: "batch", op: "onPin", keys }), setSelection(null)),
    onArchive: () => (act({ type: "batch", op: "onArchive", keys }), setSelection(null)),
    onClean: () => act({ type: "batch", op: "onClean", keys }),
    onEnd: () => act({ type: "batch", op: "onEnd", keys }),
  });

  const page = (p: Page): ReactNode => {
    if (p.startsWith("review:")) {
      const key = p.slice(7);
      if (!slots.review) return null;
      // A sub-view of the session (owner, 2026-11-27): a bar says so and leads back, as the subagent view and the board do.
      return (
        <section aria-label={t("v3window.review.label")} className="flex min-h-0 flex-1 flex-col">
          <SubviewBar parentTitle={sessionFor(key)?.title ?? key} onBack={() => openSession(key)} icon={<FileCode className="size-3.5 shrink-0 text-ac-muted" aria-hidden />} label={t("v3window.review.changes")} />
          <div className="flex min-h-0 flex-1 flex-col">{slots.review(key, reviewFocus.get(key))}</div>
        </section>
      );
    }
    if (p.startsWith("file:")) {
      const f = fileOf(p);
      return f && slots.fileView ? <div key={p} className="flex min-h-0 flex-1 flex-col">{slots.fileView({ ...f, ...fileFocus.get(p) }, { targets: data.openIn.targets, defaultTarget: data.openIn.defaultTarget })}</div> : null;
    }
    if (p.startsWith("board:")) return slots.board ? slots.board(p.slice(6), boardFocus.get(p.slice(6)), () => openSession(p.slice(6))) : null;
    if (p === "accounts")
      return (
        <AccountsPage
          accounts={data.accounts}
          loading={data.loading}
          nowMs={data.nowMs}
          nextRefreshMs={null}
          view={accountsView}
          onView={setAccountsView}
          history={slots.usageHistory}
          pools={slots.pools}
          poolCount={slots.poolCount}
          mcp={slots.mcp}
          on={{ add: () => act({ type: "account", op: "add" }), refresh: () => act({ type: "account", op: "refresh" }), start: (key) => startOnAccount(key), signIn: (key) => act({ type: "account", op: "sign-in", key }), terminal: (key) => act({ type: "account", op: "terminal", key }), more: (key) => act({ type: "account", op: "more", key }), endLease: (borrower) => act({ type: "end-lease", borrower }) }}
        />
      );
    if (p === "library")
      return (
        <LibraryPage
          rows={data.library}
          vaultBytes={data.vaultBytes}
          autoKeep={data.autoKeep}
          nowMs={data.nowMs}
          on={{ autoKeep: (value) => act({ type: "library", op: "auto-keep", value }), pin: (key, value) => act({ type: "library", op: "pin", key, value }), resume: (key, fromVault) => act({ type: "library", op: "resume", key, ...(fromVault ? { fromVault } : {}) }), archive: (key, value) => act({ type: "library", op: "archive", key, value }) }}
        />
      );
    // 8.6: the table in the sidebar's order (its sort), ended sessions after it.
    if (p === "sessions-table") return <AllSessionsPage key={tableTab.n} status={tableTab.status} sessions={scoped ? data.table.filter((x) => inScope(x.key)) : data.table} order={sortLive(data.sessions, sortBy, lastActiveOf).map((row) => row.key)} group={tableGroup ?? tableGroupOf(groupBy)} onGroup={setTableGroup} nowMs={data.nowMs} onOpen={openSession} batch={batch} />;
    if (p === "tools") return slots.tools;
    if (p === "worktrees") return slots.worktrees?.({ open: openSession, ...(scoped ? { only: data.projects?.find((x) => x.id === scoped)?.members.map((m) => m.path) ?? [] } : {}) }) ?? null;
    if (p === "projects")
      return (
        slots.projects?.({
          sessions: data.table,
          waiting: new Set([...data.sessions.filter((x) => statusGroup(x) === "Needs you").map((x) => x.key), ...needs.map(needSession).filter((k): k is string => !!k)]),
          nowMs: data.nowMs,
          accounts: data.accounts.reduce<Record<PageAccount["tool"], string[]>>((m, a) => ({ ...m, [a.tool]: [...m[a.tool], a.name] }), { claude: [], codex: [], antigravity: [] }),
          open: openSession,
          start: quickStart,
          files: (pr) => (setScopeProject(pr.id), setTreeScope({ kind: "project" }), frame.showLeft("files")),
          selected: projectFocus?.id ?? scoped,
        }) ?? null
      );
    if (p === "swarms") return slots.swarms?.({ onNew: () => (setNewMode("swarm"), setOverlay("new")), open: openSession, exists: (key) => data.sessions.some((r) => r.key === key) }) ?? null;
    if (p === "crowds") return slots.crowds?.() ?? null;
    if (p === "space") return slots.space?.({ open: openSession }) ?? null;
    if (p === "environments") return slots.environments?.() ?? null;
    if (p === "live") return <LivePage sessions={scoped ? data.sessions.filter((x) => inScope(x.key)) : data.sessions} bar={data.bar} runs={runs} nowMs={data.nowMs} onOpen={openSession} read={slots.conversation} />;
    if (p === "arenas" || p === "councils" || p === "panels") return <RunsPage key={p} kind={RUN_KIND[p]} rows={scoped ? runs.filter((r) => inScope(r.sessionKey)) : runs} onOpen={(id, r) => (id.startsWith("board:") ? openBoard?.(id) : openSession(r.sessionKey))} />;
    return (
      <SettingsPage current={section} onSection={setSection}>
        {section === "Appearance" ? (
          <AppearanceSettings a={data.appearance} prefersDark={data.prefersDark} onChange={(value) => act({ type: "appearance", value })} />
        ) : section === "Open in" ? (
          <OpenInSettings {...data.openIn} on={{ setDefault: (target, repo) => act({ type: "open-default", target, repo }), setTerminal: (id) => act({ type: "open-terminal", id }), focusTerminal: (value) => act({ type: "focus-terminal-setting", value }), terminalSync: (value) => act({ type: "terminal-sync", value }), linksAsAccount: (value) => act({ type: "links-as-account-setting", value }) }} />
        ) : section === "Agents" ? (
          <>
            <AgentsSettings agents={data.agents.rows} suggestions={data.agents.suggestions} on={{ toggle: (id, value) => act({ type: "agent-enabled", id, value }), install: (id) => act({ type: "agent-install", id }) }} />
            {slots.deliberation?.global()}
          </>
        ) : section === "Remote" ? (
          <RemoteSettings
            claudeAccounts={data.accounts.filter((a) => a.tool === "claude").map((a) => a.name)}
            remoteControl={data.remote.remoteControl}
            ssh={data.remote.ssh}
            on={{ rc: (account, value) => act({ type: "remote-rc", account, value }), ssh: (value) => act({ type: "remote-ssh", value }) }}
            {...(data.remote.doors && data.remote.start
              ? {
                  doors: {
                    doors: data.remote.doors,
                    start: data.remote.start,
                    projects: (data.projects ?? []).filter((p) => !p.archived).map((p) => ({ id: p.id, name: p.name })),
                    refused: data.remote.refused ?? 0,
                    on: {
                      doorRemove: (name) => act({ type: "remote-door-rm", name }),
                      doorTitles: (name, value) => act({ type: "remote-door-titles", name, value }),
                      startProject: (id, value) => act({ type: "remote-start-project", id, value }),
                      startSwitch: (which, value) => act({ type: "remote-start-switch", which, value }),
                      notesClear: () => act({ type: "remote-notes-clear" }),
                    },
                  },
                }
              : {})}
          />
        ) : (
          slots.settings(section, { accountsPools: () => (setAccountsView("pools"), openPage("accounts")) })
        )}
      </SettingsPage>
    );
  };

  // What `open <key>` opens: the repository's own default where it is installed, else the global one (src/open-in.ts defaultTarget).
  const installedTarget = (id: string | null | undefined) => (id ? (data.openIn.targets.find((t) => t.installed && t.target === id) ?? null) : null);
  const defaultFor = (key: string): string | null => {
    const repo = barOf(key)?.repo;
    return (repo && installedTarget(data.openIn.perRepo[repo])?.target) || data.openIn.defaultTarget;
  };
  const openFacts = (key: string): OpenFacts => {
    const tool = key.split("/")[0];
    const app = data.openIn.agentApps.find((a) => a.tool === tool);
    const pr = data.summary(key)?.pr;
    return {
      targets: data.openIn.targets,
      defaultTarget: defaultFor(key),
      lastUsed: data.openIn.lastUsed,
      agentApp: app ? { id: app.id, label: app.label, account: key.split("/")[1] ?? "" } : null,
      pr: pr ? { number: pr.number, url: pr.url } : null,
      // Where the adapter knows the terminal, only where Focus reaches it; a design board without that fact keeps "Claude, not hosted". The Focus terminal switch turns it off.
      focusable: data.openIn.focusTerminal && (barOf(key)?.focusable ?? (tool === "claude" && !barOf(key)?.hosted)),
      attachable: !!barOf(key)?.attachable,
    };
  };
  const openDefault = (key: string) => act({ type: "open-in", key, pick: { kind: "default" } });
  const defTarget = activeSession ? installedTarget(defaultFor(activeSession)) : null;
  // The v3 keyboard (spec §12): one listener; app keys never take a key the CLI
  // needs while the terminal has focus (keys.ts).
  const keyRef = useRef<(e: KeyboardEvent) => void>(() => undefined);
  keyRef.current = (e: KeyboardEvent) => {
    const inTerminal = !!(document.activeElement as HTMLElement | null)?.closest?.("[data-terminal]");
    const typing = !inTerminal && /^(INPUT|TEXTAREA|SELECT)$/.test((document.activeElement as HTMLElement | null)?.tagName ?? "");
    const focused = focusedNeed ? needs.find((n) => n.id === focusedNeed) : undefined;
    if (focused && !typing && !inTerminal && !e.metaKey && !e.ctrlKey && !e.altKey) {
      // A focused Needs-you item answers to its own keys (spec §5.1).
      if (e.key === "Enter" && !e.shiftKey) return void (e.preventDefault(), setFocusedNeed(null), onVerb(focused));
      if (e.key.toLowerCase() === "l") return void (e.preventDefault(), setFocusedNeed(nextFocus(needs.filter((n) => n.id !== focused.id), focused.id)), act({ type: "need-later", id: focused.id, ...(focused.kind === "update" ? { version: focused.version } : {}) }));
      // An answer goes through the chat's inbox (`needs allow`), not the engine: it works while the engine is stopped.
      if (focused.kind === "approval" && !answeredThere(focused)) {
        const always = e.key === "Enter" && e.shiftKey;
        const decision = always ? "always" : e.key === "Backspace" || e.key === "Delete" ? "deny" : e.key.toLowerCase() === "y" && !e.shiftKey ? "allow" : null;
        // "Always" widens a rule, so it is answered only where the chat runs, never from outside it.
        // Without a typed reach it is not offered at all (3.2).
        if (always && (!data.chatHere?.(focused.subject) || !hasReach(focused))) return;
        if (decision) return void (e.preventDefault(), setFocusedNeed(nextFocus(needs.filter((n) => n.id !== focused.id), focused.id)), act({ type: "need-answer", item: focused, decision }));
      }
    }
    const a = actionFor(e, keys, platform, inTerminal);
    // A ⌘/Ctrl key is never typed text, so it works from a field too; a key the field took for itself stays there.
    if (!a || (typing && a !== "close" && a !== "palette" && (e.defaultPrevented || !(keys[a].mod || keys[a].ctrl)))) return;
    const recent = recentKeys;
    const handled = ((): boolean => {
      switch (a) {
        case "palette":
          return (setOverlay("palette"), true);
        case "newSession":
          return (openNew(), true);
        case "nextNeed": {
          const id = nextFocus(needs, focusedNeed);
          if (!id) return false;
          holdNeedOpener();
          frame.setSessionsShown(true);
          // 3.4: an item about a child opens its root's children and focuses the child row.
          const hit = findChild(data.sessions, needs.find((n) => n.id === id)?.subject ?? "");
          if (hit) setOpenKids(new Set([hit.root.key]));
          setFocusChild(hit ? hit.child.id : null);
          return (setFocusedNeed(id), true);
        }
        case "toggleSessions":
          return (frame.selectLeft("sessions"), true);
        case "toggleFiles":
          return slots.files ? (frame.selectLeft("files"), true) : false;
        case "toggleSummary":
          return activeSession ? (frame.selectRight("summary"), true) : false;
        case "openDefault":
          return activeSession ? (openDefault(activeSession), true) : false;
        case "moveSession":
          return activeSession ? (openMove(activeSession), true) : false;
        case "switcher":
          return recent.length ? (setOverlay((o) => ({ switcher: o && typeof o === "object" && "switcher" in o ? (o.switcher + 1) % recent.length : recent[0] === activeSession ? Math.min(1, recent.length - 1) : 0 })), true) : false;
        case "settings":
          return (openPage("settings"), true);
        case "close":
          // 6.1: with nothing else open, Esc closes the left window a narrow window shows over the workbench.
          if (!overlay && !selection && !focusedNeed && narrow && frame.left) return (hideLeft(), true);
          if (!overlay && !selection && !focusedNeed) return false;
          return (setOverlay(null), setSelection(null), setFocusedNeed(null), true);
        case "stopTurn":
          return activeSession ? stopTurn(activeSession) : false;
        case "reopenTab":
          return reopenClosed();
        default: {
          const key = sessionTabs[Number(a.slice(3)) - 1];
          return key ? (setActive(key), true) : false;
        }
      }
    })();
    if (handled) e.preventDefault();
  };
  useEffect(() => {
    const on = (e: KeyboardEvent) => keyRef.current(e);
    // Releasing ⌃ picks the session the switcher points at.
    const up = (e: KeyboardEvent) => {
      if (e.key === "Control") switcherUp.current();
    };
    window.addEventListener("keydown", on);
    window.addEventListener("keyup", up);
    return () => (window.removeEventListener("keydown", on), window.removeEventListener("keyup", up));
  }, []);
  const switcherUp = useRef<() => void>(() => undefined);
  // One list for the rows, the pick and the release: sessions (a copy is its session), most recently used first.
  const tabSessions = [...new Set(sessionTabs.map(sessionOf))];
  const openOrder = tabSessions.length ? tabSessions : liveOrder(data.sessions).map((s) => s.key);
  const recentKeys = [...mru.filter((k) => openOrder.includes(k)), ...openOrder.filter((k) => !mru.includes(k))].filter((k) => rowOf(k));
  switcherUp.current = () => {
    if (overlay && typeof overlay === "object" && "switcher" in overlay) {
      const key = recentKeys[overlay.switcher];
      setOverlay(null);
      if (key) openSession(key);
    }
  };

  const openMenuOf = overlay && typeof overlay === "object" && "openin" in overlay ? overlay.openin : null;
  const openAt = overlay && typeof overlay === "object" && "openin" in overlay ? overlay.at : undefined;

  // Under the session bar: it belongs to the body (gap §4e); its one action restarts the engine.
  const engineBanner = data.health.state === "down" ? (
    <SystemBanner
      action={
        <Act kind="accent" onClick={() => act({ type: "restart-engine" })}>
          {data.health.elsewhere ? t("v3window.engine.moveHere") : t("v3window.engine.restart")}
        </Act>
      }
    >
      {engineDownText(data.health.sinceMs, data.nowMs, data.health.hostedRunning, data.health.elsewhere)}
    </SystemBanner>
  ) : data.health.state === "ready" && data.health.older ? (
    // An older engine still answers; the same restart runs the one of this version.
    <SystemBanner
      action={
        <Act kind="accent" onClick={() => act({ type: "restart-engine" })}>
          {t("engines.older.restart")}
        </Act>
      }
    >
      {olderEngineText(data.health.older.missing)}
    </SystemBanner>
  ) : null;

  /** The session body, or the subagent of it that is open. */
  const bodyOf = (key: string): ReactNode => {
    const hit = subView && subView.parent === key && slots.subagent ? findChild(data.sessions, subView.agentId) : null;
    if (!hit || !subView) return slots.body(key);
    const parentTitle = sessionFor(key)?.title ?? key;
    return (
      <SubagentView c={hit.child} parentTitle={parentTitle} nowMs={data.nowMs} onBack={() => setSubView(null)}>
        {slots.subagent!(key, subView.agentId)}
      </SubagentView>
    );
  };

  const centre = (
    <section className="flex min-w-0 flex-1 flex-col bg-ac-bg">
      <TabStrip
        tabs={tabs}
        activeId={active ?? ""}
        onSelect={setActive}
        // A session tab only leaves the strip; the session keeps running in the sidebar (spec §6.1).
        onClose={(id) => changeStrip((s) => closeTab(s, id))}
        mainId={mainTab(strip)}
        pinned={new Set(strip.pinned)}
        onMenu={(id, at) => setOverlay({ tabMenu: id, ...shellPoint(at) })}
        onMove={(id, target, side) => setStrip((s) => moveTab(s, id, target, side))}
      />
      {!(activeSession && bar) && engineBanner}
      {active?.startsWith("page:") ? (
        page(active.slice(5) as Page)
      ) : activeSession && bar ? (
        <>
          <SessionBar
            s={bar}
            chipOpen={overlay && typeof overlay === "object" && "chip" in overlay ? overlay.chip : null}
            menuOpen={!!overlay && typeof overlay === "object" && "menu" in overlay}
            openIn={
              data.openIn.targets.length ? (
                <OpenInButton
                  def={defTarget && { label: defTarget.label, mono: monogram(defTarget.target, defTarget.label) }}
                  open={openMenuOf === activeSession}
                  onDefault={() => openDefault(activeSession)}
                  onMenu={(el) => setOverlay((o) => (o && typeof o === "object" && "openin" in o ? null : { openin: activeSession, at: anchorUnder(el) }))}
                />
              ) : null
            }
            accountWhy={moveWhy(activeSession)}
            on={{ view: (view) => act({ type: "view", key: activeSession, view }), account: () => openMove(activeSession), model: (x) => setOverlay((o) => (o && typeof o === "object" && "chip" in o && o.chip === "model" ? null : { model: activeSession, x, chip: "model" })), thinking: (x) => setOverlay((o) => (o && typeof o === "object" && "chip" in o && o.chip === "thinking" ? null : { model: activeSession, x, chip: "thinking" })), menu: (el, moved) => setOverlay((o) => (o && typeof o === "object" && "menu" in o ? null : { menu: activeSession, at: anchorUnder(el), moved })), ship: bar.repo ? () => act({ type: "ship", key: activeSession }) : undefined, context: bar.hosted ? (kind) => act({ type: "context", key: activeSession, kind }) : undefined }}
          />
          {engineBanner}
          <HintStrip
            s={bar}
            dismissed={hintsDismissed}
            onDismiss={(k) => setHintsDismissed((d) => new Set([...d, k]))}
            canCompact={(data.menu ? data.menu(activeSession) : SESSION_MENU).includes("Compact")}
            canClear={!!activeHandle || (bar.hosted && clearsInTerminal(bar.tool))}
            actionWhy={(h) => (h.action?.kind === "switch" ? moveWhy(activeSession) : activeHandle && refusalOf(activeHandle.work) ? refusalText(refusalOf(activeHandle.work)!) : null)}
            onAction={(h, kind) =>
              h.action?.kind === "switch"
                ? openMove(activeSession)
                : kind === "clear" || (kind === "compact" && chatHandleOf(activeSession))
                  ? void contextAction(activeSession, kind, chatHandleOf(activeSession), (k) => act({ type: "context", key: activeSession, kind: k }))
                  : act({ type: "session-menu", key: activeSession, item: "Compact" })
            }
          />
          {next && <BlockerStrip text={next.text} action={next.action} summaryOpen={frame.right === "summary"} onAction={() => act({ type: "blocker", key: activeSession })} onDismiss={() => setDismissed((d) => new Set([...d, activeSession]))} />}
          {down ? (
            // The engine is stopped: what the pane shows is the last known state, not a live one.
            <div data-stale="" className="relative flex min-h-0 flex-1 flex-col">
              <p role="status" className="shrink-0 border-b border-ac-line bg-ac-raise px-4 py-1 text-[11.5px] text-ac-muted">
                {t("v3window.engine.stale")}
              </p>
              <div className="flex min-h-0 flex-1 flex-col opacity-70 saturate-50">{bodyOf(activeSession)}</div>
            </div>
          ) : (
            bodyOf(activeSession)
          )}
        </>
      ) : data.sessions.length === 0 && data.loading ? (
        // First read still running: an empty list is not "no sessions" yet.
        <div className="flex-1" aria-busy="true" />
      ) : data.sessions.length === 0 ? (
        <div className="flex flex-1 items-center justify-center">
          <div className="w-[520px] max-w-full px-6 text-center">
            <h2 className="text-[16px] font-semibold text-ac-text">{t("v3window.empty.title")}</h2>
            <p className="mt-1 text-[13px] text-ac-muted">
              {tx("v3window.empty.body", { command: <span className="font-ac-mono">{CLAUDE_COMMAND}</span> })}
            </p>
            <div className="mt-4 flex justify-center gap-2">
              <Button variant="primary" size="sm" onClick={() => openNew()}>
                <Plus className="size-3.5" /> {t("v3window.empty.start")} <Kbd className="border-transparent bg-transparent text-ac-on-color">⌘N</Kbd>
              </Button>
              <Button variant="ghost" size="sm" onClick={() => openPage("library")}>
                {t("v3window.empty.library")}
              </Button>
            </div>
          </div>
        </div>
      ) : (
        <div className="flex flex-1 items-center justify-center text-[13px] text-ac-muted">{t("v3window.empty.pick")}</div>
      )}
    </section>
  );

  const rightWindow = (() => {
    if (!activeSession) return null;
    if (frame.right === "summary") {
      const f = data.summary(activeSession);
      return f && <SummaryWindow f={f} onNext={() => act({ type: "blocker", key: activeSession })} onCreatePr={() => act({ type: "create-pr", key: activeSession })} onOpenPr={() => act({ type: "open-pr", key: activeSession })} onHide={() => frame.setRight(null)} moreOpen={moreOpen} onToggleMore={() => setMoreOpen((v) => !v)} onReview={slots.review ? () => openReview(activeSession) : undefined} onReviewCheckout={slots.review ? (repo) => openReview(activeSession, undefined, repo) : undefined} />;
    }
    const checkouts = frame.right === "changes" ? (data.checkouts?.(activeSession) ?? null) : null;
    // A session that reaches several checkouts: one section per checkout, each reading and acting on its own (4.2).
    if (checkouts)
      return (
        <ChangesCheckouts
          checkouts={checkouts}
          onHide={() => frame.setRight(null)}
          top={withoutPr && <WithoutPr withoutPr={withoutPr} onCreatePr={() => act({ type: "create-pr", key: activeSession })} />}
          pane={(c) => {
            const k = checkoutKey(activeSession, c.toplevel);
            return (
              <ChangesPane
                checkout={c}
                files={data.changes(k)}
                more={data.changesMore?.(k) ?? 0}
                source={data.changesSource?.(k)}
                stashes={data.stashes?.(k) ?? []}
                shelves={data.shelves?.(k) ?? []}
                reviewAvailable={!!slots.review}
                commitAvailable={data.commitAvailable ?? true}
                onReview={(file) => (slots.review ? openReview(activeSession, file, c.toplevel) : act({ type: "review", key: activeSession }))}
                onCommit={() => (slots.review ? openReview(activeSession, undefined, c.toplevel) : act({ type: "commit", key: activeSession }))}
                onRun={data.changesOps === false ? undefined : (op) => act({ type: "changes", key: activeSession, repo: c.toplevel, ...op })}
              />
            );
          }}
        />
      );
    if (frame.right === "changes") return <ChangesWindow files={data.changes(activeSession)} more={data.changesMore?.(activeSession) ?? 0} reviewAvailable={!!slots.review} commitAvailable={data.commitAvailable ?? true} onReview={(file) => (slots.review ? openReview(activeSession, file) : act({ type: "review", key: activeSession }))} onCommit={() => (slots.review ? openReview(activeSession) : act({ type: "commit", key: activeSession }))} onHide={() => frame.setRight(null)} source={data.changesSource?.(activeSession)} stashes={data.stashes?.(activeSession) ?? []} shelves={data.shelves?.(activeSession) ?? []} withoutPr={withoutPr} onCreatePr={() => act({ type: "create-pr", key: activeSession })} onRun={data.changesOps === false ? undefined : (op) => act({ type: "changes", key: activeSession, ...op })} />;
    const s = sessionFor(activeSession);
    return s && <ChildrenWindow noun={childNoun(s)} children={s.children} onHide={() => frame.setRight(null)} subagents={!!openSubagent} onOpen={(c) => (childOpens(c) ? openSession(c.id) : openSubagent?.(activeSession, c.id))} />;
  })();

  const modelOf = overlay && typeof overlay === "object" && "model" in overlay ? overlay.model : null;
  const modelChoices = modelOf ? (data.models?.(modelOf) ?? null) : null;
  const limitsOpen = overlay && typeof overlay === "object" && "limits" in overlay ? overlay.limits : null;
  const limitsAccount = limitsOpen ? data.limits.find((a) => a.key === limitsOpen) : undefined;
  /** The peek's word for a PR: CI failing, else its lifecycle ("open", "draft"). */
  const prWord = (pr: { ci: string; lifecycle?: string }) => (pr.ci === "FAILURE" ? t("v3window.peek.ciFailing") : lifecycleWord(pr.lifecycle));
  const peekFacts = (key: string) => {
    const s = sessionFor(key);
    const row = tableFor(key);
    if (!s) return childPeek(key, row);
    if (!row) return null;
    return { title: s.title, state: s.state, lastActiveMs: row.lastActiveMs, tool: row.tool[0].toUpperCase() + row.tool.slice(1), account: row.account.name, color: row.account.color, model: row.model, thinking: row.thinking, branch: row.branch ?? (s.noBranch === "detached" ? t("v3window.peek.detached") : null), pr: s.pr ? { number: s.pr.number, state: prWord(s.pr) } : null, children: s.children.reduce((n, c) => n + (c.count ?? 1), 0), lastLine: null };
  };
  /** 2.3: a child's peek — its own session's facts where it is one, else what the tree knows (a subagent). */
  const childPeek = (key: string, row: (typeof data.table)[number] | undefined) => {
    const hit = findChild(data.sessions, key);
    if (!hit) return null;
    const c = hit.child;
    const tool = row?.tool ?? c.tool ?? "claude";
    const color = row?.account.color ?? c.account?.color;
    if (!color) return null;
    return { title: c.label, state: c.state, lastActiveMs: row?.lastActiveMs ?? null, tool: tool[0].toUpperCase() + tool.slice(1), account: row?.account.name ?? c.account?.name ?? "", color, model: row?.model ?? null, thinking: row?.thinking ?? null, branch: row?.branch ?? (c.worktree ? t("v3window.peek.worktree", { name: c.worktree }) : hit.root.branch), pr: row?.pr ? { number: row.pr.number, state: prWord(row.pr) } : null, children: (c.children ?? []).reduce((n, k) => n + (k.count ?? 1), 0), lastLine: null };
  };
  const pinned = new Set(data.library.filter((l) => l.pinned).map((l) => l.key));
  // The pane's tabs and filter (owner, 2026-11-25, alternative B + A's search).
  const liveSessions = (pinnedOnly ? data.sessions.filter((x) => pinned.has(x.key)) : data.sessions).filter((x) => !x.lastWeek && !x.older);
  // No filter of its own: the search in the title bar finds sessions (owner, 2026-11-25). The project scope (J13)
  // narrows Current and 24h; Needs you stays global below, so nothing waiting is hidden by a pick in the header.
  const found = liveSessions.filter((x) => inScope(x.key));
  const foundNeeds = needs;
  // What waits on you from a session: its own needs-you state, or an item (approval, question, CI) about it.
  const waitingKeys = new Set([...liveSessions.filter((x) => statusGroup(x) === "Needs you").map((x) => x.key), ...needs.map(needSession).filter((k): k is string => !!k)]);
  const waiting = liveSessions.filter((x) => waitingKeys.has(x.key));
  // What waits on you outside the project in scope: said beside the switcher, still listed and counted here.
  const elsewhere = scoped ? [...waitingKeys].filter((k) => !inScope(k)).length : 0;
  // Current: what works now or was active in the last hour; 24h: every session of the day. A waiting session is
  // in both where it fits — Needs you is a filter over the list, not a place of its own (owner, 2026-11-29).
  const isCurrent = (x: RowSession) => {
    const t = x.lastActiveMs ?? lastActiveOf(x.key);
    return x.state === "working" || (t != null && data.nowMs - t <= CURRENT_MS);
  };
  const current = found.filter(isCurrent);
  // An item about a session this list does not hold (ended, filtered, another machine) still shows, as its own row.
  const orphanNeeds = foundNeeds.filter((n) => { const k = needSession(n); return !!k && !waiting.some((x) => x.key === k); });
  // One unit for all three counts, so Needs you reads Sessions + System: each item once, and a waiting session with no item of its own once.
  const systemAsks = foundNeeds.filter((n) => !needSession(n)).length;
  const sessionAsks = foundNeeds.length - systemAsks + waiting.filter((x) => !foundNeeds.some((n) => needSession(n) === x.key)).length;
  const sessionsWindow = (
    <aside aria-label={t("v3window.sessions.window")} data-loaded={data.loading ? "false" : "true"} aria-busy={data.loading || undefined} className="flex w-[300px] shrink-0 flex-col gap-1.5 overflow-hidden bg-ac-frame">
      {/* The list and the accounts' limits are two islands: the frame shows between them, thick and rounded,
          as between the window's islands — not a hairline (owner, 2026-11-30: "nur die untere über den accounts"). */}
      <div data-sessions-list-island="" className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-b-[10px] bg-ac-panel">
      <div className="flex h-9 shrink-0 items-center gap-2 border-b border-ac-line px-3">
        <span className="text-[12px] font-semibold text-ac-text">{t("v3window.sessions.title")}</span>
        <span className="ml-auto flex items-center">
          <IconButton label={t("v3window.sessions.new")} className="size-7" onClick={() => openNew()}>
            <Plus />
          </IconButton>
          <IconButton {...POPOVER_TRIGGER} label={t("v3window.sessions.more")} aria-expanded={overlay === "sessions-menu"} className="size-7" onClick={() => setOverlay((o) => (o === "sessions-menu" ? null : "sessions-menu"))}>
            <Ellipsis />
          </IconButton>
        </span>
      </div>
      {/* Alternative B (owner, 2026-11-25): three tabs instead of stacked zones — Needs you, Current, 24h —
          one list at a time; Last 7 days and Older at the foot. The title bar's search finds sessions. */}
      <div className="shrink-0 px-2.5 pt-2" data-pane-tabs="">
        <Segmented
          label={t("v3window.sessions.show")}
          size="xs"
          fill
          dense
          value={paneTab}
          // Picking a tab by hand lets go of a focused item, or the focus effect would pull its tab straight back.
          onChange={(t) => (t !== paneTab && setFocusedNeed(null), setPaneTab(t))}
          options={[
            { value: "you", label: <>{t("v3window.sessions.needsYou")} <PaneCount n={sessionAsks + systemAsks} tone={sessionAsks + systemAsks ? "warn" : undefined} /></> },
            { value: "running", label: <>{t("v3window.sessions.current")} <PaneCount n={current.length} /></> },
            { value: "other", label: <>{t("v3window.sessions.day")} <PaneCount n={found.length} /></> },
          ]}
        />
      </div>
      <div className="relative flex min-h-0 flex-1 flex-col overflow-y-auto">
        {paneTab === "you" && (
          <div className="px-2.5 pt-2" data-needs-kind="">
            <Segmented
              label={t("v3window.sessions.askedBy")}
              size="xs"
              fill
              value={needsKind}
              onChange={setNeedsKind}
              options={[
                { value: "sessions", label: <>{t("v3window.sessions.bySessions")} <PaneCount n={sessionAsks} /></> },
                { value: "system", label: <>{t("v3window.sessions.bySystem")} <PaneCount n={systemAsks} /></> },
              ]}
            />
          </div>
        )}
        {paneTab === "you" && needsKind === "system" ? (
          <NeedsZone full items={foundNeeds.filter((n) => !needSession(n))} away={data.away} focusedId={focusedNeed} always={(n) => !!data.chatHere?.(n.subject)} onVerb={onVerb} onDecide={onDecide} onShot={onShot} canAttach={shotAttachable} labelOf={sessionLabel} onMore={openInbox} onAway={() => act({ type: "away" })} />
        ) : (
        <SessionsZone
          // Needs you › Sessions: the waiting sessions as normal tiles; Current; 24h (owner, 2026-11-29).
          pressure={pressure}
          sessions={paneTab === "you" ? waiting : paneTab === "running" ? current : found}
          activeKey={activeSession}
          sort={LIST_SORT}
          // No groups, nothing to fold, no sort menu: newest activity on top, always (owner, 2026-11-25).
          group={LIST_GROUP}
          head={false}
          pinned={false}
          card
          comfortable={comfortable}
          lastActiveOf={lastActiveOf}
          nowMs={data.nowMs}
          onSubagent={openSubagent}
          onBoard={openBoard}
          groupOf={(k) => {
            const t = tableFor(k);
            if (!t) return null;
            return groupBy === "project" ? (t.project ?? null) : groupBy === "account" ? t.account.name : groupBy === "tool" ? t.tool[0].toUpperCase() + t.tool.slice(1) : null;
          }}
          worktreeOf={(k) => tableFor(k)?.worktree ?? null}
          
          
          onStart={() => openNew()}
          loading={data.loading}
          onPeek={onPeek}
          focusKey={focusChild}
          divider={false}
          // Running: the sessions the app started that stopped when it quit, so they are found where they ran.
          {...(paneTab === "running" ? { pausedRows: pinnedOnly ? (data.paused ?? []).filter((x) => pinned.has(x.key)) : data.paused, onDismiss: (id: string) => act({ type: "launch", op: "dismiss", id }) } : {})}
          selection={selection}
          openKeys={openKids}
          onSelect={(key) => (openSession(key), narrow && hideLeft())}
          onRowMenu={(key, at) => setOverlay({ rowMenu: key, ...shellPoint(at) })}
          currentChild={subView && subView.parent === activeSession ? subView.agentId : null}
          under={paneTab === "you" ? (key) => needs.filter((n) => needSession(n) === key).map((n) => <NeedRow key={n.id} bare n={n} focused={n.id === focusedNeed} always={!!data.chatHere?.(n.subject)} onVerb={onVerb} onShot={onShot} canAttach={shotAttachable(n)} sessionLabel={sessionLabel(key)} />) : undefined}
          // One session unfolded at a time (owner, 2026-11-24): opening one folds the other.
          onToggleChildren={(k) => setOpenKids((c) => (c.has(k) ? new Set() : new Set([k])))}
          onCheck={(k) => setSelection((c) => { const n = new Set(c ?? []); n.has(k) ? n.delete(k) : n.add(k); return n; })}
          onDoneToday={(which) => (setTableTab((t) => ({ status: which ?? "all", n: t.n + 1 })), openPage("sessions-table"))}
          batch={batch([...(selection ?? [])])}
        />
        )}
        {paneTab === "you" && needsKind === "sessions" && orphanNeeds.length > 0 && (
          <NeedsZone full items={orphanNeeds} away={null} focusedId={focusedNeed} always={(n) => !!data.chatHere?.(n.subject)} onVerb={onVerb} onDecide={onDecide} onShot={onShot} canAttach={shotAttachable} labelOf={sessionLabel} onMore={openInbox} onAway={() => act({ type: "away" })} />
        )}
        {paneTab === "you" && <OwnerQuestionsSection report={data.ownerQuestions} onOpen={(tree, id, nth) => act({ type: "owner-question-open", tree, id, ...(nth !== undefined ? { nth } : {}) })} />}
      </div>
      </div>
      <LimitsStrip accounts={data.limits} loading={data.loading} nowMs={data.nowMs} openKey={limitsOpen} currentKey={bar && activeSession ? (data.limits.find((l) => l.tool === activeSession.split("/")[0] && l.name === bar.account.name)?.key ?? null) : null} onOpen={(key) => setOverlay((o) => (o && typeof o === "object" && "limits" in o && o.limits === key ? null : { limits: key }))} onSignIn={(key) => act({ type: "account", op: "sign-in", key })} />
    </aside>
  );

  const decision = overlay && typeof overlay === "object" && "decide" in overlay ? data.decision(overlay.decide) : null;
  const close = () => setOverlay(null);
  // The sheet's focus was its own: closing it leaves no item focused behind it.
  const closeInbox = () => (close(), setFocusedNeed(null));
  /** The End dialog's facts: what stops with the session (its running children) and whether the vault keeps it. */
  const endFacts = (key: string) => {
    const s = sessionFor(key);
    const running = (s?.children ?? []).filter((c) => c.state === "working");
    return {
      title: s?.title ?? key,
      stops: running.map((c) => (c.worktree ? t("v3window.end.inWorktree", { what: `${kindName(c.kind)} ${c.label}`, path: `.claude/worktrees/${c.worktree}` }) : `${kindName(c.kind)} ${c.label}`)),
      kept: data.library.find((l) => l.key === key)?.vault.state === "saved",
    };
  };
  const overlayNode =
    overlay === "palette" ? (
      <Palette
        entries={[
          ...decorateSessions(scoped ? data.palette.filter((e) => e.group !== "sessions" || inScope(e.id)) : data.palette, data.table, data.library),
          // The stored projects (3.5), when there is a page to open them on.
          ...(slots.projects ? (data.projects ?? []).map((pr): PaletteEntry => ({ id: `project:${pr.id}`, group: "projects", title: pr.name, meta: pr.members.map((m) => m.path.replace(/[\\/]+$/, "").split(/[\\/]/).pop()).join(" · ") })) : []),
          ...PAGE_COMMANDS.map((c) => (c.id === "page:settings" ? { ...c, hint: keyLabel(keys.settings, platform) } : c)),
          ...paletteCommands({
            active: activeSession ? { key: activeSession, title: sessionFor(activeSession)?.title ?? tableFor(activeSession)?.title ?? activeSession, live: !!tableFor(activeSession)?.live } : null,
            canMove: !!activeSession && !moveWhy(activeSession),
            resume: activeSession ? resumeOf(activeSession, data.table, data.library) : null,
            hints: { move: keyLabel(keys.moveSession, platform), start: keyLabel(keys.newSession, platform) },
          }),
        ]}
        platform={platform}
        onClose={close}
        onOpen={(entry, newTab, secondary) => {
          close();
          const resume = (key: string) => {
            const how = resumeOf(key, data.table, data.library);
            if (how) act({ type: "library", op: "resume", key, ...(how.fromVault ? { fromVault: true } : {}) });
          };
          if (entry.id === "cmd:move" && activeSession) return openMove(activeSession);
          if (entry.id === "cmd:end" && activeSession) return setOverlay({ end: activeSession });
          if (entry.id === "cmd:resume" && activeSession) return resume(activeSession);
          if (entry.id === "cmd:new") return openNew();
          if (secondary === "resume") return resume(entry.id);
          // From the palette, All sessions opens on every status.
          if (entry.id === "page:sessions-table") setTableTab((t) => ({ status: "all", n: t.n + 1 }));
          const session = (key: string) => (newTab ? openInNewTab(key) : openSession(key));
          if (entry.group === "projects") (setProjectFocus((f) => ({ id: entry.id.slice(8), n: (f?.n ?? 0) + 1 })), openPage("projects", newTab));
          else if (entry.id.startsWith("page:")) openPage(entry.id.slice(5) as Page, newTab);
          else if (entry.group === "sessions") session(entry.id);
          else if (entry.group === "branches" && entry.id.startsWith("pr:")) session(entry.id.slice(3));
          else act({ type: "palette", entry, newTab });
        }}
      />
    ) : overlay === "history" ? (
      <Anchored onClose={close} className="absolute bottom-0 right-0 top-11 z-10">
        <HistorySheet events={data.activity ?? []} nowMs={data.nowMs} />
      </Anchored>
    ) : overlay === "inbox" ? (
      // Full height under the title bar, on the right, like v2's notifications sheet (owner, 2026-11-24).
      <Anchored onClose={closeInbox} className="absolute bottom-0 right-0 top-11 z-10">
        <InboxPopover
          sheet
          items={needs}
          history={data.history}
          focusedId={focusedNeed} nowMs={data.nowMs} always={(n) => !!data.chatHere?.(n.subject)} onVerb={(n) => (closeInbox(), onVerb(n))} onDecide={onDecide} onShot={(n, op) => (op === "attach" && closeInbox(), onShot(n, op))} canAttach={shotAttachable} labelOf={sessionLabel} onAllLater={() => (closeInbox(), act({ type: "needs-later-all", updates: needs.filter((n) => n.kind === "update").map((n) => ({ id: n.id, version: n.version })) }))} />
      </Anchored>
    ) : overlay === "new" ? (
      <NewSessionDialog
        key={`${data.newSession.initial.folder}|${data.newSession.initial.project?.id ?? ""}|${data.newSession.initial.repo ?? ""}|${startPreset?.account ?? ""}`}
        initial={startPreset ?? data.newSession.initial}
        facts={data.newSession.facts}
        initialMode={newMode}
        onClose={() => (close(), setNewMode("session"), setStartPreset(null), act({ type: "start-draft", plan: null }))}
        onChange={(plan) => act({ type: "start-draft", plan })}
        onStart={(plan) => (close(), setNewMode("session"), setStartPreset(null), act({ type: "start", plan }))}
        onSetDefault={(plan) => {
          const rev = plan.project ? data.newSession.facts.projects?.find((x) => x.id === plan.project!.id)?.revision : undefined;
          if (rev !== undefined) act({ type: "project-default", plan, revision: rev });
        }}
        onJoin={(key) => (close(), setNewMode("session"), setStartPreset(null), act({ type: "start-draft", plan: null }), openSession(key))}
        {...(slots.crowds && slots.crowdAsk ? { crowd: { ask: async (a: CrowdAsk) => void (await slots.crowdAsk!(a)), ...(slots.crowdRampAsk ? { askRamp: async (a: CrowdRampAsk) => void (await slots.crowdRampAsk!(a)) } : {}), onAsked: () => (close(), setNewMode("session"), setStartPreset(null), act({ type: "start-draft", plan: null }), openPage("crowds")) } } : {})}
        {...(slots.swarms && slots.newSwarm !== false ? { swarm: { place: slots.swarmPlace, ...(slots.swarmLineups ? { lineups: slots.swarmLineups } : {}), onStart: (swarm: SwarmStart) => (close(), setNewMode("session"), setStartPreset(null), act({ type: "start-draft", plan: null }), act({ type: "swarm-start", swarm }), openPage("swarms")) } } : {})}
      />
    ) : decision ? (
      <DecisionSheet {...decision} afterTurnWhy={down ? afterTurnDownWhy() : null} room={<RoomLeft accounts={data.limits.filter((a) => a.tool === (decision.tool ?? data.limits.find((l) => l.name === decision.account)?.tool))} nowMs={data.nowMs} />} onClose={close} onKeep={() => (close(), act({ type: "keep-account", account: decision.account, ...(decision.tool ? { tool: decision.tool } : {}) }))} onDecide={(how, moves) => (close(), act({ type: "move", how, moves }))} />
    ) : overlay && typeof overlay === "object" && "switcher" in overlay ? (
      <Switcher
        pick={overlay.switcher}
        onClose={close}
        recent={recentKeys.map((k) => {
          const s = sessionFor(k);
          const t = tableFor(k);
          const b = barOf(k);
          // Its ⌘N is its tab's place in the strip, as ⌘1–9 pick them.
          const n = sessionTabs.findIndex((id) => sessionOf(id) === k) + 1;
          const hint = n >= 1 && n <= 9 ? keyLabel(keys[`tab${n}` as Action], platform) : undefined;
          return { key: k, title: rowOf(k)!.title, state: rowOf(k)!.state, account: s?.account.name ?? t?.account.name ?? "", color: b?.account.color ?? t?.account.color ?? "blue", branch: s ? s.branch : (t?.branch ?? null), needsYou: s?.needsYou ?? false, ...(hint ? { hint } : {}) };
        })}
      />
    ) : modelOf && modelChoices ? (
      <Anchored
        onClose={close}
        className={cn("absolute z-10", overlay && typeof overlay === "object" && "at" in overlay ? "bottom-[40px]" : "top-[124px]")}
        style={{ left: overlay && typeof overlay === "object" && "x" in overlay ? overlay.x - 11 : 0 }}
      >
        <ModelPopover c={modelChoices} tool={modelOf.split("/")[0]} onModel={(model) => (close(), act({ type: "set-model", key: modelOf, model }))} onThinking={(level) => (close(), act({ type: "set-thinking", key: modelOf, level }))} />
      </Anchored>
    ) : limitsAccount ? (
      // Anchored beside the Limits strip; it never switches anything by itself (spec §7.5).
      <Anchored onClose={close} className="absolute bottom-[7px] left-[348px] z-10">
        <LimitsPopover
          a={limitsAccount}
          nowMs={data.nowMs}
          moveWhy={moveWhy(limitsAccount.key)}
          onMove={() => openMove(limitsAccount.key)}
          onAccounts={() => (close(), openPage("accounts"))}
          onEndLease={(borrower) => (close(), act({ type: "end-lease", borrower }))}
          running={
            <RunningOn
              name={limitsAccount.name}
              sessions={runningOn(limitsAccount, data.sessions).map((row) => {
                const b = barOf(row.key);
                return { row, model: b?.model ?? null, thinking: b?.thinking ?? null, hosted: !!b?.hosted };
              })}
              onOpen={(key) => (close(), openSession(key))}
              onShowChild={(key) => (close(), openSession(key), frame.selectRight("children"))}
              onModel={(key, chip) => setOverlay({ model: key, x: LIMITS_MODEL_X, chip, at: "limits" })}
              onMove={openMove}
              moveWhy={moveWhy}
            />
          }
        />
      </Anchored>
    ) : overlay && typeof overlay === "object" && "listView" in overlay ? (
      // Beside the list (where the limits card and the peek open), level with its control, so the rows it reorders stay in view.
      <Anchored onClose={close} className="absolute left-[348px] z-10" style={{ top: overlay.listView }}>
        <Menu
          label={t("v3window.sort.label")}
          width={232}
          items={[
            { section: t("v3window.sort.by"), label: "" },
            ...(Object.keys(SORT_LABEL) as SortBy[]).map((k) => ({ id: `sort-${k}`, label: SORT_LABEL[k], checked: k === sortBy, hint: [k === DEFAULT_SORT && t("v3window.sort.default"), k === "status" && t("v3window.sort.needsYouFirst")].filter(Boolean).join(" · ") || undefined, onClick: () => (close(), setSortBy(k)) })),
            { section: t("v3window.sort.groupBy"), label: "" },
            ...(Object.keys(GROUP_LABEL) as GroupBy[]).map((k) => ({ id: `group-${k}`, label: GROUP_LABEL[k], checked: k === groupBy, hint: k === DEFAULT_GROUP ? t("v3window.sort.default") : undefined, onClick: () => (close(), setGroupBy(k)) })),
          ]}
        />
      </Anchored>
    ) : overlay === "sessions-menu" ? (
      <Anchored onClose={close} className="absolute left-[260px] top-[84px] z-10">
        <Menu
          label={t("v3window.view.label")}
          width={240}
          items={[
            // The System list has no rows to tick: selecting there would start a selection nothing shows.
            paneTab === "you" && needsKind === "system"
              ? { id: "select", label: t("v3window.view.select"), disabled: true, why: t("v3window.view.selectWhy") }
              : { id: "select", label: t("v3window.view.select"), onClick: () => (close(), setSelection(new Set())) },
            { id: "density", label: t("v3window.view.density"), hint: comfortable ? t("v3window.view.comfortable") : t("v3window.view.compact"), onClick: () => (close(), setComfortable((v) => !v)) },
            { id: "pinned", label: t("v3window.view.pinnedOnly"), checked: pinnedOnly, onClick: () => (close(), setPinnedOnly((v) => !v)) },
          ]}
        />
      </Anchored>
    ) : openMenuOf ? (
      // Outside the session bar, which clips at 40 px (spec §7.7); anchored under the caret.
      <Anchored onClose={close} className={cn("absolute z-10", !openAt && "right-[81px] top-[122px]")} style={openAt && { top: openAt.top, right: openAt.right }}>
        <OpenInMenu
          f={openFacts(openMenuOf)}
          onPick={(p) => {
            close();
            if (p.kind === "configure") return (setSection("Open in"), openPage("settings"));
            act({ type: "open-in", key: openMenuOf, pick: p });
          }}
        />
      </Anchored>
    ) : overlay && typeof overlay === "object" && "rowMenu" in overlay ? (
      // Right-click on a session in the list: open it here or in a tab of its own, then its own actions.
      <Anchored onClose={close} className="absolute z-20" style={{ left: overlay.x, top: overlay.y }}>
        <Menu
          label={t("v3window.rowMenu.label")}
          width={260}
          items={[
            // The session may be open already: no tab change would close the narrow window's layer, so close it here.
            { id: "open", label: t("v3window.open"), onClick: () => (close(), openSession(overlay.rowMenu), narrow && hideLeft()) },
            { id: "open-new", label: t("v3window.openNewTab"), icon: <Plus />, onClick: () => (close(), openInNewTab(overlay.rowMenu)) },
            { id: "open-pinned", label: t("v3window.openPinnedTab"), icon: <Pin />, onClick: () => (close(), openInPinnedTab(overlay.rowMenu)) },
            { divider: true, label: "" },
            ...sessionMenuItems(overlay.rowMenu),
          ]}
        />
      </Anchored>
    ) : overlay && typeof overlay === "object" && "pageMenu" in overlay ? (
      // Right-click on a stripe page button or Settings (owner, 2026-11-26): open it in the main tab, or a tab of its own.
      <Anchored onClose={close} className="absolute z-20" style={{ left: overlay.x, top: overlay.y }}>
        <Menu
          label={t("v3window.pageMenu.label")}
          width={240}
          items={[
            { id: "open", label: t("v3window.open"), onClick: () => (close(), frame.selectLeft(overlay.pageMenu)) },
            { id: "open-new", label: t("v3window.openNewTab"), icon: <Plus />, onClick: () => (close(), frame.selectLeft(overlay.pageMenu, true)) },
            {
              id: "open-pinned",
              label: t("v3window.openPinnedTab"),
              icon: <Pin />,
              onClick: () => {
                close();
                frame.selectLeft(overlay.pageMenu, true);
                const p = overlay.pageMenu === "last-7-days" || overlay.pageMenu === "older" ? "sessions-table" : overlay.pageMenu;
                setStrip((s) => pinTab(s, `page:${p}`));
              },
            },
          ]}
        />
      </Anchored>
    ) : overlay && typeof overlay === "object" && "tabMenu" in overlay ? (
      <Anchored onClose={close} className="absolute z-20" style={{ left: overlay.x, top: overlay.y }}>
        <Menu label={t("v3window.tabMenu.label")} width={260} items={tabMenuItems(overlay.tabMenu)} />
      </Anchored>
    ) : overlay && typeof overlay === "object" && "menu" in overlay ? (
      <Anchored onClose={close} className={cn("absolute z-10", !overlay.at && "right-[54px] top-[122px]")} style={overlay.at && { top: overlay.at.top, right: overlay.at.right }}>
        <Menu label={t("v3window.sessionMenu.label")} width={240} items={[...movedChipItems(overlay.menu, overlay.moved ?? [], overlay.at), ...sessionMenuItems(overlay.menu)]} />
      </Anchored>
    ) : overlay && typeof overlay === "object" && "end" in overlay ? (
      <EndDialog
        {...endFacts(overlay.end)}
        onClose={close}
        onEnd={() => (close(), act({ type: "end", key: overlay.end }))}
        // A session in the main tab offers no "Just close the tab": that tab stays.
        onCloseTab={strip.order.some((id) => sessionOf(id) === overlay.end && id !== mainTab(strip)) ? () => {
          const key = strip.order.find((id) => sessionOf(id) === overlay.end && id !== mainTab(strip))!;
          close();
          changeStrip((s) => closeTab(s, key, true));
        } : undefined}
      />
    ) : null;

  return (
    <Shell
      frame={frame}
      health={data.health.state}
      inbox={{ count: needs.length, ciFailing: needs.some((n) => n.kind === "ci") }}
      inboxOpen={overlay === "inbox"}
      historyOpen={overlay === "history"}
      running={runningCounts(runs)}
      swarms={!!slots.swarms}
      crowds={!!slots.crowds}
      worktrees={!!slots.worktrees}
      projects={!!slots.projects}
      space={!!slots.space}
      environments={!!slots.environments}
      scope={data.projects && data.projects.length > 0 ? { projects: data.projects.map((x) => ({ id: x.id, name: x.name })), value: scoped, onChange: setScopeProject, elsewhere } : undefined}
      working={liveOrder(data.sessions).filter((s) => statusGroup(s) === "Running").length}
      activePage={active?.startsWith("page:") ? active.slice(5) : null}
      onPageMenu={(id, at) => setOverlay({ pageMenu: id, ...shellPoint(at) })}
      status={activeSession && bar?.place ? <StatusBar place={bar.place} extra={<>{slots.deliberation && bar.tool === "claude" ? slots.deliberation.chip(activeSession) : undefined}<EnvironmentChip cwd={bar.place.cwd} /></>} /> : null}
      needsYou={needs.length > 0}
      blocker={!!next}
      changesNote={withoutPr && tp("v3window.withoutPr", withoutPr.ahead)}
      rightWhy={activeSession ? null : t("v3window.rightWhy")}
      sessionsWindow={leftLayer(sessionsWindow)}
      filesWindow={filesWindow && leftLayer(filesWindow)}
      centre={centre}
      rightWindow={rightWindow}
      overlay={
        (overlayNode && narrow ? <AboveLeftLayer>{overlayNode}</AboveLeftLayer> : overlayNode) ??
        (peek && peekFacts(peek.key) && (
          <div className="pointer-events-none absolute left-[348px] z-10" style={{ top: peek.y }}>
            <PeekCard f={peekFacts(peek.key)!} nowMs={data.nowMs} />
          </div>
        ))
      }
      actions={{ onSearch: () => setOverlay("palette"), onStart: () => openNew(), onSettings: (newTab) => openPage("settings", newTab), onInbox: () => (overlay === "inbox" ? setOverlay(null) : openInbox()), onHistory: () => setOverlay((o) => (o === "history" ? null : "history")), onRestart: () => act({ type: "restart-engine" }) }}
    />
  );
}

/** The sidebar list: newest activity on top, no groups (owner, 2026-11-25). */
/** The command the empty window names: typed as is, never translated. */
const CLAUDE_COMMAND = "claude";
const LIST_SORT: SortBy = "activity";
const LIST_GROUP: GroupBy = "none";
/** All sessions follows the sidebar's project grouping until it picks its own. */
const tableGroupOf = (g: GroupBy): "none" | "project" => (g === "project" ? "project" : "none");
/** A PR's lifecycle in words ("open", "draft"); an unknown one as the CLI names it. */
const LIFECYCLE_KEY: Record<string, TKey> = { open: "v3window.peek.pr.open", draft: "v3window.peek.pr.draft", merged: "v3window.peek.pr.merged", closed: "v3window.peek.pr.closed" };
function lifecycleWord(lifecycle: string | undefined): string {
  const w = (lifecycle ?? "open").toLowerCase();
  const key = LIFECYCLE_KEY[w];
  return key ? t(key) : w;
}

/**
 * 6.1: below this window width the left tool window (Sessions, Files) no longer sits beside the workbench.
 * Sessions is 300 px, the two stripes 44 px each, the gaps ~20 px: at 1000 px that leaves ~590 px for the
 * terminal, about 80 columns of its 12 px mono — narrower, and the sidebar would squeeze it below that.
 */
export const NARROW_WINDOW_PX = 1000;

/** The window is narrower than NARROW_WINDOW_PX, read again on every resize. */
function useNarrowWindow(): boolean {
  const read = () => typeof window !== "undefined" && window.innerWidth > 0 && window.innerWidth < NARROW_WINDOW_PX;
  const [narrow, setNarrow] = useState(read);
  useEffect(() => {
    const on = () => setNarrow(read());
    window.addEventListener("resize", on);
    return () => window.removeEventListener("resize", on);
  }, []);
  return narrow;
}

/** The left tool window over the workbench (6.1): a click outside it closes it, except on a stripe (its own
 *  button toggles it) and while a menu or dialog the window opened is in front (`paused`). */
function LeftLayer({ onClose, paused, children }: { onClose: () => void; paused: boolean; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  const hold = useRef(paused);
  hold.current = paused;
  // In on open, back on close: Esc belongs to the terminal while it has focus, so the layer takes it.
  useLayerFocus(ref);
  useEffect(() => {
    const down = (e: PointerEvent) => {
      const el = e.target as Element | null;
      if (hold.current || !el || ref.current?.contains(el) || el.closest?.("nav")) return;
      close.current();
    };
    document.addEventListener("pointerdown", down, true);
    return () => document.removeEventListener("pointerdown", down, true);
  }, []);
  return (
    <div ref={ref} data-left-layer="" className="absolute bottom-1.5 left-11 top-11 z-20 flex overflow-hidden rounded-[10px]" style={{ boxShadow: "var(--ac-shadow)" }}>
      {children}
    </div>
  );
}

/** The menus and cards open over the narrow window's layer: they paint at the shell's level, so they get a
 *  stacking layer above its z-20. Same box as the shell, so their positions stay; only they take clicks. */
function AboveLeftLayer({ children }: { children: ReactNode }) {
  return <div className="pointer-events-none absolute inset-0 z-30 [&>*]:pointer-events-auto">{children}</div>;
}

/** An overlay anchored to the left Sessions window, which a narrow window collapses. */
function leftAnchored(o: unknown): boolean {
  return o === "sessions-menu" || (typeof o === "object" && o !== null && ("listView" in o || "rowMenu" in o || "limits" in o));
}

/** A tab's or button's count, the pill the stripe and groups use. */
const PaneCount = CountBadge;

/** The window is shown and focused: what is open in it is what the person sees. */
function isAttending(): boolean {
  return typeof document !== "undefined" && document.visibilityState === "visible" && document.hasFocus();
}

/** {@link isAttending}, kept current by visibility and focus changes; the listeners go on unmount. */
function useAttending(): boolean {
  const [on, setOn] = useState(isAttending);
  useEffect(() => {
    const check = () => setOn(isAttending());
    document.addEventListener("visibilitychange", check);
    window.addEventListener("focus", check);
    window.addEventListener("blur", check);
    return () => {
      document.removeEventListener("visibilitychange", check);
      window.removeEventListener("focus", check);
      window.removeEventListener("blur", check);
    };
  }, []);
  return on;
}
