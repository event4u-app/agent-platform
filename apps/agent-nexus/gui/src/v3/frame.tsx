/**
 * The v3 window frame (spec §4): title bar, the left and right stripes, and the
 * layout that holds the Sessions window, the workbench and one right tool
 * window. Adapted from the reference boards; data and actions come in as props.
 *
 * Tone order from outside in: rail (title bar, stripes), panel (tool windows),
 * bg (workbench). Dividers are full-height 1 px lines.
 */

import { useCallback, useState, type ReactNode } from "react";
import { Activity, Archive, Bell, BookMarked, Boxes, CalendarCheck, Container, FileDiff, FolderGit2, FolderTree, Gauge, History, Inbox, Layers, Library, ListTree, Network, PanelLeft, Plus, Search, Settings, Swords, TriangleAlert, Users, Gavel, Wrench } from "lucide-react";
import type { RunKind } from "./runs.js";
import { cn } from "../lib/utils.js";
import { AppLogo } from "../ui/AppLogo.js";
import { Button, IconButton } from "../ui/Button.js";
import { Kbd } from "../ui/Typography.js";
import { Marker } from "./kit.js";
import { t, tp } from "../i18n/index.js";
import { Select } from "../ui/Select.js";

/** The header's project scope (road-to-projects-that-know-their-repositories J13): it scopes the lists, never Needs you. */
export interface ProjectScope {
  projects: { id: string; name: string }[];
  /** The project picked; null: all projects. */
  value: string | null;
  onChange: (id: string | null) => void;
  /** Items waiting on you outside the picked project: said beside the switcher, still counted on the bell. */
  elsewhere: number;
}
const ALL_PROJECTS = "\u0000all";

/** The switcher; absent without stored projects. */
export function ProjectSwitcher({ scope }: { scope: ProjectScope }) {
  return (
    <div className="flex items-center gap-2">
      <div className="w-[180px]">
        <Select
          ariaLabel={t("projects.switcher.label")}
          value={scope.value ?? ALL_PROJECTS}
          onChange={(v) => scope.onChange(v === ALL_PROJECTS ? null : v)}
          options={[{ value: ALL_PROJECTS, label: t("projects.switcher.all") }, ...scope.projects.map((p) => ({ value: p.id, label: p.name }))]}
        />
      </div>
      {scope.value && scope.elsewhere > 0 && (
        <span data-elsewhere="" className="whitespace-nowrap text-[11px] text-ac-warn-text">
          {tp("projects.switcher.elsewhere", scope.elsewhere)}
        </span>
      )}
    </div>
  );
}

export interface InboxPill {
  count: number;
  /** Any CI failing among the items: the pill turns alert. */
  ciFailing: boolean;
}

