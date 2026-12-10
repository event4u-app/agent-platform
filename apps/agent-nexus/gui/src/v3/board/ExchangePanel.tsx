/**
 * A match's recorded exchange in the flyouts (boards-that-show-what-the-run-recorded 2.4, 2.5): the attacks each
 * side took with the answer to each, the judge's FATAL ruling at the side, the checks, and the original against
 * the revised text. The text is read only when a flyout opens (never while the board polls), lives in this
 * component's state and is gone when it closes — Nexus keeps no copy.
 */

import { useEffect, useRef, useState } from "react";

import { cn } from "../../lib/utils.js";
import { t, tp, type TKey } from "../../i18n/index.js";
import { DiffLines } from "../chat.js";
import { lineDiff, parseAnswers, parseAttacks, sideFiles } from "./exchange.js";
import type { BracketMatch, ExchangeFileName, Fatal, Severity } from "./types.js";

/** Reads one file of the match's exchange (run and session already bound). null: the file is not there. */
export type ReadExchange = (matchId: string, name: ExchangeFileName) => Promise<string | null>;

type Texts = { loading: boolean; error?: TKey; text: Partial<Record<ExchangeFileName, string | null>> };

/** The reader's failure code (`too-large`, `refused`, `io`) as a translated message; anything else is the generic one — the backend's own text is never shown. */
function readErrorKey(e: unknown): TKey {
  const code = (e instanceof Error ? e.message : String(e)).trim();
  if (code === "too-large") return "arena.ex.readFailed.tooLarge";
  if (code === "refused") return "arena.ex.readFailed.refused";
  if (code === "io") return "arena.ex.readFailed.io";
  return "arena.ex.readFailed";
}

/**
 * Reads `names` once when `on` turns true or the match or the set of present files changes — never because the
 * caller re-rendered with a new `read` or a new view. Clears the text when `on` turns false or the host unmounts.
 */
