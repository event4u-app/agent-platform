/**
 * An agent-config bracket ("arena", `/judge bracket`) drawn as a tournament:
 * the field — who is still in, who is out, by whom and why — the rounds with
 * their matches as the judges score them, and the engine's log. Hovering a
 * line traces its path through the rounds; clicking a line or a match opens
 * its detail beside the board. Everything shown comes from the bracket's own
 * files and the session's judge agents (see src/bracket.ts).
 */

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Ban, Crown, Eye, EyeOff, FileText, Gavel, Loader2, Pencil, Skull, Swords, X } from "lucide-react";

import { cn } from "../../lib/utils.js";
import { t, tp, type TKey } from "../../i18n/index.js";
import { duration } from "../kit.js";
import { Markdown } from "../markdown/Markdown.js";
import { arenaModel, arenaPace, changed, judgeOf, matchCard, matchPace, phaseLabel, reasonLabel, type ArenaModel, type ArenaPace, type LineCard, type MatchCard, type Standing, workLabel } from "./arena-model.js";
import { RUBRIC, total, type BracketMatch, type BracketView, type Criterion, type Verdict, type WorkflowAgent } from "./types.js";
import { exchangeEffects, exchangeSteps, exchangeVisible, stripOf, type ExchangeEffect } from "./exchange.js";
import { answerWords, attackWords, LineMatchText, MatchExchangePanel, useExchangeStep, verdictWithheld, type ReadExchange } from "./ExchangePanel.js";
import type { ArenaExchange } from "../../settings-store.js";
import { useArenaExchange } from "./use-arena-exchange.js";
import { useMotion } from "./use-motion.js";
import type { PetMotion } from "../../pet/model.js";
import { BoardFigure } from "./BoardFigure.js";
import { LINE_REACTION } from "./figures.js";
import { useBoardFigures } from "./use-board-figures.js";
import "./board.css";

export interface ArenaBoardProps {
  view: BracketView;
  /** Open an agent's transcript (a judge, a line writer, an appeal). */
  onAgent?: (agentId: string, title: string) => void;
  /** A line's full output file, for its detail. */
  readLine?: (line: string) => Promise<string>;
  /** One file of a match's recorded exchange, read when a flyout opens (run and session bound by the page). Absent: no exchange text. */
  readExchange?: ReadExchange;
  /** The session's workflow agents: when each judge ran, for the match flyout's progress. */
  agents?: readonly WorkflowAgent[];
  /** One agent's transcript, live and read-only: a match's judge shows in its flyout. */
  transcript?: (agentId: string) => ReactNode;
  /** Name the run or its decision; empty text clears it. Absent: the names show, without a pencil. */
  rename?: (field: "name" | "decision", text: string) => Promise<void>;
}

/** A clock that ticks while `on`, for elapsed and remaining times. */
function useNow(on: boolean, everyMs = 1000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!on) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), everyMs);
    return () => clearInterval(timer);
  }, [on, everyMs]);
  return now;
}

type Selected = { kind: "line"; id: string } | { kind: "match"; id: string } | null;

const STANDING: Record<Standing, { className: string }> = {
  champion: { className: "bg-ac-warn-tint text-ac-warn-text" },
  fighting: { className: "bg-ac-brand-tint text-ac-brand-text" },
  appealing: { className: "bg-ac-violet-tint text-ac-violet-text" },
  writing: { className: "bg-ac-info-tint text-ac-info-text" },
  alive: { className: "bg-ac-ok-tint text-ac-ok-text" },
  pending: { className: "bg-ac-raise text-ac-muted" },
  out: { className: "bg-ac-alert-tint text-ac-alert-text" },
  duplicate: { className: "bg-ac-raise text-ac-muted" },
  "no-output": { className: "bg-ac-raise text-ac-muted" },
};

const standingLabel = (standing: Standing) => t(`arena.standing.${standing}` as TKey);
const criterionLabel = (k: Criterion) => t(`arena.criterion.${k}` as TKey);

