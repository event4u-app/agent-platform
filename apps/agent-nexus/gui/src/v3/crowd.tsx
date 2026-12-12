/**
 * Crowd runs (road-to-a-crowd-that-asks-before-it-arrives 2.3, 2.4): replayed
 * visits aimed at a site the person named. The page lists the runs, shows a
 * running one live with a Stop button, and asks the question for a run that is
 * `asked`. The card is answered by the person only: Start and Decline appear
 * when the CLI says `canAnswer`, and nothing here lets an agent or a seat answer
 * it. Data and actions come in as props; nothing here starts anything itself.
 */

import type { ReactNode } from "react";
import { Power, Users } from "lucide-react";

import { cn } from "../lib/utils.js";
import { Button } from "../ui/Button.js";
import { t, tp, type TKey } from "../i18n/index.js";
import type { CrowdCardJson, CrowdGeneratorJson, CrowdTargetMachineJson, CrowdRunJson, CrowdState, CrowdTimingsJson, RampCardJson } from "../ipc.js";
import { PageBody } from "./pages.js";

/** Runs whose state changes by itself: the page reads them again every few seconds. */
export const crowdActive = (s: CrowdState): boolean => s === "starting" || s === "running" || s === "stopping";

/** A key built from a value the CLI sends; an unknown value falls back to `fallback`. */
const known = (key: string, fallback: TKey): TKey => (t(key as TKey) === key ? fallback : (key as TKey));

const classText = (cls: CrowdCardJson["targetClass"], entry?: string): string => {
  const name = t(known(`crowd.class.${cls}`, "crowd.class.unknown"));
  return entry ? t("crowd.class.entry", { class: name, entry }) : name;
};

/** The generator and timings rows: on the question card, and under a run that has started or ended. */
function CrowdRunFacts({ card }: { card: CrowdCardJson }) {
  return (
    <>
      {card.generator && (
        <Row label={t("crowd.generator.label")}>
          <span className={card.generator.holds > 0 ? "text-ac-warn-text" : undefined}>{generatorLine(card.generator)}</span>
        </Row>
      )}
      {card.targetMachine && (
        <Row label={t("crowd.target.label")}>
          <span className={card.targetMachine.holds > 0 ? "text-ac-warn-text" : undefined}>{targetMachineLine(card.targetMachine)}</span>
        </Row>
      )}
      {card.timings && (
        <Row label={t("crowd.timings.label")}>
          <span className={card.timings.held ? "text-ac-warn-text" : undefined}>{timingsLine(card.timings)}</span>
        </Row>
      )}
      {card.ramp && (
        <Row label={t("crowd.ramp.child.label")}>
          <span>{t("crowd.ramp.child.value", { id: card.ramp.id, step: card.ramp.step, rep: card.ramp.rep })}</span>
        </Row>
      )}
    </>
  );
}

function generatorLine(g: CrowdGeneratorJson): string {
  const readings = tp("crowd.generator.readings", g.samples);
  const room =
    g.room === "pending"
      ? t("crowd.generator.pending")
      : g.room === "not-recorded"
        ? t("crowd.generator.notRecorded")
        : g.room === "seen"
          ? t("crowd.generator.seen", { readings })
          : t("crowd.generator.notFullySeen", { readings });
  const holds = g.holds > 0 ? `; ${t("crowd.generator.holds", { holds: g.holds, samples: g.samples })}` : "";
  const missed = g.missed ? `; ${tp("crowd.generator.missed", g.missed)}` : "";
  return `${t("crowd.generator.machine", { room })}${holds}${missed}`;
}

function targetMachineLine(m: CrowdTargetMachineJson): string {
  if (m.room === "local") return t("crowd.target.local");
  if (m.room === "not-seen") return t("crowd.target.notSeen", { reason: t(`crowd.target.reason.${m.notSeen ?? "bad-reply"}`) });
  const readings = tp("crowd.generator.readings", m.samples);
  const room = m.room === "seen" ? t("crowd.generator.seen", { readings }) : t("crowd.generator.notFullySeen", { readings });
  const missed = m.missed
    ? `; ${tp("crowd.generator.missed", m.missed)}${m.notSeen ? ` ${t("crowd.target.last", { reason: t(`crowd.target.reason.${m.notSeen}`) })}` : ""}`
    : "";
  const holds = m.holds > 0 ? `; ${t("crowd.generator.holds", { holds: m.holds, samples: m.samples })}` : "";
  return `${t("crowd.target.over", { room })}${missed}${holds}`;
}

