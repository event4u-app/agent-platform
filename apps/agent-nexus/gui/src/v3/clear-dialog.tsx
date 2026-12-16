/**
 * "Clear context" (road-to-a-window-that-keeps-its-conversation 3.3, 4.1, 4.4, F12): says what stays, what goes and what
 * is carried, with the pins and the cache, before anything is cleared. `ClearDialog` is the view; `ClearDialogHost` is
 * the one mounted in the session bar, which reads the plan, runs the clear and says when it was refused.
 */

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

import * as ipc from "../ipc.js";
import { t, tp } from "../i18n/index.js";
import { formatCacheLine, formatTokensK, type SessionCache } from "../transforms.js";
import { Button } from "../ui/Button.js";
import { Choice, Modal } from "./dialogs.js";
import { CheckBox, Label } from "./kit.js";
import { cacheIsCold, closeClearDialog, pinsWithFit, runClear, useChatHandle, useClearDialog } from "./clear-context.js";

/** What the dialog reads of the session. */
export interface ClearFacts {
  contextPct: number | null;
  contextTokens?: number | null;
  windowTokens?: number | null;
  cache?: SessionCache | null;
}

export type PlanState = { state: "loading" } | { state: "ready"; plan: ipc.CarryPlan } | { state: "failed"; reason: string }
  /** The CLI predates `carry` (older-cli.ts), and so its chat bridge predates `clear`: nothing a clear sent to it would do, so none is offered. */
  | { state: "lacking" };

/** "132k of 1000k tokens", or just the used tokens; null when nothing is known. Pure. */
export function tokensLine(f: Pick<ClearFacts, "contextTokens" | "windowTokens">): string | null {
  if (f.contextTokens == null) return null;
  return f.windowTokens ? t("clearctx.chip.tokens", { used: formatTokensK(f.contextTokens), window: formatTokensK(f.windowTokens) }) : t("clearctx.chip.tokensOnly", { used: formatTokensK(f.contextTokens) });
}

const STEP_CODES: readonly string[] = ["handoff.available", "handoff.no-agent-config", "handoff.not-claude", "handoff.unprobed", "handoff.no-folder", "note.available", "note.not-claude", "none.available"];

/** A ladder step's reason and cost in the current language, by the CLI's code; an unknown code keeps the CLI's English. Pure. */
export function stepWords(r: ipc.CarryStep): { reason: string; cost?: string } {
  if (!r.code || !STEP_CODES.includes(r.code)) return { reason: r.reason, ...(r.cost ? { cost: r.cost } : {}) };
  const cost = r.cost ? (r.code === "note.available" ? t("clearctx.code.note.available.cost") : r.cost) : undefined;
  return { reason: t(`clearctx.code.${r.code}.reason` as "clearctx.code.none.available.reason"), ...(cost ? { cost } : {}) };
}