export function ArenaBoard({ view, onAgent, readLine, readExchange, agents, transcript, rename }: ArenaBoardProps) {
  const motion = useMotion();
  const exchange = useArenaExchange();
  const figure = useBoardFigures();
  const model = useMemo(() => arenaModel(view), [view]);
  const prev = useRef<ArenaModel | null>(null);
  const [fx, setFx] = useState<{ knockedOut: Set<string>; decided: Set<string> }>({ knockedOut: new Set(), decided: new Set() });
  useEffect(() => {
    const c = changed(prev.current, model);
    prev.current = model;
    if (!c.knockedOut.size && !c.decided.size) return;
    setFx(c);
    const timer = setTimeout(() => setFx({ knockedOut: new Set(), decided: new Set() }), 2200);
    return () => clearTimeout(timer);
  }, [model]);
  const [selected, setSelected] = useState<Selected>(null);
  const selectedMatch = selected?.kind === "match" ? view.matches.find((m) => m.id === selected.id) : undefined;
  const liveJudge = selectedMatch && transcript ? judgeOf(selectedMatch) : undefined;
  // One flyout (owner, 2026-11-26): an agent's transcript — a writer's, a judge's, an appeal's — opens in a
  // dark box in its lower part, never as a second column beside it. A match's judge opens there by itself.
  const [opened, setOpened] = useState<{ id: string; title: string } | null>(null);
  useEffect(() => setOpened(null), [selected?.kind, selected?.id]);
  const box = opened ?? (liveJudge && selectedMatch ? { id: liveJudge, title: t("arena.judge.title", { id: selectedMatch.id }) } : null);
  const boxLive = !!box && (agents ?? []).some((a) => a.agentId === box.id && a.state === "running");
  const openAgent = transcript ? (id: string, title: string) => setOpened({ id, title }) : onAgent;
  const now = useNow(!!selectedMatch && view.phase !== "done");
  const pace = useMemo(() => arenaPace(view, agents ?? [], now), [view, agents, now]);
  const [showOut, setShowOut] = useState(true);
  const [trace, setTrace] = useState<string | null>(null);
  const field = showOut ? model.lines : model.lines.filter((l) => l.standing !== "out" && l.standing !== "duplicate" && l.standing !== "no-output");
  const hidden = model.lines.length - field.length;

  return (
    <div className="ab-board flex min-h-0 min-w-0 flex-1" data-motion={motion}>
      <div className="min-w-0 flex-1 overflow-y-auto px-5 pb-8 pt-4">
        <Header view={view} model={model} rename={rename} />

        <section aria-label={t("arena.field.title")} className="mt-5">
          <div className="mb-2 flex items-center gap-2">
            <h3 className="text-[12px] font-semibold uppercase tracking-wide text-ac-muted">{t("arena.field.title")}</h3>
            <span className="text-[11.5px] text-ac-soft">
              {t("arena.field.count", { alive: model.alive, out: model.out })}
            </span>
            <button type="button" onClick={() => setShowOut((v) => !v)} className="ml-auto inline-flex h-6 items-center gap-1.5 rounded-md px-2 text-[11.5px] text-ac-soft hover:bg-ac-raise hover:text-ac-text" aria-pressed={!showOut}>
              {showOut ? <EyeOff className="size-3.5" /> : <Eye className="size-3.5" />}
              {showOut ? t("arena.field.hide") : t("arena.field.show", { count: hidden })}
            </button>
          </div>
          <div className="grid grid-cols-[repeat(auto-fill,minmax(176px,1fr))] gap-2.5">
            {field.map((c) => (
              <LineToken
                key={c.line.id}
                card={c}
                knocked={fx.knockedOut.has(c.line.id)}
                dim={!!trace && trace !== c.line.id}
                selected={selected?.kind === "line" && selected.id === c.line.id}
                onHover={setTrace}
                onOpen={() => setSelected({ kind: "line", id: c.line.id })}
                figure={figure}
                motion={motion}
              />
            ))}
          </div>
        </section>

        <section aria-label={t("arena.rounds.title")} className="mt-7">
          <h3 className="mb-2 text-[12px] font-semibold uppercase tracking-wide text-ac-muted">{t("arena.rounds.title")}</h3>
          {/* Room on every side: the ring around a picked match (a 1.5px shadow) is not cut by the scroll box. */}
          <div className="-mx-2 flex gap-3 overflow-x-auto px-2 pb-2 pt-0.5">
            {model.rounds.map((r) => (
              <div key={r.round} className="w-[232px] shrink-0">
                <div className={cn("mb-2 flex items-center gap-1.5 text-[11.5px] font-medium", r.current ? "text-ac-brand-text" : "text-ac-soft")}>
                  {r.current && view.phase !== "done" && <span className="ab-pulse inline-block size-1.5 rounded-full bg-ac-brand" />}
                  {t("arena.rounds.round", { n: r.round })}
                  <span className="text-ac-muted">· {r.matches.filter((m) => m.state === "decided" || m.state === "bye").length}/{r.matches.length}</span>
                </div>
                <div className="flex flex-col gap-2">
                  {r.matches.map((m) => (
                    <MatchTile
                      key={m.match.id}
                      card={m}
                      flash={fx.decided.has(m.match.id)}
                      exchange={exchange}
                      trace={trace}
                      selected={selected?.kind === "match" && selected.id === m.match.id}
                      onHover={setTrace}
                      onOpen={() => setSelected({ kind: "match", id: m.match.id })}
                    />
                  ))}
                </div>
              </div>
            ))}
            {!model.rounds.length && <p className="text-[12px] text-ac-muted">{t("arena.rounds.empty")}</p>}
          </div>
        </section>

        {!!view.log.length && (
          <section aria-label={t("arena.log.aria")} className="mt-7">
            <h3 className="mb-2 text-[12px] font-semibold uppercase tracking-wide text-ac-muted">{t("arena.log.title")}</h3>
            <ol className="overflow-hidden rounded-[10px] border border-ac-line bg-ac-panel">
              {[...view.log]
                .reverse()
                .slice(0, 14)
                .map((l, i) => (
                  <li key={`${view.log.length - i}:${l}`} className={cn("border-b border-ac-line px-3 py-1.5 font-ac-mono text-[11px] text-ac-soft last:border-b-0", i === 0 && "ab-enter text-ac-text")}>
                    {l}
                  </li>
                ))}
            </ol>
          </section>
        )}
      </div>

      {selected && (
        // A match with a judge, or any agent opened from the detail, makes the flyout wide (owner, 2026-11-26): the
        // facts on top, how far it is, and the agent's chat live in a dark box below — without leaving the board.
        <aside className={cn("flex shrink-0 flex-col border-l border-ac-line bg-ac-panel", box ? "w-[46%] min-w-[420px] max-w-[760px]" : "w-[400px]")} aria-label={t("arena.detail.aria")}>
          <div className="flex h-9 shrink-0 items-center gap-2 border-b border-ac-line px-3">
            <span className="min-w-0 flex-1 truncate text-[12.5px] font-medium text-ac-text">{selected.kind === "line" ? t("arena.detail.line", { id: selected.id }) : t("arena.detail.match", { id: selected.id })}</span>
            <button type="button" aria-label={t("arena.close")} onClick={() => setSelected(null)} className="inline-flex size-6 items-center justify-center rounded-md text-ac-muted hover:bg-ac-raise hover:text-ac-text">
              <X className="size-3.5" />
            </button>
          </div>
          {selectedMatch && <MatchProgress match={selectedMatch} pace={pace} agents={agents ?? []} nowMs={now} />}
          <div className={cn("overflow-y-auto p-3", box ? "max-h-[40%] shrink-0" : "min-h-0 flex-1")}>
            {selected.kind === "match" ? (
              <MatchDetail view={view} id={selected.id} exchange={exchange} readExchange={readExchange} onLine={(id) => setSelected({ kind: "line", id })} onAgent={liveJudge ? undefined : openAgent} />
            ) : (
              <LineDetail view={view} model={model} id={selected.id} exchange={exchange} readExchange={readExchange} onMatch={(id) => setSelected({ kind: "match", id })} onAgent={openAgent} readLine={readLine} />
            )}
          </div>
          {box && transcript && (
            <section aria-label={t("arena.chat.aria", { title: box.title })} data-agent-box="" className="mx-2 mb-2 flex min-h-0 flex-1 flex-col overflow-hidden rounded-[10px] border border-ac-line bg-ac-bg">
              <div className="flex h-8 shrink-0 items-center gap-1.5 border-b border-ac-line px-3 text-[11px] text-ac-muted">
                <Gavel className="size-3.5" aria-hidden />
                <span className="truncate font-medium text-ac-soft">{box.title}</span>
                {boxLive && <span className="ab-pulse inline-block size-1.5 shrink-0 rounded-full bg-ac-brand" aria-label={t("arena.board.live")} />}
                <span className="ml-auto shrink-0 font-ac-mono text-[11px]">{box.id}</span>
                {opened && (
                  <button type="button" aria-label={t("arena.chat.close")} onClick={() => setOpened(null)} className="inline-flex size-5 shrink-0 items-center justify-center rounded text-ac-muted hover:bg-ac-raise hover:text-ac-text">
                    <X className="size-3" />
                  </button>
                )}
              </div>
              <div className="flex min-h-0 flex-1 flex-col">{transcript(box.id)}</div>
            </section>
          )}
        </aside>
      )}
    </div>
  );
}