export function TitleBar({
  health,
  inbox,
  inboxOpen,
  notifications = 0,
  historyOpen,
  onHistory,
  onSearch,
  onStart,
  onSettings,
  onInbox,
  onRestart,
  onSettingsMenu,
  scope,
}: {
  health: "ready" | "down";
  /** Shown only while the Sessions window is hidden (focus mode); null otherwise. */
  inbox: InboxPill | null;
  inboxOpen?: boolean;
  /** What waits for you, on the bell before Settings (owner, 2026-11-24, as in v2); 0 = no badge. */
  notifications?: number;
  historyOpen?: boolean;
  /** The History sheet (as v2); absent: no button. */
  onHistory?: () => void;
  onSearch: () => void;
  onStart: () => void;
  /** `newTab`: ⌘/Ctrl-click asks for a tab of its own; else Settings opens in the main tab (owner, 2026-11-26). */
  onSettings: (newTab?: boolean) => void;
  onInbox: () => void;
  onRestart: () => void;
  /** Right click on Settings: Open, Open in new tab. */
  onSettingsMenu?: (at: { x: number; y: number }) => void;
  /** The project switcher (J13); absent: no stored project, no switcher. */
  scope?: ProjectScope;
}) {
  return (
    <header data-tauri-drag-region className="relative flex h-11 shrink-0 items-center gap-2 bg-ac-frame pl-[84px] pr-3">
      <AppLogo className="pointer-events-none size-6" />
      <span className="pointer-events-none mr-2 text-[13px] font-semibold text-ac-text">Agent Nexus</span>
      {scope && <ProjectSwitcher scope={scope} />}
      <div data-tauri-drag-region className="flex flex-1 justify-center self-stretch items-center">
        <button type="button" onClick={onSearch} className="inline-flex h-7 w-[420px] items-center gap-2 rounded-md border border-ac-line2 bg-ac-bg px-2.5 text-xs text-ac-muted">
          <Search className="size-3.5" />
          <span className="flex-1 truncate text-left">{t("frame.search")}</span>
          <Kbd>⌘K</Kbd>
        </button>
      </div>
      {health === "down" && (
        <button type="button" onClick={onRestart} className="inline-flex h-7 items-center gap-1.5 whitespace-nowrap rounded-md bg-ac-alert-tint px-2 text-xs font-medium text-ac-alert-text">
          <TriangleAlert className="size-3.5" /> {t("frame.engineStopped")}
        </button>
      )}
      {inbox && (
        <button
          type="button"
          title={t("frame.needsYouTitle")}
          data-popover-trigger=""
          aria-pressed={!!inboxOpen}
          onClick={onInbox}
          className={cn(
            "inline-flex h-7 items-center gap-1.5 whitespace-nowrap rounded-md border px-2.5 text-xs font-medium",
            inboxOpen ? "border-ac-warn bg-ac-warn-tint text-ac-warn-text" : inbox.ciFailing ? "border-transparent bg-ac-alert-tint text-ac-alert-text" : "border-transparent bg-ac-warn-tint text-ac-warn-text",
          )}
        >
          <Inbox className="size-3.5" /> {inbox.count}
        </button>
      )}
      <Button variant="primary" size="sm" title={t("frame.newSessionTitle")} onClick={onStart}>
        <Plus /> {t("frame.startSession")}
      </Button>
      {/* History, then the bell, then Settings — the order v2 has them in. */}
      {onHistory && (
        <IconButton label={t("frame.history")} data-popover-trigger="" aria-pressed={!!historyOpen} active={!!historyOpen} onClick={onHistory}>
          <History />
        </IconButton>
      )}
      {/* The bell, as in v2: always there, opens Needs you and what finished today. */}
      <IconButton label={t("frame.notifications")} data-popover-trigger="" aria-pressed={!!inboxOpen} active={!!inboxOpen} badge={notifications ? (notifications > 9 ? "9+" : notifications) : undefined} onClick={onInbox}>
        <Bell />
      </IconButton>
      <IconButton
        label={t("frame.settings")}
        onClick={(e) => onSettings(e.metaKey || e.ctrlKey)}
        onAuxClick={(e) => e.button === 1 && (e.preventDefault(), onSettings(true))}
        onContextMenu={onSettingsMenu && ((e) => (e.preventDefault(), onSettingsMenu({ x: e.clientX, y: e.clientY })))}
      >
        <Settings />
      </IconButton>
    </header>
  );
}

export interface StripeItem {
  id: string;
  label: string;
  icon: ReactNode;
  /** Amber corner dot: something in there needs you while it is hidden. */
  dot?: boolean;
  /** Accent count in the top-right corner: how many of these run now (0: none shown). */
  badge?: number;
  /** Sits in the group pinned to the stripe's bottom. */
  bottom?: boolean;
  /** A short rule above it: a new group starts. */
  gap?: boolean;
}