export function ClearDialog({ facts, plan, terminal, busy, error, now = Date.now(), onConfirm, onClose }: { facts: ClearFacts; plan: PlanState; /** A hosted terminal session: no carry-over to choose, the terminal does the clear. */ terminal?: boolean; busy?: boolean; error?: string | null; now?: number; onConfirm: (kind: ipc.CarryKind) => void; onClose: () => void }) {
  const ladder = plan.state === "ready" ? plan.plan.ladder.filter((r) => r.kind !== "none") : [];
  const chosen = plan.state === "ready" && plan.plan.chosen !== "none" && ladder.some((r) => r.kind === plan.plan.chosen && r.available) ? plan.plan.chosen : (ladder.find((r) => r.available)?.kind ?? "none");
  const [picked, setPicked] = useState<ipc.CarryKind | null>(null);
  const [noCarry, setNoCarry] = useState(false);
  const kind: ipc.CarryKind = noCarry ? "none" : (picked ?? chosen);
  const pins = plan.state === "ready" ? pinsWithFit(plan.plan) : [];
  const gone = pins.filter((p) => p.missing);
  const noFit = pins.filter((p) => p.fits === false && !p.missing);
  const fitting = pins.filter((p) => p.fits !== false && !p.missing);
  const handoff = ladder.find((r) => r.kind === "handoff");
  const cold = cacheIsCold(facts.cache, now);
  const line = tokensLine(facts);
  return (
    <Modal
      title={t("clearctx.dialog.title")}
      kicker={t("clearctx.dialog.kicker")}
      sub={t("clearctx.dialog.sub")}
      width={560}
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t("dialogs.cancel")}
          </Button>
          {(terminal || plan.state !== "lacking") && (
            <Button variant="primary" disabled={busy || (!terminal && plan.state === "loading")} onClick={() => onConfirm(terminal ? "none" : kind)}>
              {busy ? t("clearctx.dialog.working") : t("clearctx.dialog.confirm")}
            </Button>
          )}
        </>
      }
    >
      <div className="space-y-3 text-[12.5px] text-ac-soft">
        <div data-clear-stays="">
          <Label>{t("clearctx.dialog.stays")}</Label>
          <p>{t("clearctx.dialog.staysBody")}</p>
        </div>
        <div data-clear-goes="">
          <Label>{t("clearctx.dialog.goes")}</Label>
          <p>{t("clearctx.dialog.goesBody")}</p>
        </div>

        {terminal ? (
          <p data-clear-terminal="" className="text-ac-muted">
            {t("clearctx.dialog.terminalNote")}
          </p>
        ) : (
          <div data-clear-carried="">
            <Label>{t("clearctx.dialog.carried")}</Label>
            {plan.state === "loading" && <p className="text-ac-muted">{t("clearctx.dialog.planLoading")}</p>}
            {plan.state === "lacking" && <p>{t("clearctx.dialog.carryLacking")}</p>}
            {plan.state === "failed" && <p className="text-ac-warn-text">{t("clearctx.dialog.planFailed", { reason: plan.reason })}</p>}
            {plan.state === "ready" && (
              <div role="radiogroup" aria-label={t("clearctx.dialog.carried")} className="flex flex-col gap-1.5">
                {ladder.map((r) => (
                  <Choice key={r.kind} on={!noCarry && kind === r.kind} disabled={!r.available || noCarry} title={t(`clearctx.kind.${r.kind}`)} detail={r.available ? [stepWords(r).reason, stepWords(r).cost].filter(Boolean).join(" · ") : t("clearctx.dialog.unavailable", { reason: stepWords(r).reason })} onPick={() => setPicked(r.kind)} />
                ))}
              </div>
            )}
            {/* AC6: without agent-config every action works; the note is the agent's. */}
            {plan.state === "ready" && !noCarry && kind === "note" && handoff?.available !== true && <p className="mt-1.5 text-ac-muted">{t("clearctx.dialog.agentWrites")}</p>}
            {plan.state !== "lacking" && (
              <div className="mt-2">
                <CheckBox checked={noCarry} onChange={() => setNoCarry((v) => !v)} label={t("clearctx.dialog.carryNone")}>
                  {t("clearctx.dialog.carryNone")}
                </CheckBox>
                {noCarry && <p className="ml-6 mt-0.5 text-[11.5px] text-ac-muted">{t("clearctx.dialog.carryNoneBody")}</p>}
              </div>
            )}
          </div>
        )}

        {!terminal && plan.state === "ready" && (
          <div data-clear-pins="">
            <Label>{t("clearctx.pins.title")}</Label>
            {pins.length === 0 ? (
              <p className="text-ac-muted">{t("clearctx.pins.none")}</p>
            ) : (
              <>
                <p>{t("clearctx.pins.summary", { count: fitting.length, used: fitting.reduce((n, p) => n + p.tokens, 0), budget: plan.plan.budget.tokens })}</p>
                {noFit.length + gone.length > 0 && (
                  <div role="alert" className="mt-1 text-ac-warn-text">
                    {[
                      { list: noFit, head: "clearctx.pins.noFit" as const, why: (p: ipc.CarryPin) => t("clearctx.pins.whyNoFit", { tokens: p.tokens }) },
                      { list: gone, head: "clearctx.pins.missing" as const, why: () => t("clearctx.pins.whyMissing") },
                    ].map((g) =>
                      g.list.length === 0 ? null : (
                        <div key={g.head}>
                          <p>{tp(g.head, g.list.length)}</p>
                          <ul className="ml-4 list-disc">
                            {g.list.map((p) => (
                              <li key={`${p.key}#${p.id}`}>{p.label ? t("clearctx.pins.itemWhy", { what: t("clearctx.pins.label", { label: p.label }), why: g.why(p) }) : g.why(p)}</li>
                            ))}
                          </ul>
                        </div>
                      ),
                    )}
                    <p className="text-ac-muted">{t("clearctx.pins.unpinHint")}</p>
                  </div>
                )}
              </>
            )}
          </div>
        )}

        <div data-clear-cache="" className="rounded-md border border-ac-line bg-ac-bg px-2.5 py-1.5 text-[12px]">
          {line && (
            <p>
              {t("clearctx.dialog.context")}: {facts.contextPct != null ? `${Math.round(facts.contextPct)}% · ` : ""}
              {line}
            </p>
          )}
          {facts.cache && formatCacheLine(facts.cache) && (
            <p>
              {t("clearctx.dialog.cache")}: {formatCacheLine(facts.cache)}
            </p>
          )}
          {facts.cache && (cold || facts.cache.state === "warm") && <p className="text-ac-muted">{cold ? t("clearctx.dialog.cacheCold") : t("clearctx.dialog.cacheWarm")}</p>}
        </div>
        {error && (
          <p role="alert" className="text-ac-alert-text">
            {error}
          </p>
        )}
      </div>
    </Modal>
  );
}

