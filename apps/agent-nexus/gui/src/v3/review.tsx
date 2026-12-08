/** v3.1 Review page (spec §10.9), adapted from the reference board `v31.tsx`:
 *  scope Uncommitted / This turn / Session / Branch vs main (with a base to pick) / Staged,
 *  with the base each compares with named, Unified / Split, the file tree with the Marker
 *  (j / k move through it), per-file and per-hunk stage / discard (locked while a turn
 *  runs), line comments collected and sent to the agent as one prompt, Commit and PR. */

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ChevronDown, ChevronRight, MessageSquare, SquareTerminal, TriangleAlert, Undo2 } from "lucide-react";

import { cn } from "../lib/utils.js";
import { Badge } from "../ui/Badge.js";
import { Button } from "../ui/Button.js";
import { Segmented } from "../ui/Segmented.js";
import { Act, Marker, PageHeader } from "./kit.js";
import { DiffLines } from "./chat.js";
import { PageBody } from "./pages.js";
import { SessionStateIcon } from "../ui/SessionStateIcon.js";
import type { ReviewFileJson, ReviewHunkJson, ReviewScope } from "../ipc.js";
import { t, tp } from "../i18n/index.js";
import type { ReviewDraft, ReviewSendTarget } from "./review-prompt.js";

export interface ReviewActions {
  setScope: (s: ReviewScope) => void;
  stage: (file: string, hunk?: string) => void;
  unstage: (file: string, hunk?: string) => void;
  discard: (file: string, hunk?: string) => void;
  undo: () => void;
  /** Branch vs main: compare with this candidate base instead of the default. */
  setBase?: (base: string) => void;
  commit: () => void;
  /** Absent when the session already has an open PR. */
  createPr?: () => void;
  /** Commit, push and PR in one sheet; absent where the app has no Ship. */
  ship?: () => void;
  /** Codex only: ask the agent for a review of these changes. */
  agentReview?: () => void;
}

/** One open of the review, at `file` when one was picked. `seq` changes on every open, so opening the same file again re-applies it. */
export interface ReviewFocus {
  file?: string;
  /** The checkout the file is in, for a session that reaches several (4.2). */
  repo?: string;
  seq: number;
}

/** What the scope compared with, as the CLI answered it. */
export interface ReviewCompare {
  /** `HEAD`, `origin/main`, `session start`; null for This turn or when nothing was found. */
  ref: string | null;
  sha: string | null;
  /** Why the scope shows nothing or less than its name says. */
  note: string | null;
  /** Files too large to show: counted, their hunks left out. */
  omitted: number;
  /** Changed files past the file cap, not listed (the Changes list counts the same ones). */
  more?: number;
}

/** The line comments of one review: drafts until "Send to agent" sends them all as one prompt (3.1). */
export interface ReviewComments {
  drafts: readonly ReviewDraft[];
  /** Where Send to agent delivers. */
  target: ReviewSendTarget;
  sending: boolean;
  /** The drafts of the send in flight: they neither change nor go until it settled. */
  locked?: readonly string[];
  /** Why the last send did not go; the drafts stay. */
  error: string | null;
  /** `side: "old"`: a hunk that only removes lines, commented at its old line. */
  add: (file: string, line: number, text: string, side?: "old") => void;
  edit: (id: string, text: string) => void;
  remove: (id: string) => void;
  send: () => void;
}

/** Past this many files every card starts closed, so a large review stays usable. */
export const REVIEW_COLLAPSE_OVER = 20;

/** The words the Review page and the Changes list both use for files past the file cap. */
export const moreFiles = (n: number) => tp("review.more", n);
/** j / k stay with the page only while no text field, dialog or modifier claims the key. */
const typing = (el: EventTarget | null) => el instanceof HTMLElement && (!!el.closest("input, textarea, select, [contenteditable=''], [contenteditable='true'], [role='dialog']") || el.isContentEditable);
const dirOf = (p: string) => (p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : ".");
const nameOf = (p: string) => p.slice(p.lastIndexOf("/") + 1);
const STATUS_TONE: Record<ReviewFileJson["status"], string> = { A: "text-ac-ok-text", "?": "text-ac-ok-text", D: "text-ac-alert-text", M: "text-ac-info-text", R: "text-ac-info-text" };

