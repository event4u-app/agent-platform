/**
 * The Needs-you zone (spec §5.1) and its rows, on `agent-nexus needs --json`.
 * One queue, most urgent first; the top item is open, ⌘J moves a focus through
 * it; at most three rows, then "N more ›"; one row for a long absence; hidden
 * when nothing waits. Adapted from the reference boards' NeedRow.
 */

import type { ReactNode } from "react";
import { CircleX, ClipboardX, Download, FolderGit2, Gauge, Hand, LogIn, MessageCircleQuestion, Plug, TriangleAlert } from "lucide-react";
import { cn } from "../lib/utils.js";
import { t } from "../i18n/index.js";
import { Act, Marker } from "./kit.js";
import { OwnerCardView, type OwnerCard } from "./owner-card.js";

/** One item as `needs --json` gives it (src/attention.ts). */
export interface NeedItem {
  id: string;
  kind: "approval" | "question" | "order" | "limit" | "ci" | "signin" | "proposal" | "pace" | "update";
  subject: string;
  who: string;
  what: string;
  detail?: string;
  verb: string;
  since: string;
  version: string;
  /** The session an item about a PR acts on (a fix goes there). */
  session?: string;
  /** A CI item's own kind: failing checks by name, or a merge conflict. */
  ci?: { state: "failing" | "conflict"; checks: string[] };
  /** A sign-in item from the login state: why it waits (`lent`, `expiring`, a typed ending). */
  ending?: string;
  /** An approval's owner card (harness 4.6), from the bridge's open approvals. */
  card?: OwnerCard;
  /** A proposal's door (road-to-one-session-behind-every-door 7.5): it came in through MCP. */
  origin?: "mcp";
  /** The MCP caller's name as it named itself: never proof of who it is. */
  client?: string;
  /** What a proposal proposes (`needs accept|decline <id>`): the caller's whole text, never the owner's words. */
  proposal?: { id: string; kind: "start"; cwd: string; account: string | null; text: string } | { id: string; kind: "message"; session: string; text: string };
}

export interface AwayDigest {
  finishedTurns: number;
  stoppedOnError: number;
  resolved: number;
  mergedPrs: number;
  ciBreaks: number;
}

const ICON: Record<NeedItem["kind"], ReactNode> = {
  approval: <Hand />,
  question: <MessageCircleQuestion />,
  order: <ClipboardX />,
  limit: <TriangleAlert />,
  ci: <CircleX />,
  signin: <LogIn />,
  proposal: <Plug />,
  pace: <Gauge />,
  update: <Download />,
};

/** Whether an approval's "always" has a typed reach (its owner card's): without one, "always" is never offered (3.2). Pure. */
export const hasReach = (n: NeedItem): boolean => !!n.card?.reach;

/** The keys a focused item answers to (spec §5.1). `always` false: the
 *  approval can only be answered from outside its chat, where "always" is never
 *  offered; an approval without a reach offers none either. Pure. */
export function keysFor(n: NeedItem, always = true): string | null {
  if (n.verb === "Focus terminal") return "↵ focus terminal · L later";
  if (n.verb === "Open session") return "↵ open session · L later";
  if (n.kind === "approval") return [n.verb === "Allow" ? "↵ once" : `↵ ${n.verb.toLowerCase()} · Y once`, always && hasReach(n) ? "⇧↵ always" : null, "⌫ deny", "L later"].filter(Boolean).join(" · ");
  if (n.kind === "question") return "↵ reply · Y yes · L later";
  if (n.kind === "proposal") return t("needs.proposal.keys");
  return "↵ " + n.verb.toLowerCase() + " · L later";
}

/** An approval or question that is answered where its session runs, never from here. Pure. */
/** Needs-you subjects of a stored project's offers (CLI `src/projects.ts`, `src/ide-links.ts`): re-link a moved member, import IDE-linked folders. */
export const PROJECT_RELINK = "project-relink:";
export const PROJECT_DRIFT = "project-drift:";
export const answeredThere = (n: NeedItem) => n.verb === "Focus terminal" || n.verb === "Open session";

const warn = (n: NeedItem) => n.kind === "approval" || n.kind === "question" || n.kind === "proposal" || n.kind === "limit" || n.kind === "ci";

