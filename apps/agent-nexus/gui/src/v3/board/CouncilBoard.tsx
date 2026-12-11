/**
 * An agent-config council drawn as a round table. Up to fifteen seats sit
 * around it — a seat is a role on a provider's model — and, while the council
 * runs with a live table (agent-config `live.jsonl`), a sixteenth seat for the
 * human at the bottom: say something to the table, raise a hand (the table
 * waits before the next seat), or stop it. The table shows WHO speaks; the
 * line under it shows WHAT was said (the speaker area). A council without a
 * live table shows what its response file holds; a debate steps through its
 * rounds.
 */

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Armchair, ChevronLeft, ChevronRight, Hand, History, Scale, Send, Square, User, Users, X } from "lucide-react";

import { cn } from "../../lib/utils.js";
import { t, tp, type TKey } from "../../i18n/index.js";
import { Markdown } from "../markdown/Markdown.js";
import { foldLive, liveHistorySteps } from "../../../../src/council-live-fold.js";
import type { CouncilHistory, CouncilLive, CouncilMessage, CouncilSeat, CouncilView, LiveSeat, LiveStatus } from "./types.js";
import { useMotion } from "./use-motion.js";
import type { PetMotion } from "../../pet/model.js";
import { BoardFigure } from "./BoardFigure.js";
import { SEAT_REACTION } from "./figures.js";
import { useBoardFigures } from "./use-board-figures.js";
import "./board.css";

/** Where seat `i` of `n` sits around the table, in % of the table's box: the first at the top, clockwise. Pure. */
const QUORUM_KEYS = { concluded: "council.quorum.concluded", pending: "council.quorum.pending", failed: "council.quorum.failed" } as const;

/** A quorum state word in the shown language; an unknown word passes through. */
function quorumLabel(status: string): string {
  const key = (QUORUM_KEYS as Record<string, TKey | undefined>)[status];
  return key ? t(key) : status;
}

export function seatPlace(i: number, n: number): { left: number; top: number } {
  return placeAt((2 * Math.PI * i) / Math.max(1, n) - Math.PI / 2);
}

/** Where AI seat `i` of `n` sits when the human holds the bottom of the table: the rest of the circle, evenly. Pure. */
export function seatPlaceWithHuman(i: number, n: number): { left: number; top: number } {
  return placeAt(Math.PI / 2 + ((2 * Math.PI) / (n + 1)) * (i + 1));
}

/** The human's seat: the bottom of the table. */
export const HUMAN_PLACE = { left: 50, top: 92 };

function placeAt(a: number): { left: number; top: number } {
  const r = 42;
  return { left: Math.round((50 + r * Math.cos(a)) * 100) / 100, top: Math.round((50 + r * Math.sin(a)) * 100) / 100 };
}

/** How wide a seat card is, by how many sit: the table stays readable at fifteen. Pure. */
export function seatWidth(n: number): string {
  return n <= 6 ? "32%" : n <= 10 ? "25%" : "20%";
}

const PROVIDER_MONO: Record<string, string> = { anthropic: "A", openai: "O", google: "G", gemini: "G", mistral: "M", xai: "X", deepseek: "D", perplexity: "P" };
const mono = (provider: string) => PROVIDER_MONO[provider] ?? provider.slice(0, 1).toUpperCase();

const money = (n: number | undefined) => (n === undefined ? null : n === 0 ? t("council.cost.subscription") : `$${n < 0.01 ? n.toFixed(4) : n.toFixed(2)}`);
const ms = (n: number | undefined) => (n === undefined ? null : n < 1000 ? `${n} ms` : `${(n / 1000).toFixed(1)} s`);

const STATUS: Record<LiveStatus, { key: TKey; className: string; pulse: boolean }> = {
  running: { key: "council.status.running", className: "bg-ac-brand-tint text-ac-brand-text", pulse: true },
  paused: { key: "council.status.paused", className: "bg-ac-warn-tint text-ac-warn-text", pulse: true },
  stopping: { key: "council.status.stopping", className: "bg-ac-alert-tint text-ac-alert-text", pulse: true },
  completed: { key: "council.status.completed", className: "bg-ac-ok-tint text-ac-ok-text", pulse: false },
  stopped: { key: "council.status.stopped", className: "bg-ac-raise text-ac-muted", pulse: false },
  failed: { key: "council.status.failed", className: "bg-ac-alert-tint text-ac-alert-text", pulse: false },
};

/** A seat as the table draws it: the live state when there is one, the answer when the file has it. */
interface TableSeat {
  id: string;
  provider: string;
  model: string;
  role?: string;
  state: LiveSeat["state"] | "answered";
  turn?: number;
  headline?: string;
  error?: string;
  absent?: string;
  answer?: CouncilSeat;
  live?: LiveSeat;
}