/** Old and new side by side. Pure rendering. */
function SplitLines({ hunks }: { hunks: { oldStart: number; newStart: number; lines: string[] }[] }) {
  const rows: { l: [number | null, string, string] | null; r: [number | null, string, string] | null }[] = [];
  for (const h of hunks) {
    let o = h.oldStart;
    let n = h.newStart;
    let dels: [number, string][] = [];
    let adds: [number, string][] = [];
    const flush = () => {
      for (let i = 0; i < Math.max(dels.length, adds.length); i++) rows.push({ l: dels[i] ? [dels[i][0], "-", dels[i][1]] : null, r: adds[i] ? [adds[i][0], "+", adds[i][1]] : null });
      dels = [];
      adds = [];
    };
    for (const l of h.lines) {
      if (l.startsWith("-")) dels.push([o++, l.slice(1)]);
      else if (l.startsWith("+")) adds.push([n++, l.slice(1)]);
      else {
        flush();
        rows.push({ l: [o++, " ", l.slice(1)], r: [n++, " ", l.slice(1)] });
      }
    }
    flush();
  }
  const cell = (c: [number | null, string, string] | null, side: "l" | "r") => (
    <div className="flex min-w-0 whitespace-pre px-3" style={{ background: c?.[1] === "+" ? "var(--as-diff-add-line)" : c?.[1] === "-" ? "var(--as-diff-del-line)" : undefined }}>
      <span className="w-8 shrink-0 select-none text-right text-ac-faint">{c?.[0] ?? ""}</span>
      <span className={cn("w-4 shrink-0 select-none text-center", side === "r" ? "text-ac-ok-text" : "text-ac-alert-text")}>{c && c[1] !== " " ? c[1] : ""}</span>
      <span className="min-w-0 overflow-hidden text-ellipsis text-ac-soft">{c?.[2] ?? ""}</span>
    </div>
  );
  return (
    <div className="grid grid-cols-2 font-ac-mono text-[11.5px] leading-[1.55]">
      {rows.map((row, i) => (
        <div key={i} className="contents">
          {cell(row.l, "l")}
          {cell(row.r, "r")}
        </div>
      ))}
    </div>
  );
}

const LAYER = { committed: "review.layer.committed", turn: "review.layer.turn", unstaged: "review.layer.unstaged", staged: "review.layer.staged" } as const;