/**
 * A name you can change in place (owner, 2026-11-26): the text, a pencil beside it; Enter saves, Escape leaves
 * it. Plain text only — an agent may have written it.
 */
function EditableText({ value, label, max, rename, className, children }: { value: string; label: string; max: number; rename?: (text: string) => Promise<void>; className?: string; children?: ReactNode }) {
  const [draft, setDraft] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  if (draft === null)
    return (
      <span className={cn("group/edit inline-flex min-w-0 max-w-full items-center gap-1", className)}>
        <span className="truncate" title={value}>
          {children ?? value}
        </span>
        {rename && (
          <button type="button" aria-label={t("arena.rename.aria", { label })} onClick={() => (setDraft(value), setError(null))} className="inline-flex size-5 shrink-0 items-center justify-center rounded text-ac-muted opacity-0 hover:bg-ac-raise hover:text-ac-text focus-visible:opacity-100 group-hover/edit:opacity-100">
            <Pencil className="size-3" />
          </button>
        )}
      </span>
    );
  const save = () => {
    if (!rename) return;
    rename(draft.trim()).then(
      () => setDraft(null),
      (e: unknown) => setError(e instanceof Error ? e.message : String(e)),
    );
  };
  return (
    <span className="flex min-w-0 flex-1 flex-col gap-0.5">
      <input
        aria-label={label}
        autoFocus
        value={draft}
        maxLength={max}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") save();
          if (e.key === "Escape") setDraft(null);
        }}
        onBlur={() => setDraft(null)}
        placeholder={t("arena.edit.placeholder")}
        className="h-7 w-full min-w-0 rounded-md border border-ac-line2 bg-ac-bg px-2 text-[13px] text-ac-text outline-none focus:border-ac-brand"
      />
      {error && <span className="text-[11px] text-ac-alert-text">{error}</span>}
    </span>
  );
}

function Header({ view, model, rename }: { view: BracketView; model: ArenaModel; rename?: ArenaBoardProps["rename"] }) {
  const name = view.name ?? view.taskTitle ?? view.run;
  return (
    <header className={cn("relative overflow-hidden rounded-[10px] border border-ac-line bg-ac-panel px-4 py-3", view.phase === "done" && view.champion && "ab-champion")}>
      <div className="flex items-start gap-3">
        <span className={cn("mt-0.5 inline-flex size-8 shrink-0 items-center justify-center rounded-full", view.phase === "done" ? "bg-ac-warn-tint text-ac-warn-text" : "bg-ac-brand-tint text-ac-brand-text")}>
          {view.phase === "done" ? <Crown className="size-4" /> : <Swords className="size-4" />}
        </span>
        <div className="min-w-0 flex-1">
          <h2 className="flex min-w-0 text-[14px] font-semibold text-ac-text">
            <EditableText value={name} label={t("arena.name.label")} max={120} rename={rename && ((text) => rename("name", text))} />
          </h2>
          {view.taskTitle && view.taskTitle !== name && <p className="truncate text-[11.5px] text-ac-muted" title={view.taskTitle}>{view.taskTitle}</p>}
          {view.champion && view.decision && (
            <p className="mt-1 flex min-w-0 items-center gap-1.5 text-[12px] text-ac-soft">
              <span className="shrink-0 font-medium text-ac-warn-text">{t("arena.header.decided")}</span>
              <EditableText value={view.decision} label={t("arena.decision.label")} max={160} rename={rename && ((text) => rename("decision", text))} />
              <span className="shrink-0 rounded-full bg-ac-warn-tint px-1.5 font-ac-mono text-[11px] text-ac-warn-text">{view.champion}</span>
            </p>
          )}
          <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[11.5px] text-ac-soft">
            <span className="rounded-full bg-ac-raise px-2 py-0.5 font-ac-mono">{view.run}</span>
            {view.tier && <span className="rounded-full bg-ac-raise px-2 py-0.5">{t("arena.header.tier", { tier: view.tier })}</span>}
            <span className={cn("inline-flex items-center gap-1.5 rounded-full px-2 py-0.5", view.phase === "done" ? "bg-ac-warn-tint text-ac-warn-text" : "bg-ac-brand-tint text-ac-brand-text")}>
              {view.phase !== "done" && <span className="ab-pulse inline-block size-1.5 rounded-full bg-current" />}
              {phaseLabel(view)}
            </span>
          </div>
        </div>
        <div className="shrink-0 text-right">
          <div className="text-[22px] font-semibold leading-none tabular-nums text-ac-text">
            {model.alive}
            <span className="text-[13px] font-normal text-ac-muted"> / {model.total}</span>
          </div>
          <div className="mt-1 text-[11px] text-ac-muted">{t("arena.header.stillIn")}</div>
        </div>
      </div>
      {/* One segment per line, in the field's order: who is left at a glance. */}
      <div className="mt-3 flex h-1.5 gap-0.5" aria-hidden>
        {model.lines.map((c) => (
          <span
            key={c.line.id}
            className={cn(
              "flex-1 rounded-full",
              c.standing === "champion" ? "bg-ac-warn" : c.standing === "out" || c.standing === "duplicate" || c.standing === "no-output" ? "bg-ac-line" : c.standing === "fighting" ? "ab-pulse bg-ac-brand" : c.standing === "appealing" ? "bg-ac-violet" : "bg-ac-ok",
            )}
          />
        ))}
      </div>
    </header>
  );
}

