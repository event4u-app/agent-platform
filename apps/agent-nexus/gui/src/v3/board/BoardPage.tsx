/**
 * The board of one session: what it orchestrates, drawn per kind — an arena
 * (agent-config bracket) as a tournament, a council as a round table, any
 * other Workflow run as lanes of agent calls. Polls `workflows --json` while
 * it is open; an agent's transcript opens beside the board.
 */

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { ArrowLeft, ChevronDown, Swords, Users, Workflow as WorkflowIcon, X } from "lucide-react";

import { cn } from "../../lib/utils.js";
import { t, tp } from "../../i18n/index.js";
import { CliLacksCommand } from "../../ipc.js";
import { ago } from "../kit.js";
import { pollTopic, type PollTick } from "../adapter/engine-notices.js";
import { Anchored } from "../menus.js";
import { ArenaBoard } from "./ArenaBoard.js";
import { CouncilBoard } from "./CouncilBoard.js";
import { WorkflowBoard } from "./WorkflowBoard.js";
import type { CouncilHistory, CouncilMessage, ExchangeFileName, Orchestration } from "./types.js";

/** How often an open board reads again. */
export const BOARD_POLL_MS = 3000;

export type BoardTab = `arena:${string}` | `council:${string}` | "council:live" | "workflows";

/** The board's tabs, in the order they are drawn. Pure. */
export function boardTabs(o: Orchestration): { id: BoardTab; label: string; icon: "arena" | "council" | "workflows"; live: boolean }[] {
  const tabs: { id: BoardTab; label: string; icon: "arena" | "council" | "workflows"; live: boolean }[] = [];
  for (const b of o.brackets) tabs.push({ id: `arena:${b.run}`, label: t("sessions.board.tabArena", { name: b.name ?? b.run }), icon: "arena", live: b.phase !== "done" && o.live });
  for (const c of [...o.councils].reverse()) tabs.push({ id: `council:${c.name}`, label: t("sessions.board.tabCouncil", { name: c.name }), icon: "council", live: (c.open || !!c.live?.listening) && o.live });
  if (o.councilRunning) tabs.unshift({ id: "council:live", label: t("sessions.board.tabCouncilNow"), icon: "council", live: true });
  if (o.workflows.length) tabs.push({ id: "workflows", label: t("sessions.board.tabWorkflows", { n: o.workflows.length }), icon: "workflows", live: o.workflows.some((w) => w.status === "running") });
  return tabs;
}

/**
 * Which tabs the strip draws and which go behind "N finished ▾" (owner, 2026-11-25): like browser tabs, the
 * strip keeps what still runs plus the one you look at; finished runs wait in the flyout. With nothing
 * running, the strip keeps the chosen one only. Pure.
 */
export function splitTabs<T extends { id: BoardTab; live: boolean }>(tabs: readonly T[], current: BoardTab | null): { shown: T[]; finished: T[] } {
  const shown = tabs.filter((t) => t.live || t.id === current);
  return { shown, finished: tabs.filter((t) => !shown.includes(t)) };
}

/** A finished run's second line and when it last moved, for the flyout. Pure. */
export function tabDetail(o: Orchestration, id: BoardTab): { detail?: string; at?: number } {
  const time = (iso?: string) => (iso ? Date.parse(iso) || undefined : undefined);
  if (id.startsWith("arena:")) {
    const b = o.brackets.find((x) => `arena:${x.run}` === id);
    if (!b) return {};
    const end = b.champion ? (b.decision ?? t("sessions.board.detailChampion", { name: b.champion })) : t("sessions.board.detailRound", { n: b.round });
    return { detail: [b.taskTitle, end].filter(Boolean).join(" · "), at: time(b.updatedAt) };
  }
  if (id === "workflows") {
    const n = o.workflows.length;
    return { detail: tp("sessions.board.detailRuns", n, { n, names: o.workflows.map((w) => w.name).join(", ") }), at: Math.max(0, ...o.workflows.map((w) => time(w.startedAt) ?? 0)) || undefined };
  }
  const c = o.councils.find((x) => `council:${x.name}` === id);
  if (!c) return {};
  return { detail: [c.kind === "debate" ? t("sessions.board.detailDebate") : t("sessions.board.detailRun"), c.ask ?? c.decision].filter(Boolean).join(" · "), at: time(c.updatedAt) };
}