function HunkView({ file, h, layout, locked, on, comments }: { file: string; h: ReviewHunkJson; layout: "unified" | "split"; locked: string | null; on: ReviewActions; comments?: ReviewComments }) {
  const [writing, setWriting] = useState(false);
  const [text, setText] = useState("");
  const acts: ReactNode[] = [];
  if (h.layer === "unstaged")
    acts.push(
      <Button key="s" size="sm" variant="ghost" disabled={!!locked} title={locked ?? undefined} onClick={() => on.stage(file, h.hash)}>
        {t("review.stageHunk")}
      </Button>,
      <Button key="d" size="sm" variant="ghost" disabled={!!locked} title={locked ?? undefined} onClick={() => on.discard(file, h.hash)}>
        {t("review.discardHunk")}
      </Button>,
    );
  if (h.layer === "staged")
    acts.push(
      <Button key="u" size="sm" variant="ghost" disabled={!!locked} title={locked ?? undefined} onClick={() => on.unstage(file, h.hash)}>
        {t("review.unstageHunk")}
      </Button>,
    );
  // A hunk that adds no line has no new line to point at: it is named by where it was in the old file.
  const at: { line: number; side?: "old" } = h.lines.some((l) => l.startsWith("+")) ? { line: h.newStart } : { line: h.oldStart, side: "old" };
  return (
    <>
      <div className="flex items-center gap-2 border-b border-ac-line bg-ac-rail px-3 py-1 font-ac-mono text-[11px] text-ac-muted">
        <span className="min-w-0 truncate">{h.header}</span>
        <span className="shrink-0 font-sans text-[10.5px] text-ac-faint">{LAYER[h.layer] ? t(LAYER[h.layer]) : h.layer}</span>
        <span className="ml-auto flex shrink-0 items-center gap-1.5 font-sans">
          {acts}
          <Button size="sm" variant="ghost" disabled={!comments} title={comments ? undefined : t("review.commentOff")} onClick={() => setWriting((v) => !v)}>
            <MessageSquare /> {t("review.comment")}
          </Button>
        </span>
      </div>
      {layout === "split" ? <SplitLines hunks={[h]} /> : <DiffLines hunks={[h]} />}
      {writing && comments && (
        <div className="border-t border-ac-line bg-ac-bg px-3 py-2">
          <input
            aria-label={t(at.side ? "review.commentOnOld" : "review.commentOn", { file, line: at.line })}
            autoFocus
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") setWriting(false);
              if (e.key === "Enter" && text.trim()) {
                if (at.side) comments.add(file, at.line, text.trim(), at.side);
                else comments.add(file, at.line, text.trim());
                setText("");
                setWriting(false);
              }
            }}
            placeholder={t("review.commentPlaceholder")}
            className="h-7 w-full min-w-0 rounded-md border border-ac-line2 bg-ac-panel px-2 text-xs text-ac-text outline-none"
          />
        </div>
      )}
    </>
  );
}

/** The collected comments: each with its file and line, editable and removable; one Send for all of them. */
function Drafts({ c, files, loading, running }: { c: ReviewComments; files: ReviewFileJson[]; loading: boolean; running: boolean }) {
  const count = c.drafts.filter((d) => d.text.trim()).length;
  const where = t(c.target === "chat" ? "review.to.chat" : c.target === "terminal" ? "review.to.terminal" : "review.to.clipboard");
  // A prompt pasted by the person goes when they paste it; the others queue behind a running turn.
  const hint = running && c.target !== "clipboard" ? t("review.whenTurnEnds", { where }) : where;
  const shown = new Set(files.map((f) => f.path));
  const lockedIds = new Set(c.locked ?? []);
  return (
    <section aria-label={tp("review.drafts", count)} className="mb-3 rounded-[10px] border border-ac-brand-line bg-ac-panel px-3 py-2 text-xs">
      {c.drafts.length > 0 && <div className="mb-1.5 text-[11px] text-ac-muted">{tp("review.drafts", count)}</div>}
      {c.drafts.map((d) => {
        const old = d.side === "old";
        const held = lockedIds.has(d.id);
        return (
          <div key={d.id} className="mb-1.5 flex items-center gap-2">
            <span className="shrink-0 font-ac-mono text-[11px] text-ac-brand-text">{old ? t("review.draftAtOld", { file: d.file, line: d.line }) : `${d.file}:${d.line}`}</span>
            {!loading && !shown.has(d.file) && <Badge tone="neutral">{t("review.draftGone")}</Badge>}
            <input
              data-draft={d.id}
              aria-label={t(old ? "review.draftEditOld" : "review.draftEdit", { file: d.file, line: d.line })}
              value={d.text}
              readOnly={held}
              title={held ? t("review.draftLocked") : undefined}
              onChange={(e) => {
                if (!held) c.edit(d.id, e.target.value);
              }}
              className="h-7 min-w-0 flex-1 rounded-md border border-ac-line2 bg-ac-bg px-2 text-xs text-ac-text outline-none read-only:opacity-60"
            />
            <Button size="sm" variant="ghost" disabled={held} title={held ? t("review.draftLocked") : undefined} aria-label={t(old ? "review.draftRemoveOld" : "review.draftRemove", { file: d.file, line: d.line })} onClick={() => c.remove(d.id)}>
              {t("review.remove")}
            </Button>
          </div>
        );
      })}
      {c.error && (
        <div role="alert" className="mb-1.5 rounded-md border border-ac-alert bg-ac-alert-tint px-2 py-1 text-ac-alert-text">
          {c.error}
        </div>
      )}
      <div className="flex items-center gap-2">
        <Button size="sm" disabled={count === 0 || c.sending} onClick={c.send}>
          <MessageSquare /> {c.sending ? t("review.sending") : t("review.send", { count })}
        </Button>
        <span className="text-[11px] text-ac-muted">{hint}</span>
      </div>
    </section>
  );
}