export function Stripe({
  side,
  items,
  active,
  why,
  onSelect,
  onMenu,
}: {
  side: "left" | "right";
  items: StripeItem[];
  active?: string | readonly string[] | null;
  /** Why no button can act here (a page tab has no session); absent: they can. */
  why?: string | null;
  /** `newTab`: ⌘/Ctrl-click or a middle click asks for a tab of its own (owner, 2026-11-26). */
  onSelect: (id: string, newTab?: boolean) => void;
  /** Right click on a page button: its menu (Open, Open in new tab), at the pointer. */
  onMenu?: (id: string, at: { x: number; y: number }) => void;
}) {
  const button = (it: StripeItem) => [it.gap ? <span key={`gap:${it.id}`} aria-hidden data-stripe-gap="" className="my-1 h-px w-6 bg-ac-line" /> : null, one(it)];
  const one = (it: StripeItem) => {
    const on = !why && (Array.isArray(active) ? active.includes(it.id) : it.id === active);
    const label = it.badge ? t("frame.badgeRunning", { label: it.label.trim(), n: String(it.badge) }) : it.label;
    return (
      <button
        key={it.id}
        type="button"
        title={why ? `${it.label.trim()} · ${why}` : label}
        aria-label={label}
        aria-pressed={on}
        aria-disabled={why ? true : undefined}
        onClick={why ? undefined : (e) => onSelect(it.id, e.metaKey || e.ctrlKey)}
        onAuxClick={why || !onMenu || TOOL_WINDOWS.has(it.id) ? undefined : (e) => e.button === 1 && (e.preventDefault(), onSelect(it.id, true))}
        onContextMenu={why || !onMenu || TOOL_WINDOWS.has(it.id) ? undefined : (e) => (e.preventDefault(), onMenu(it.id, { x: e.clientX, y: e.clientY }))}
        className={cn("relative inline-flex size-9 items-center justify-center rounded-md [&_svg]:size-[18px]", on ? "bg-ac-raise text-ac-text" : why ? "cursor-not-allowed text-ac-muted opacity-70" : "text-ac-muted hover:bg-ac-raise hover:text-ac-text")}
      >
        {on && <Marker />}
        {it.icon}
        {it.dot && <span aria-hidden className="absolute right-1 top-1 size-2 rounded-full bg-ac-warn" />}
        {!!it.badge && (
          <span aria-hidden data-stripe-badge="" className="absolute -right-0.5 -top-0.5 min-w-4 rounded-full bg-ac-brand px-1 text-center text-[11px] font-semibold leading-4 tabular-nums text-ac-on-color">
            {it.badge > 9 ? "9+" : it.badge}
          </span>
        )}
      </button>
    );
  };
  return (
    <nav
      aria-label={side === "left" ? t("frame.nav.left") : t("frame.nav.right")}
      // No line of its own: the stripe is part of the frame the islands sit on (owner, 2026-11-26).
      className="flex w-11 shrink-0 flex-col items-center gap-1 bg-ac-frame py-2"
    >
      {items.filter((it) => !it.bottom).map(button)}
      {items.some((it) => it.bottom) && <div className="mt-auto flex flex-col items-center gap-1">{items.filter((it) => it.bottom).map(button)}</div>}
    </nav>
  );
}

/** The left stripe's tool windows (not pages): they share the left slot, one at a time (R15). */
const TOOL_WINDOWS = new Set(["sessions", "files"]);
export type LeftWindow = "sessions" | "files";

/** Left stripe: Sessions and Files are the tool windows; the rest open as page tabs. */
export function leftItems(needsYouHidden: boolean, running: Record<RunKind, number> = { arena: 0, council: 0, panel: 0 }, working = 0, swarms = false, worktrees = false, files = false, projects = false, crowds = false, space = false, environments = false): StripeItem[] {
  return [
    { id: "sessions", label: t("frame.left.sessions"), icon: <ListTree />, dot: needsYouHidden },
    // The project tree (road-to-a-project-tree-that-keeps-its-references R15): a tool window like Sessions.
    ...(files ? [{ id: "files", label: `${t("files.stripe")}  ⌘E`, icon: <FolderTree /> }] : []),
    // Stored projects (road-to-projects-that-know-their-repositories 3.1): a page, under the tool windows.
    ...(projects ? [{ id: "projects", label: t("projects.stripe"), icon: <Boxes /> }] : []),
    { id: "library", label: t("frame.left.library"), icon: <Library /> },
    { id: "accounts", label: t("frame.left.accounts"), icon: <Layers /> },
    { id: "tools", label: t("frame.left.tools"), icon: <Wrench /> },
    // Agent Space, the owner's own notes and to-dos (road-to-a-memory-that-travels-with-its-owner 3.1).
    ...(space ? [{ id: "space", label: t("space.stripe"), icon: <BookMarked /> }] : []),
    // Agent Environment's environments, only while it is installed and answering (road-to-environments-started-from-nexus 2.4).
    ...(environments ? [{ id: "environments", label: t("environments.page.stripe"), icon: <Container /> }] : []),
    // The trees of the sessions' repositories (road-to-a-tree-of-its-own-and-one-step-to-ship 4.4).
    ...(worktrees ? [{ id: "worktrees", label: t("worktrees.stripe"), icon: <FolderGit2 /> }] : []),
    // Ended sessions, one click from anywhere (owner, 2026-11-25): All sessions on that tab; no count.
    { id: "last-7-days", label: t("frame.left.last7"), icon: <CalendarCheck />, gap: true },
    { id: "older", label: t("frame.left.older"), icon: <Archive /> },
    // Bottom (owner, 2026-11-25): what runs across sessions, each with its running count — Live sessions
    // (owner, 2026-11-30: above Councils, the sessions working now), Councils, Arenas, Panels.
    { id: "live", label: t("frame.left.live"), icon: <Activity />, badge: working, bottom: true },
    // Swarms (owner, 2026-12-02): above the councils, arenas and panels that compare them.
    ...(swarms ? [{ id: "swarms", label: t("swarm.stripe"), icon: <Network />, bottom: true }] : []),
    // Crowd runs (road-to-a-crowd-that-asks-before-it-arrives 2.3): replayed visits, asked before they start.
    ...(crowds ? [{ id: "crowds", label: t("crowd.stripe"), icon: <Gauge />, bottom: true }] : []),
    { id: "councils", label: t("frame.left.councils"), icon: <Users />, badge: running.council, bottom: true },
    { id: "arenas", label: t("frame.left.arenas"), icon: <Swords />, badge: running.arena, bottom: true },
    { id: "panels", label: t("frame.left.panels"), icon: <Gavel />, badge: running.panel, bottom: true },
  ];
}