function timingsLine(x: CrowdTimingsJson): string {
  if (!x.shown) return t("crowd.timings.notShown");
  const line = t("crowd.timings.value", { visits: tp("crowd.timings.visits", x.visits), p50: x.p50Ms, p95: x.p95Ms });
  return x.held ? `${line} — ${t("crowd.timings.heldNote")}` : line;
}

/** "20 visitors at once for 5 minutes, about 6,000 requests": whole minutes in minutes, the rest in seconds. Pure. */
export function crowdSize(c: { visitors: number; seconds: number; estimatedRequests: number }): string {
  const span = c.seconds % 60 === 0 ? tp("crowd.span.minutes", c.seconds / 60) : tp("crowd.span.seconds", c.seconds);
  return t("crowd.size", { visitors: tp("crowd.visitors", c.visitors), span, requests: tp("crowd.requests", c.estimatedRequests) });
}

/** "5 minutes" / "90 seconds" for a planned run, from the run record. */
const planned = (r: CrowdRunJson): { visitors: number; seconds: number } => r.load.asRun ?? r.load.planned;

const clock = (sec: number): string => `${Math.floor(sec / 60)}m ${Math.floor(sec % 60)}s`;

/** Seconds a run has been going, from its start to `nowMs` (or its end). Pure. */
export function elapsedSeconds(r: CrowdRunJson, nowMs: number): number {
  const from = r.startedAt ? Date.parse(r.startedAt) : NaN;
  if (!Number.isFinite(from)) return 0;
  const to = r.endedAt ? Date.parse(r.endedAt) : nowMs;
  return Math.max(0, Math.floor(((Number.isFinite(to) ? to : nowMs) - from) / 1000));
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <>
      <dt className="text-ac-muted">{label}</dt>
      <dd className="min-w-0 break-words text-ac-text">{children}</dd>
    </>
  );
}

/** The question a run asks before it starts: every fact the person decides on. Buttons only when the CLI says it can be answered. */
export function CrowdCardView({ card, onAnswer }: { card: CrowdCardJson; onAnswer: (id: string, answer: "start" | "decline") => void }) {
  const refused = card.verdict.verdict === "refuse";
  const shares = card.shares === null ? t("crowd.shares.unknown") : card.shares.length === 0 ? t("crowd.shares.none") : card.shares.join(", ");
  return (
    <div role="group" aria-label={t("crowd.card.label")} className="mt-3 rounded-md border border-ac-line bg-ac-bg px-3 py-2.5 text-xs">
      <p className="mb-2 text-[13px] font-medium text-ac-text">{t("crowd.card.title")}</p>
      <dl className="grid grid-cols-[max-content_1fr] gap-x-3 gap-y-1">
        <Row label={t("crowd.card.target")}>
          <span className="font-ac-mono">{card.target}</span>
        </Row>
        <Row label={t("crowd.card.class")}>
          <span className={cn(card.targetClass === "production" || card.targetClass === "unknown" ? "text-ac-warn-text" : undefined)}>{classText(card.targetClass, card.entry)}</span>
        </Row>
        <Row label={t("crowd.card.shares")}>{shares}</Row>
        {card.environment && (
          <Row label={t("crowd.card.environment")}>
            {card.environment.confirmedAt === null
              ? t("crowd.environment.unconfirmed", { file: card.environment.file })
              : t("crowd.environment.confirmed", { file: card.environment.file, date: card.environment.confirmedAt.slice(0, 10) })}
          </Row>
        )}
        <Row label={t("crowd.card.size")}>{crowdSize(card)}</Row>
        <Row label={t("crowd.card.writes")}>
          {t("crowd.writes.none")}
          {card.writesChecked === false && <span className="mt-0.5 block text-ac-warn-text">{t("crowd.writes.unchecked")}</span>}
        </Row>
        <Row label={t("crowd.card.stops")}>
          <ul>
            {card.stops.map((s) => (
              <li key={s}>{t(known(`crowd.stop.${s}`, "crowd.stop.planned-end"))}</li>
            ))}
          </ul>
        </Row>
        <Row label={t("crowd.card.visit")}>
          <span className="font-ac-mono">{t("crowd.visit.value", { file: card.visit.file, sha: card.visit.sha.slice(0, 8) })}</span>
        </Row>
        <Row label={t("crowd.card.hosts")}>
          <ul className="font-ac-mono">
            {card.hosts.map((h) => (
              <li key={h}>{h}</li>
            ))}
          </ul>
          {card.extraHostsHonesty && <span className="mt-0.5 block text-ac-warn-text">{t("crowd.hosts.extraHttpOnly")}</span>}
        </Row>
        <CrowdRunFacts card={card} />
      </dl>
      <p className="mt-2 text-[11.5px] text-ac-muted">{t("crowd.honesty")}</p>
      {refused && <p className="mt-2 text-[12px] text-ac-warn-text">{t("crowd.refused", { reason: card.verdict.reason })}</p>}
      {!card.canAnswer && !refused && <p className="mt-2 text-[12px] text-ac-warn-text">{card.answerBlocked ? t("crowd.answerBlocked") : card.verdict.reason}</p>}
      {card.canAnswer && !refused && (
        <div className="mt-3 flex items-center gap-2">
          <Button variant="primary" size="sm" onClick={() => onAnswer(card.id, "start")}>
            {t("crowd.action.start")}
          </Button>
          <Button variant="secondary" size="sm" onClick={() => onAnswer(card.id, "decline")}>
            {t("crowd.action.decline")}
          </Button>
          <span className="ml-auto text-[11px] text-ac-muted">{t("crowd.answeredByYou")}</span>
        </div>
      )}
    </div>
  );
}