/** Whether the file has changes in `layer`: its layers as read, else its hunks (gui/src/older-cli.ts). */
export const hasLayer = (f: ReviewFileJson, layer: ReviewHunkJson["layer"]) => (f.layers ? f.layers.includes(layer) : f.hunks.some((h) => h.layer === layer));

const NO_PREVIEW = { binary: "review.noPreview.binary", "too large": "review.noPreview.tooLarge", link: "review.noPreview.link" } as const satisfies Record<NonNullable<ReviewFileJson["preview"]>, string>;

function FileCard({ f, open, onToggle, layout, locked, on, comments }: { f: ReviewFileJson; open: boolean; onToggle: () => void; layout: "unified" | "split"; locked: string | null; on: ReviewActions; comments?: ReviewComments }) {
  // A file without lines here (too large, binary, a link, a pure rename) still has its layers; the CLI acts on the whole file.
  const unstaged = !!f.omitted || hasLayer(f, "unstaged");
  const staged = hasLayer(f, "staged");
  return (
    <div data-review-file={f.path} className="overflow-hidden rounded-[10px] border border-ac-line bg-ac-panel">
      <div className="flex items-center gap-2 border-b border-ac-line px-3 py-2">
        <button type="button" aria-expanded={open} aria-label={open ? t("review.collapse", { path: f.path }) : t("review.expand", { path: f.path })} onClick={onToggle} className="text-ac-faint">
          {open ? <ChevronDown className="size-4" /> : <ChevronRight className="size-4" />}
        </button>
        <span className="min-w-0 truncate font-ac-mono text-xs text-ac-text">{f.path}</span>
        <span className="shrink-0 font-ac-mono text-[11px] text-ac-ok-text">+{f.added}</span>
        <span className="shrink-0 font-ac-mono text-[11px] text-ac-alert-text">−{f.removed}</span>
        <span className="ml-auto flex shrink-0 items-center gap-1.5">
          <Button size="sm" disabled={!!locked || !unstaged} title={locked ?? undefined} onClick={() => on.stage(f.path)}>
            {t("review.stageFile")}
          </Button>
          {staged && (
            <Button size="sm" disabled={!!locked} title={locked ?? undefined} onClick={() => on.unstage(f.path)}>
              {t("review.unstageFile")}
            </Button>
          )}
          <Button size="sm" variant="danger" disabled={!!locked || !unstaged} title={locked ?? undefined} onClick={() => on.discard(f.path)}>
            {t("review.discard")}
          </Button>
        </span>
      </div>
      {open && f.preview && <p className="px-3 py-2 text-xs text-ac-muted">{t(NO_PREVIEW[f.preview])}</p>}
      {open && f.omitted && (
        <p className="px-3 py-2 text-xs text-ac-muted">
          {t("review.tooLarge", { added: f.added, removed: f.removed })}
        </p>
      )}
      {open &&
        f.hunks.map((h) => (
          <HunkView key={`${h.layer}-${h.hash}`} file={f.path} h={h} layout={layout} locked={locked} on={on} comments={comments} />
        ))}
    </div>
  );
}