function Cards({ n }: { n: number }) {
  if (!n) return null;
  return (
    <span className="inline-flex items-center" title={tp("arena.cards", n)}>
      {Array.from({ length: n }, (_, i) => (
        <span key={i} className="ab-card" />
      ))}
    </span>
  );
}

function LineToken({ card, knocked, dim, selected, onHover, onOpen, figure, motion }: { card: LineCard; knocked: boolean; dim: boolean; selected: boolean; onHover: (id: string | null) => void; onOpen: () => void; figure: string | null; motion: PetMotion }) {
  const { line, standing } = card;
  const out = standing === "out" || standing === "duplicate" || standing === "no-output";
  const s = STANDING[standing];
  const doing = line.appealing?.doing ?? line.writing?.doing;
  return (
    <button
      type="button"
      onClick={onOpen}
      onMouseEnter={() => onHover(line.id)}
      onMouseLeave={() => onHover(null)}
      onFocus={() => onHover(line.id)}
      onBlur={() => onHover(null)}
      className={cn(
        "relative flex min-h-[104px] flex-col rounded-[10px] border border-ac-line bg-ac-panel p-2.5 text-left outline-none transition-[opacity,transform] hover:-translate-y-px focus-visible:ring-2 focus-visible:ring-ac-brand",
        standing === "alive" && "ab-alive",
        (standing === "fighting" || standing === "appealing" || standing === "writing") && "ab-ring",
        standing === "champion" && "ab-champion",
        out && !knocked && "ab-out",
        knocked && "ab-knockout",
        dim && "ab-dim",
        selected && "ring-2 ring-ac-brand",
        standing === "no-output" && "border-dashed",
      )}
    >
      <div className="flex items-center gap-1.5">
        <BoardFigure sheet={figure} reaction={LINE_REACTION[standing]} motion={motion} />
        {standing === "champion" && <Crown className="size-3.5 text-ac-warn-text" />}
        <span className="font-ac-mono text-[13px] font-semibold text-ac-text">{line.id}</span>
        <Cards n={line.cards} />
        {card.out ? (
          <span className="ab-stamp ml-auto rounded px-1 text-[11px] font-bold uppercase">{t("arena.out.stamp", { round: card.out.round })}</span>
        ) : (
          <span className={cn("ml-auto rounded-full px-1.5 py-px text-[11px] font-medium", s.className)}>{standingLabel(standing)}</span>
        )}
      </div>
      <p className="mt-1 line-clamp-2 text-[11px] leading-snug text-ac-muted">{line.approach ?? (line.hasOutput ? t("arena.line.noApproach") : t("arena.line.noOutput"))}</p>
      <div className="mt-auto pt-1.5">
        {card.out ? (
          <p className="truncate text-[11px] text-ac-alert-text">
            {card.out.score ? t("arena.out.lostToScore", { by: card.out.by ?? "?", reason: reasonLabel(card.out.reason), score: card.out.score }) : t("arena.out.lostTo", { by: card.out.by ?? "?", reason: reasonLabel(card.out.reason) })}
          </p>
        ) : card.copyOf ? (
          <p className="truncate text-[11px] text-ac-muted">{t("arena.line.copyOf", { id: card.copyOf })}</p>
        ) : doing ? (
          <p className="truncate text-[11px] text-ac-soft">{doing}</p>
        ) : (
          <Record card={card} />
        )}
      </div>
      {card.out && <span className="ab-strike" />}
    </button>
  );
}

const resultWord = (won: boolean | null) => (won === null ? t("arena.record.open") : won ? t("arena.record.won") : t("arena.record.lost"));

function Record({ card }: { card: LineCard }) {
  if (!card.record.length) return <p className="text-[11px] text-ac-muted">{t("arena.record.none")}</p>;
  return (
    <div className="flex items-center gap-1" title={card.record.map((r) => t("arena.record.entry", { match: r.match, result: resultWord(r.won), vs: r.vs ?? t("arena.bye") })).join("\n")}>
      {card.record.map((r) => (
        <span key={r.match} className={cn("inline-flex h-4 min-w-4 items-center justify-center rounded px-0.5 text-[11px] font-bold", r.won === null ? "bg-ac-raise text-ac-muted" : r.won ? "bg-ac-ok-tint text-ac-ok-text" : "bg-ac-alert-tint text-ac-alert-text")}>
          {r.won === null ? "·" : r.won ? t("arena.record.w") : t("arena.record.l")}
        </span>
      ))}
      <span className="ml-1 text-[11px] tabular-nums text-ac-muted">
        {card.wins}–{card.losses}
      </span>
    </div>
  );
}

const STATE_CHIP: Record<MatchCard["state"], { className: string }> = {
  waiting: { className: "bg-ac-raise text-ac-muted" },
  judging: { className: "bg-ac-brand-tint text-ac-brand-text" },
  working: { className: "bg-ac-brand-tint text-ac-brand-text" },
  provisional: { className: "bg-ac-violet-tint text-ac-violet-text" },
  decided: { className: "bg-ac-ok-tint text-ac-ok-text" },
  bye: { className: "bg-ac-raise text-ac-muted" },
};

const APPEAL = ["open", "card", "declined", "corrected"];
const appealLabel = (a: string) => (APPEAL.includes(a) ? t(`arena.appeal.${a}` as TKey) : a);
const stateLabel = (card: MatchCard) => (card.state === "working" && card.match.working ? workLabel(card.match.working) : t(`arena.state.${card.state}` as TKey));