export interface CrowdPageProps {
  runs: readonly CrowdRunJson[] | null;
  cards: readonly CrowdCardJson[];
  /** Crowd runs are turned off: nothing is asked or started. */
  off: boolean;
  error?: string | null;
  /** A short, non-error note (the native dialog was not confirmed, so the card stays asked). */
  note?: string | null;
  /** The CLI has no `crowd` (older-cli.ts). */
  lacking?: boolean;
  nowMs: number;
  onAnswer: (id: string, answer: "start" | "decline") => void;
  onStop: (id: string) => void;
  onOff: () => void;
  onOn: () => void;
  /** The ramps `crowd ramp list` gave; absent until read (the section is not drawn yet). */
  rampCards?: readonly RampCardJson[];
  /** Ramps are switched on (the person turns them on from their own terminal). */
  rampsOn?: boolean;
  /** The CLI has `crowd` but no `crowd ramp` (older-cli.ts). */
  rampsLacking?: boolean;
  rampsError?: string | null;
  onRampDecline?: (id: string) => void;
  onRampOff?: () => void;
}

function RunRow({ r, card, nowMs, onAnswer, onStop }: { r: CrowdRunJson; card?: CrowdCardJson; nowMs: number; onAnswer: CrowdPageProps["onAnswer"]; onStop: CrowdPageProps["onStop"] }) {
  const size = planned(r);
  const span = size.seconds % 60 === 0 ? tp("crowd.span.minutes", size.seconds / 60) : tp("crowd.span.seconds", size.seconds);
  const active = crowdActive(r.state);
  return (
    <section data-crowd={r.id} data-state={r.state} aria-label={`${r.origin}${r.path}`} className="rounded-[10px] border border-ac-line bg-ac-panel px-4 py-3">
      <header className="flex items-start gap-3">
        <Users aria-hidden className="mt-0.5 size-4 shrink-0 text-ac-brand-text" />
        <div className="min-w-0 flex-1">
          <p className="truncate font-ac-mono text-[13px] text-ac-text">{`${r.origin}${r.path}`}</p>
          <p className="mt-1 truncate text-[11px] text-ac-muted">
            {classText(r.targetClass, r.entry)}
            {" · "}
            {t("crowd.run.summary", { visitors: tp("crowd.visitors", size.visitors), span })}
          </p>
          <p className="mt-1 text-[11.5px] text-ac-soft">
            {t(known(`crowd.state.${r.state}`, "crowd.state.asked"))}
            {r.state === "ended" && r.stopReason ? ` · ${t(known(`crowd.stopReason.${r.stopReason}`, "crowd.stopReason.stopped"))}` : ""}
            {active ? ` · ${t("crowd.run.elapsed", { elapsed: clock(elapsedSeconds(r, nowMs)), planned: clock(size.seconds) })}` : ""}
          </p>
        </div>
        {active && (
          <Button variant="danger" size="sm" onClick={() => onStop(r.id)}>
            {t(r.state === "stopping" ? "crowd.action.stopAgain" : "crowd.action.stop")}
          </Button>
        )}
      </header>
      {r.state === "asked" && card && <CrowdCardView card={card} onAnswer={onAnswer} />}
      {r.state !== "asked" && card && (card.generator || card.targetMachine || card.timings || card.ramp) && (
        <dl className="mt-2 grid grid-cols-[max-content_1fr] gap-x-3 gap-y-1 text-[12px]">
          <CrowdRunFacts card={card} />
        </dl>
      )}
    </section>
  );
}