/** `changesNote`: commits that wait for a PR — a dot on Changes, said in its label. */
export function rightItems(blocker: boolean, changesNote: string | null = null): StripeItem[] {
  return [
    { id: "summary", label: t("frame.right.summary"), icon: <PanelLeft className="rotate-180" />, dot: blocker },
    { id: "changes", label: changesNote ? t("frame.right.changesNote", { note: changesNote }) : t("frame.right.changes"), icon: <FileDiff />, dot: !!changesNote },
    { id: "children", label: t("frame.right.children"), icon: <Network /> },
  ];
}

export type RightWindow = "summary" | "changes" | "children";
export type PageId = "library" | "accounts" | "tools" | "settings" | "live" | "arenas" | "councils" | "panels" | "swarms" | "crowds" | "worktrees" | "projects" | "space" | "environments";

/**
 * Which tool windows are open. The Sessions window shows by default; clicking
 * its button while shown hides it (focus mode). Only one right window at a
 * time, closed by default; clicking the open one closes it. Page buttons open
 * page tabs (the caller's `onPage`). Nothing opens on its own.
 */
export function useFrame(onPage: (p: PageId, newTab?: boolean) => void) {
  // The left slot holds one tool window at a time (R15): Sessions by default, Files when picked, or none.
  const [left, setLeft] = useState<LeftWindow | null>("sessions");
  const [right, setRight] = useState<RightWindow | null>(null);
  const selectLeft = useCallback(
    (id: string, newTab?: boolean) => {
      if (TOOL_WINDOWS.has(id)) setLeft((cur) => (cur === id ? null : (id as LeftWindow)));
      else onPage(id as PageId, newTab);
    },
    [onPage],
  );
  const setSessionsShown = useCallback((v: boolean | ((cur: boolean) => boolean)) => setLeft((cur) => ((typeof v === "function" ? v(cur === "sessions") : v) ? "sessions" : cur === "sessions" ? null : cur)), []);
  const selectRight = useCallback((id: string) => setRight((cur) => (cur === id ? null : (id as RightWindow))), []);
  /** Shows a left tool window, never hides it (the Projects page's Files). */
  const showLeft = useCallback((id: LeftWindow) => setLeft(id), []);
  return { sessionsShown: left === "sessions", left, right, selectLeft, selectRight, setSessionsShown, setRight, showLeft };
}

/** One island: rounded, its own edge, the frame showing around it. */
export function Island({ grow, children }: { grow?: boolean; children: ReactNode }) {
  return <div data-island="" className={cn("flex min-h-0 overflow-hidden rounded-[10px]", grow ? "min-w-0 flex-1" : "shrink-0")}>{children}</div>;
}