function MatchTile({ card, flash, exchange, trace, selected, onHover, onOpen }: { card: MatchCard; flash: boolean; exchange: ArenaExchange; trace: string | null; selected: boolean; onHover: (id: string | null) => void; onOpen: () => void }) {
  const m = card.match;
  const involved = !trace || m.a === trace || m.b === trace;
  const chip = STATE_CHIP[card.state];
  const shown = exchangeVisible(exchange, m);
  const effects = shown ? exchangeEffects(m) : [];
  const strip = shown ? stripOf(m) : null;
  return (
    <button
      type="button"
      onClick={onOpen}
      className={cn(
        "relative w-full rounded-[10px] border border-ac-line bg-ac-panel p-2 text-left outline-none focus-visible:ring-2 focus-visible:ring-ac-brand",
        (card.state === "judging" || card.state === "working") && "ab-ring",
        card.state === "provisional" && "ab-provisional",
        card.state === "waiting" && "border-dashed",
        flash && "ab-flash",
        !involved && "ab-dim",
        trace && involved && "ab-trace",
        selected && "ring-2 ring-ac-brand",
      )}
    >
      <div className="mb-1.5 flex items-center gap-1.5">
        <span className="font-ac-mono text-[11px] text-ac-muted">{m.id}</span>
        <span className={cn("inline-flex items-center gap-1 rounded-full px-1.5 py-px text-[11px] font-medium", chip.className)}>
          {(card.state === "judging" || card.state === "working") && <Loader2 className="size-2.5 animate-spin" />}
          {stateLabel(card)}
        </span>
        {m.appeal && <span className="ml-auto truncate text-[11px] text-ac-violet-text">{appealLabel(m.appeal)}</span>}
      </div>
      <Side id={m.a} total={card.totals?.a} winner={card.winner} fatal={card.verdict?.fatal.a} effects={effects.filter((e) => e.side === "a")} onHover={onHover} />
      <Side id={m.b} total={card.totals?.b} winner={card.winner} fatal={card.verdict?.fatal.b} effects={effects.filter((e) => e.side === "b")} onHover={onHover} />
      {strip && <StepStrip strip={strip} />}
      {(card.state === "judging" ? m.judging?.doing : card.state === "working" ? m.working?.doing : undefined) && <p className="mt-1 truncate text-[11px] text-ac-soft">{card.state === "judging" ? m.judging?.doing : m.working?.doing}</p>}
      {!!m.signals.length && (
        <div className="mt-1.5 flex flex-wrap gap-1">
          {m.signals.map((s) => (
            <span key={s} className="rounded-full bg-ac-warn-tint px-1.5 py-px text-[11px] text-ac-warn-text">
              {s}
            </span>
          ))}
        </div>
      )}
    </button>
  );
}

function Side({ id, total: points, winner, fatal, effects = [], onHover }: { id: string | null; total?: number; winner: string | null; fatal?: string; effects?: ExchangeEffect[]; onHover: (id: string | null) => void }) {
  if (!id) return <div className="flex h-6 items-center text-[11px] italic text-ac-muted">{t("arena.bye")}</div>;
  const won = winner === id;
  const lost = !!winner && !won;
  return (
    <div className={cn("relative flex h-6 items-center gap-2 rounded-md pl-2 pr-1", won && "bg-ac-ok-tint")} onMouseEnter={() => onHover(id)} onMouseLeave={() => onHover(null)}>
      {won && <span className="absolute inset-y-1 left-0 w-[3px] rounded-full bg-ac-ok" />}
      <span className={cn("w-10 shrink-0 font-ac-mono text-[11.5px] font-semibold", lost ? "text-ac-muted line-through decoration-ac-alert/60" : "text-ac-text")}>{id}</span>
      <span className="relative h-1.5 min-w-0 flex-1 overflow-hidden rounded-full bg-ac-raise">
        {points !== undefined && <span className={cn("ab-bar absolute inset-y-0 left-0 rounded-full", won ? "bg-ac-ok" : "bg-ac-muted")} style={{ width: `${points}%` }} />}
      </span>
      <span className={cn("w-9 shrink-0 text-right text-[11px] tabular-nums", won ? "font-semibold text-ac-ok-text" : "text-ac-soft")}>{points ?? "–"}</span>
      {fatal === "upheld" && <span className="rounded bg-ac-alert px-1 text-[11px] font-bold text-ac-on-color">{t("arena.fatal")}</span>}
      {fatal === "rebutted" && <span className="rounded border border-ac-line px-1 text-[11px] text-ac-muted line-through">{t("arena.fatal")}</span>}
      {effects.map((e) => (
        <EffectMark key={`${e.kind}:${e.file}`} effect={e} />
      ))}
    </div>
  );
}

function Facts({ rows }: { rows: [string, ReactNode][] }) {
  return (
    <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-[11.5px]">
      {rows.map(([k, v]) => (
        <div key={k} className="contents">
          <dt className="text-ac-muted">{k}</dt>
          <dd className="min-w-0 text-ac-text">{v}</dd>
        </div>
      ))}
    </dl>
  );
}

function Rubric({ v, a, b }: { v: Verdict; a: string; b: string }) {
  return (
    <div className="overflow-hidden rounded-[10px] border border-ac-line">
      <div className="grid grid-cols-[1fr_auto_auto] items-center gap-x-2 border-b border-ac-line bg-ac-raise px-2.5 py-1.5 text-[11px] font-medium text-ac-muted">
        <span>{t("arena.rubric.criterion")}</span>
        <span className="w-[86px] font-ac-mono">{a}</span>
        <span className="w-[86px] font-ac-mono">{b}</span>
      </div>
      {(Object.keys(RUBRIC) as Criterion[]).map((k) => (
        <div key={k} className="grid grid-cols-[1fr_auto_auto] items-center gap-x-2 border-b border-ac-line px-2.5 py-1.5 last:border-b-0">
          <span className="text-[11.5px] text-ac-soft">
            {criterionLabel(k)} <span className="text-ac-muted">({RUBRIC[k]})</span>
          </span>
          <Mini value={v.a[k]} better={v.a[k] > v.b[k]} />
          <Mini value={v.b[k]} better={v.b[k] > v.a[k]} />
        </div>
      ))}
      <div className="grid grid-cols-[1fr_auto_auto] items-center gap-x-2 bg-ac-raise px-2.5 py-1.5 text-[11.5px] font-semibold">
        <span className="text-ac-text">{t("arena.rubric.points")}</span>
        <span className="w-[86px] tabular-nums">{total(v.a)}</span>
        <span className="w-[86px] tabular-nums">{total(v.b)}</span>
      </div>
    </div>
  );
}