function useExchangeText(read: ReadExchange | undefined, matchId: string, names: readonly ExchangeFileName[], on: boolean, stamp = ""): Texts {
  const readRef = useRef(read);
  readRef.current = read;
  // `stamp` is the files' modification times: agent-config rewrites revised-<side>.md in place, so the names alone do not change.
  const key = `${matchId}\u0000${names.join("\u0000")}\u0000${stamp}`;
  const [state, setState] = useState<Texts>({ loading: false, text: {} });
  useEffect(() => {
    const go = readRef.current;
    if (!on || !go || !names.length) {
      setState({ loading: false, text: {} });
      return;
    }
    let alive = true;
    setState({ loading: true, text: {} });
    void Promise.all(names.map((n) => go(matchId, n).then((v) => [n, v] as const))).then(
      (pairs) => alive && setState({ loading: false, text: Object.fromEntries(pairs) }),
      (e: unknown) => alive && setState({ loading: false, text: {}, error: readErrorKey(e) }),
    );
    return () => {
      alive = false;
      setState({ loading: false, text: {} });
    };
    // `names` is covered by `key`; `read` is read through the ref on purpose.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, on]);
  return state;
}

const SEV_TONE: Record<Severity, string> = { FATAL: "bg-ac-alert text-ac-on-color", MAJOR: "bg-ac-warn-tint text-ac-warn-text", MINOR: "bg-ac-raise text-ac-soft" };

/** Text with nothing in it as far as the run recorded: empty, or the word the engine writes for no output. */
const blank = (text: string | null | undefined): boolean => !text || !text.trim() || /^\s*NO OUTPUT\s*$/i.test(text);

function RawBox({ text }: { text: string }) {
  return (
    <div>
      <p className="mb-0.5 text-[11px] text-ac-muted">{t("arena.ex.raw")}</p>
      <pre className="max-h-40 overflow-auto whitespace-pre-wrap rounded-md bg-ac-raise px-2 py-1.5 font-ac-mono text-[11px] text-ac-soft">{text}</pre>
    </div>
  );
}

function Revision({ before, after, differs }: { before: string; after: string; differs: boolean | null }) {
  const hunks = differs === false ? [] : lineDiff(before, after);
  if (!hunks.length) return <p className="text-[11.5px] text-ac-muted">{t("arena.ex.unchanged")}</p>;
  return (
    <div className="max-h-56 overflow-auto rounded-md border border-ac-line bg-ac-bg py-1" data-exchange-diff="">
      <DiffLines hunks={hunks} />
    </div>
  );
}

function SideExchangeView({ match, side, texts }: { match: BracketMatch; side: "a" | "b"; texts: Texts }) {
  const ex = match.exchange![side];
  const id = (side === "a" ? match.a : match.b) ?? side.toUpperCase();
  const names = sideFiles(side);
  const ruling: Fatal | null = match.verdict ? match.verdict.fatal[side] : null;
  const attacksText = texts.text[names.attacks];
  const defenceText = texts.text[names.defence];
  const attacks = typeof attacksText === "string" ? parseAttacks(attacksText) : [];
  const answers = typeof defenceText === "string" ? parseAnswers(defenceText) : new Map();
  const checks = texts.text[names.checks];
  const before = texts.text[names.original];
  const after = texts.text[names.revised];
  return (
    <section aria-label={t("arena.ex.side", { side: side.toUpperCase(), id })} data-exchange-side={side} className="flex flex-col gap-2 rounded-[10px] border border-ac-line p-2">
      <div className="flex items-center gap-2">
        <h4 className="font-ac-mono text-[12px] font-semibold text-ac-text">{t("arena.ex.side", { side: side.toUpperCase(), id })}</h4>
        {/* The judge records one ruling per side, so it is shown here and never beside one attack. */}
        {ruling && (
          <span data-ruling={ruling} className={cn("ml-auto rounded px-1.5 py-px text-[11px] font-medium", ruling === "upheld" ? "bg-ac-alert text-ac-on-color" : "bg-ac-raise text-ac-soft")}>
            {t("arena.ex.ruling", { ruling: t(`arena.ex.ruling.${ruling}` as TKey) })}
          </span>
        )}
      </div>
      {ex.files.attacks && typeof attacksText === "string" && (
        <div>
          <h5 className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-ac-muted">{t("arena.ex.attacksOn", { id })}</h5>
          {attacks.length ? (
            <ol className="flex flex-col gap-1.5">
              {attacks.map((a) => {
                const ans = answers.get(a.n);
                return (
                  <li key={a.n} data-attack={a.n} className="rounded-md bg-ac-raise px-2 py-1.5 text-[11.5px]">
                    <div className="flex items-start gap-1.5">
                      <span className={cn("shrink-0 rounded px-1 text-[11px] font-bold", SEV_TONE[a.severity])}>{a.severity}</span>
                      <span className="min-w-0 text-ac-text">{a.title}</span>
                    </div>
                    {ex.files.defence && typeof defenceText === "string" && (
                      <p className="mt-1 text-ac-soft" data-answer={ans?.kind ?? "none"}>
                        {ans ? (
                          <>
                            <span className="font-medium">{ans.kind === "concede" ? t("arena.ex.conceded") : t("arena.ex.rebutted")}</span>
                            {ans.text ? ` — ${ans.text}` : ""}
                          </>
                        ) : (
                          t("arena.ex.noAnswer")
                        )}
                      </p>
                    )}
                  </li>
                );
              })}
            </ol>
          ) : blank(attacksText) ? (
            <p className="text-[11.5px] text-ac-muted">{t("arena.ex.noAttacks")}</p>
          ) : (
            <RawBox text={attacksText} />
          )}
        </div>
      )}
      {ex.files.defence && typeof defenceText === "string" && !blank(defenceText) && !answers.size && <RawBox text={defenceText} />}
      {typeof checks === "string" && !blank(checks) && (
        <div>
          <h5 className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-ac-muted">{t("arena.ex.checks")}</h5>
          <pre className="max-h-32 overflow-auto whitespace-pre-wrap rounded-md bg-ac-raise px-2 py-1.5 font-ac-mono text-[11px] text-ac-soft">{checks}</pre>
        </div>
      )}
      {typeof before === "string" && typeof after === "string" && (
        <div>
          <h5 className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-ac-muted">{t("arena.ex.revision")}</h5>
          <Revision before={before} after={after} differs={ex.revisedDiffers} />
        </div>
      )}
    </section>
  );
}

/** The exchange above the scores in a match flyout. Reads on mount (and when a file appears), never on a poll. */
export function MatchExchangePanel({ match, read }: { match: BracketMatch; read?: ReadExchange }) {
  const ex = match.exchange;
  const names: ExchangeFileName[] = [];
  if (ex) {
    for (const side of ["a", "b"] as const) {
      const f = sideFiles(side);
      const files = ex[side].files;
      if (files.attacks) names.push(f.attacks);
      if (files.defence) names.push(f.defence);
      if (files.checks) names.push(f.checks);
      if (files.original && files.revised) names.push(f.original, f.revised);
    }
  }
  const stamp = ex ? (["a", "b"] as const).map((sd) => Object.values(ex[sd].fileTimes).join(",")).join("|") : "";
  const texts = useExchangeText(read, match.id, names, !!ex, stamp);
  if (!ex) return null;
  return (
    <section aria-label={t("arena.ex.title")} data-exchange="" className="flex flex-col gap-2">
      <h3 className="text-[11px] font-semibold uppercase tracking-wide text-ac-muted">{t("arena.ex.title")}</h3>
      {texts.loading && <p className="text-[11.5px] text-ac-muted">{t("arena.ex.reading")}</p>}
      {texts.error && <p className="text-[11.5px] text-ac-alert-text">{t(texts.error)}</p>}
      {!texts.loading && !texts.error && (["a", "b"] as const).map((side) => (match[side] ? <SideExchangeView key={side} match={match} side={side} texts={texts} /> : null))}
    </section>
  );
}

/** One match of a line in the line flyout: a button that, on a click, reads the side's text before and after the match. */
export function LineMatchText({ match, side, read }: { match: BracketMatch; side: "a" | "b"; read?: ReadExchange }) {
  const ex = match.exchange?.[side];
  const f = sideFiles(side);
  const can = !!ex && ex.files.original && ex.files.revised && !!read;
  const [open, setOpen] = useState(false);
  const texts = useExchangeText(read, match.id, [f.original, f.revised], open && can, ex ? Object.values(ex.fileTimes).join(",") : "");
  if (!can) return null;
  const before = texts.text[f.original];
  const after = texts.text[f.revised];
  return (
    <div className="px-2" data-line-text={match.id}>
      <button type="button" aria-expanded={open} onClick={() => setOpen((v) => !v)} className="inline-flex h-6 items-center rounded-md px-1.5 text-[11.5px] text-ac-soft hover:bg-ac-raise hover:text-ac-text">
        {open ? t("arena.ex.lineHide") : t("arena.ex.lineShow")} · {t("arena.ex.lineMatch", { id: match.id, side: side.toUpperCase() })}
      </button>
      {open && texts.loading && <p className="text-[11.5px] text-ac-muted">{t("arena.ex.reading")}</p>}
      {open && texts.error && <p className="text-[11.5px] text-ac-alert-text">{t(texts.error)}</p>}
      {open && typeof before === "string" && typeof after === "string" && <Revision before={before} after={after} differs={ex!.revisedDiffers} />}
    </div>
  );
}

/** The step strip's counts as words. Pure. */
export function attackWords(s: { state: "none" | "counted" | "uncountable"; attacks: number; fatal: number }): string | null {
  if (s.state === "none") return null;
  if (s.state === "uncountable") return t("arena.strip.attacksUncountable");
  return [tp("arena.strip.attacks", s.attacks), ...(s.fatal ? [t("arena.strip.fatal", { count: s.fatal })] : [])].join(" · ");
}

export function answerWords(s: { state: "none" | "counted" | "uncountable"; conceded: number; rebutted: number }): string | null {
  if (s.state === "none") return null;
  if (s.state === "uncountable") return t("arena.strip.answersUncountable");
  return [tp("arena.strip.conceded", s.conceded), tp("arena.strip.rebutted", s.rebutted)].join(" · ");
}