/** A proposal's body: what it would do, and the caller's text, marked as not the owner's words. */
function ProposalBody({ n }: { n: NeedItem & { proposal: NonNullable<NeedItem["proposal"]> } }) {
  const p = n.proposal;
  const client = n.client ?? n.who;
  return (
    <div className="pl-[22px] text-[11px]">
      <dl className="grid grid-cols-[max-content_1fr] gap-x-3 gap-y-0.5">
        {p.kind === "start" ? (
          <>
            <dt className="text-ac-muted">{t("needs.proposal.folder")}</dt>
            <dd className="min-w-0 truncate font-ac-mono">{p.cwd}</dd>
            <dt className="text-ac-muted">{t("needs.proposal.account")}</dt>
            <dd className="min-w-0 truncate font-ac-mono">{p.account ?? t("needs.proposal.defaultAccount")}</dd>
          </>
        ) : (
          <>
            <dt className="text-ac-muted">{t("needs.proposal.session")}</dt>
            <dd className="min-w-0 truncate font-ac-mono">{p.session}</dd>
          </>
        )}
      </dl>
      <div role="group" aria-label={t("needs.proposal.foreign", { client })} className="mt-1 rounded-md border border-dashed border-ac-line2 bg-ac-bg px-2 py-1">
        <div className="text-[10.5px] text-ac-warn-text">{t("needs.proposal.foreign", { client })}</div>
        <div className="max-h-32 overflow-y-auto whitespace-pre-wrap break-words text-ac-soft">{p.text}</div>
      </div>
    </div>
  );
}

export function NeedRow({
  n,
  top,
  focused,
  always = true,
  onVerb,
  onDecide,
  bare,
}: {
  n: NeedItem;
  top?: boolean;
  focused?: boolean;
  always?: boolean;
  onVerb: (n: NeedItem) => void;
  /** Accept or decline a proposal here; absent (the tray): its one button takes it to where it is answered. */
  onDecide?: (n: NeedItem, decision: "accept" | "decline") => void;
  /** Inside its session's tile: the tile names the session, so the row says only what it asks. */ bare?: boolean;
}) {
  const open = top || focused;
  const proposal = n.kind === "proposal" && n.proposal ? { ...n, proposal: n.proposal } : null;
  return (
    // A focused item holds DOM focus (tabIndex -1), so its keys never reach a focused terminal.
    <div data-need={n.id} tabIndex={focused ? -1 : undefined} className={cn("relative rounded-md px-2 outline-none", open ? "py-1.5" : "py-1", focused ? "bg-ac-raise" : "hover:bg-ac-raise")} title={open ? undefined : n.detail}>
      {focused && <Marker tone="warn" />}
      <div className="flex h-6 items-center gap-2">
        <span className={cn("shrink-0 [&_svg]:size-3.5", warn(n) ? "text-ac-warn-text" : "text-ac-muted")}>{n.kind === "update" && n.subject === "worktrees" ? <FolderGit2 /> : ICON[n.kind]}</span>
        <span className="min-w-0 flex-1 truncate text-[12.5px]">
          {proposal ? (
            <>
              <span className="text-ac-text" title={t("needs.proposal.clientHint")}>{proposal.client ?? proposal.who}</span>{" "}
              <span className="rounded border border-ac-line2 px-1 text-[10.5px] text-ac-muted">{t("needs.proposal.badge")}</span>{" "}
              <span className="text-ac-muted">{t(proposal.proposal.kind === "start" ? "needs.proposal.start" : "needs.proposal.message")}</span>
            </>
          ) : bare && n.kind !== "ci" ? (
            <span className="text-ac-soft">{n.what}</span>
          ) : (
            <>
              <span className="text-ac-text">{n.who}</span> <span className="text-ac-muted">{n.what}</span>
            </>
          )}
        </span>
        {/* One frame, the row's own height (owner, 2026-11-25): no focus ring around the outlined button, which
            read as a double frame and, at 28 px in a 24 px line, sat too high. The focused row says itself
            (marker, fill, key hints); its button takes the accent tint. */}
        {proposal && onDecide ? (
          <>
            <Act kind="accent" className={cn("h-6", focused && "bg-ac-brand-tint")} onClick={() => onDecide(n, "accept")}>
              {t("needs.proposal.accept")}
            </Act>
            <Act kind="ghost" className="h-6" onClick={() => onDecide(n, "decline")}>
              {t("needs.proposal.decline")}
            </Act>
          </>
        ) : (
          <Act kind={open ? "accent" : "ghost"} className={cn("h-6", focused && "bg-ac-brand-tint")} onClick={() => onVerb(n)}>
            {proposal ? t("needs.proposal.decide") : n.verb}
          </Act>
        )}
      </div>
      {proposal && onDecide && <ProposalBody n={proposal} />}
      {!proposal && open && n.detail && <div className="truncate pl-[22px] font-ac-mono text-[11px] text-ac-muted">{n.detail}</div>}
      {open && n.kind === "approval" && n.card && (
        <div className="pl-[22px]">
          <OwnerCardView card={n.card} compact />
        </div>
      )}
      {focused && <div className="mt-0.5 pl-[22px] text-[10.5px] text-ac-muted">{keysFor(n, always)}</div>}
    </div>
  );
}