export function Review({
  title,
  scope,
  files,
  shared,
  running,
  ready = true,
  loading,
  error,
  undoable,
  on,
  focus,
  compare,
  comments,
  bases,
  baseDefault,
  base,
}: {
  title: string;
  scope: ReviewScope;
  files: ReviewFileJson[];
  shared: string[];
  running: boolean;
  /** False while the files shown are not yet this session's and scope's own read: every action waits. */
  ready?: boolean;
  loading: boolean;
  error: string | null;
  undoable: boolean;
  on: ReviewActions;
  focus?: ReviewFocus;
  compare?: ReviewCompare;
  /** Absent where comments cannot reach the session: the Comment buttons stay off. */
  comments?: ReviewComments;
  /** Branch vs main: the candidate bases, the default first. */
  bases?: readonly string[];
  /** The base the CLI compares with when none is picked; null when there is no main line (nothing is picked until the person picks).
   *  Absent (a CLI without `baseDefault`, gui/src/older-cli.ts): the first candidate is the default. */
  baseDefault?: string | null;
  /** The picked base; null or absent is the default. */
  base?: string | null;
}) {
  const [layout, setLayout] = useState<"unified" | "split">("unified");
  const [current, setCurrent] = useState<string | null>(null);
  const LOCKED = t("review.locked");
  const READING = t("review.reading");
  const locked = running ? LOCKED : ready ? null : READING;
  // Small reviews start open and remember what was closed; large ones start closed and remember what was opened.
  const large = files.length > REVIEW_COLLAPSE_OVER;
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const isOpen = (p: string) => (large ? expanded.has(p) : !collapsed.has(p));
  const toggle = (p: string) => {
    const flip = (c: Set<string>) => (c.has(p) ? new Set([...c].filter((x) => x !== p)) : new Set([...c, p]));
    if (large) setExpanded(flip);
    else setCollapsed(flip);
  };
  const staged = useMemo(() => files.filter((f) => hasLayer(f, "staged")).length, [files]);
  const dirs = [...new Set(files.map((f) => dirOf(f.path)))];
  // The tree's own order: by folder as first seen, then the files in it.
  const order = useMemo(() => dirs.flatMap((d) => files.filter((f) => dirOf(f.path) === d).map((f) => f.path)), [files]);
  const shown = current ?? order[0] ?? null;
  const cards = useRef<HTMLDivElement>(null);
  const applied = useRef<number | null>(null);
  const scrollTo = useRef<string | null>(null);
  // Applied once per open, as soon as the target is among the files read.
  useEffect(() => {
    const file = focus?.file;
    if (!focus || !file || applied.current === focus.seq || !files.some((f) => f.path === file)) return;
    applied.current = focus.seq;
    setCurrent(file);
    setCollapsed((c) => (c.has(file) ? new Set([...c].filter((x) => x !== file)) : c));
    setExpanded((c) => (c.has(file) ? c : new Set([...c, file])));
    scrollTo.current = file;
  }, [focus, files]);
  // Once the card is first in its column: only as far as it must, so Scope and Layout above stay in view.
  useEffect(() => {
    if (!scrollTo.current || scrollTo.current !== shown) return;
    scrollTo.current = null;
    const card = [...(cards.current?.children ?? [])].find((el) => (el as HTMLElement).dataset.reviewFile === shown);
    card?.scrollIntoView?.({ block: "nearest" });
  }, [shown, focus]);
  // j / k: the next / previous file in the tree, scrolled to like an open at a file.
  const step = useRef<(by: 1 | -1) => void>(() => {});
  step.current = (by) => {
    if (order.length === 0) return;
    const at = shown ? order.indexOf(shown) : -1;
    const next = order[Math.min(order.length - 1, Math.max(0, at + by))];
    if (!next || next === shown) return;
    scrollTo.current = next;
    setCurrent(next);
  };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey || typing(e.target)) return;
      if (e.key !== "j" && e.key !== "k") return;
      e.preventDefault();
      step.current(e.key === "j" ? 1 : -1);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  const nBases = bases?.length ?? 0;
  // Without a main line even one candidate is a choice to make; with one, a single candidate is no choice.
  const pickBase = scope === "worktree" && !!on.setBase && (nBases >= 2 || (baseDefault === null && nBases >= 1)) ? bases! : null;
  const dflt = baseDefault === undefined ? (pickBase?.[0] ?? null) : baseDefault;
  const picked = pickBase ? (base && pickBase.includes(base) ? base : dflt && pickBase.includes(dflt) ? dflt : "") : "";
  return (
    <PageBody>
      <PageHeader
        eyebrow={t("review.eyebrow", { title })}
        title={t("review.title")}
        actions={
          <div className="flex items-center gap-2">
            <Segmented<ReviewScope>
              size="sm"
              label={t("review.scope")}
              value={scope}
              onChange={on.setScope}
              options={[
                { value: "uncommitted", label: t("review.scope.uncommitted") },
                { value: "turn", label: t("review.scope.turn") },
                { value: "session", label: t("review.scope.session") },
                { value: "worktree", label: t("review.scope.worktree") },
                { value: "staged", label: t("review.scope.staged") },
              ]}
            />
            <Segmented<"unified" | "split">
              size="sm"
              label={t("review.layout")}
              value={layout}
              onChange={setLayout}
              options={[
                { value: "unified", label: t("review.layout.unified") },
                { value: "split", label: t("review.layout.split") },
              ]}
            />
          </div>
        }
      />
      <div className="mb-3 flex items-center gap-2 rounded-[10px] border border-ac-line bg-ac-panel px-3 py-2 text-xs text-ac-muted">
        {running ? (
          <span className="inline-flex items-center gap-1.5 text-ac-warn-text">
            <SessionStateIcon state="working" /> {t("review.running")}
          </span>
        ) : (
          <span>{loading ? t("review.loading") : tp("review.changed", files.length)}</span>
        )}
        {compare?.ref && (
          <span className="font-ac-mono text-[11px] text-ac-soft">
            {t("review.compared", { ref: compare.ref })}
            {compare.sha ? ` (${compare.sha.slice(0, 7)})` : ""}
          </span>
        )}
        {pickBase && (
          <select
            aria-label={t("review.base")}
            value={picked}
            onChange={(e) => {
              if (e.target.value) on.setBase?.(e.target.value);
            }}
            className="h-6 rounded-md border border-ac-line2 bg-ac-panel px-1.5 font-ac-mono text-[11px] text-ac-text outline-none"
          >
            {picked === "" && (
              <option value="" disabled>
                {t("review.chooseBase")}
              </option>
            )}
            {pickBase.map((b) => (
              <option key={b} value={b}>
                {b}
              </option>
            ))}
          </select>
        )}
        {!!compare?.omitted && <span>{tp("review.omitted", compare.omitted)}</span>}
        {!!compare?.more && <span>{moreFiles(compare.more)}</span>}
        <span className="ml-auto">{t("review.bash")}</span>
      </div>
      {compare?.note && (
        <div role="status" className="mb-3 rounded-[10px] border border-ac-line bg-ac-panel px-3 py-2 text-xs text-ac-soft">
          {compare.note}
        </div>
      )}
      {shared.length > 0 && (
        <div role="status" className="mb-3 flex items-center gap-2 rounded-[10px] border border-ac-warn bg-ac-warn-tint px-3 py-2 text-xs text-ac-warn-text">
          <TriangleAlert className="size-3.5" /> {tp("review.shared", shared.length)}
        </div>
      )}
      {error && (
        <div role="alert" className="mb-3 rounded-[10px] border border-ac-alert bg-ac-alert-tint px-3 py-2 text-xs text-ac-alert-text">
          {error}
        </div>
      )}
      {comments && <Drafts c={comments} files={files} loading={loading} running={running} />}
      {files.length === 0 && !loading ? (
        !error && !compare?.note && <p className="py-10 text-center text-[13px] text-ac-muted">{t("review.empty")}</p>
      ) : (
        <div className="grid grid-cols-[260px_1fr] gap-3">
          <div className="self-start overflow-hidden rounded-[10px] border border-ac-line bg-ac-panel py-1" aria-label={t("review.files")} role="tree">
            {dirs.map((dir) => (
              <div key={dir} role="group">
                <div className="flex items-center gap-1.5 px-2.5 py-1 font-ac-mono text-[11px] text-ac-muted">
                  <ChevronDown className="size-3.5 text-ac-faint" />
                  {dir}/
                </div>
                {files
                  .filter((f) => dirOf(f.path) === dir)
                  .map((f) => (
                    <button
                      key={f.path}
                      type="button"
                      role="treeitem"
                      aria-current={f.path === shown ? "true" : undefined}
                      onClick={() => setCurrent(f.path)}
                      className={cn("relative mx-1 flex w-[calc(100%-8px)] items-center gap-2 rounded-md py-1 pl-6 pr-1.5 text-left", f.path === shown ? "bg-ac-raise" : "hover:bg-ac-raise")}
                    >
                      {f.path === shown && <Marker />}
                      <span className={cn("w-3 font-ac-mono text-[11px] font-semibold", STATUS_TONE[f.status])}>{f.status === "?" ? "A" : f.status}</span>
                      <span className="min-w-0 flex-1 truncate font-ac-mono text-[11.5px] text-ac-soft">{nameOf(f.path)}</span>
                      <span className="font-ac-mono text-[10.5px] text-ac-ok-text">+{f.added}</span>
                    </button>
                  ))}
              </div>
            ))}
          </div>
          <div ref={cards} className="space-y-3">
            {[...files].sort((a, b) => (a.path === shown ? -1 : b.path === shown ? 1 : 0)).map((f) => (
              <FileCard
                key={f.path}
                f={f}
                open={isOpen(f.path)}
                onToggle={() => toggle(f.path)}
                layout={layout}
                locked={locked}
                on={on}
                comments={comments}
              />
            ))}
            {undoable && (
              <div className="flex items-center gap-2 rounded-[10px] border border-ac-line bg-ac-panel px-3 py-2 text-[11px] text-ac-muted">
                <Undo2 className="size-3.5" /> {t("review.undoable")}
                <Button size="sm" variant="ghost" className="ml-auto" disabled={!!locked} title={locked ?? undefined} onClick={on.undo}>
                  {t("review.undo")}
                </Button>
              </div>
            )}
            <div className="flex items-center gap-2">
              {on.ship && (
                <Act onClick={on.ship} disabled={!ready} title={ready ? t("ship.openTip") : READING}>
                  {t("ship.open")}
                </Act>
              )}
              <Act onClick={on.commit} disabled={!!locked || staged === 0} title={locked ?? (staged === 0 ? t("review.stageFirst") : undefined)}>
                {t("review.commit", { count: staged })}
              </Act>
              {on.createPr && (
                <Act onClick={on.createPr} disabled={!ready} title={ready ? undefined : READING}>
                  {t("review.createPr")}
                </Act>
              )}
              {on.agentReview && (
                <Act onClick={on.agentReview} disabled={!ready} title={ready ? undefined : READING}>
                  {t("review.askCodex")}
                </Act>
              )}
              <span className="ml-auto inline-flex items-center gap-1.5 text-xs text-ac-muted">
                <SquareTerminal className="size-3.5" /> {t("review.rewind")}
              </span>
            </div>
          </div>
        </div>
      )}
    </PageBody>
  );
}