/** The tab to show: the asked one when it exists, else the first. Pure. */
export function pickTab(tabs: readonly { id: BoardTab }[], want: string | undefined): BoardTab | null {
  if (want && tabs.some((t) => t.id === want)) return want as BoardTab;
  if (want?.startsWith("workflow:") && tabs.some((t) => t.id === "workflows")) return "workflows";
  // The tree's (and the Councils page's) one council row: the table now, else the newest council.
  if (want === "council") return tabs.find((t) => t.id === "council:live")?.id ?? tabs.find((t) => t.id.startsWith("council:"))?.id ?? tabs[0]?.id ?? null;
  return tabs[0]?.id ?? null;
}

const ICON = { arena: Swords, council: Users, workflows: WorkflowIcon };

export interface BoardPageProps {
  sessionKey: string;
  title: string;
  live: boolean;
  /** `arena:<run>`, `council:<name>`, `workflow:<runId>`: the tab to open on. */
  focus?: string;
  read: (key: string, live: boolean) => Promise<Orchestration>;
  readLine?: (key: string, run: string, line: string) => Promise<string>;
  /**
   * One file of a match's recorded exchange, read when a flyout opens (the app command, never the CLI). `cwd`: the
   * folder the CLI found the run in (src/older-cli.ts lists when it is absent).
   */
  readExchange?: (key: string, run: string, matchId: string, name: ExchangeFileName, cwd?: string) => Promise<string | null>;
  /** One agent's transcript, read-only. */
  transcript?: (agentId: string) => ReactNode;
  /** Speak at a live council table. */
  speak?: (key: string, run: string, msg: CouncilMessage) => Promise<void>;
  /** A live council table's whole log, read once when its history opens. */
  history?: (key: string, run: string) => Promise<CouncilHistory>;
  /** Back to the session's own chat or terminal: its title in the strip. */
  onSession?: () => void;
  /** Name an arena run or its decision (empty clears); the board reads again after. */
  rename?: (key: string, run: string, field: "name" | "decision", text: string) => Promise<void>;
}