export const MAX_ROWS = 3;

export function NeedsZone({
  items,
  away,
  focusedId,
  onVerb,
  onDecide,
  onMore,
  onAway,
  tray,
  always,
  full,
}: {
  /** Accept or decline an MCP proposal in its row; absent: the row's one button takes it to the window. */
  onDecide?: (n: NeedItem, decision: "accept" | "decline") => void;
  /** The window's "Needs you" tab (owner, 2026-11-25): every item, no head (the tab names it), no "N more". */
  full?: boolean;
  /** Whether an approval can be answered "always" here (its chat runs in this window); all when absent. */
  always?: (n: NeedItem) => boolean;
  /** The tray card's variant (board "tray"): a 24 px head without the ⌘J hint. */
  tray?: boolean;
  items: NeedItem[];
  away: AwayDigest | null;
  focusedId?: string | null;
  onVerb: (n: NeedItem) => void;
  onMore: () => void;
  onAway: () => void;
}) {
  if (items.length === 0 && !away) return full ? <p className="px-3.5 py-2 text-[12px] text-ac-muted">Nothing needs you right now.</p> : null;
  // A focused item further down the queue is shown in place of the last row, so ⌘J is always visible.
  const shown = full ? items : shownNeeds(items, focusedId);
  const updates = away ? away.finishedTurns + away.stoppedOnError + away.resolved + away.mergedPrs + away.ciBreaks : 0;
  return (
    <section aria-label="Needs you" className={tray ? "pt-1" : full ? "pt-1" : undefined}>
      {!full && <div className={cn("flex items-center gap-2 bg-ac-panel px-3.5", tray ? "h-6" : "sticky top-0 z-[1] h-8")}>
        <span className="text-[11px] font-semibold text-ac-soft">Needs you</span>
        <span className="text-[11px] text-ac-muted">{items.length}</span>
        {!tray && <span className="ml-auto font-ac-mono text-[10.5px] text-ac-muted">⌘J</span>}
      </div>}
      <div className={full ? "px-2.5" : "px-1.5"}>
        {away && updates > 0 && (
          <button type="button" onClick={onAway} className="flex h-6 w-full items-center rounded-md px-2 text-left text-[12px] text-ac-soft hover:bg-ac-raise">
            While you were away · {updates} updates ›
          </button>
        )}
        {shown.map((n, i) => (
          <NeedRow key={n.id} n={n} top={i === 0 && !focusedId} focused={n.id === focusedId} always={always?.(n) ?? true} onVerb={onVerb} onDecide={onDecide} />
        ))}
        {!full && items.length > MAX_ROWS && (
          <button type="button" onClick={onMore} className="h-6 px-2 text-[11px] text-ac-muted hover:text-ac-text">
            {items.length - MAX_ROWS} more ›
          </button>
        )}
      </div>
    </section>
  );
}

/** The rows the zone shows: the first `MAX_ROWS`, a focused item further down in place of the last. Pure. */
export function shownNeeds(items: readonly NeedItem[], focusedId?: string | null): NeedItem[] {
  const shown = items.slice(0, MAX_ROWS);
  const focused = focusedId ? items.find((i) => i.id === focusedId) : undefined;
  if (focused && !shown.includes(focused)) shown[shown.length - 1] = focused;
  return shown;
}

/** The session an item is about: a PR item names it; an approval, question or CI item's subject is its key. Pure. */
export const needSession = (n: NeedItem): string | null => n.session ?? (n.kind === "approval" || n.kind === "question" || n.kind === "ci" ? n.subject : null);

/** ⌘J: the next item after the focused one, wrapping; the first when none is focused. Pure. */
export function nextFocus(items: readonly NeedItem[], current: string | null | undefined): string | null {
  if (!items.length) return null;
  const i = items.findIndex((n) => n.id === current);
  return items[(i + 1) % items.length].id;
}