const spanOf = (sec: number): string => (sec % 60 === 0 ? tp("crowd.span.minutes", sec / 60) : tp("crowd.span.seconds", sec));

const rampReason = (r: string): string => t(known(`crowd.ramp.reason.${r}`, "crowd.ramp.reason.unknown"));
const reasonPart = (r?: string): string => (r ? t("crowd.ramp.result.reason", { reason: rampReason(r) }) : "");

function rampResultLine(res: NonNullable<RampCardJson["result"]>): string {
  const visitors = tp("crowd.visitors", res.step);
  if (res.kind === "held") return t("crowd.ramp.result.held", { visitors });
  return t(known(`crowd.ramp.result.${res.kind}`, "crowd.ramp.result.void"), { visitors, reason: reasonPart(res.reason) });
}

function rampCurrentLine(c: NonNullable<RampCardJson["current"]>, blocked: boolean): string {
  const key = c.state === "asked" ? (blocked ? "blocked" : "waiting") : c.state === "starting" || c.state === "running" || c.state === "stopping" ? c.state : "other";
  return t(`crowd.ramp.cur.${key}` as TKey, { step: c.step, rep: c.rep });
}

/** One ramp: what it asks of the person, step by step. It starts nothing; Decline is the only button, and only when the CLI says it can end the ramp. */
export function RampCardView({ card, onDecline }: { card: RampCardJson; onDecline?: (id: string) => void }) {
  return (
    <section data-ramp={card.id} data-state={card.state} role="group" aria-label={t("crowd.ramp.label")} className="rounded-[10px] border border-ac-line bg-ac-panel px-4 py-3 text-xs">
      <header className="mb-2 flex items-start gap-3">
        <p className="min-w-0 flex-1 truncate text-[13px] font-medium text-ac-text">{t("crowd.ramp.title", { id: card.id })}</p>
        <span className="text-[11px] text-ac-soft">{t(known(`crowd.ramp.state.${card.state}`, "crowd.ramp.state.open"))}</span>
        {card.canDecline && onDecline && (
          <Button variant="secondary" size="sm" title={t("crowd.ramp.declineTip")} onClick={() => onDecline(card.id)}>
            {t("crowd.action.decline")}
          </Button>
        )}
      </header>
      <dl className="grid grid-cols-[max-content_1fr] gap-x-3 gap-y-1">
        <Row label={t("crowd.card.target")}>
          <span className="font-ac-mono">{card.target}</span>
        </Row>
        <Row label={t("crowd.card.class")}>
          <span className={cn(card.targetClass === "production" || card.targetClass === "unknown" ? "text-ac-warn-text" : undefined)}>{classText(card.targetClass, card.entry)}</span>
        </Row>
        <Row label={t("crowd.ramp.steps")}>{t("crowd.ramp.stepsValue", { steps: card.steps.join(", ") })}</Row>
        <Row label={t("crowd.ramp.total")}>{t("crowd.ramp.totalValue", { span: spanOf(card.totalSeconds), runs: card.runs })}</Row>
        <Row label={t("crowd.ramp.ceiling")}>{t("crowd.ramp.ceilingValue", { visitors: tp("crowd.visitors", card.ceiling.maxVisitors), span: spanOf(card.ceiling.maxSeconds) })}</Row>
        <Row label={t("crowd.card.visit")}>
          <span className="font-ac-mono">{t("crowd.visit.value", { file: card.visit.file, sha: card.visit.sha.slice(0, 8) })}</span>
        </Row>
        <Row label={t("crowd.ramp.hash")}>
          <span className="font-ac-mono">{card.hash.slice(0, 12)}</span>
        </Row>
        <Row label={t("crowd.ramp.separation")}>
          <span className={card.separation === "apart" ? undefined : "text-ac-warn-text"}>{t(known(`crowd.ramp.separation.${card.separation}`, "crowd.ramp.separation.not-proven"))}</span>
        </Row>
        {card.current && <Row label={t("crowd.ramp.current")}>{rampCurrentLine(card.current, !!card.answerBlocked)}</Row>}
        {card.result && <Row label={t("crowd.ramp.result")}>{rampResultLine(card.result)}</Row>}
      </dl>
      <ul className="mt-2 text-[12px] text-ac-text">
        {card.stepResults.map((r) => (
          <li key={r.step}>
            {t("crowd.ramp.step", { visitors: tp("crowd.visitors", r.step), result: `${t(known(`crowd.ramp.step.${r.result}`, "crowd.ramp.step.not-run"))}${reasonPart(r.reason)}` })}
          </li>
        ))}
      </ul>
      <p className="mt-2 text-[11.5px] text-ac-muted">{t("crowd.ramp.honesty")}</p>
    </section>
  );
}