export function BoardPage({ sessionKey, title, live, focus, read, readLine, readExchange, transcript, speak, history, onSession, rename }: BoardPageProps) {
  const [data, setData] = useState<Orchestration | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** The CLI has no `workflows` (older-cli.ts): the board says so instead of a read error. */
  const [lacking, setLacking] = useState(false);
  const [tab, setTab] = useState<BoardTab | null>(null);
  const [agent, setAgent] = useState<{ id: string; title: string } | null>(null);
  const liveRef = useRef(live);
  liveRef.current = live;

  /** Every read gets the next number; only the newest started one may set the board (an older poll never undoes a rename's refresh). */
  const seq = useRef(0);
  const readNow = useCallback(
    (quiet = false) => {
      const n = ++seq.current;
      return read(sessionKey, liveRef.current).then(
        (o) => {
          if (n !== seq.current) return;
          setData(o);
          setError(null);
          setLacking(false);
        },
        (e: unknown) => {
          if (n !== seq.current || quiet) return;
          setLacking(e instanceof CliLacksCommand);
          setError(e instanceof Error ? e.message : String(e));
        },
      );
    },
    [sessionKey, read],
  );

  useEffect(() => {
    const hidden = () => typeof document !== "undefined" && document.hidden;
    // A notice while the window is hidden reads nothing (AC-1): the board is stale and reads once when shown again.
    let stale = false;
    const tick = ({ cause }: PollTick) => {
      if (cause === "notice" && hidden()) {
        stale = true;
        return;
      }
      stale = false;
      return readNow();
    };
    const wake = (now: () => void) => {
      if (typeof document === "undefined") return () => {};
      const shown = () => {
        if (!hidden() && stale) now();
      };
      document.addEventListener("visibilitychange", shown);
      return () => document.removeEventListener("visibilitychange", shown);
    };
    // Hidden window: the timer reads four times less often. A session event (views-that-are-told 2.3) or a
    // changed run file (`runs`, asked for only while this board is open) reads at once; with the
    // engine's watch held the timer runs once a minute. One read at a time, the first at once.
    const stop = pollTopic({ topics: ["sessions", "runs"], fastMs: () => (hidden() ? BOARD_POLL_MS * 4 : BOARD_POLL_MS), tick, wake, immediate: true });
    return () => {
      seq.current++;
      stop();
    };
  }, [readNow]);

  const tabs = data ? boardTabs(data) : [];
  const [moreOpen, setMoreOpen] = useState(false);
  useEffect(() => {
    if (!data) return;
    setTab((cur) => (cur && tabs.some((t) => t.id === cur) ? cur : pickTab(tabs, focus)));
    // tabs derive from data
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, focus]);
  useEffect(() => {
    if (focus && data) setTab(pickTab(boardTabs(data), focus));
    // a new focus from the tree re-targets the open board
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focus]);

  const split = splitTabs(tabs, tab);
  const onAgent = useCallback((id: string, t: string) => setAgent({ id, title: t }), []);
  const bracket = tab?.startsWith("arena:") ? data?.brackets.find((b) => `arena:${b.run}` === tab) : undefined;
  const council = tab?.startsWith("council:") && tab !== "council:live" ? (data?.councils.find((c) => `council:${c.name}` === tab) ?? null) : null;

  let body: ReactNode;
  if (!data && lacking) body = <p className="m-auto max-w-sm text-center text-[13px] text-ac-muted">{t("sessions.board.lacking")}</p>;
  else if (!data) body = <p className="m-auto text-[13px] text-ac-muted">{error ? t("sessions.board.readFailed", { error }) : t("sessions.board.reading")}</p>;
  else if (!tabs.length) body = <p className="m-auto max-w-sm text-center text-[13px] text-ac-muted">{t("sessions.board.empty")}</p>;
  else if (bracket)
    body = (
      <ArenaBoard
        view={bracket}
        readLine={readLine ? (line) => readLine(sessionKey, bracket.run, line) : undefined}
        readExchange={readExchange ? (matchId, name) => readExchange(sessionKey, bracket.run, matchId, name, bracket.cwd) : undefined}
        agents={data.workflows.flatMap((w) => w.agents)}
        transcript={transcript}
        rename={rename ? (field, text) => rename(sessionKey, bracket.run, field, text).then(() => void readNow(true)) : undefined}
      />
    );
  else if (tab === "council:live" || council) body = <CouncilBoard council={council} running={tab === "council:live" ? data.councilRunning : undefined} speak={speak ? (run, msg) => speak(sessionKey, run, msg).then(() => void readNow(true)) : undefined} history={history ? (run) => history(sessionKey, run) : undefined} />;
  else body = <WorkflowBoard runs={data.workflows} onAgent={transcript ? onAgent : undefined} />;

  return (
    <div className="relative flex h-full min-h-0 w-full min-w-0 flex-1 flex-col overflow-hidden bg-ac-bg">
      <div className="flex h-10 shrink-0 items-center gap-1 border-b border-ac-line px-3" role="tablist" aria-label={t("sessions.board.tabsAria", { title })}>
        {onSession ? (
          <button type="button" onClick={onSession} title={t("sessions.board.backTo", { title })} className="mr-2 inline-flex h-7 max-w-[220px] items-center gap-1 rounded-md px-2 text-[12px] text-ac-muted hover:bg-ac-raise hover:text-ac-text">
            <ArrowLeft className="size-3.5 shrink-0" aria-hidden />
            <span className="truncate">{title}</span>
          </button>
        ) : (
          <span className="mr-2 max-w-[220px] truncate text-[12px] text-ac-muted">{title}</span>
        )}
        {split.shown.map((tb) => {
          const Icon = ICON[tb.icon];
          return (
            <button key={tb.id} type="button" role="tab" aria-selected={tab === tb.id} onClick={() => setTab(tb.id)} className={cn("inline-flex h-7 min-w-0 max-w-[240px] items-center gap-1.5 rounded-md px-2.5 text-[12px]", tab === tb.id ? "bg-ac-raise font-medium text-ac-text" : "text-ac-soft hover:bg-ac-raise")}>
              <Icon className="size-3.5 shrink-0" />
              <span className="truncate">{tb.label}</span>
              {tb.live && <span className="ab-pulse inline-block size-1.5 shrink-0 rounded-full bg-ac-brand" aria-label={t("sessions.board.live")} />}
            </button>
          );
        })}
        {split.finished.length > 0 && (
          <button type="button" data-popover-trigger="" aria-expanded={moreOpen} aria-haspopup="dialog" onClick={() => setMoreOpen((o) => !o)} className={cn("ml-auto inline-flex h-7 shrink-0 items-center gap-1 rounded-md px-2 text-[12px] text-ac-soft hover:bg-ac-raise hover:text-ac-text", moreOpen && "bg-ac-raise text-ac-text")}>
            {t("sessions.board.finishedCount", { n: split.finished.length })}
            <ChevronDown className={cn("size-3.5 transition-transform", moreOpen && "rotate-180")} />
          </button>
        )}
        {error && data && <span className={cn("shrink-0 text-[11px] text-ac-warn-text", split.finished.length ? "ml-2" : "ml-auto")}>{t("sessions.board.lastReadFailed")}</span>}
      </div>
      <div className="flex min-h-0 flex-1">
        <div className="flex min-w-0 flex-1">{body}</div>
        {agent && transcript && (
          <aside className="flex w-[46%] min-w-[360px] shrink-0 flex-col border-l border-ac-line bg-ac-bg" aria-label={t("sessions.board.transcriptAria")}>
            <div className="flex h-9 shrink-0 items-center gap-2 border-b border-ac-line px-3">
              <span className="min-w-0 flex-1 truncate text-[12.5px] font-medium text-ac-text">{agent.title}</span>
              <span className="font-ac-mono text-[11px] text-ac-muted">{agent.id}</span>
              <button type="button" aria-label={t("sessions.board.closeTranscript")} onClick={() => setAgent(null)} className="inline-flex size-6 items-center justify-center rounded-md text-ac-muted hover:bg-ac-raise hover:text-ac-text">
                <X className="size-3.5" />
              </button>
            </div>
            <div className="flex min-h-0 flex-1 flex-col">{transcript(agent.id)}</div>
          </aside>
        )}
      </div>
      {moreOpen && data && split.finished.length > 0 && (
        // A full-height sheet on the right, like Needs you and History (owner, 2026-11-25).
        <Anchored onClose={() => setMoreOpen(false)} className="absolute bottom-0 right-0 top-10 z-20">
          <div role="dialog" aria-label={t("sessions.board.finishedRuns")} className="flex h-full w-[380px] flex-col border-l border-ac-line2 bg-ac-panel" style={{ boxShadow: "var(--ac-shadow)" }}>
            <div className="flex h-10 shrink-0 items-center gap-2 px-4">
              <span className="ac-caps">{t("sessions.board.finishedRuns")}</span>
              <span className="text-[11px] text-ac-muted">{split.finished.length}</span>
              <button type="button" aria-label={t("sessions.board.close")} onClick={() => setMoreOpen(false)} className="ml-auto inline-flex size-6 items-center justify-center rounded-md text-ac-muted hover:bg-ac-raise hover:text-ac-text">
                <X className="size-3.5" />
              </button>
            </div>
            <ol className="min-h-0 flex-1 overflow-y-auto px-2 pb-2">
              {split.finished.map((tb) => {
                const Icon = ICON[tb.icon];
                const { detail, at } = tabDetail(data, tb.id);
                return (
                  <li key={tb.id}>
                    <button type="button" data-finished-run="" onClick={() => (setTab(tb.id), setMoreOpen(false))} className="grid w-full grid-cols-[16px_minmax(0,1fr)_auto] items-start gap-x-2.5 rounded-md px-2 py-1.5 text-left hover:bg-ac-raise">
                      <span className="flex h-[18px] items-center text-ac-muted">
                        <Icon className="size-3.5" />
                      </span>
                      <span className="min-w-0">
                        <span className="block truncate text-[12.5px] leading-[18px] text-ac-text">{tb.label}</span>
                        {detail && <span className="block truncate text-[11px] text-ac-muted">{detail}</span>}
                      </span>
                      {at != null && <span className="whitespace-nowrap text-[11px] leading-[18px] text-ac-faint">{ago(Date.now() - at)}</span>}
                    </button>
                  </li>
                );
              })}
            </ol>
          </div>
        </Anchored>
      )}
    </div>
  );
}
