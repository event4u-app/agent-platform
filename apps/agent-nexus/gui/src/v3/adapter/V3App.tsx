/** The v3 main window on real data: the 2.11 store and engines, the v3 feeds,
 *  the adapter in between. 2.11 overlays (start, re-auth, session sheet,
 *  terminal runs) open over it for the flows v3 has no dialog of its own for. */

import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";

import { t } from "../../i18n/index.js";
import { LangKeyed } from "../../i18n/LangKeyed.js";
import * as ipc from "../../ipc.js";
import type { ChangesExtra } from "./feeds.js";
import { allActions } from "../../redesign/RedesignApp.js";
import { ClaimGate, useEngines } from "../../redesign/engines/index.js";
import { OverlayHost } from "../../redesign/Hosts.js";
import { PoolsSection } from "../../redesign/screens/pools-panel.js";
import { UsageHistory, useUsageHistory } from "../../redesign/screens/usage-history.js";
import { openExternal, useAgentConfigLatest } from "../../redesign/screens/tools.js";
import { appRequest, useTrayRequests } from "../../redesign/tray/bridge.js";
import { getFocusTerminal, getLimitAutoOpen, getLinksAsAccount, getStartChoice, loadSeenMarks, saveSeenMarks, setFocusTerminalFlag, setLinksAsAccountFlag, setNotifLastRead, setStartChoice } from "../../settings-store.js";
import { ageSeen, markSeen as markSeenIn, type SeenMarks } from "./unread.js";
import { AcRoot } from "../../ui/AcRoot.js";
import { useHomeDir } from "../../lib/paths.js";
import { Toaster } from "../../ui/Toaster.js";
import { emptyViewModel, loadViewModel } from "../../vm/load.js";
import { ASProvider, useAS, type Overlay } from "../../vm/store.js";
import type { IdentityColor } from "../../vm/types.js";
import { useServiceOutcomes } from "../../vm/service-outcomes.js";
import { ChatAccountDialog, mainMember, Modal, planInProject, TakeoverDialog, type NewSessionPlan } from "../dialogs.js";
import { Act } from "../kit.js";
import type { ChangedFile } from "../panels.js";
import type { Appearance } from "../themes/resolve.js";
import { PLATFORM, V3Window, type V3Action, type V3Slots } from "../window.js";
import { localLayout } from "../layout.js";
import { KEYS_STORAGE, label as keyLabel, withRebinds } from "../keys.js";
import { dispatchV3, type DispatchDeps } from "./actions.js";
import { boardExchangeReader } from "./board-exchange.js";
import { applyAppearance, loadAppearance, saveAppearance, themeVars } from "./appearance.js";
import { chatStart, chatStartFrom, hasOpenPr, initialPlan, lastStartFolder, nextTurnReached, noTerminalWhy, projectChoice, sessionKey, startKey, startProjectFor, toV3Data, worktreeOf, type AdapterEnv, type NextTurn, type SessionTerminal } from "./data.js";
import { ProjectsSlot, useStoredProjects } from "./projects.js";
import { SessionBody, SubagentTranscript, ToolsSlot, settingsSection } from "./slots.js";
import { SwarmsSlot, useNewSwarm } from "./swarms.js";
import { useCapacityStatus } from "../capacity.js";
import { CrowdsSlot, crowdAskOffered, useCrowdProbe } from "./crowds.js";
import { WorktreesSlot } from "./worktrees.js";
import { EnvironmentsProvider } from "./environments.js";
import { V3WindowWithEnvironments } from "./environments-page.js";
import { SPACE_API, SpaceSlot, fileFromMessage, spaceRepos } from "./space.js";
import { SpaceCaptureDialog } from "../space.js";
import { FileViewSlot, FilesSlot } from "./files.js";
import { DeliberationChipSlot, DeliberationGlobalSlot } from "./deliberation.js";
import { BoardPage } from "../board/BoardPage.js";
import { provideWindowSessions, statusSession } from "../../voice/conversation-store.js";
import type { SessionRow } from "../../transforms.js";
import { engineSuspect, useV3Feeds } from "./useFeeds.js";
import { useChats } from "./chats.js";
import { ReviewHost } from "./ReviewHost.js";
import { reviewSender } from "../review-prompt.js";
import { windowReviewDrafts } from "../review-drafts.js";
import { ReviewCheckouts } from "../checkout-sections.js";
import { splitCheckoutKey } from "../checkouts.js";
import { McpHost } from "./McpHost.js";
import { afterChatClosed, loadOwnViews, OWN_VIEWS_STORAGE, rememberOwnView, ResumeGate, resumesChat, viewStep, type OwnView } from "./viewSwitch.js";
import { keyOf, recordDebug } from "../../debug-log.js";
import { sessionFromRow } from "../../vm/build.js";
import { ChatView } from "../chatview.js";
import { LinkScope } from "../markdown/link-menu.js";
import { investigatePrompt } from "../markdown/links.js";
import { BrakeBar } from "../brake.js";
import { useResumeRequests } from "./resume-requests.js";
import { WebSeatsContext } from "../web-seat.js";
import { BrowserSeatHost, trayWeb, useWebSeats } from "./web-seats.js";

const CHANGES_FRESH_MS = 10_000;
/** How long a read of where a session runs stands before it is read again. */
const TERMINAL_FRESH_MS = 15_000;

function usePrefersDark(): boolean {
  const q = typeof matchMedia === "undefined" ? null : matchMedia("(prefers-color-scheme: dark)");
  const [dark, setDark] = useState(q?.matches ?? true);
  useEffect(() => {
    if (!q) return;
    const on = () => setDark(q.matches);
    q.addEventListener("change", on);
    return () => q.removeEventListener("change", on);
  }, [q]);
  return dark;
}