/** The Ramps section: the switch's state, the ramps, and the way out. Ramps are turned on from the person's own terminal, never here. */
function RampsSection({ p }: { p: Pick<CrowdPageProps, "rampCards" | "rampsOn" | "rampsLacking" | "rampsError" | "onRampDecline" | "onRampOff"> }) {
  if (p.rampsLacking) return <p className="mb-3 text-[12px] text-ac-muted">{t("crowd.ramp.lacking")}</p>;
  if (p.rampsError) return <p role="alert" className="mb-3 text-[12px] text-ac-alert-text">{t("crowd.ramp.loadError", { error: p.rampsError })}</p>;
  if (!p.rampCards) return null;
  return (
    <div className="mb-4 flex flex-col gap-3" aria-label={t("crowd.ramp.section")} role="region">
      <div className="flex items-center gap-3">
        <h2 className="min-w-0 flex-1 text-[13px] font-medium text-ac-text">{t("crowd.ramp.section")}</h2>
        {p.rampsOn && p.onRampOff && (
          <Button variant="secondary" size="sm" title={t("crowd.ramp.turnOffTip")} onClick={p.onRampOff}>
            <Power /> {t("crowd.ramp.turnOff")}
          </Button>
        )}
      </div>
      {!p.rampsOn && <p className="text-[12px] text-ac-muted">{t("crowd.ramp.offNote")}</p>}
      {p.rampsOn && p.rampCards.length === 0 && <p className="text-[12px] text-ac-muted">{t("crowd.ramp.empty")}</p>}
      {p.rampCards.map((c) => (
        <RampCardView key={c.id} card={c} onDecline={p.onRampDecline} />
      ))}
    </div>
  );
}

export function CrowdPage({ runs, cards, off, error, note = null, lacking = false, nowMs, onAnswer, onStop, onOff, onOn, rampCards, rampsOn, rampsLacking, rampsError, onRampDecline, onRampOff }: CrowdPageProps) {
  const unfinished = (runs ?? []).filter((r) => crowdActive(r.state));
  const cardOf = (id: string) => cards.find((c) => c.id === id);
  return (
    <PageBody
      title={t("crowd.page.title")}
      sub={t("crowd.page.sub")}
      actions={
        lacking || off ? undefined : (
          <Button variant="secondary" size="sm" title={t("crowd.on.turnOffTip")} onClick={onOff}>
            <Power /> {t("crowd.on.turnOff")}
          </Button>
        )
      }
    >
      {lacking && <p className="py-8 text-center text-xs text-ac-muted">{t("crowd.page.lacking")}</p>}
      {error && (
        <p role="alert" className="mb-3 rounded-[10px] border border-ac-alert bg-ac-alert-tint px-3 py-2 text-[12px] text-ac-alert-text">
          {t("crowd.page.loadError", { error })}
        </p>
      )}
      {note && (
        <p role="status" className="mb-3 rounded-[10px] border border-ac-line bg-ac-panel px-3 py-2 text-[12px] text-ac-text">
          {note}
        </p>
      )}
      {off && !lacking && (
        <div className="mb-3 flex items-center gap-3 rounded-[10px] border border-ac-line bg-ac-panel px-4 py-3 text-[12px] text-ac-text">
          <span className="min-w-0 flex-1">{t("crowd.off.banner")}</span>
          {unfinished.map((r) => (
            <Button key={r.id} variant="danger" size="sm" title={`${r.origin}${r.path}`} onClick={() => onStop(r.id)}>
              {t("crowd.action.stopAgain")}
            </Button>
          ))}
          <Button variant="primary" size="sm" onClick={onOn}>
            {t("crowd.off.turnOn")}
          </Button>
        </div>
      )}
      {!lacking && <RampsSection p={{ rampCards, rampsOn, rampsLacking, rampsError, onRampDecline, onRampOff }} />}
      {runs === null && !error && <p className="py-8 text-center text-xs text-ac-muted">{t("crowd.page.loading")}</p>}
      {runs?.length === 0 && !lacking && <p className="py-8 text-center text-xs text-ac-muted">{t("crowd.page.empty")}</p>}
      <div className="flex flex-col gap-3">
        {runs?.map((r) => (
          <RunRow key={r.id} r={r} card={cardOf(r.id)} nowMs={nowMs} onAnswer={onAnswer} onStop={onStop} />
        ))}
      </div>
    </PageBody>
  );
}