export function Shell({
  frame,
  health,
  inbox,
  inboxOpen,
  needsYou,
  blocker,
  changesNote,
  rightWhy,
  sessionsWindow,
  filesWindow,
  centre,
  rightWindow,
  overlay,
  actions,
  historyOpen,
  running,
  working,
  swarms,
  crowds,
  worktrees,
  projects,
  space,
  environments,
  scope,
  activePage,
  onPageMenu,
  status,
}: {
  frame: ReturnType<typeof useFrame>;
  health: "ready" | "down";
  inbox: InboxPill;
  inboxOpen?: boolean;
  /** Something waits for the user: the Sessions button dots while the window is hidden. */
  needsYou: boolean;
  /** The active session has a blocker: the Summary button dots while Summary is closed. */
  blocker: boolean;
  /** Commits waiting for a PR ("8 commits without a PR"): a dot on the Changes button; null: none. */
  changesNote?: string | null;
  /** Why the session panels cannot open (a page tab is active); absent: they can. */
  rightWhy?: string | null;
  sessionsWindow: ReactNode;
  /** The project tree's window; absent: no Files button (the window has no tree). */
  filesWindow?: ReactNode;
  centre: ReactNode;
  rightWindow: ReactNode;
  overlay?: ReactNode;
  actions: { onSearch: () => void; onStart: () => void; onSettings: (newTab?: boolean) => void; onInbox: () => void; onRestart: () => void; onHistory?: () => void };
  historyOpen?: boolean;
  /** Arenas, councils, panels running now: the bottom stripe badges. */
  running?: Record<RunKind, number>;
  /** Sessions working now: the Live sessions badge. */
  working?: number;
  /** The Swarms page exists: its stripe button shows. */
  swarms?: boolean;
  /** The Crowd runs page exists: its stripe button shows. */
  crowds?: boolean;
  /** The Worktrees page exists: its stripe button shows. */
  worktrees?: boolean;
  /** The Projects page exists: its stripe button shows. */
  projects?: boolean;
  /** The Space page exists: its stripe button shows. */
  space?: boolean;
  /** The Environments page exists: its stripe button shows. */
  environments?: boolean;
  /** The header's project switcher; absent: none. */
  scope?: ProjectScope;
  /** The page tab in front, so its stripe button reads as pressed. */
  activePage?: string | null;
  /** Right click on a left-stripe page button (or on Settings): Open, Open in new tab. */
  onPageMenu?: (id: string, at: { x: number; y: number }) => void;
  /** The open session's status bar, on the frame under the islands; absent: none (a page is in front). */
  status?: ReactNode;
}) {
  return (
    // Islands (owner, 2026-11-26, as in PhpStorm): the title bar and both stripes are one frame; the
    // Sessions window, the editor area and the right window sit on it as rounded islands with a gap
    // between them, for softer edges than lines that run through the window.
    <div data-v3-shell className="relative flex h-full min-h-0 flex-col bg-ac-frame">
      <TitleBar health={health} inbox={frame.sessionsShown ? null : inbox} inboxOpen={inboxOpen} notifications={inbox.count} historyOpen={historyOpen} onSettingsMenu={onPageMenu && ((at) => onPageMenu("settings", at))} scope={scope} {...actions} />
      <div className={cn("flex min-h-0 flex-1", !status && "pb-1.5")}>
        <Stripe side="left" items={leftItems(!frame.sessionsShown && needsYou, running, working, swarms, worktrees, !!filesWindow, projects, crowds, space, environments)} active={[...(frame.left === "sessions" || (frame.left === "files" && filesWindow) ? [frame.left] : []), ...(activePage && ["live", "swarms", "crowds", "worktrees", "projects", "space", "environments", "arenas", "councils", "panels"].includes(activePage) ? [activePage] : [])]} onSelect={frame.selectLeft} onMenu={onPageMenu} />
        {/* The gap runs between the islands only: the stripes keep their icons as close to them as before. */}
        <div className="flex min-h-0 min-w-0 flex-1 gap-1.5">
          {frame.sessionsShown && <Island>{sessionsWindow}</Island>}
          {frame.left === "files" && filesWindow && <Island>{filesWindow}</Island>}
          <Island grow>{centre}</Island>
          {frame.right && !rightWhy && rightWindow && <Island>{rightWindow}</Island>}
        </div>
        <Stripe side="right" items={rightItems(blocker && frame.right !== "summary", frame.right === "changes" ? null : (changesNote ?? null))} active={frame.right} why={rightWhy} onSelect={frame.selectRight} />
      </div>
      {/* The status bar sits on the frame under the islands, as PhpStorm's breadcrumb line. */}
      {status}
      {overlay}
    </div>
  );
}