/** Where a plain start of `tool` in `folder` would go and why (`dir --json`), tagged
 *  with what it was read for; null until read or for no folder. */
function useRoute(tool: NewSessionPlan["tool"], folder: string): AdapterEnv["route"] {
  const [route, setRoute] = useState<AdapterEnv["route"]>(null);
  useEffect(() => {
    if (folder === "~") return;
    let alive = true;
    ipc
      .resolveDir(tool, folder)
      .then((r) => alive && setRoute({ profile: r.profile, why: r.why ?? [], ...(r.blocked ? { blocked: r.blocked } : {}), ...(r.ask ? { ask: r.ask } : {}), for: { tool, folder } }))
      .catch(() => alive && setRoute(null));
    return () => {
      alive = false;
    };
  }, [tool, folder]);
  return route;
}

/** Whether a new session in `folder` gets a tree of its own, and who already works in its checkout
 *  (`worktree-default status --json`), tagged with the folder; null until read or for no folder. */
function useTreeDefault(folder: string, again: number): AdapterEnv["tree"] {
  const [tree, setTree] = useState<AdapterEnv["tree"]>(null);
  useEffect(() => {
    if (folder === "~") return;
    let alive = true;
    ipc
      .treeDefault(folder)
      .then((r) => alive && setTree({ ...r, for: folder }))
      .catch(() => alive && setTree(null));
    return () => {
      alive = false;
    };
  }, [folder, again]);
  return tree;
}

const terminalAppFor = (platform: string) => (platform === "mac" ? "Terminal.app" : platform === "windows" ? "Windows Terminal" : t("v3app.yourTerminal"));

/** The store key of the shared view-model snapshot. */
const SNAPSHOT_KEY = "vm";
/** The view of a session outside Nexus until the person switches it (an id, not text). */
const DEFAULT_OWN_VIEW = "chat";

type Prompt = Parameters<DispatchDeps["prompt"]>[0];

function PromptSheet({ req, onClose }: { req: Prompt; onClose: () => void }) {
  const [v, setV] = useState(req.initial);
  const submit = () => {
    const t = v.trim();
    if (!t) return;
    onClose();
    req.onSubmit(t);
  };
  return (
    <Modal
      title={req.title}
      width={420}
      onClose={onClose}
      footer={
        <>
          <Act onClick={onClose}>{t("common.cancel")}</Act>
          <Act kind="accent" onClick={submit}>
            {t("common.save")}
          </Act>
        </>
      }
    >
      <input
        aria-label={req.title}
        autoFocus
        value={v}
        maxLength={120}
        onChange={(e) => setV(e.target.value)}
        onKeyDown={(e) => e.key === "Enter" && submit()}
        className="h-8 w-full rounded-md border border-ac-line bg-ac-bg px-2.5 text-[13px] text-ac-text outline-none focus:border-ac-brand-line"
      />
    </Modal>
  );
}

/** One object, so the dialog reads the line-ups once, not on every render. */
const SWARM_LINEUPS = { read: ipc.listLineups, save: ipc.saveLineup, remove: ipc.removeLineup };

export interface ThemeState {
  appearance: Appearance;
  setAppearance: (a: Appearance) => void;
  prefersDark: boolean;
  vars: Record<string, string>;
}

/** The appearance and its resolved tokens. They go on the `.as-ac` root, whose
 *  stylesheet defaults would otherwise win over tokens set higher up. */
export function useTheme(): ThemeState & { mode: "dark" | "light" } {
  const prefersDark = usePrefersDark();
  const [appearance, setAppearance] = useState<Appearance>(loadAppearance);
  const { vars, mode } = useMemo(() => themeVars(appearance, prefersDark), [appearance, prefersDark]);
  useEffect(() => void applyAppearance(appearance, prefersDark), [appearance, prefersDark]);
  // The other window (main ↔ tray) changed it: follow.
  useEffect(() => {
    const on = (e: StorageEvent) => (e.key === null || e.key === "agent-switch-appearance") && setAppearance(loadAppearance());
    window.addEventListener("storage", on);
    return () => window.removeEventListener("storage", on);
  }, []);
  return { appearance, setAppearance, prefersDark, vars, mode };
}

/** Where a tray request lands in this window: a session opens as its tab, the Needs-you sheet as the
 *  window's own inbox, Start as the New-session dialog, the rest as the store's overlays. */
export function routeTrayOverlay(o: Overlay, h: { start: () => void; session: (key: string) => void; inbox: () => void; open: (o: Overlay) => void }): void {
  if (o.kind === "start") return h.start();
  if (o.kind === "session") return h.session(o.id);
  if (o.kind === "notifications") return h.inbox();
  h.open(o);
}