/**
 * The seats to draw: the live table's, joined to the file's answers by seat id; else the file's seats and empty chairs.
 * `reveal`: whether a live seat may show its answer from the file (history: only once the log reached that answer). Pure.
 */
export function tableSeats(council: CouncilView, shown: readonly CouncilSeat[], reveal?: (seat: LiveSeat) => boolean): TableSeat[] {
  const live = council.live;
  if (live) {
    return live.seats.map((s) => {
      const answer = reveal && !reveal(s) ? undefined : (shown.find((a) => (a.seatId ?? a.provider) === s.id) ?? shown.find((a) => !a.seatId && a.provider === s.member));
      return { id: s.id, provider: s.member, model: s.model ?? answer?.model ?? "", role: s.role, state: s.state, turn: s.turn, headline: s.headline ?? answer?.headline, error: s.error ?? answer?.error, absent: s.absent, answer, live: s };
    });
  }
  const present = new Set(shown.map((s) => s.seatId ?? s.member));
  return [
    ...shown.map((a): TableSeat => ({ id: a.seatId ?? a.member, provider: a.provider, model: a.model, role: a.role, state: a.error ? "failed" : "answered", headline: a.headline, error: a.error, answer: a })),
    ...council.absent.filter((a) => !present.has(a.member)).map((a): TableSeat => ({ id: a.member, provider: a.member.split(/[/#]/)[0] ?? a.member, model: "", state: "absent", absent: a.reason ?? t("council.seat.absent") })),
  ];
}

export interface CouncilBoardProps {
  council: CouncilView | null;
  running?: { doing: string };
  /** Speak at a live table; absent: the human seat only watches. */
  speak?: (run: string, msg: CouncilMessage) => Promise<void>;
  /** Read a live table's whole log, once, when its history opens; absent: no history. */
  history?: (run: string) => Promise<CouncilHistory>;
}

type HistoryRead = { state: "reading" } | { state: "failed"; error: string } | { state: "ready"; data: CouncilHistory };

const FINISHED_STATES: readonly LiveSeat["state"][] = ["answered", "failed"];

const FEED_KEYS: Record<string, TKey> = {
  "seat.thinking": "council.feed.seat.thinking",
  "seat.answered": "council.feed.seat.answered",
  "seat.answeredPlain": "council.feed.seat.answeredPlain",
  "seat.failed": "council.feed.seat.failed",
  "seat.failedPlain": "council.feed.seat.failedPlain",
  "human.said": "council.feed.human.said",
  "human.refused": "council.feed.human.refused",
  "run.paused": "council.feed.run.paused",
  "run.resumed": "council.feed.run.resumed",
  "run.stopping.pauseLimit": "council.feed.run.stopping.pauseLimit",
  "run.stopping.you": "council.feed.run.stopping.you",
  "run.finished.completed": "council.feed.run.finished.completed",
  "run.finished.stopped": "council.feed.run.finished.stopped",
  "run.finished.failed": "council.feed.run.finished.failed",
};

/** A feed line in the shown language: its code through t(), what the log recorded (roles, headlines, remarks, errors) as written; an unknown code shows the CLI's text. */
export function feedText(f: { text: string; code?: string; params?: Record<string, string | number> }): string {
  const key = f.code ? FEED_KEYS[f.code] : undefined;
  return key ? t(key, f.params ?? {}) : f.text;
}

export function CouncilBoard({ council, running, speak, history }: CouncilBoardProps) {
  const motion = useMotion();
  const figure = useBoardFigures();
  const [round, setRound] = useState<number | null>(null);
  const [open, setOpen] = useState<TableSeat | null>(null);
  const [hist, setHist] = useState<HistoryRead | null>(null);
  /** How many events of the log the history shows; null: all of them. */
  const [at, setAt] = useState<number | null>(null);
  const reading = useRef(0);
  useEffect(() => {
    setRound(null);
    setOpen(null);
    setHist(null);
    setAt(null);
    reading.current++;
  }, [council?.name]);
  const histData = hist?.state === "ready" ? hist.data : null;
  const histStem = council?.live?.stem ?? (council?.livePruned ? council.name : "");
  const steps = useMemo(() => (histData ? liveHistorySteps(histData.events, histStem) : []), [histData, histStem]);
  const finalSeats = useMemo(() => new Map((histData ? (foldLive(histData.events, histStem, true, { feedKeep: 0 })?.seats ?? []) : []).map((s) => [s.id, s])), [histData, histStem]);

  if (!council)
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-4 p-8">
        <div className="ct-table ct-live">
          <div className="ct-surface flex items-center justify-center">
            <div className="max-w-[60%] text-center">
              <span className="ab-pulse mx-auto mb-2 block size-2 rounded-full bg-ac-brand" />
              <p className="text-[13px] font-medium text-ac-text">{t("council.board.inSession")}</p>
              {running && <p className="mt-1 truncate font-ac-mono text-[11px] text-ac-muted">{running.doing}</p>}
              <p className="mt-2 text-[11.5px] text-ac-muted">{t("council.board.noLiveTable")}</p>
            </div>
          </div>
        </div>
      </div>
    );

  const today = council.live;
  // A log cut before its start has no table to draw, yet its history is offered and says why it is empty.
  const logStem = today?.stem ?? (council.livePruned ? council.name : null);
  // History: the table after the first `at` events of the log, folded the way the CLI folds it (src/council-live-fold.ts).
  const inHistory = !!hist && !!logStem;
  const total = histData?.events.length ?? 0;
  const shownEvents = at ?? total;
  const isLast = shownEvents >= total;
  // An unfinished log from a session that ended folds as failed: the last frame says so as today's table does.
  const sessionLive = !(today?.status === "failed" && !today.finishedAt);
  const frame = histData && logStem ? foldLive(histData.events, logStem, isLast ? sessionLive : true, { upTo: shownEvents, feedKeep: Infinity }) : null;
  // What the response file holds — answers, blind labels, decision, cost, quorum, chairman — agent-config writes after
  // the run: a frame shows it only once its events include run.finished. Before that, an answer shows only once the
  // log recorded that seat's final answer, and blind labels never (the response → provider mapping is written last).
  const frameFinished = !!histData && histData.events.slice(0, shownEvents).some((e) => e.type === "run.finished");
  const withheld = !!frame && !frameFinished;
  const shownCouncil: CouncilView = withheld ? { ...council, live: frame, costUsd: undefined, quorum: undefined, decision: undefined, chairman: undefined } : frame ? { ...council, live: frame } : council;
  const live = shownCouncil.live;
  const rounds = council.kind === "debate" && !inHistory ? council.rounds : [];
  const fileSeats = council.kind === "debate" && !inHistory ? ((rounds.find((r) => r.round === round) ?? rounds[rounds.length - 1])?.seats ?? council.seats) : council.seats;
  const shown = withheld ? fileSeats.map(({ blindLabel: _blind, ...a }) => a) : fileSeats;
  const reveal =
    withheld
      ? (s: LiveSeat) => {
          const last = finalSeats.get(s.id);
          return !!last && FINISHED_STATES.includes(s.state) && FINISHED_STATES.includes(last.state) && last.turn === s.turn;
        }
      : undefined;
  const seats = tableSeats(shownCouncil, shown, reveal);
  const openSeat = open ? (seats.find((s) => s.id === open.id) ?? open) : null;
  const human = !!live && (live.listening || live.said.length > 0);
  const toggleHistory = () => {
    const ticket = ++reading.current;
    setAt(null);
    if (hist || !history || !logStem) return setHist(null);
    setHist({ state: "reading" });
    history(logStem).then(
      (data) => void (reading.current === ticket && setHist({ state: "ready", data })),
      (e: unknown) => void (reading.current === ticket && setHist({ state: "failed", error: e instanceof Error ? e.message : String(e) })),
    );
  };
  const speaking = seats.find((s) => s.state === "thinking");
  const status = live ? STATUS[live.status] : council.open ? STATUS.running : null;
  const historyIndex = steps.reduce((idx, s, i) => (s.n <= shownEvents ? i : idx), -1);

  return (
    <div className="ab-board flex min-h-0 min-w-0 flex-1" data-motion={motion}>
      <div className="min-w-0 flex-1 overflow-y-auto px-5 pb-8 pt-4">
        <header className="rounded-[10px] border border-ac-line bg-ac-panel px-4 py-3">
          <div className="flex items-start gap-3">
            <span className="mt-0.5 inline-flex size-8 shrink-0 items-center justify-center rounded-full bg-ac-violet-tint text-ac-violet-text">
              <Users className="size-4" />
            </span>
            <div className="min-w-0 flex-1">
              <div className="flex items-start gap-2">
                <h2 className="min-w-0 flex-1 truncate text-[14px] font-semibold text-ac-text">{council.ask || council.artefact || council.name}</h2>
                {logStem && history && (
                  <button type="button" aria-pressed={inHistory} onClick={toggleHistory} className={cn("inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md border px-2.5 text-[11.5px]", inHistory ? "border-ac-brand-line bg-ac-brand-tint font-medium text-ac-brand-text" : "border-ac-line text-ac-text hover:bg-ac-raise")}>
                    <History className="size-3.5" />
                    {t("council.history.toggle")}
                  </button>
                )}
              </div>
              <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[11.5px] text-ac-soft">
                <span className="rounded-full bg-ac-raise px-2 py-0.5 font-ac-mono">{council.name}</span>
                {council.mode && <span className="rounded-full bg-ac-raise px-2 py-0.5">{council.mode}</span>}
                <span className="rounded-full bg-ac-raise px-2 py-0.5">{tp("council.board.seats", seats.filter((s) => s.state !== "absent").length)}</span>
                {live && live.turn > 0 && <span className="rounded-full bg-ac-raise px-2 py-0.5">{t("council.board.turn", { n: live.turn })}</span>}
                {shownCouncil.quorum?.status && (
                  <span className={cn("rounded-full px-2 py-0.5", shownCouncil.quorum.status === "concluded" ? "bg-ac-ok-tint text-ac-ok-text" : "bg-ac-warn-tint text-ac-warn-text")}>
                    {t("council.board.quorum", { status: quorumLabel(shownCouncil.quorum.status) })}
                    {shownCouncil.quorum.present !== undefined && shownCouncil.quorum.total !== undefined ? ` · ${shownCouncil.quorum.present}/${shownCouncil.quorum.total}` : ""}
                  </span>
                )}
                {money(shownCouncil.costUsd) && <span className="rounded-full bg-ac-raise px-2 py-0.5">{money(shownCouncil.costUsd)}</span>}
                {status && (
                  <span className={cn("inline-flex items-center gap-1.5 rounded-full px-2 py-0.5", status.className)}>
                    {status.pulse && <span className="ab-pulse inline-block size-1.5 rounded-full bg-current" />}
                    {t(status.key)}
                  </span>
                )}
              </div>
            </div>
          </div>
        </header>

        {rounds.length > 0 && (
          <div className="mt-4 flex items-center gap-1" role="tablist" aria-label={t("council.rounds.label")}>
            {rounds.map((r) => {
              const on = (round ?? rounds[rounds.length - 1].round) === r.round;
              return (
                <button key={r.round} type="button" role="tab" aria-selected={on} onClick={() => setRound(r.round)} className={cn("h-7 rounded-md px-2.5 text-[11.5px]", on ? "bg-ac-brand-tint font-medium text-ac-brand-text" : "text-ac-soft hover:bg-ac-raise")}>
                  {t("council.rounds.round", { n: r.round })}
                  <span className="text-ac-muted"> / {r.total}</span>
                </button>
              );
            })}
            {council.open && (
              // agent-config writes a debate round only once it is complete: the next one is under way, its answers are not on disk yet.
              <span className="ml-1 inline-flex h-7 items-center gap-1.5 rounded-md border border-dashed border-ac-brand-line px-2.5 text-[11.5px] text-ac-brand-text" title={t("council.rounds.pendingTip")}>
                <span className="ab-pulse inline-block size-1.5 rounded-full bg-current" />
                {t("council.rounds.round", { n: rounds[rounds.length - 1].round + 1 })}
                <span className="text-ac-muted"> / {rounds[rounds.length - 1].total} · {t("council.rounds.inProgress")}</span>
              </span>
            )}
          </div>
        )}

        <div className={cn("ct-table mb-10 mt-14", !inHistory && (live?.listening || council.open) && "ct-live")}>
          <div className="ct-surface flex items-center justify-center p-[6%]">
            <Centre council={shownCouncil} speaking={speaking} live={live} />
          </div>
          {seats.map((s, i) => {
            const place = human ? seatPlaceWithHuman(i, seats.length) : seatPlace(i, seats.length);
            return <SeatCard key={s.id} seat={s} place={place} width={seatWidth(seats.length + (human ? 1 : 0))} selected={openSeat?.id === s.id} onOpen={() => setOpen(s)} figure={figure} motion={motion} />;
          })}
          {human && live && <HumanSeat live={live} width={seatWidth(seats.length + 1)} watching={inHistory} />}
        </div>

        {inHistory && hist ? (
          <HistoryArea
            read={hist}
            hasStart={!!histData && !!foldLive(histData.events, histStem, true, { feedKeep: 0 })}
            steps={steps}
            index={historyIndex}
            atEnd={isLast}
            onPick={(n) => setAt(n)}
            onEnd={() => setAt(null)}
          />
        ) : (
          live && <SpeakerArea live={live} speak={speak} />
        )}
      </div>

      {openSeat && (
        <aside className="flex w-[440px] shrink-0 flex-col border-l border-ac-line bg-ac-panel" aria-label={t("council.seat.panel")}>
          <div className="flex h-9 shrink-0 items-center gap-2 border-b border-ac-line px-3">
            <span className="min-w-0 flex-1 truncate text-[12.5px] font-medium text-ac-text">{openSeat.role ?? openSeat.id}</span>
            <span className="truncate font-ac-mono text-[11px] text-ac-muted">{[openSeat.provider, openSeat.model].filter(Boolean).join(" · ")}</span>
            <button type="button" aria-label={t("council.seat.close")} onClick={() => setOpen(null)} className="inline-flex size-6 items-center justify-center rounded-md text-ac-muted hover:bg-ac-raise hover:text-ac-text">
              <X className="size-3.5" />
            </button>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto p-3">
            {openSeat.live?.brief && <p className="mb-2 rounded-md bg-ac-raise px-2 py-1.5 text-[12px] text-ac-soft">{openSeat.live.brief}</p>}
            {openSeat.error && <p className="mb-2 rounded-md bg-ac-alert-tint px-2 py-1.5 text-[11.5px] text-ac-alert-text">{openSeat.error}</p>}
            {openSeat.absent && <p className="mb-2 rounded-md bg-ac-raise px-2 py-1.5 text-[11.5px] text-ac-muted">{t("council.seat.couldNotSit", { reason: openSeat.absent })}</p>}
            {openSeat.answer?.text ? (
              <Markdown source={openSeat.answer.text} className="text-[12px]" />
            ) : (
              <p className="text-[12px] text-ac-muted">{openSeat.state === "thinking" ? t("council.seat.thinkingFull") : openSeat.headline ? t("council.seat.headlineOnly", { headline: openSeat.headline }) : t("council.seat.noAnswer")}</p>
            )}
            {openSeat.answer?.truncated && <p className="mt-2 text-[11px] text-ac-muted">{t("council.seat.truncated", { path: `agents/runtime/council/responses/${council.name}` })}</p>}
          </div>
        </aside>
      )}
    </div>
  );
}

function Centre({ council, speaking, live }: { council: CouncilView; speaking?: TableSeat; live?: CouncilLive }): ReactNode {
  if (live?.status === "paused")
    return (
      <div className="text-center">
        <Hand className="mx-auto mb-1.5 size-5 text-ac-warn-text" />
        <p className="text-[12.5px] font-medium text-ac-text">{t("council.centre.handUp")}</p>
        <p className="mt-1 text-[11.5px] text-ac-muted">{speaking ? t("council.centre.waitsFor", { seat: speaking.role ?? speaking.id }) : t("council.centre.waitsNext")}</p>
      </div>
    );
  if (live?.listening && speaking)
    return (
      <div className="max-h-full overflow-hidden text-center">
        <span className="ab-pulse mx-auto mb-2 block size-2 rounded-full bg-ac-brand" />
        <p className="text-[11px] font-semibold uppercase tracking-wide text-ac-muted">{t("council.centre.speaking")}</p>
        <p className="mt-1 text-[14px] font-semibold text-ac-text">{speaking.role ?? speaking.id}</p>
        <p className="mt-0.5 truncate font-ac-mono text-[11px] text-ac-muted">{[speaking.provider, speaking.model].filter(Boolean).join(" · ")}</p>
      </div>
    );
  return (
    <div className="max-h-full overflow-hidden text-center">
      <Scale className="mx-auto mb-1.5 size-5 text-ac-muted" />
      {council.decision ? (
        <>
          <p className="text-[11px] font-semibold uppercase tracking-wide text-ac-muted">{t("council.centre.decision")}</p>
          <p className="mt-1 line-clamp-4 text-[12px] text-ac-text">{council.decision}</p>
        </>
      ) : council.chairman ? (
        <>
          <p className="text-[11px] font-semibold uppercase tracking-wide text-ac-muted">{t("council.centre.chair")}{council.chairman.member ? ` · ${council.chairman.member}` : ""}</p>
          <p className="mt-1 line-clamp-4 text-[12px] text-ac-text">{council.chairman.text}</p>
        </>
      ) : (
        <p className="line-clamp-4 text-[12px] text-ac-soft">{council.ask || t("council.centre.independent")}</p>
      )}
    </div>
  );
}

const SEAT_STATE: Record<TableSeat["state"], TKey> = { waiting: "council.seatState.waiting", thinking: "council.seatState.thinking", answered: "council.seatState.answered", failed: "council.seatState.failed", skipped: "council.seatState.skipped", absent: "council.seat.absent" };

function SeatCard({ seat, place, width, selected, onOpen, figure, motion }: { seat: TableSeat; place: { left: number; top: number }; width: string; selected: boolean; onOpen: () => void; figure: string | null; motion: PetMotion }) {
  const style = { left: `${place.left}%`, top: `${place.top}%`, width };
  if (seat.state === "absent")
    return (
      <button type="button" onClick={onOpen} className="ct-seat ct-empty rounded-[10px] border border-ac-line bg-ac-panel p-2 text-center outline-none focus-visible:ring-2 focus-visible:ring-ac-brand" style={style} title={seat.absent}>
        <Armchair className="mx-auto size-4 text-ac-muted" />
        <p className="mt-1 truncate text-[11px] text-ac-muted">{seat.role ?? seat.id}</p>
        <p className="truncate text-[11px] text-ac-muted">{seat.absent ?? t("council.seat.absent")}</p>
      </button>
    );
  return (
    <button
      type="button"
      onClick={onOpen}
      aria-label={t("council.seat.aria", { seat: seat.role ?? seat.id, state: t(SEAT_STATE[seat.state]) })}
      className={cn(
        "ct-seat rounded-[10px] border bg-ac-panel p-2 text-left shadow-sm outline-none transition-opacity hover:border-ac-brand-line focus-visible:ring-2 focus-visible:ring-ac-brand",
        seat.state === "failed" ? "border-ac-alert" : "border-ac-line",
        seat.state === "thinking" && "ab-ring",
        (seat.state === "waiting" || seat.state === "skipped") && "opacity-70",
        selected && "ring-2 ring-ac-brand",
      )}
      style={style}
    >
      <div className="flex items-center gap-1.5">
        <BoardFigure sheet={figure} reaction={SEAT_REACTION[seat.state]} motion={motion} />
        <span className="inline-flex size-5 shrink-0 items-center justify-center rounded-full bg-ac-raise text-[11px] font-bold text-ac-soft">{mono(seat.provider)}</span>
        <span className="min-w-0 flex-1 truncate text-[11px] font-medium text-ac-text">{seat.role ?? seat.model ?? seat.id}</span>
        {seat.answer?.blindLabel && <span className="shrink-0 rounded bg-ac-raise px-1 text-[11px] text-ac-muted">{seat.answer.blindLabel.replace("Response-", "")}</span>}
      </div>
      {seat.role && <p className="truncate font-ac-mono text-[11px] text-ac-muted">{seat.model}</p>}
      <p className={cn("mt-1 line-clamp-2 text-[11px] leading-snug", seat.state === "failed" ? "text-ac-alert-text" : seat.state === "thinking" ? "text-ac-brand-text" : "text-ac-text")}>
        {seat.state === "thinking" ? (seat.turn ? t("council.seat.thinkingTurn", { n: seat.turn }) : t("council.seat.thinking")) : seat.state === "failed" ? t("council.seat.failed", { error: seat.error ?? t("council.seat.noAnswerShort") }) : seat.state === "skipped" ? t("council.seat.skipped") : seat.state === "waiting" ? t("council.seat.waiting") : (seat.headline ?? "—")}
      </p>
      {(seat.answer || seat.live?.outputTokens !== undefined) && (
        <p className="mt-1 truncate text-[11px] text-ac-muted">
          {[seat.answer?.outputTokens ?? seat.live?.outputTokens, ms(seat.answer?.latencyMs ?? seat.live?.latencyMs), money(seat.answer?.costUsd)]
            .map((x, i) => (i === 0 && typeof x === "number" ? t("council.seat.tokens", { n: x }) : x))
            .filter(Boolean)
            .join(" · ")}
        </p>
      )}
    </button>
  );
}

function HumanSeat({ live, width, watching }: { live: CouncilLive; width: string; watching?: boolean }) {
  const last = live.said[live.said.length - 1];
  return (
    <div className={cn("ct-seat rounded-[10px] border-2 border-ac-violet-line bg-ac-violet-tint p-2", live.status === "paused" && "ab-ring")} style={{ left: `${HUMAN_PLACE.left}%`, top: `${HUMAN_PLACE.top}%`, width }} aria-label={t("council.human.seat")}>
      <div className="flex items-center gap-1.5">
        <span className="inline-flex size-5 shrink-0 items-center justify-center rounded-full bg-ac-violet text-ac-on-color">
          <User className="size-3" />
        </span>
        <span className="text-[11px] font-semibold text-ac-violet-text">{t("council.human.you")}</span>
        {live.status === "paused" && <Hand className="ml-auto size-3.5 text-ac-warn-text" aria-label={t("council.human.handRaised")} />}
      </div>
      <p className="mt-1 line-clamp-2 text-[11px] leading-snug text-ac-text">{last ? last.text : live.listening && !watching ? t("council.human.speakBelow") : t("council.human.saidNothing")}</p>
    </div>
  );
}

/** Under the table: what was said, newest last, and — while the table listens — the human's controls. */
function SpeakerArea({ live, speak }: { live: CouncilLive; speak?: (run: string, msg: CouncilMessage) => Promise<void> }) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmStop, setConfirmStop] = useState(false);
  const feedBox = useRef<HTMLOListElement>(null);
  // Only the feed box follows the newest line (always, not only when already at the bottom); scrollIntoView would move the whole board and the table out of view.
  useEffect(() => {
    const box = feedBox.current;
    if (box) box.scrollTop = box.scrollHeight;
    // The feed keeps its latest lines, so once full the length stays put: follow the newest line itself.
  }, [live.feed.length, live.feed[live.feed.length - 1]?.at, live.feed[live.feed.length - 1]?.text]);
  const send = (msg: CouncilMessage) => {
    if (!speak) return;
    setBusy(true);
    setError(null);
    speak(live.stem, msg).then(
      () => {
        setBusy(false);
        if (msg.type === "say") setText("");
        if (msg.type === "stop") setConfirmStop(false);
      },
      (e: unknown) => {
        setBusy(false);
        setError(e instanceof Error ? e.message : String(e));
      },
    );
  };
  const can = !!speak && live.listening && !busy;
  return (
    <section aria-label={t("council.speaker.area")} className="mx-auto max-w-[760px]">
      <ol ref={feedBox} className="max-h-[220px] overflow-y-auto rounded-[10px] border border-ac-line bg-ac-panel">
        {live.feed.map((f, i) => (
          <li key={`${i}:${f.at}`} className={cn("flex gap-2 border-b border-ac-line px-3 py-1.5 text-[11.5px] last:border-b-0", i === live.feed.length - 1 && "ab-enter", f.kind === "human" ? "bg-ac-violet-tint text-ac-violet-text" : f.kind === "table" ? "text-ac-muted" : "text-ac-text")}>
            <span className="shrink-0 font-ac-mono text-[11px] text-ac-muted">{f.at.slice(11, 19)}</span>
            <span className="min-w-0">{feedText(f)}</span>
          </li>
        ))}
        {!live.feed.length && <li className="px-3 py-2 text-[11.5px] text-ac-muted">{t("council.speaker.notStarted")}</li>}
      </ol>
      {live.listening && speak && (
        <div className="mt-3 rounded-[10px] border border-ac-line bg-ac-panel p-2.5">
          <label htmlFor="council-say" className="mb-1 block text-[11px] font-medium text-ac-soft">
            {t("council.speaker.say")}
          </label>
          <textarea
            id="council-say"
            value={text}
            maxLength={2000}
            rows={2}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && text.trim() && can) send({ type: "say", text });
            }}
            className="w-full resize-none rounded-md border border-ac-line bg-ac-bg px-2 py-1.5 text-[12.5px] text-ac-text outline-none focus-visible:ring-2 focus-visible:ring-ac-brand"
            placeholder={t("council.speaker.placeholder")}
          />
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <button type="button" disabled={!can || !text.trim()} onClick={() => send({ type: "say", text })} className="inline-flex h-7 items-center gap-1.5 rounded-md bg-ac-brand px-2.5 text-[11.5px] font-medium text-ac-on-color disabled:opacity-70">
              <Send className="size-3.5" />
              {t("council.speaker.sayIt")}
            </button>
            {live.status === "paused" ? (
              <button type="button" disabled={!can} onClick={() => send({ type: "resume" })} className="inline-flex h-7 items-center gap-1.5 rounded-md border border-ac-line px-2.5 text-[11.5px] text-ac-text hover:bg-ac-raise disabled:opacity-70">
                <Hand className="size-3.5" />
                {t("council.speaker.lowerHand")}
              </button>
            ) : (
              <button type="button" disabled={!can} onClick={() => send({ type: "pause" })} className="inline-flex h-7 items-center gap-1.5 rounded-md border border-ac-line px-2.5 text-[11.5px] text-ac-text hover:bg-ac-raise disabled:opacity-70" title={t("council.centre.waitsNext")}>
                <Hand className="size-3.5" />
                {t("council.speaker.raiseHand")}
              </button>
            )}
            <span className="ml-auto inline-flex items-center gap-2">
              {confirmStop ? (
                <>
                  <span className="text-[11px] text-ac-alert-text">{t("council.speaker.stopConfirm")}</span>
                  <button type="button" disabled={!can} onClick={() => send({ type: "stop" })} className="inline-flex h-7 items-center gap-1.5 rounded-md bg-ac-alert px-2.5 text-[11.5px] font-medium text-ac-on-color disabled:opacity-70">
                    {t("council.speaker.stopNow")}
                  </button>
                  <button type="button" onClick={() => setConfirmStop(false)} className="inline-flex h-7 items-center rounded-md px-2 text-[11.5px] text-ac-soft hover:bg-ac-raise">
                    {t("council.speaker.cancel")}
                  </button>
                </>
              ) : (
                <button type="button" disabled={!can} onClick={() => setConfirmStop(true)} className="inline-flex h-7 items-center gap-1.5 rounded-md border border-ac-line px-2.5 text-[11.5px] text-ac-alert-text hover:bg-ac-raise disabled:opacity-70">
                  <Square className="size-3" />
                  {t("council.speaker.stop")}
                </button>
              )}
            </span>
          </div>
          {error && <p className="mt-2 text-[11.5px] text-ac-alert-text">{error}</p>}
          {live.refused > 0 && <p className="mt-2 text-[11px] text-ac-warn-text">{tp("council.speaker.refused", live.refused)}</p>}
        </div>
      )}
    </section>
  );
}