/** The layer the dialog goes into: the window shell its bar is in, so it carries the window's theme and sits over it. */
function layerOf(anchor: HTMLElement | null): HTMLElement {
  return (anchor?.closest("[data-v3-shell]") as HTMLElement | null) ?? document.body;
}

/**
 * The dialog of the session `s`, mounted once in its bar. Opens on `requestClearDialog(key)`. A chat clears over its bridge;
 * a hosted terminal session hands `onTerminal` the confirmed clear (`compact <key> --clear --confirmed`).
 */
export function ClearDialogHost({ s, onTerminal }: { s: ClearFacts & { key: string }; onTerminal?: (kind: "clear") => void }) {
  const open = useClearDialog() === s.key;
  const handle = useChatHandle(s.key);
  const anchor = useRef<HTMLSpanElement>(null);
  const [plan, setPlan] = useState<PlanState>({ state: "loading" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const terminal = !handle && !!onTerminal;

  useEffect(() => {
    if (!open) return;
    setError(null);
    setBusy(false);
    if (terminal) return;
    let live = true;
    setPlan({ state: "loading" });
    ipc.carryPlan(s.key).then(
      (p) => live && setPlan({ state: "ready", plan: p }),
      (e: unknown) => live && setPlan(e instanceof ipc.CliLacksCommand ? { state: "lacking" } : { state: "failed", reason: e instanceof Error ? e.message : String(e) }),
    );
    return () => {
      live = false;
    };
  }, [open, s.key, terminal]);

  const confirm = async (kind: ipc.CarryKind) => {
    if (terminal) {
      onTerminal?.("clear");
      return closeClearDialog();
    }
    if (!handle) return;
    setBusy(true);
    setError(null);
    try {
      const refused = await runClear(s.key, handle, kind);
      if (refused) return setError(refused);
      closeClearDialog();
    } catch (e) {
      setError(t("clearctx.dialog.failed", { reason: e instanceof Error ? e.message : String(e) }));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <span ref={anchor} hidden />
      {open && (handle || terminal) && createPortal(<ClearDialog facts={s} plan={plan} terminal={terminal} busy={busy} error={error} onConfirm={(k) => void confirm(k)} onClose={closeClearDialog} />, layerOf(anchor.current))}
    </>
  );
}
