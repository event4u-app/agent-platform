/**
 * The Needs-you zone (spec §5.1) and its rows, on `agent-nexus needs --json`.
 * One queue, most urgent first; the top item is open, ⌘J moves a focus through
 * it; at most three rows, then "N more ›"; one row for a long absence; hidden
 * when nothing waits. Adapted from the reference boards' NeedRow.
 */

import type { ReactNode } from "react";
import { Camera, CircleX, ClipboardX, Download, FolderGit2, Gauge, Hand, LogIn, MessageCircleQuestion, Plug, TriangleAlert } from "lucide-react";
import { cn } from "../lib/utils.js";
import { t, tp, type TKey } from "../i18n/index.js";
import { Act, Marker } from "./kit.js";
import { OwnerCardView, type OwnerCard } from "./owner-card.js";

/** One item as `needs --json` gives it (src/attention.ts). */
export interface NeedItem {
  id: string;
  kind: "approval" | "question" | "order" | "limit" | "ci" | "signin" | "proposal" | "pace" | "update" | "shot";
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
  /** A screenshot request (road-to-one-bar 9.2): the agent's reason is its own words, never the app's. */
  shot?: { id: string; reason: string };
  proposal?: { id: string; kind: "start"; cwd: string; account: string | null; text: string } | { id: string; kind: "message"; session: string; text: string };
  /** The "remote-refused" item (voice roadmap 6.2): how many, the last code and door; worded here, never the CLI's English. */
  refused?: { count: number; code: string; door: string };
}

const REFUSED_CODES = ["no-scope", "agent-caller", "no-project", "not-registered", "production", "elevated", "mode", "ambiguous", "not-startable"] as const;

/** An item whose words the window makes from its codes, in the window's language; any other item as it came. Pure. */
export function wordedNeed(n: NeedItem): NeedItem {
  if (n.subject !== "remote-refused" || !n.refused) return n;
  const r = n.refused;
  const why = (REFUSED_CODES as readonly string[]).includes(r.code) ? t(`needs.remoteRefused.code.${r.code}` as TKey) : t("needs.remoteRefused.code.other");
  return { ...n, who: t("needs.remoteRefused.who"), what: tp("needs.remoteRefused.what", r.count, { count: r.count }), detail: t("needs.remoteRefused.detail", { why, door: r.door }) };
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
  shot: <Camera />,
};

/** Whether an approval's "always" has a typed reach (its owner card's): without one, "always" is never offered (3.2). Pure. */
export const hasReach = (n: NeedItem): boolean => !!n.card?.reach;

/** The verbs a Needs-you item carries, by the English value dispatch reads; shown translated. */
const VERB_KEY: Readonly<Record<string, string>> = {
  "Focus terminal": "focusTerminal",
  "Decide": "decide",
  "Open chat": "openChat",
  "Allow": "allow",
  "Sign in": "signIn",
  "Reply": "reply",
  "Fix": "fix",
  "Open session": "openSession",
  "Update": "update",
  "Turn on": "turnOn",
  "Show trees": "showTrees",
  "Re-link": "relink",
  "Show": "show",
  "Open checks": "openChecks",
  "Import": "import",
  "End lease": "endLease",
  "Approve": "approve",
  "Go": "go",
};

/** A verb as a button label; an unknown verb is shown as it came. */
export function verbLabel(verb: string): string {
  const k = VERB_KEY[verb];
  return k ? t(`needs.verb.${k}` as TKey) : verb;
}

/** A verb inside the keys line ("↵ open chat"). */
function verbHint(verb: string): string {
  const k = VERB_KEY[verb];
  return k ? t(`needs.verbHint.${k}` as TKey) : verb.toLowerCase();
}

/** The keys a focused item answers to (spec §5.1). `always` false: the
 *  approval can only be answered from outside its chat, where "always" is never
 *  offered; an approval without a reach offers none either. Pure. */
export function keysFor(n: NeedItem, always = true): string | null {
  if (n.kind === "shot") return t("needs.shot.keys");
  if (n.verb === "Focus terminal") return t("needs.view.keys.focusTerminal");
  if (n.verb === "Open session") return t("needs.view.keys.openSession");
  if (n.kind === "approval") return [n.verb === "Allow" ? t("needs.view.keys.once") : t("needs.view.keys.verbOnce", { verb: verbHint(n.verb) }), always && hasReach(n) ? t("needs.view.keys.always") : null, t("needs.view.keys.deny"), t("needs.view.keys.later")].filter(Boolean).join(" · ");
  if (n.kind === "question") return t("needs.view.keys.reply");
  if (n.kind === "proposal") return t("needs.proposal.keys");
  return t("needs.view.keys.verb", { verb: verbHint(n.verb) });
}