/**
 * Under the table in history: every line of the log's feed, the one shown marked; a line, or previous / next, sets
 * the table to the log up to that line. No say, pause or stop: history only watches.
 */
function HistoryArea({ read, hasStart, steps, index, atEnd, onPick, onEnd }: { read: HistoryRead; hasStart: boolean; steps: ReturnType<typeof liveHistorySteps>; index: number; atEnd: boolean; onPick: (n: number) => void; onEnd: () => void }) {
  const pruned = read.state === "ready" && read.data.pruned;
  const last = steps.length - 1;
  const next = () => (index < last ? onPick(steps[index + 1]!.n) : onEnd());
  return (
    <section aria-label={t("council.history.area")} className="mx-auto max-w-[760px]">
      {read.state === "reading" && <p className="px-1 py-2 text-[11.5px] text-ac-muted">{t("council.history.reading")}</p>}
      {read.state === "failed" && <p className="rounded-md bg-ac-alert-tint px-2 py-1.5 text-[11.5px] text-ac-alert-text">{t("council.history.readFailed", { error: read.error })}</p>}
      {read.state === "ready" && (pruned || !hasStart) && (
        <p className="mb-2 rounded-md bg-ac-warn-tint px-2 py-1.5 text-[11.5px] text-ac-warn-text">{pruned ? (hasStart ? t("council.history.pruned") : t("council.history.prunedNoStart")) : t("council.history.noStart")}</p>
      )}
      {steps.length > 0 && (
        <>
          <div className="mb-2 flex items-center gap-2">
            <button type="button" aria-label={t("council.history.previous")} disabled={index <= 0} onClick={() => onPick(steps[index - 1]!.n)} className="inline-flex size-7 items-center justify-center rounded-md border border-ac-line text-ac-text hover:bg-ac-raise disabled:opacity-70">
              <ChevronLeft className="size-3.5" />
            </button>
            <span className="text-[11.5px] text-ac-soft">{t("council.history.position", { n: Math.max(1, index + 1), total: steps.length })}</span>
            <button type="button" aria-label={t("council.history.next")} disabled={index >= last && atEnd} onClick={next} className="inline-flex size-7 items-center justify-center rounded-md border border-ac-line text-ac-text hover:bg-ac-raise disabled:opacity-70">
              <ChevronRight className="size-3.5" />
            </button>
          </div>
          <ol className="max-h-[320px] overflow-y-auto rounded-[10px] border border-ac-line bg-ac-panel">
            {steps.map((f, i) => (
              <li key={`${i}:${f.n}`} className="border-b border-ac-line last:border-b-0">
                <button
                  type="button"
                  aria-current={i === index ? "step" : undefined}
                  onClick={() => onPick(f.n)}
                  className={cn("flex w-full gap-2 px-3 py-1.5 text-left text-[11.5px] hover:bg-ac-raise", i === index && "bg-ac-brand-tint", f.kind === "human" ? "text-ac-violet-text" : f.kind === "table" ? "text-ac-muted" : "text-ac-text")}
                >
                  <span className="shrink-0 font-ac-mono text-[11px] text-ac-muted">{f.at.slice(11, 19)}</span>
                  <span className="min-w-0">{feedText(f)}</span>
                </button>
              </li>
            ))}
          </ol>
        </>
      )}
    </section>
  );
}