function Mini({ value, better }: { value: number; better: boolean }) {
  return (
    <span className="flex w-[86px] items-center gap-1.5">
      <span className="relative h-1.5 flex-1 overflow-hidden rounded-full bg-ac-raise">
        <span className={cn("ab-bar absolute inset-y-0 left-0 rounded-full", better ? "bg-ac-ok" : "bg-ac-muted")} style={{ width: `${value * 10}%` }} />
      </span>
      <span className={cn("w-6 text-right text-[11px] tabular-nums", better ? "text-ac-ok-text" : "text-ac-soft")}>{value}</span>
    </span>
  );
}

const FX_ICON = { hit: Swords, struck: Ban, knockout: Skull } as const;
const FX_TONE = { hit: "text-ac-warn-text", struck: "text-ac-muted", knockout: "text-ac-alert-text" } as const;

/** What a recorded file called for, named by the file or field that caused it (nothing is drawn from timing). */
export const effectCause = (e: ExchangeEffect): string => (e.kind === "hit" ? tp("arena.fx.hit", e.count ?? 0, { file: e.file }) : t(e.kind === "struck" ? "arena.fx.struck" : "arena.fx.knockout", { file: e.file, field: e.field ?? "" }));

function EffectMark({ effect }: { effect: ExchangeEffect }) {
  const Icon = FX_ICON[effect.kind];
  const cause = effectCause(effect);
  return (
    <span role="img" aria-label={cause} title={cause} data-effect={effect.kind} data-cause={effect.field ? `${effect.file}#${effect.field}` : effect.file} className={cn("ab-fx inline-flex shrink-0 items-center", `ab-fx-${effect.kind}`, FX_TONE[effect.kind])}>
      <Icon className="size-3.5" aria-hidden />
    </span>
  );
}

/** Attack → Defence → Verdict, with what each file counted. A step whose file the run did not write shows its name only. */
function StepStrip({ strip }: { strip: NonNullable<ReturnType<typeof stripOf>> }) {
  const steps = [
    { id: "attack", label: t("arena.strip.attack"), words: attackWords(strip.attack) },
    { id: "defence", label: t("arena.strip.defence"), words: answerWords(strip.defence) },
    { id: "verdict", label: t("arena.strip.verdict"), words: null as string | null, done: strip.verdict },
  ];
  return (
    <div role="group" aria-label={t("arena.strip.aria")} data-strip="" className="mt-1.5 flex flex-wrap items-baseline gap-x-1 gap-y-0.5 text-[11px] text-ac-soft">
      {steps.map((st, i) => (
        <span key={st.id} data-step={st.id} data-done={st.words !== null || ("done" in st && st.done) ? "true" : "false"} className="inline-flex items-baseline gap-1">
          {i > 0 && <span aria-hidden className="text-ac-faint">→</span>}
          <span className="font-medium text-ac-text">{st.label}</span>
          {st.words && <span data-count={st.id}>{st.words}</span>}
        </span>
      ))}
    </div>
  );
}

function AgentButton({ id, title, onAgent, children }: { id?: string; title: string; onAgent?: (agentId: string, title: string) => void; children: ReactNode }) {
  if (!id || !onAgent) return null;
  return (
    <button type="button" onClick={() => onAgent(id, title)} className="inline-flex h-7 items-center gap-1.5 rounded-md border border-ac-line px-2 text-[11.5px] text-ac-soft hover:bg-ac-raise hover:text-ac-text">
      {children}
    </button>
  );
}