export function V3Frame({ theme }: { theme: ThemeState }) {
  const s = useAS();
  const pressure = useCapacityStatus();
  // agent-config's latest comes from its releases, not the load: looked up whatever page is open,
  // so Needs you, the badge and the tray count its update (a reload would drop a Tools-page-only patch).
  useAgentConfigLatest(s);
  // Terminal or chat for each session that runs in the user's own terminal (both read-only), kept across restarts.
  const [ownViews, setOwnViewsState] = useState<ReadonlyMap<string, OwnView>>(() => {
    try {
      return loadOwnViews(localStorage.getItem(OWN_VIEWS_STORAGE));
    } catch {
      return new Map();
    }
  });
  const setOwnView = (key: string, view: OwnView) =>
    setOwnViewsState((m) => {
      const n = rememberOwnView(m, key, view);
      try {
        localStorage.setItem(OWN_VIEWS_STORAGE, JSON.stringify([...n]));
      } catch {
        // no storage: remembered until the window closes
      }
      return n;
    });
  // Parked sessions whose chat this window already brought back once (a failed start is not retried in a loop).
  const resumed = useRef(new ResumeGate());
  const sRef = useRef(s);
  sRef.current = s;
  const chatsRunning = useRef(0);
  const [needFocus, setNeedFocus] = useState<{ id: string; n: number } | undefined>(undefined);
  // The tray's Start session opens this window's v3 New-session dialog, not the 2.11 one.
  const [newSession, setNewSession] = useState<{ n: number } | undefined>(undefined);
  // The tray's "N more" and Away open this window's Needs-you sheet; a session row its tab (set once openTab exists).
  const [inbox, setInbox] = useState<{ n: number } | undefined>(undefined);
  const openTabRef = useRef<(key: string) => void>(() => undefined);
  const web = useWebSeats({ open: s.open, toast: s.toast });
  useTrayRequests(
    (o) =>
      routeTrayOverlay(o, {
        start: () => setNewSession((p) => ({ n: (p?.n ?? 0) + 1 })),
        session: (key) => openTabRef.current(key),
        inbox: () => setInbox((p) => ({ n: (p?.n ?? 0) + 1 })),
        open: s.open,
      }),
    undefined,
    (payload) => {
      const req = appRequest(sRef.current, payload);
      if (req && sRef.current.act.openApp) void sRef.current.act.openApp(req.appId, req.accountId);
    },
    // A tray verb: its item, focused in this window, where the verb acts.
    (id) => setNeedFocus((p) => ({ id, n: (p?.n ?? 0) + 1 })),
    // The tray's web button: validated here, then the same action as this window's button.
    (payload) => trayWeb(web.seats, sRef.current.accounts, payload),
  );
  const { feeds, refresh: refreshFeeds } = useV3Feeds(undefined, "feeds.window");
  const { appearance, prefersDark, vars } = theme;
  const setAppearanceState = theme.setAppearance;
  const [focusTerminal, setFocusTerminalState] = useState(getFocusTerminal);
  const [linksAsAccount, setLinksAsAccountState] = useState(getLinksAsAccount);
  const [prompt, setPrompt] = useState<Prompt | null>(null);
  const [changes, setChanges] = useState<Map<string, ChangedFile[]>>(new Map());
  const [changesMore, setChangesMore] = useState<Map<string, number>>(new Map());
  const [changesExtra, setChangesExtra] = useState<Map<string, ChangesExtra>>(new Map());
  const [terminals, setTerminals] = useState<ReadonlyMap<string, SessionTerminal>>(new Map());
  const terminalsAt = useRef(new Map<string, number>());
  const [takeover, setTakeover] = useState<TakeoverState | null>(null);
  const changesAt = useRef(new Map<string, number>());
  const downSince = useRef<number | null>(null);
  if (feeds.engine && !feeds.engine.running) downSince.current ??= feeds.readAt.engine ?? Date.now();
  else if (feeds.engine?.running) downSince.current = null;

  const refresh = useCallback(() => {
    refreshFeeds();
    void sRef.current.reload();
  }, [refreshFeeds]);

  // A sign-in (or sign-out) changes what waits on you: Needs you reads again now, not on its next poll.
  const loginState = s.accounts.map((a) => `${a.id}:${a.identity ?? ""}:${a.auth?.state ?? ""}`).join("|");
  const lastLoginState = useRef(loginState);
  useEffect(() => {
    if (lastLoginState.current === loginState) return;
    lastLoginState.current = loginState;
    refreshFeeds();
  }, [loginState, refreshFeeds]);

  // A model or thinking change shows until the session's next turn reports it in the transcript.
  const [nextTurn, setNextTurn] = useState<ReadonlyMap<string, NextTurn>>(() => new Map());

  // `force`: read now (after Rollback, Shelve, Stash…), however fresh the last read is.
  const wantChanges = useCallback((key: string, force = false) => {
    const at = changesAt.current.get(key) ?? 0;
    if (!force && Date.now() - at < CHANGES_FRESH_MS) return;
    changesAt.current.set(key, Date.now());
    // A checkout key (a session that reaches several, 4.2) reads that checkout's list only.
    const { key: session, repo } = splitCheckoutKey(key);
    setTimeout(() => {
      (repo ? ipc.sessionChanges(session, repo) : ipc.sessionChanges(session))
        .then(({ files, more, source, shelves, stashes }) => {
          setChanges((m) => new Map(m).set(key, files));
          setChangesMore((m) => new Map(m).set(key, more));
          setChangesExtra((m) => new Map(m).set(key, { source, shelves, stashes }));
        })
        .catch(() => {});
    }, 0);
  }, []);

  // Where a session in the user's own terminal runs (`focus --where`): read when shown, again after a while.
  const wantTerminal = useCallback((key: string) => {
    const at = terminalsAt.current.get(key) ?? 0;
    if (Date.now() - at < TERMINAL_FRESH_MS) return;
    terminalsAt.current.set(key, Date.now());
    setTimeout(() => {
      ipc
        .sessionTerminal(key)
        .then((t) => setTerminals((m) => new Map(m).set(key, t)))
        .catch(() => {});
    }, 0);
  }, []);

  const rows = useMemo(() => [...(s.sessionRows ?? []), ...feeds.codexRows], [s.sessionRows, feeds.codexRows]);
  const home = useHomeDir();
  // The rows come grouped by account, so the newest session's folder is looked for, not the first row's.
  const lastFolder = useMemo(() => lastStartFolder(rows, home), [rows, home]);
  // Read again after each start, so the dialog opens on the choice just made.
  const [startsMade, setStartsMade] = useState(0);
  // Until `host list` has answered, a remembered hosted start stays as remembered.
  const hostMode = feeds.host?.mode ?? "persistent";
  // The New-session dialog: a folder picked in it (its prefill is that project's
  // last start) and the plan as the dialog has it now (its facts follow it).
  const [startFolder, setStartFolder] = useState<string | null>(null);
  const [draft, setDraft] = useState<NewSessionPlan | null>(null);
  // The stored projects (road-to-projects-that-know-their-repositories J1): read when the window opens and when the
  // Projects page opens, never on a timer.
  const stored = useStoredProjects();
  // The project the dialog is on (J4): picked in it (or from a project's door); undefined: the newest session's own,
  // so a plain start in a project opens on its main repository.
  const [startProject, setStartProject] = useState<{ id: string; repo?: string } | null | undefined>(undefined);
  const inProject = useMemo(() => {
    const p = startProject === undefined ? (startFolder === null ? startProjectFor(lastFolder, rows, stored.projects) : null) : startProject ? (stored.projects?.find((x) => x.id === startProject.id) ?? null) : null;
    return p ? projectChoice(p) : null;
  }, [startProject, startFolder, lastFolder, rows, stored.projects]);
  const folder = startFolder ?? (inProject ? (startProject?.repo ?? mainMember(inProject)?.path ?? lastFolder) : lastFolder);
  const rememberedKey = startKey(folder, rows);
  const plan: NewSessionPlan = useMemo(() => {
    // In a stored project the project's start defaults prefill (2.1); the last pick here is only for folders in none.
    if (inProject) return { ...planInProject(initialPlan(folder, null, hostMode), inProject, startProject?.repo), folder };
    return initialPlan(folder, getStartChoice(rememberedKey) ?? getStartChoice(folder), hostMode);
  }, [folder, rememberedKey, startsMade, hostMode, inProject, startProject?.repo]); // eslint-disable-line react-hooks/exhaustive-deps
  const live = draft ?? plan;
  const terminalApp = terminalAppFor(s.platform);
  const route = useRoute(live.tool, live.folder);
  // Read again after each start: a start can change who works in the checkout.
  const tree = useTreeDefault(live.folder, startsMade);
  // A new chat is Claude's: its route is read for Claude, whatever the dialog last showed.
  const chatRoute = useRoute("claude", lastFolder);

  const byKeyRef = useRef(new Map<string, SessionRow>());
  const titleOf = (key: string) => byKeyRef.current.get(key)?.summary ?? key.split("/")[1] ?? "A session";
  const chats = useChats(titleOf);
  // An account free again: the chats its limit stopped get the message to carry on (after-limit.ts).
  useResumeRequests((key) => {
    const tab = chats.tabOf(key);
    return tab ? (chats.states.get(tab) ?? null) : null;
  });
  chatsRunning.current = chats.rows.filter((r) => r.live).length;
  const [focus, setFocus] = useState<{ key: string; n: number } | undefined>(undefined);
  const openTab = (key: string) => setFocus((f) => ({ key: chats.tabOf(key) ?? key, n: (f?.n ?? 0) + 1 }));
  openTabRef.current = openTab;
  const [chatAsk, setChatAsk] = useState<{ ask: { name: string; color: IdentityColor }[]; folder: string; prompt?: string } | null>(null);
  // A chat's first message, sent once its bridge is ready (Investigate link).
  const firstPrompts = useRef(new Map<string, string>());
  const startChat = (profile: string, cwd = lastFolder, prompt?: string) => {
    const tab = `claude/${profile}/chat-${Date.now().toString(36)}`;
    if (prompt) firstPrompts.current.set(tab, prompt);
    chats.open(tab, { new: { profile, provider: "claude", cwd }, mode: "inherit" });
    openTab(tab);
  };
  useEffect(() => {
    for (const [tab, text] of firstPrompts.current) {
      const chat = chats.states.get(tab);
      if (chat?.status === "ready") (firstPrompts.current.delete(tab), chat.send(text));
      else if (chat?.status === "error" || chat?.status === "closed") firstPrompts.current.delete(tab);
    }
  }, [chats.states]);
  const newChat = () => {
    const how = chatStart(chatRoute, s.accounts);
    if (!how || lastFolder === "~") return s.toast({ tone: "warn", text: t("v3app.noChatTarget") });
    if ("ask" in how) return setChatAsk({ ask: how.ask, folder: lastFolder });
    startChat(how.profile);
  };
  // "Investigate link with Nexus": a new chat in the folder of the session the link is in, on its account where it can.
  const investigateLink = (url: string, key: string) => {
    const row = byKeyRef.current.get(key) ?? chats.rows.find((r) => sessionKey(r) === key);
    if (!row?.cwd) return s.toast({ tone: "warn", text: t("ui.link.noFolder") });
    const how = chatStartFrom(row, chatRoute, s.accounts);
    if (!how) return s.toast({ tone: "warn", text: t("ui.link.noAccount") });
    const prompt = investigatePrompt(url);
    if ("ask" in how) return setChatAsk({ ask: how.ask, folder: row.cwd, prompt });
    startChat(how.profile, row.cwd, prompt);
  };

  // 6.3 unread state: per session, the reply time last seen open here (settings-store, ids and numbers only).
  // Way out: marks age out after 30 days and are capped (unread.ts ageSeen) — never pruned on whether the
  // limited listing shows a session; clearSeenMarks and uninstall's webview sweep take the rest.
  const [seen, setSeen] = useState<SeenMarks>(() => {
    const now = Date.now();
    const loaded = loadSeenMarks(now);
    const aged = ageSeen(loaded, now);
    if (aged !== loaded) saveSeenMarks(aged);
    return aged;
  });
  const replyAt = useRef(new Map<string, number>());
  const markSeen = useCallback((key: string) => {
    const at = replyAt.current.get(key);
    if (at == null) return;
    setSeen((m) => {
      const next = ageSeen(markSeenIn(m, key, at), Date.now());
      if (next !== m) saveSeenMarks(next);
      return next;
    });
  }, []);
  const data = toV3Data(s, feeds, {
    seen,
    markSeen,
    now: s.now,
    appearance,
    prefersDark,
    focusTerminal,
    linksAsAccount,
    engineDownSince: downSince.current,
    plan,
    draft,
    tree,
    home,
    terminalApp,
    changes,
    changesMore,
    changesExtra,
    wantChanges,
    terminals,
    wantTerminal,
    route,
    nextTurn,
    projects: stored.projects,
    chats: chats.keys,
    canInterrupt: typeof ipc.hostInterrupt === "function",
    ownViews,
    // A new chat that the CLI already lists under its real key needs no stand-in row.
    chatRows: chats.rows.filter((r) => {
      const real = chats.states.get(sessionKey(r))?.session?.key;
      return !real || !(s.sessionRows ?? []).some((x) => sessionKey(x) === real);
    }),
  });
  replyAt.current = new Map([...data.sessions, ...(data.paused ?? [])].flatMap((x) => (x.replyAt != null ? [[x.key, x.replyAt] as const] : [])));
  // Until the first read settles, empty lists are "not read yet" (no empty states).
  // Data from the last run stands in until this run's first read: no empty state, no skeleton then.
  data.loading = !s.loaded && !s.fromSnapshot;
  // A spoken status question is answered from the rows this window already lists (D5): no model, no new process.
  const voiceRows = useRef(data.sessions);
  voiceRows.current = data.sessions;
  useEffect(() => provideWindowSessions(() => voiceRows.current.map(statusSession)), []);

  const byKey = useMemo(() => new Map(rows.map((r) => [sessionKey(r), r])), [rows]);
  byKeyRef.current = byKey;
  useEffect(() => {
    if ([...nextTurn].some(([k, n]) => nextTurnReached(byKey.get(k), n))) setNextTurn((m) => new Map([...m].filter(([k, n]) => !nextTurnReached(byKey.get(k), n))));
  }, [byKey, nextTurn]);
  // A move handed to the background service reports back here when it is done.
  useServiceOutcomes(s.switchRequests, s);
  const hostedKeys = new Set((feeds.host?.hosted ?? []).filter((h) => h.alive).map((h) => h.key));
  const parkedKeys = new Set((feeds.host?.hosted ?? []).filter((h) => h.alive && h.parked).map((h) => h.key));
  const deps: DispatchDeps = {
    ipc,
    act: s.act,
    open: s.open,
    toast: s.toast,
    openUrl: openExternal,
    refresh,
    reveal: () => void ipc.showWindow().catch(() => {}),
    rows: () => byKey,
    refreshChanges: (key) => wantChanges(key, true),
    needs: () => feeds.needs?.items ?? [],
    requests: () => s.switchRequests,
    executor: () => ipc.getLinkExecutor(),
    serviceDown: () => data.health.state === "down" || engineSuspect(feeds),
    hosted: (k) => hostedKeys.has(k),
    setAppearance: (a) => (saveAppearance(a), setAppearanceState(a)),
    setFocusTerminal: (on) => (setFocusTerminalFlag(on), setFocusTerminalState(on)),
    focusTerminal: () => focusTerminal,
    linksAsAccount: () => linksAsAccount,
    setLinksAsAccount: (on) => (setLinksAsAccountFlag(on), setLinksAsAccountState(on)),
    prompt: setPrompt,
    newChat,
    openTab,
    // Keyed by the repository, so a start from a worktree or a subfolder prefills the next one in the project.
    // A start in a stored project writes nothing: its defaults change only through "Set as default" (2.1).
    rememberStart: (p) => {
      if (!p.project) setStartChoice(startKey(p.folder, rows), { tool: p.tool, model: p.model, thinking: p.thinking, where: p.where, ...(p.advisor ? { advisor: p.advisor } : {}) });
      setStartsMade((n) => n + 1);
    },
    reloadProjects: stored.reload,
    draftStart: (p) => {
      if (!p) return (setDraft(null), setStartFolder(null), setStartProject(undefined));
      // Another folder, project or repository: the dialog opens again on that prefill.
      const proj = p.project ? { id: p.project.id, ...(p.repo ? { repo: p.repo } : {}) } : null;
      if (p.folder !== plan.folder || (proj?.id ?? null) !== (plan.project?.id ?? null) || (proj?.repo ?? null) !== (plan.repo ?? null)) return (setDraft(null), setStartFolder(p.folder), setStartProject(proj));
      setDraft(p);
    },
    chatOf: (key) => {
      const tab = chats.tabOf(key);
      return tab ? (chats.states.get(tab) ?? null) : null;
    },
    takeOver: (key) => setTakeover({ key, busy: false, error: null }),
    titleOf: (key) => data.sessions.find((x) => x.key === key)?.title ?? byKey.get(key)?.summary ?? null,
    nextTurn: (key, change) => setNextTurn((m) => new Map(m).set(key, { ...m.get(key), ...change })),
  };
  const act = (a: V3Action) => {
    // What the person did: the action and the session it is about, never what it carries (text, files).
    recordDebug({ kind: "action", what: a.type, key: keyOf(Object.values(a)) });
    void dispatchV3(a, deps);
  };

  // The [Terminal | Chat] switch (Phase 4): only between turns, so a switch
  // asked for during a turn is armed and happens when the turn ends.
  const [armed, setArmed] = useState<ReadonlyMap<string, "terminal" | "chat">>(new Map());
  const arm = (key: string, to: "terminal" | "chat" | null) =>
    setArmed((m) => {
      if ((m.get(key) ?? null) === to) return m;
      const n = new Map(m);
      if (to) n.set(key, to);
      else n.delete(key);
      return n;
    });
  const chatRunning = (key: string) => {
    const tab = chats.tabOf(key);
    const c = tab ? chats.states.get(tab) : undefined;
    return !!c && c.status === "ready" && c.turnOpen;
  };
  const terminalRunning = (key: string) => {
    const r = byKey.get(key);
    return !!r && sessionFromRow(r, s.now).state === "working";
  };
  // The newest chats and parked windows, for a step that looks again later.
  const latest = useRef({ tabOf: chats.tabOf, parked: parkedKeys });
  latest.current = { tabOf: chats.tabOf, parked: parkedKeys };
  function switchView(key: string, to: "terminal" | "chat") {
    const tab = chats.tabOf(key);
    // In the user's own terminal both views are read-only renderings of the
    // transcript: switching only changes the drawing, nothing is started.
    if (!tab && !hostedKeys.has(key)) return setOwnView(key, to);
    const step = viewStep(to, { inChat: !!tab, hosted: hostedKeys.has(key), parked: parkedKeys.has(key), chatRunning: chatRunning(key), terminalRunning: terminalRunning(key) });
    recordDebug({ kind: "view", what: `switch to ${to}: ${step.do}`, key, detail: { inChat: !!tab, hosted: hostedKeys.has(key), parked: parkedKeys.has(key) } });
    const restore = () =>
      void ipc
        .viewSwitch(key, "terminal")
        .catch((e: unknown) => s.toast({ tone: "alert", text: e instanceof Error ? e.message : String(e) }))
        .finally(refresh);
    const armTo = (view: "terminal" | "chat") => {
      if (armed.get(key) !== view) s.toast({ tone: "info", text: t("v3app.switchesAfterTurn", { view: t(`v3app.view.${view}`) }) });
      arm(key, view);
    };
    switch (step.do) {
      case "none":
        return;
      case "no-terminal":
        return s.toast({ tone: "info", text: noTerminalWhy() });
      case "arm":
        return armTo(step.to);
      case "close-chat":
        arm(key, null);
        // The person chose the terminal: the window still reads as parked for a moment, which must not bring the chat back.
        resumed.current.chose(key, "terminal");
        // Closing the chat ends its bridge, which brings the program back in the window.
        chats.close(tab!);
        // A bridge that already ended (a failed start, a reloaded window) brings nothing back: ask once more. Idempotent.
        // Not when a chat was opened again meanwhile: that chat holds the window now.
        return void setTimeout(() => {
          const now = latest.current;
          if (afterChatClosed({ chatOpen: !!now.tabOf(key), parked: now.parked.has(key) }) === "restore") restore();
          else refresh();
        }, 1500);
      case "restore":
        arm(key, null);
        resumed.current.chose(key, "terminal");
        return restore();
      case "open-chat":
        void ipc
          .viewSwitch(key, "chat")
          .then(() => {
            arm(key, null);
            // The chat is the view now: if it ends without the person choosing the terminal, opening the session brings it back.
            resumed.current.chose(key, "chat");
            // The mode the session runs in comes along (auto in the terminal is auto in the chat).
            chats.open(key, { key, mode: "inherit" });
          })
          .catch((e: unknown) => {
            const msg = e instanceof Error ? e.message : String(e);
            if (/switch after this turn/.test(msg)) return armTo("chat");
            arm(key, null);
            // Not opened (a chat from before still finishing its turn): opening the session again tries again.
            resumed.current.failed(key);
            s.toast({ tone: "alert", text: msg });
          });
    }
  }
  deps.switchView = switchView;
  useEffect(() => {
    for (const [key, to] of armed) {
      if (to === "terminal" ? !chatRunning(key) : !terminalRunning(key)) switchView(key, to);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [armed, chats.states, byKey]);

  const history = useUsageHistory(s.accounts, s.now);
  // The user's rebinds on top of the defaults; a blocked store keeps the defaults.
  const keys = useMemo(() => {
    try {
      return withRebinds(localStorage.getItem(KEYS_STORAGE));
    } catch {
      return withRebinds(null);
    }
  }, []);
  // File in Space (road-to-a-memory-that-travels-with-its-owner 3.3): the capture form prefilled from a chat message.
  const [fileInSpace, setFileInSpace] = useState<string | null>(null);
  const newSwarm = useNewSwarm();
  const crowdProbe = useCrowdProbe();
  const crowdKnown = crowdProbe !== "lacking";
  const slots: V3Slots = {
    body: (key) => {
      const tab = chats.tabOf(key);
      const chat = tab ? chats.states.get(tab) : undefined;
      if (tab) return chat ? <ChatView b={chat} sessionKey={key} tab={tab} brake={byKey.get(chat.session?.key ?? key)?.brake ?? null} title={data.sessions.find((x) => x.key === key)?.title ?? titleOf(key)} stopKbd={keyLabel(keys.stopTurn, PLATFORM)} findFiles={(q) => ipc.sessionFiles(chat.session?.key ?? key, q)} worktreeOf={worktreeOf(byKey.get(chat.session?.key ?? key))} fileInSpace={setFileInSpace} /> : <p className="m-auto text-[13px] text-ac-muted">{t("ui.chat.starting")}</p>;
      // Last seen in the chat (still parked for it): opening the session brings the chat back — once per
      // opening, and never after the person chose the terminal here.
      const resume = resumesChat({ inChat: false, hosted: hostedKeys.has(key), parked: parkedKeys.has(key) });
      return (
      <>
      {resume && (
        <OnMount
          key={`resume:${key}`}
          run={() => resumed.current.take(key) && switchView(key, "chat")}
        />
      )}
      {byKey.get(key)?.brake && <BrakeBar sessionKey={key} brake={byKey.get(key)!.brake!} />}
      <SessionBody
        sessionKey={key}
        row={byKey.get(key)}
        hosted={hostedKeys.has(key)}
        ownView={ownViews.get(key) ?? DEFAULT_OWN_VIEW}
        vars={vars}
        followTheme={appearance.terminalFollows}
        where={data.bar(key)?.where ?? t("v3app.yourTerminal")}
        onFocus={data.bar(key)?.focusable && focusTerminal !== false ? () => void ipc.focusSessionTerminal(key).catch((e: unknown) => s.toast({ tone: "alert", text: t("v3app.focusFailed", { error: e instanceof Error ? e.message : String(e) }) })) : null}
        onExit={refresh}
      />
      </>
      );
    },
    deliberation: { global: () => <DeliberationGlobalSlot />, chip: (key) => <DeliberationChipSlot key={key} sessionKey={key} /> },
    swarms: (nav) => <SwarmsSlot {...nav} openNew={openTab} toast={s.toast} refresh={refresh} />,
    newSwarm,
    // The Crowd runs page: only where the CLI knows `crowd` (older-cli.ts). New crowd run: once
    // the probe confirmed it, and not where a run cannot start (crowdAskOffered).
    ...(crowdKnown ? { crowds: () => <CrowdsSlot toast={s.toast} /> } : {}),
    ...(crowdKnown && crowdAskOffered(crowdProbe, s.platform) ? { crowdAsk: ipc.askCrowd, crowdRampAsk: ipc.askCrowdRamp } : {}),
    swarmPlace: ipc.placeSwarm,
    swarmLineups: SWARM_LINEUPS,
    // The project tree and its viewer (road-to-a-project-tree-that-keeps-its-references 1.2–1.5, 2.2, 2.3).
    files: (nav) => <FilesSlot {...nav} toast={s.toast} confirm={(r) => new Promise<boolean>((done) => s.open({ kind: "confirm", title: r.title, body: r.body, confirm: r.ok, danger: r.danger, onConfirm: () => done(true) }))} />,
    fileView: (ref, nav) => <FileViewSlot key={`${ref.root}\u0000${ref.path}`} root={ref.root} path={ref.path} line={ref.line} seq={ref.seq} targets={nav.targets} defaultTarget={nav.defaultTarget} toast={s.toast} />,
    // The Space page: the open chats a Space entry can be given to (into the input field, never sent), and the
    // repositories this window knows (stored projects and the sessions' checkouts) to hand a copy to.
    space: (nav) => (
      <SpaceSlot
        sessions={[...chats.states.entries()].map(([tab, c]) => ({ key: tab, title: data.sessions.find((x) => x.key === (c.session?.key ?? tab))?.title ?? titleOf(c.session?.key ?? tab) }))}
        give={(tab, text) => {
          chats.states.get(tab)?.putDraft?.(text);
          nav.open(tab);
        }}
        repos={spaceRepos(stored.projects, rows)}
      />
    ),
    projects: (nav) => <ProjectsSlot nav={{ ...nav, projects: stored.projects, error: stored.error, reload: stored.reload }} toast={s.toast} />,
    worktrees: (nav) => <WorktreesSlot {...nav} openUrl={openExternal} toast={s.toast} confirm={(r) => new Promise<boolean>((done) => s.open({ kind: "confirm", title: r.title, body: r.body, confirm: r.ok, danger: true, onConfirm: () => done(true) }))} />,
    conversation: async (key) => (await ipc.sessionTimeline(key, { from: 0 })).events,
    subagent: (parent, agentId) => <SubagentTranscript key={`${parent}#${agentId}`} parent={parent} agentId={agentId} />,
    board: (key, focus, onSession) => {
      const row = byKey.get(key);
      return (
        <BoardPage
          key={key}
          sessionKey={key}
          title={data.sessions.find((x) => x.key === key)?.title ?? row?.summary ?? key}
          live={!!row?.live}
          focus={focus}
          read={ipc.sessionBoard}
          readLine={ipc.bracketLineOutput}
          readExchange={boardExchangeReader(row?.cwd ?? undefined)}
          speak={ipc.councilSay}
          history={ipc.councilHistory}
          onSession={onSession}
          rename={ipc.arenaRename}
          transcript={(agentId) => <SubagentTranscript key={`${key}#${agentId}`} parent={key} agentId={agentId} />}
        />
      );
    },
    review: (key, focus) => {
      const tab = chats.tabOf(key);
      const chat = tab ? chats.states.get(tab) : undefined;
      const row = byKey.get(key);
      const running = (chat ? chat.status === "ready" && chat.turnOpen : false) || (row ? sessionFromRow(row, s.now).state === "working" : false);
      // One host per session: a tab switch never carries one session's cards, undo or scope into another's.
      // A session that reaches several checkouts reviews one checkout at a time, each its own host (4.2).
      const checkouts = data.checkouts?.(key);
      // Review comments go the same way as every prompt the window sends: this window's chat, the terminal Agent Nexus hosts, the clipboard.
      const sender = reviewSender({
        key,
        chat: chat && chat.status === "ready" ? chat : null,
        hosted: hostedKeys.has(key),
        continueSession: ipc.continueSession,
        copy: (text) => navigator.clipboard.writeText(text),
        toast: (t) => s.toast(t),
      });
      const host = (repo?: string) => (
        <ReviewHost
          key={`${chat?.session?.key ?? key}${repo ? `\u0000${repo}` : ""}`}
          sessionKey={chat?.session?.key ?? key}
          repo={repo}
          title={data.sessions.find((x) => x.key === key)?.title ?? row?.summary ?? key}
          running={running}
          send={sender.send}
          sendTarget={sender.target}
          drafts={windowReviewDrafts}
          agentReview={chat && key.startsWith("codex/") ? chat.review : undefined}
          toast={(t) => s.toast({ tone: t.tone, text: t.text })}
          askMessage={(onSubmit) => setPrompt({ title: t("review.commitMessage"), initial: "", onSubmit })}
          createPr={!repo && row && hasOpenPr(row) ? undefined : () => act(repo ? { type: "create-pr", key, repo } : { type: "create-pr", key })}
          ship={() => act(repo ? { type: "ship", key, repo } : { type: "ship", key })}
          focus={focus}
        />
      );
      return checkouts ? <ReviewCheckouts checkouts={checkouts} focusRepo={focus?.repo} focusSeq={focus?.seq} render={(c) => host(c.toplevel)} /> : host();
    },
    usageHistory: <UsageHistory history={history} />,
    pools: <PoolsSection />,
    mcp: <McpHost toast={(t) => s.toast(t)} />,
    poolCount: s.pools.length,
    tools: <ToolsSlot />,
    settings: settingsSection,
  };

  const seatFor = s.overlay.kind === "browser-seat" ? s.accountById(s.overlay.accountId) : undefined;
  return (
    <ClaimGate engines={<V3Engines chatsHere={() => chatsRunning.current} />}>
    <WebSeatsContext.Provider value={web.seats}>
      <LinkScope investigate={investigateLink}>
        <EnvironmentsProvider toast={(n) => s.toast(n)} openUrl={openExternal}>
          <V3WindowWithEnvironments data={data} slots={slots} cleared={[...chats.states.values()].flatMap((c) => (c.cleared ? [{ from: c.cleared.from, key: c.cleared.key }] : []))} act={act} focus={focus} needFocus={needFocus} newSession={newSession} inbox={inbox} layout={localLayout} keys={keys} autoOpenLimits={getLimitAutoOpen()} pressure={pressure} />
        </EnvironmentsProvider>
      </LinkScope>
      {chats.runners}
      <OverlayHost />
      {fileInSpace !== null && <SpaceCaptureDialog api={SPACE_API} initial={fileFromMessage(fileInSpace)} onClose={() => setFileInSpace(null)} onSaved={(e) => s.toast({ tone: "ok", text: t("space.capture.saved", { title: e.title }) })} />}
      {seatFor && <BrowserSeatHost key={seatFor.id} account={seatFor} list={web.list} reload={web.reload} close={s.close} toast={s.toast} />}
      <Toaster toasts={s.toasts} onDismiss={s.dismissToast} />
      {prompt && <PromptSheet req={prompt} onClose={() => setPrompt(null)} />}
      {takeover && (
        <TakeoverHost
          t={takeover}
          set={setTakeover}
          title={data.sessions.find((x) => x.key === takeover.key)?.title ?? byKey.get(takeover.key)?.summary ?? t("v3app.thisSession")}
          where={data.bar(takeover.key)?.where ?? t("v3app.yourTerminal")}
          running={takeover.key.startsWith("claude/") ? (terminals.get(takeover.key)?.running ?? byKey.get(takeover.key)?.live ?? null) : null}
          done={(key) => (refresh(), openTab(key))}
          toast={s.toast}
        />
      )}
      {chatAsk && <ChatAccountDialog folder={chatAsk.folder} ask={chatAsk.ask} onClose={() => setChatAsk(null)} onStart={(name) => (setChatAsk(null), startChat(name, chatAsk.folder, chatAsk.prompt))} />}
    </WebSeatsContext.Provider>
    </ClaimGate>
  );
}

/** The background engines of this window. v3 opens its own limit DecisionSheet;
 *  the 2.11 one would open a second sheet for the same limit. */
function V3Engines({ chatsHere }: { chatsHere: () => number }) {
  useEngines({ chatsHere, limitAutoOpen: false });
  return null;
}

type TakeoverState = { key: string; busy: boolean; error: { text: string; forceable: boolean } | null };

/** The take-over dialog on the CLI (`host adopt`): busy while it runs, the
 *  refusal in place when it refuses, the hosted tab once it is done. */
/** Runs `run` once when it mounts; draws nothing. */
function OnMount({ run }: { run: () => void }) {
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => {
    run();
  }, []);
  return null;
}

function TakeoverHost({ t: takeover, set, title, where, running, done, toast }: { t: TakeoverState; set: (t: TakeoverState | null) => void; title: string; where: string; running: boolean | null; done: (key: string) => void; toast: DispatchDeps["toast"] }) {
  const [provider, account] = takeover.key.split("/");
  const go = (o: { stopSource: boolean; force: boolean }) => {
    set({ ...takeover, busy: true, error: null });
    ipc
      .hostAdopt(takeover.key, o)
      .then(() => {
        set(null);
        toast({ tone: "ok", text: t("v3app.takenOver", { title }) });
        done(takeover.key);
      })
      .catch((e: unknown) => {
        const text = (e instanceof Error ? e.message : String(e)).replace(/^agent-nexus:\s*/, "").trim();
        // The CLI names --force only where the running program may be another session.
        set({ ...takeover, busy: false, error: { text, forceable: /--force/.test(text) } });
      });
  };
  return <TakeoverDialog facts={{ title, tool: provider === "codex" ? "codex" : "claude", account, where, running }} busy={takeover.busy} error={takeover.error} onTakeOver={go} onClose={() => set(null)} />;
}

/** The main window, v3. */
export default function V3App() {
  const theme = useTheme();
  return (
    <AcRoot className="h-full" mode={theme.mode} style={theme.vars as CSSProperties}>
      <ASProvider initial={emptyViewModel()} load={loadViewModel} snapshotKey={SNAPSHOT_KEY} actions={allActions} onNoticesRead={setNotifLastRead}>
        <LangKeyed>
          <V3Frame theme={theme} />
        </LangKeyed>
      </ASProvider>
    </AcRoot>
  );
}