/** An approval or question that is answered where its session runs, never from here. Pure. */
/** Needs-you subjects of a stored project's offers (CLI `src/projects.ts`, `src/ide-links.ts`): re-link a moved member, import IDE-linked folders. */
export const PROJECT_RELINK = "project-relink:";
export const PROJECT_DRIFT = "project-drift:";
/** A stored project lying in an environment repository it is not linked to (CLI `src/environment-import.ts`, environment-repository 4.1). */
export const PROJECT_ENVIRONMENT = "project-environment:";
export const answeredThere = (n: NeedItem) => n.verb === "Focus terminal" || n.verb === "Open session";

const warn = (n: NeedItem) => n.kind === "approval" || n.kind === "question" || n.kind === "proposal" || n.kind === "limit" || n.kind === "ci" || n.kind === "shot";

/** Characters that turn or hide text: an agent's reason never reorders or masks what the app writes around it. */
const HIDDEN = /[\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/g;
export const SHOT_REASON_MAX = 300;
/** A screenshot request's reason as the row shows it: one line of plain text, at most 300 characters. Pure. */
export const shotReason = (s: string): string => s.replace(HIDDEN, "").replace(/\s+/g, " ").trim().slice(0, SHOT_REASON_MAX);

/** A screenshot request's body: the app's warning naming where the picture goes, then the agent's reason quoted
 *  as its words (plain text, never markdown or a link); the client's self-chosen name only after, as a footnote. */
function ShotBody({ reason, label, client }: { reason: string; label: string; client?: string }) {
  return (
    <div className="pl-[22px] text-[11px]">
      <p className="text-ac-warn-text">{t("needs.shot.warning", { session: label })}</p>
      <div role="group" aria-label={t("needs.shot.foreign", { session: label })} className="mt-1 rounded-md border border-dashed border-ac-line2 bg-ac-bg px-2 py-1">
        <div className="text-[11px] text-ac-muted">{t("needs.shot.foreign", { session: label })}</div>
        <q className="block break-words text-ac-soft">{shotReason(reason)}</q>
        {client && (
          <div className="truncate text-[11px] text-ac-faint" title={t("needs.proposal.clientHint")}>
            {t("needs.shot.client", { client })}
          </div>
        )}
      </div>
    </div>
  );
}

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
        <div className="text-[11px] text-ac-warn-text">{t("needs.proposal.foreign", { client })}</div>
        <div className="max-h-32 overflow-y-auto whitespace-pre-wrap break-words text-ac-soft">{p.text}</div>
      </div>
    </div>
  );
}