function MatchDetail({ view, id, exchange, readExchange, onLine, onAgent }: { view: BracketView; id: string; exchange: ArenaExchange; readExchange?: ReadExchange; onLine: (id: string) => void; onAgent?: (agentId: string, title: string) => void }) {
  const m = view.matches.find((x) => x.id === id);
  const [step, setStep] = useExchangeStep(id);
  const steps = useMemo(() => (m ? exchangeSteps(m) : []), [m]);
  if (!m) return <p className="text-[12px] text-ac-muted">{t("arena.match.gone")}</p>;
  const shown = exchangeVisible(exchange, m);
  // While the person steps through the files and has not reached verdict.json, nothing the verdict carries shows.
  const withheld = shown && verdictWithheld(steps, step);
  const full = matchCard(m);
  const c = withheld ? { ...full, winner: null, margin: null, verdict: null } : full;
  const judge = m.report?.agentId ?? m.provisional?.agentId ?? m.judging?.agentId;
  const critique = withheld ? undefined : (m.report?.critique ?? c.verdict?.critique);
  const checks = withheld ? undefined : (m.report?.checks ?? c.verdict?.checks);
  const lineChip = (l: string | null) =>
    l ? (
      <button type="button" onClick={() => onLine(l)} className={cn("rounded-md px-1.5 font-ac-mono font-semibold hover:bg-ac-raise", c.winner === l ? "text-ac-ok-text" : "text-ac-text")}>
        {l}
      </button>
    ) : (
      <span className="italic text-ac-muted">{t("arena.bye")}</span>
    );
  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center gap-2 text-[13px]">
        {lineChip(m.a)}
        <span className="text-ac-muted">{t("arena.match.vs")}</span>
        {lineChip(m.b)}
        <span className={cn("ml-auto rounded-full px-1.5 py-px text-[11px] font-medium", STATE_CHIP[c.state].className)}>{stateLabel(c)}</span>
      </div>
      {c.provisional && <p className="rounded-md bg-ac-violet-tint px-2 py-1.5 text-[11.5px] text-ac-violet-text">{t("arena.match.provisionalNote")}</p>}
      {shown && <MatchExchangePanel match={m} read={readExchange} step={step} onStep={setStep} />}
      {withheld ? <p className="text-[12px] text-ac-muted" data-verdict-withheld="">{t("arena.step.verdictLater")}</p> : c.verdict && m.a && m.b ? <Rubric v={c.verdict} a={m.a} b={m.b} /> : <p className="text-[12px] text-ac-muted">{c.state === "judging" ? (m.judging?.doing ? t("arena.match.judgingNow", { doing: m.judging.doing }) : t("arena.match.judgingPlain")) : c.state === "working" && m.working ? (m.working.doing ? t("arena.match.workingNow", { what: workLabel(m.working), doing: m.working.doing }) : `${workLabel(m.working)}.`) : t("arena.match.notJudged")}</p>}
      <Facts
        rows={[
          ...(c.winner ? ([[t("arena.match.winner"), <span className="font-ac-mono font-semibold text-ac-ok-text">{c.winner}</span>]] as [string, ReactNode][]) : []),
          ...(c.margin !== null ? ([[t("arena.match.margin"), tp("arena.match.points", c.margin)]] as [string, ReactNode][]) : []),
          ...(c.verdict ? ([[t("arena.match.fatal"), `${m.a}: ${c.verdict.fatal.a} · ${m.b}: ${c.verdict.fatal.b}`], [t("arena.match.judgePick"), c.verdict.pick === "a" ? m.a : m.b]] as [string, ReactNode][]) : []),
          ...(c.verdict?.seat?.family ? ([[t("arena.match.seat"), [c.verdict.seat.family, c.verdict.seat.billing].filter(Boolean).join(" · ")]] as [string, ReactNode][]) : []),
          ...(m.appeal && !withheld ? ([[t("arena.match.appeal"), appealLabel(m.appeal)]] as [string, ReactNode][]) : []),
          ...(m.jury?.outcome && !withheld ? ([[t("arena.match.jury"), `${m.jury.outcome}${m.jury.reason ? ` — ${m.jury.reason}` : ""}`]] as [string, ReactNode][]) : []),
        ]}
      />
      {!![...m.notes, ...(m.provisional?.notes ?? [])].length && (
        <ul className="flex flex-col gap-1">
          {[...m.notes, ...(m.provisional?.notes ?? [])].map((n) => (
            <li key={n} className="rounded-md bg-ac-raise px-2 py-1 text-[11px] text-ac-soft">
              {n}
            </li>
          ))}
        </ul>
      )}
      {!!m.signals.length && (
        <div className="flex flex-wrap gap-1">
          {m.signals.map((s) => (
            <span key={s} className="rounded-full bg-ac-warn-tint px-2 py-0.5 text-[11px] text-ac-warn-text">
              {s}
            </span>
          ))}
        </div>
      )}
      {checks && (
        <div>
          <h4 className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-ac-muted">{t("arena.match.checks")}</h4>
          <p className="whitespace-pre-wrap rounded-md bg-ac-raise px-2 py-1.5 font-ac-mono text-[11px] text-ac-soft">{checks}</p>
        </div>
      )}
      {critique && (
        <div>
          <h4 className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-ac-muted">{t("arena.match.critique")}</h4>
          <Markdown source={critique} className="text-[12px]" />
        </div>
      )}
      <div className="flex flex-wrap gap-2">
        <AgentButton id={judge} title={t("arena.judge.title", { id: m.id })} onAgent={onAgent}>
          <Gavel className="size-3.5" />
          {t("arena.match.judgeTranscript")}
        </AgentButton>
      </div>
    </div>
  );
}

function LineDetail({ view, model, id, exchange, readExchange, onMatch, onAgent, readLine }: { view: BracketView; model: ArenaModel; id: string; exchange: ArenaExchange; readExchange?: ReadExchange; onMatch: (id: string) => void; onAgent?: (agentId: string, title: string) => void; readLine?: (line: string) => Promise<string> }) {
  const card = model.lines.find((l) => l.line.id === id);
  const [output, setOutput] = useState<{ text?: string; error?: string; loading?: boolean } | null>(null);
  useEffect(() => setOutput(null), [id]);
  if (!card) return <p className="text-[12px] text-ac-muted">{t("arena.line.gone")}</p>;
  const { line } = card;
  const s = STANDING[card.standing];
  const load = () => {
    if (!readLine) return;
    setOutput({ loading: true });
    readLine(line.id).then(
      (text) => setOutput({ text }),
      (e: unknown) => setOutput({ error: e instanceof Error ? e.message : String(e) }),
    );
  };
  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center gap-2">
        <span className="font-ac-mono text-[15px] font-semibold text-ac-text">{line.id}</span>
        <Cards n={line.cards} />
        <span className={cn("ml-auto rounded-full px-1.5 py-px text-[11px] font-medium", s.className)}>{standingLabel(card.standing)}</span>
      </div>
      {line.approach && <p className="rounded-md bg-ac-raise px-2 py-1.5 text-[12px] text-ac-soft">{line.approach}</p>}
      {card.out && (
        <p className="rounded-md bg-ac-alert-tint px-2 py-1.5 text-[11.5px] text-ac-alert-text">
          {card.out.score
            ? t("arena.line.outInScore", { round: card.out.round, match: card.out.match, by: card.out.by ?? "?", reason: reasonLabel(card.out.reason), score: card.out.score })
            : t("arena.line.outIn", { round: card.out.round, match: card.out.match, by: card.out.by ?? "?", reason: reasonLabel(card.out.reason) })}
        </p>
      )}
      <Facts
        rows={[
          [t("arena.line.record"), t("arena.line.recordValue", { wins: card.wins, losses: card.losses })],
          [t("arena.line.cards"), String(line.cards)],
          ...(line.lostTo.length ? ([[t("arena.line.lostTo"), line.lostTo.join(", ")]] as [string, ReactNode][]) : []),
          ...(line.lineage !== line.id ? ([[t("arena.line.lineage"), line.lineage]] as [string, ReactNode][]) : []),
        ]}
      />
      {!!card.record.length && (
        <div className="flex flex-col gap-1">
          {card.record.map((r) => {
            const m = view.matches.find((x) => x.id === r.match);
            return (
              <div key={r.match} className="flex flex-col">
                <button type="button" onClick={() => onMatch(r.match)} className="flex h-7 items-center gap-2 rounded-md px-2 text-left text-[11.5px] hover:bg-ac-raise">
                  <span className="font-ac-mono text-ac-muted">{r.match}</span>
                  <span className={cn("rounded px-1 text-[11px] font-bold", r.won === null ? "bg-ac-raise text-ac-muted" : r.won ? "bg-ac-ok-tint text-ac-ok-text" : "bg-ac-alert-tint text-ac-alert-text")}>{resultWord(r.won)}</span>
                  <span className="text-ac-soft">{t("arena.match.vs")} {r.vs ?? t("arena.bye")}</span>
                </button>
                {m && exchangeVisible(exchange, m) && <LineMatchText key={`${line.id}:${m.id}`} match={m} side={m.a === line.id ? "a" : "b"} read={readExchange} />}
              </div>
            );
          })}
        </div>
      )}
      {line.rationale && (
        <div>
          <h4 className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-ac-muted">{t("arena.line.case")}</h4>
          <Markdown source={line.rationale} className="text-[12px]" />
        </div>
      )}
      <div className="flex flex-wrap gap-2">
        {line.hasOutput && readLine && (
          <button type="button" onClick={load} className="inline-flex h-7 items-center gap-1.5 rounded-md border border-ac-line px-2 text-[11.5px] text-ac-soft hover:bg-ac-raise hover:text-ac-text">
            <FileText className="size-3.5" />
            {t("arena.line.fullOutput")}
          </button>
        )}
        <AgentButton id={line.writing?.agentId} title={t("arena.line.writingTitle", { id: line.id })} onAgent={onAgent}>
          {t("arena.line.writerTranscript")}
        </AgentButton>
        <AgentButton id={line.appealing?.agentId} title={t("arena.line.appealTitle", { id: line.id })} onAgent={onAgent}>
          {t("arena.line.appealTranscript")}
        </AgentButton>
      </div>
      {output?.loading && <p className="text-[12px] text-ac-muted">{t("arena.line.reading", { path: `${view.dir}/lines/${line.id}.md` })}</p>}
      {output?.error && <p className="text-[12px] text-ac-alert-text">{output.error}</p>}
      {output?.text && <Markdown source={output.text} className="text-[12px]" />}
    </div>
  );
}

