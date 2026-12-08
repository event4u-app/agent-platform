/** The owner card (harness roadmap 4.6): what an approval would do, as the
 *  harness computed it, on every approval surface — action, target and how it
 *  was resolved, loss in numbers, undoable or not, the owner's quoted sentence,
 *  the doubt and how far "always" would reach. Shows facts only; the person
 *  decides with the surface's own buttons. */

import type { ReactNode } from "react";
import { cn } from "../lib/utils.js";
import { t, tp, type TKey } from "../i18n/index.js";

/** Mirrors `OwnerCard` in `src/approvals.ts` (the CLI owns the model; the GUI reads it). */
/** How far an "always" answer reaches (road-to-parts-that-say-what-they-can-do 3.1), narrowest first; the CLI's `REACHES`. */
export type Reach = "session" | "project" | "shared-project" | "user";

export interface OwnerCard {
  tool: string;
  summary: string;
  verbs: string[];
  class: "A" | "B" | "C" | "R";
  target: { class: "local" | "development" | "staging" | "production" | "unknown"; source: string; value?: string; entry?: string };
  loss: { untracked: number; modified: number; orphanedCommits: number; stashEntries: number; planDestroy: number; statement: string | null; outward: boolean } | null;
  lossState: "none" | "computed" | "computing" | "not-computed";
  undoable: "yes" | "no" | "unknown";
  quote: { text: string; found: boolean; reason?: string; mode?: "typed" | "voice" | "remote" | "mcp" } | null;
  doubt: string[];
  /** How far "always" reaches; null: none is offered, or it cannot be read. */
  reach: Reach | null;
  /** What the gate would say; recorded only, never shown (4.1 decides nothing). */
  shadow: string;
  /** A browser tool call (src/browser-gate.ts `BrowserCard`): origins, classes, verdict and counts; never page text. */
  browser?: BrowserCardView;
}

/** Mirrors `BrowserCard` in `src/browser-gate.ts`. */
export interface BrowserCardView {
  family: string;
  verb: string;
  cls: string;
  leg: "public" | "signed-in";
  place: { origin: string | null; class: string; listed: boolean };
  origins: number;
  verdict: string;
  /** State-changing browser calls of this session whose outcome is unknown (4.4, BD14); Nexus never retries them. */
  openUncertain: number;
}

/** A key built from a value the CLI sends; an unknown value falls back to `fallback`. */
const known = (key: string, fallback: TKey): TKey => (t(key as TKey) === key ? fallback : (key as TKey));

/** The loss in numbers, joined; the state when there is nothing to count. Pure. */
export function lossText(c: OwnerCard): string {
  if (c.lossState === "computing") return t("approvals.loss.computing");
  if (c.lossState === "not-computed" && !c.loss) return t("approvals.loss.notComputed");
  const l = c.loss;
  if (!l) return t("approvals.loss.none");
  const parts = [
    l.untracked ? tp("approvals.loss.untracked", l.untracked) : "",
    l.modified ? tp("approvals.loss.modified", l.modified) : "",
    l.orphanedCommits ? tp("approvals.loss.orphaned", l.orphanedCommits) : "",
    l.stashEntries ? tp("approvals.loss.stash", l.stashEntries) : "",
    l.planDestroy ? tp("approvals.loss.destroy", l.planDestroy) : "",
    l.statement === "destructive" ? t("approvals.loss.statement") : "",
    l.outward ? t("approvals.loss.outward") : "",
  ].filter(Boolean);
  return parts.length ? parts.join(" · ") : t("approvals.loss.none");
}

/** How the target was resolved, with its value when there is one. Pure. */
export function sourceText(target: OwnerCard["target"]): string {
  const how = t(known(`approvals.source.${target.source}`, "approvals.source.none"));
  return target.value ? t("approvals.source.valued", { how, value: target.value }) : how;
}

function quoteNote(q: NonNullable<OwnerCard["quote"]>): string {
  if (q.found) return t("approvals.quote.found");
  if (q.mode === "voice" || q.mode === "remote" || q.mode === "mcp") return t(known(`approvals.quote.${q.mode}`, "approvals.quote.notOwner"));
  return t("approvals.quote.notOwner");
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <>
      <dt className="text-ac-muted">{label}</dt>
      <dd className="min-w-0 text-ac-text">{children}</dd>
    </>
  );
}

export function OwnerCardView({ card, compact = false }: { card: OwnerCard; /** The Needs-you row: smaller, no frame of its own. */ compact?: boolean }) {
  const verbs = card.verbs.length ? card.verbs : ["unknown"];
  const tone = card.undoable === "no" ? "text-ac-warn-text" : undefined;
  return (
    <div role="group" aria-label={t("approvals.card.label")} className={cn("rounded-md border border-ac-line bg-ac-bg", compact ? "mt-1 px-2 py-1 text-[11px]" : "mt-2 px-2.5 py-2 text-xs")}>
      <dl className="grid grid-cols-[max-content_1fr] gap-x-3 gap-y-0.5">
        <Row label={t("approvals.card.action")}>{verbs.map((v) => t(known(`approvals.verb.${v}`, "approvals.verb.unknown"))).join(" · ")}</Row>
        <Row label={t("approvals.card.target")}>
          <span className={cn(card.target.class === "production" || card.target.class === "unknown" ? "text-ac-warn-text" : undefined)}>{t(known(`approvals.target.${card.target.class}`, "approvals.target.unknown"))}</span>
          <span className="text-ac-muted"> · </span>
          <span className="text-ac-muted">{sourceText(card.target)}</span>
        </Row>
        <Row label={t("approvals.card.loss")}>{lossText(card)}</Row>
        <Row label={t("approvals.card.undo")}>
          <span className={tone}>{t(known(`approvals.undo.${card.undoable}`, "approvals.undo.unknown"))}</span>
        </Row>
        {card.quote && (
          <Row label={t("approvals.card.quote")}>
            <span className="block break-words">{t("approvals.quote.text", { text: card.quote.text })}</span>
            <span className={cn("block", card.quote.found ? "text-ac-muted" : "text-ac-warn-text")}>{quoteNote(card.quote)}</span>
          </Row>
        )}
        {card.doubt.length > 0 && (
          <Row label={t("approvals.card.doubt")}>
            <ul>
              {card.doubt.map((d) => (
                <li key={d}>{t(known(`approvals.doubt.${d}`, "approvals.doubt.unknown-shape"))}</li>
              ))}
            </ul>
          </Row>
        )}
        {(card.browser?.openUncertain ?? 0) > 0 && (
          <Row label={t("approvals.card.browser")}>
            <span role="status" aria-label={tp("approvals.browser.uncertainLong", card.browser!.openUncertain)} className="text-ac-warn-text">
              {tp("approvals.browser.uncertain", card.browser!.openUncertain)}
            </span>
          </Row>
        )}
        <Row label={t("approvals.card.reach")}>{t(card.reach ? known(`approvals.reach.${card.reach}`, "approvals.reach.none") : "approvals.reach.none")}</Row>
      </dl>
    </div>
  );
}