export function NeedRow({
  n: item,
  top,
  focused,
  always = true,
  onVerb,
  onDecide,
  onShot,
  canAttach,
  sessionLabel,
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
  /** Attach or dismiss a screenshot request here; absent (the tray): its one button takes it to the window. */
  onShot?: (n: NeedItem, op: "attach" | "dismiss") => void;
  /** Whether that session's composer can be opened from here (a hosted chat); without it only Dismiss is offered. */
  canAttach?: boolean;
  /** The app's own label of the item's session, for a screenshot request's warning; its key when absent. */
  sessionLabel?: string;
}) {
  const n = wordedNeed(item);
  const open = top || focused;
  const proposal = n.kind === "proposal" && n.proposal ? { ...n, proposal: n.proposal } : null;
  const shot = n.kind === "shot" && n.shot ? n.shot : null;
  return (
    // A focused item holds DOM focus (tabIndex -1), so its keys never reach a focused terminal.
    <div data-need={n.id} tabIndex={focused ? -1 : undefined} className={cn("relative rounded-md px-2 outline-none", open ? "py-1.5" : "py-1", focused ? "bg-ac-raise" : "hover:bg-ac-raise")} title={open || shot ? undefined : n.detail}>
      {focused && <Marker tone="warn" />}
      <div className="flex h-6 items-center gap-2">
        <span className={cn("shrink-0 [&_svg]:size-3.5", warn(n) ? "text-ac-warn-text" : "text-ac-muted")}>{n.kind === "update" && n.subject === "worktrees" ? <FolderGit2 /> : ICON[n.kind]}</span>
        <span className="min-w-0 flex-1 truncate text-[12.5px]">
          {proposal ? (
            <>
              <span className="text-ac-text" title={t("needs.proposal.clientHint")}>{proposal.client ?? proposal.who}</span>{" "}
              <span className="rounded border border-ac-line2 px-1 text-[11px] text-ac-muted">{t("needs.proposal.badge")}</span>{" "}
              <span className="text-ac-muted">{t(proposal.proposal.kind === "start" ? "needs.proposal.start" : "needs.proposal.message")}</span>
            </>
          ) : shot ? (
            <span className="text-ac-text">{t("needs.shot.title")}</span>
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
        {shot && onShot ? (
          <>
            {canAttach && (
              <Act kind="accent" className={cn("h-6", focused && "bg-ac-brand-tint")} onClick={() => onShot(item, "attach")}>
                {t("needs.shot.attach")}
              </Act>
            )}
            <Act kind="ghost" className="h-6" onClick={() => onShot(item, "dismiss")}>
              {t("needs.shot.dismiss")}
            </Act>
          </>
        ) : proposal && onDecide ? (
          <>
            <Act kind="accent" className={cn("h-6", focused && "bg-ac-brand-tint")} onClick={() => onDecide(item, "accept")}>
              {t("needs.proposal.accept")}
            </Act>
            <Act kind="ghost" className="h-6" onClick={() => onDecide(item, "decline")}>
              {t("needs.proposal.decline")}
            </Act>
          </>
        ) : (
          <Act kind={open ? "accent" : "ghost"} className={cn("h-6", focused && "bg-ac-brand-tint")} onClick={() => onVerb(item)}>
            {proposal ? t("needs.proposal.decide") : shot ? t("needs.shot.open") : verbLabel(n.verb)}
          </Act>
        )}
      </div>
      {proposal && onDecide && <ProposalBody n={proposal} />}
      {shot && onShot && <ShotBody reason={shot.reason} label={sessionLabel ?? needSession(n) ?? ""} client={n.client} />}
      {!proposal && !shot && open && n.detail && <div className="truncate pl-[22px] font-ac-mono text-[11px] text-ac-muted">{n.detail}</div>}
      {open && n.kind === "approval" && n.card && (
        <div className="pl-[22px]">
          <OwnerCardView card={n.card} compact />
        </div>
      )}
      {focused && <div className="mt-0.5 pl-[22px] text-[11px] text-ac-muted">{keysFor(n, always)}</div>}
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
  onShot,
  canAttach,
  labelOf,
  onMore,
  onAway,
  tray,
  always,
  full,
}: {
  /** Attach or dismiss a screenshot request in its row; absent: the row's one button takes it to the window. */
  onShot?: (n: NeedItem, op: "attach" | "dismiss") => void;
  /** Whether an item's session composer can be opened from here. */
  canAttach?: (n: NeedItem) => boolean;
  /** The app's label of a session, by key. */
  labelOf?: (key: string) => string;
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
  if (items.length === 0 && !away) return full ? <p className="px-3.5 py-2 text-[12px] text-ac-muted">{t("needs.view.empty")}</p> : null;
  // A focused item further down the queue is shown in place of the last row, so ⌘J is always visible.
  const shown = full ? items : shownNeeds(items, focusedId);
  const updates = away ? away.finishedTurns + away.stoppedOnError + away.resolved + away.mergedPrs + away.ciBreaks : 0;
  return (
    <section data-needs-zone="" aria-label={t("needs.view.title")} className={tray ? "pt-1" : full ? "pt-1" : undefined}>
      {!full && <div className={cn("flex items-center gap-2 bg-ac-panel px-3.5", tray ? "h-6" : "sticky top-0 z-[1] h-8")}>
        <span className="text-[11px] font-semibold text-ac-soft">{t("needs.view.title")}</span>
        <span className="text-[11px] text-ac-muted">{items.length}</span>
        {!tray && <span className="ml-auto font-ac-mono text-[11px] text-ac-muted">⌘J</span>}
      </div>}
      <div className={full ? "px-2.5" : "px-1.5"}>
        {away && updates > 0 && (
          <button type="button" onClick={onAway} className="flex h-6 w-full items-center rounded-md px-2 text-left text-[12px] text-ac-soft hover:bg-ac-raise">
            {tp("needs.view.away", updates)}
          </button>
        )}
        {shown.map((n, i) => (
          <NeedRow key={n.id} n={n} top={i === 0 && !focusedId} focused={n.id === focusedId} always={always?.(n) ?? true} onVerb={onVerb} onDecide={onDecide} onShot={onShot} canAttach={canAttach?.(n)} sessionLabel={shotLabel(n, labelOf)} />
        ))}
        {!full && items.length > MAX_ROWS && (
          <button type="button" onClick={onMore} className="h-6 px-2 text-[11px] text-ac-muted hover:text-ac-text">
            {t("needs.view.more", { count: items.length - MAX_ROWS })}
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

/** The app's own label of a screenshot request's session: the tile's title, else its key. Never the client's name. Pure. */
export function shotLabel(n: NeedItem, labelOf?: (key: string) => string): string | undefined {
  const k = needSession(n);
  return k ? (labelOf?.(k) || k) : undefined;
}

/** ⌘J: the next item after the focused one, wrapping; the first when none is focused. Pure. */
export function nextFocus(items: readonly NeedItem[], current: string | null | undefined): string | null {
  if (!items.length) return null;
  const i = items.findIndex((n) => n.id === current);
  return items[(i + 1) % items.length].id;
}