/** A thin progress bar; `null` draws an indeterminate one (running, no pace known yet). */
function Bar({ ratio, tone, label }: { ratio: number | null; tone: "brand" | "ok" | "muted"; label: string }) {
  return (
    <span role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={ratio === null ? undefined : Math.round(ratio * 100)} className="relative block h-1.5 w-full overflow-hidden rounded-full bg-ac-raise">
      {ratio === null ? (
        <span className="ab-pulse absolute inset-y-0 left-0 w-1/3 rounded-full bg-ac-brand opacity-60" />
      ) : (
        <span className={cn("absolute inset-y-0 left-0 rounded-full transition-[width] duration-700", tone === "ok" ? "bg-ac-ok" : tone === "brand" ? "bg-ac-brand" : "bg-ac-muted")} style={{ width: `${Math.max(2, ratio * 100)}%` }} />
      )}
    </span>
  );
}

/**
 * How far the open match and the whole arena are (owner, 2026-11-26): the match's judge against the arena's typical
 * judge run, and the matches decided against the ones still to come, with a rough end time. Before any judge is
 * done there is no pace to go by, so no time is guessed.
 */
function MatchProgress({ match, pace, agents, nowMs }: { match: BracketMatch; pace: ArenaPace; agents: readonly WorkflowAgent[]; nowMs: number }) {
  const card = matchCard(match);
  const mp = matchPace(match, agents, pace.typicalMs, nowMs);
  const total = pace.decided + pace.left;
  const arenaRatio = total ? pace.decided / total : 1;
  const matchLine =
    card.state === "bye"
      ? t("arena.progress.bye")
      : card.state === "waiting"
        ? t("arena.progress.waiting")
        : mp.running
          ? [mp.elapsedMs !== null && t("arena.progress.running", { time: duration(mp.elapsedMs) }), mp.leftMs !== null ? (mp.leftMs > 0 ? t("arena.progress.left", { time: duration(mp.leftMs) }) : t("arena.progress.longer")) : pace.typicalMs === null && t("arena.progress.noPace")].filter(Boolean).join(" · ")
          : [card.provisional ? t("arena.progress.verdictIn") : t("arena.progress.decided"), mp.elapsedMs !== null && t("arena.progress.judgedIn", { time: duration(mp.elapsedMs) })].filter(Boolean).join(" · ");
  return (
    <div data-match-progress="" className="flex shrink-0 flex-col gap-2.5 border-b border-ac-line px-3 py-2.5">
      <div className="flex flex-col gap-1">
        <div className="flex items-center gap-2 text-[11px]">
          <span className="font-medium text-ac-soft">{t("arena.progress.match")}</span>
          <span className="ml-auto truncate text-ac-muted">{matchLine}</span>
        </div>
        <Bar label={t("arena.progress.matchBar", { id: match.id })} ratio={card.state === "bye" || card.state === "waiting" ? 0 : mp.ratio} tone={mp.running ? "brand" : "ok"} />
        {mp.running && mp.doing && (
          <span className="truncate font-ac-mono text-[11px] text-ac-soft" title={t("arena.progress.now", { doing: mp.doing })}>
            {mp.doing}
          </span>
        )}
      </div>
      <div className="flex flex-col gap-1">
        <div className="flex items-center gap-2 text-[11px]">
          <span className="font-medium text-ac-soft">{t("arena.progress.arena")}</span>
          <span className="text-ac-muted">
            {tp(pace.left ? "arena.progress.decidedOfAtLeast" : "arena.progress.decidedOf", total, { decided: pace.decided })}
          </span>
          <span className="ml-auto text-ac-muted">{pace.left === 0 ? t("arena.progress.done") : pace.etaMs !== null ? t("arena.progress.eta", { time: duration(pace.etaMs) }) : t("arena.progress.etaUnknown")}</span>
        </div>
        <Bar label={t("arena.progress.arenaBar")} ratio={arenaRatio} tone={pace.left === 0 ? "ok" : "brand"} />
      </div>
    </div>
  );
}
