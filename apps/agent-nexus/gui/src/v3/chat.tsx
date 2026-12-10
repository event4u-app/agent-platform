/** v3.1 chat view (spec §10.8), adapted from the reference board `v31.tsx`:
 *  the timeline of one session drawn from AS events. Read-only unless the
 *  caller passes the approval and question handlers (a bridged session). */

import { Fragment, useEffect, useMemo, useState, type ReactNode } from "react";
import { Check, ChevronDown, ChevronRight, ChevronUp, ClipboardCopy, Eraser, FolderGit2, Hand, ListChecks, MessageCircleQuestion, MessageSquare, TriangleAlert } from "lucide-react";

import { cn } from "../lib/utils.js";
import { Button } from "../ui/Button.js";
import { TextInput } from "../ui/TextInput.js";
import { SessionStateIcon } from "../ui/SessionStateIcon.js";
import { t, tp } from "../i18n/index.js";
import { sessionMarkdown } from "./chat-export.js";
import { conversationNotice } from "./conversation-notice.js";
import { OwnerCardView } from "./owner-card.js";
import { Pinnable, type PinHandlers } from "./pin-button.js";
import { FileInSpaceButton } from "./space-file-button.js";
import { Act } from "./kit.js";
import { LinkedText, Markdown } from "./markdown/Markdown.js";
import { localImage } from "./local-image.js";
import { fold, type AsEvent, type ChatRow, type DiffHunk } from "./timeline.js";
import { VirtualList } from "./virtual.js";

/** `shots`: the images' data URLs where this window has them (sent from here, or read from the transcript); a click
 *  opens one. `loading`: they are still being read, so the count of the missing ones is not said yet. */
export function Bubble({ children, images = 0, shots, onOpen, loading = false }: { children: ReactNode; images?: number; shots?: readonly (string | null)[]; onOpen?: (src: string, n: number) => void; loading?: boolean }) {
  // 8.2: only images this window holds; a remote address in a transcript is never drawn (it would make a request).
  const seen = (shots ?? []).map(localImage).filter((x): x is string => !!x);
  return (
    <div className="ml-auto w-fit max-w-[78%] whitespace-pre-wrap rounded-[10px] bg-ac-raise px-3.5 py-2 text-[13px] text-ac-text">
      {seen.length > 0 && (
        <div className={cn("flex flex-wrap gap-1.5", children ? "mb-1.5" : "")}>
          {seen.map((src, i) => (
            <button key={i} type="button" aria-label={t("chatPane.image.open", { n: i + 1 })} title={t("chatPane.image.openTitle")} onClick={() => onOpen?.(src, i + 1)} className="overflow-hidden rounded-md border border-ac-line2 hover:border-ac-brand-line">
              <img src={src} alt="" className="block max-h-[140px] max-w-[220px] object-contain" />
            </button>
          ))}
        </div>
      )}
      {children}
      {!loading && images > seen.length && <span className="mt-1 block text-[11px] text-ac-muted">{tp("chatPane.images", images)}</span>}
    </div>
  );
}

/** `numbered={false}`: the hunks carry no real line numbers (a diff typed into a
 *  message without `@@` headers), so none are shown. */
export function DiffLines({ hunks, numbered = true }: { hunks: DiffHunk[]; numbered?: boolean }) {
  return (
    <div className="font-ac-mono text-[11.5px] leading-[1.55]">
      {hunks.map((h, hi) => {
        let oldN = h.oldStart;
        let newN = h.newStart;
        return h.lines.map((l, i) => {
          const k = l[0] === "+" ? "+" : l[0] === "-" ? "-" : " ";
          const n = k === "-" ? oldN++ : (k === " " && oldN++, newN++);
          return (
            <div key={`${hi}-${i}`} className="flex whitespace-pre px-3" style={{ background: k === "+" ? "var(--as-diff-add-line)" : k === "-" ? "var(--as-diff-del-line)" : undefined }}>
              {numbered && <span className="w-8 shrink-0 select-none text-right text-ac-faint">{n}</span>}
              <span className={cn("w-4 shrink-0 select-none text-center", k === "+" ? "text-ac-ok-text" : k === "-" ? "text-ac-alert-text" : "text-ac-faint")}>{k}</span>
              <span className="text-ac-soft">{l.slice(1)}</span>
            </div>
          );
        });
      })}
    </div>
  );
}

const TONE = { running: "bg-ac-info", ok: "bg-ac-ok", failed: "bg-ac-alert" } as const;
/** The label a tool card shows for an edit: a tool-operation name like Read or Bash, so it stays English in every language. */
const shown = (name: string) => (name === "Edit" || name === "MultiEdit" || name === "Write" ? "Update" : name);

export function ToolCard({ row }: { row: Extract<ChatRow, { k: "tool" }> }) {
  const hasDiff = row.diffs.some((d) => d.hunks.length);
  const [open, setOpen] = useState(false);
  const counts = row.diffs.length ? ` +${row.diffs.reduce((n, d) => n + d.added, 0)} −${row.diffs.reduce((n, d) => n + d.removed, 0)}` : "";
  const arg = `${row.summary}${counts}${!hasDiff && row.result ? `  ${row.result}` : ""}`;
  return (
    <div className="overflow-hidden rounded-[10px] border border-ac-line bg-ac-panel">
      <button type="button" aria-expanded={hasDiff ? open : undefined} disabled={!hasDiff} onClick={() => setOpen((v) => !v)} className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs">
        {open ? <ChevronDown className="size-3.5 text-ac-faint" /> : <ChevronRight className={cn("size-3.5", hasDiff ? "text-ac-faint" : "text-transparent")} />}
        <span className={cn("size-1.5 shrink-0 rounded-full", TONE[row.state])} aria-label={t(`chatPane.tool.state.${row.state}`)} />
        <span className="shrink-0 font-semibold text-ac-text">{shown(row.name)}</span>
        <span className="min-w-0 truncate font-ac-mono text-[11.5px] text-ac-muted">{arg}</span>
      </button>
      {open && hasDiff && (
        <div className="border-t border-ac-line">
          {row.diffs.map((d) => (
            <DiffLines key={d.path} hunks={d.hunks} />
          ))}
        </div>
      )}
    </div>
  );
}

export function SubagentRow({ row, worktree }: { row: Extract<ChatRow, { k: "subagent" }>; worktree?: string | null }) {
  return (
    <div className="flex items-center gap-2 rounded-[10px] border border-ac-line bg-ac-panel px-3 py-1.5 text-xs">
      <SessionStateIcon state={row.state === "running" ? "working" : "done"} />
      <span className="font-semibold text-ac-text">{t("chatPane.subagent.task")}</span>
      <span className="min-w-0 truncate text-ac-muted">
        {row.type} · {row.description}
      </span>
      {row.state === "failed" && <span className="shrink-0 text-[11px] text-ac-alert-text">{t("chatPane.subagent.failed")}</span>}
      {worktree && (
        <span className="inline-flex shrink-0 items-center gap-1 font-ac-mono text-[11px] text-ac-violet-text" title={t("chatPane.subagent.worktree")}>
          <FolderGit2 className="size-3" />
          {worktree}
        </span>
      )}
      <span className="ml-auto shrink-0 text-[11px] text-ac-faint">{t("chatPane.subagent.fromTranscript")}</span>
    </div>
  );
}

/** Where a read-only card is answered, when the caller says nothing else. */
export const inTerminal = (): string => t("chatPane.inTerminal");

export function ApprovalCard({ row, agent = "Claude", unanswerable = inTerminal(), onAllow, onAlways, onDeny }: { row: Extract<ChatRow, { k: "approval" }>; agent?: string; unanswerable?: string; onAllow?: () => void; onAlways?: () => void; onDeny?: () => void }) {
  const [focused, setFocused] = useState(false);
  if (row.resolved)
    return (
      <div className="flex items-center gap-2 rounded-[10px] border border-ac-line bg-ac-panel px-3 py-1.5 text-xs text-ac-muted">
        <Hand className="size-3.5" /> {row.tool} {row.resolved === "allow" ? t("approvals.resolved.allow") : t("approvals.resolved.deny")}
        <span className="min-w-0 truncate font-ac-mono text-[11px]">{row.summary}</span>
      </div>
    );
  const title = row.tool === "Bash" ? t("approvals.ask.run", { agent }) : row.tool === "Write" || row.tool === "Edit" ? t("approvals.ask.change", { agent }) : t("approvals.ask.use", { agent, tool: row.tool });
  return (
    <div
      role="group"
      aria-label={title}
      tabIndex={onAllow ? 0 : undefined}
      onFocus={() => setFocused(true)}
      onBlur={(e) => !e.currentTarget.contains(e.relatedTarget as Node | null) && setFocused(false)}
      // ↵ on the card itself allows once; on a button, the button's own Enter does what it says.
      onKeyDown={(e) => e.key === "Enter" && e.target === e.currentTarget && onAllow && (e.preventDefault(), onAllow())}
      className="rounded-[10px] border border-ac-warn bg-ac-warn-tint p-3 outline-none focus-visible:border-ac-brand-line"
    >
      <div className="flex items-center gap-2 text-[13px] font-medium text-ac-warn-text">
        <Hand className="size-4" /> {title}
      </div>
      <div className="mt-2 break-all rounded-md border border-ac-line bg-ac-bg px-2.5 py-1.5 font-ac-mono text-xs text-ac-text">{row.summary || row.tool}</div>
      {row.card && <OwnerCardView card={row.card} />}
      {onAllow ? (
        <div className="mt-2.5 flex flex-wrap items-center gap-2">
          {/* The key is printed only while it works: when the card has focus. */}
          <Act kind="accent" kbd={focused ? "↵" : undefined} onClick={onAllow}>
            <Check /> {t("approvals.allowOnce")}
          </Act>
          {/* "Always" only with a typed reach: a rule whose reach cannot be read is answered once (3.2). */}
          {onAlways && row.rule && row.reach && (
            <Button size="sm" onClick={onAlways} title={t("approvals.alwaysTitle", { rule: row.rule })}>
              {t("approvals.always", { rule: row.rule })}
            </Button>
          )}
          <Button size="sm" variant="danger" onClick={onDeny}>
            {t("approvals.deny")}
          </Button>
          {onAlways && row.rule && !row.reach && <span className="text-[11px] text-ac-muted">{t("approvals.noReach")}</span>}
          <span className="ml-auto text-[11px] text-ac-muted">{t("approvals.sameRule")}</span>
        </div>
      ) : (
        <p className="mt-2 text-[11px] text-ac-muted">{unanswerable}</p>
      )}
    </div>
  );
}

/** One answer per question: the typed Other wins over the picks; several picks join with ", ". Pure. */
export function answerOf(picked: readonly string[] | undefined, other: string | undefined): string {
  return other?.trim() || (picked ?? []).join(", ");
}

export function QuestionCard({ row, unanswerable = inTerminal(), onAnswer, onSkip }: { row: Extract<ChatRow, { k: "question" }>; unanswerable?: string; onAnswer?: (answers: Record<string, string>) => void; onSkip?: () => void }) {
  const [picked, setPicked] = useState<Record<string, string[]>>({});
  const [other, setOther] = useState<Record<string, string>>({});
  if (row.resolved)
    return (
      <div data-answered="" className="rounded-[10px] border border-ac-line bg-ac-panel px-3 py-1.5 text-xs text-ac-muted">
        {row.questions.map((q) => (
          <div key={q.question} className="flex items-center gap-2">
            <MessageCircleQuestion className="size-3.5 shrink-0" />
            <span className="min-w-0 truncate">{q.question}</span>
            {row.resolved?.answers ? <span className="shrink-0 font-medium text-ac-text">{row.resolved.answers[q.question] ?? "—"}</span> : <span className="shrink-0">{t("chatPane.question.notAnswered")}</span>}
          </div>
        ))}
      </div>
    );
  const all = (p: Record<string, string[]>, o: Record<string, string>) => Object.fromEntries(row.questions.map((q) => [q.question, answerOf(p[q.question], o[q.question])]));
  const complete = (a: Record<string, string>) => row.questions.every((q) => a[q.question]);
  const send = (p = picked, o = other) => {
    const a = all(p, o);
    if (onAnswer && complete(a)) onAnswer(a);
  };
  const choose = (q: string, o: string, multi: boolean) => {
    const cur = picked[q] ?? [];
    const next = { ...picked, [q]: multi ? (cur.includes(o) ? cur.filter((x) => x !== o) : [...cur, o]) : [o] };
    const nextOther = { ...other, [q]: "" };
    setPicked(next);
    setOther(nextOther);
    // Single picks on every question go at once; several picks wait for Answer.
    if (!row.questions.some((x) => x.multiSelect)) send(next, nextOther);
  };
  return (
    <div className="rounded-[10px] border border-ac-info bg-ac-info-tint p-3 text-[13px]">
      {row.questions.map((q) => (
        <div key={q.question} className="mb-2.5 last:mb-0">
          <div className="flex items-center gap-2 font-medium text-ac-info-text">
            <MessageCircleQuestion className="size-4" /> {q.question}
            {q.multiSelect && <span className="text-[11px] font-normal text-ac-muted">{t("chatPane.question.pickAny")}</span>}
          </div>
          <div role={q.multiSelect ? "group" : "radiogroup"} aria-label={q.question} className="mt-1.5 flex flex-wrap items-center gap-1.5">
            {q.options.map((o) => {
              const on = (picked[q.question] ?? []).includes(o) && !other[q.question]?.trim();
              return (
                <Button key={o} size="sm" role={q.multiSelect ? "checkbox" : "radio"} aria-checked={on} variant={on ? "primary" : undefined} disabled={!onAnswer} onClick={() => choose(q.question, o, !!q.multiSelect)}>
                  {on && <Check />}
                  {o}
                </Button>
              );
            })}
            {onAnswer && (
              <TextInput
                aria-label={t("chatPane.question.otherAnswer", { question: q.question })}
                placeholder={t("chatPane.question.otherPlaceholder")}
                className="w-[180px]"
                value={other[q.question] ?? ""}
                onChange={(e) => setOther({ ...other, [q.question]: e.target.value })}
                onKeyDown={(e) => e.key === "Enter" && (e.preventDefault(), send())}
              />
            )}
          </div>
        </div>
      ))}
      {onAnswer ? (
        <div className="mt-2.5 flex items-center gap-2">
          <Button size="sm" variant="primary" disabled={!complete(all(picked, other))} onClick={() => send()}>
            {t("chatPane.question.answer")}
          </Button>
          {onSkip && (
            <Button size="sm" variant="ghost" onClick={onSkip} title={t("chatPane.question.skipTitle")}>
              {t("chatPane.question.skip")}
            </Button>
          )}
        </div>
      ) : (
        <p className="mt-2 text-[11px] text-ac-muted">{unanswerable}</p>
      )}
    </div>
  );
}

/** A user message from the history whose images this window never had: read from the transcript once its bubble is
 *  drawn (the loader caches them), so a long conversation does not fetch every image up front. */
function HistoryBubble({ id, part, text, images, load, onOpen }: { id: string; part?: string; text: string; images: number; load: (id: string, index: number, part?: string) => Promise<string | null>; onOpen?: (src: string, n: number) => void }) {
  const [shots, setShots] = useState<(string | null)[] | null>(null);
  useEffect(() => {
    let live = true;
    setShots(null);
    void Promise.all(Array.from({ length: images }, (_, i) => load(id, i, part).catch(() => null))).then((s) => live && setShots(s));
    return () => {
      live = false;
    };
  }, [id, part, images, load]);
  return (
    <Bubble images={images} shots={shots ?? undefined} loading={shots === null} onOpen={onOpen}>
      {text && <LinkedText text={text} />}
    </Bubble>
  );
}

function ChatRowView({ row, on, agent }: { row: ChatRow; on: ChatHandlers; agent?: string }) {
  switch (row.k) {
    case "user": {
      const shots = row.images ? on.imagesOf?.(row) : undefined;
      const bubble = !shots && row.images > 0 && on.loadImage ? <HistoryBubble id={row.id} part={row.part} text={row.text} images={row.images} load={on.loadImage} onOpen={on.openImage} /> : <Bubble images={row.images} shots={shots} onOpen={on.openImage}>{row.text && <LinkedText text={row.text} />}</Bubble>;
      if (!row.via) return bubble;
      return (
        <div data-row="user" className="flex flex-col items-end gap-0.5">
          {bubble}
          <span className="text-[11px] text-ac-faint" title={t("approvals.input.notTyped")}>
            {t(`approvals.input.${row.via}`)}
          </span>
        </div>
      );
    }
    case "assistant":
      // Prose keeps a readable measure; a table may use the whole width of the chat.
      return <Markdown source={row.text} live={row.live} className={cn("[&>*]:max-w-[86%] [&>[data-md-table]]:max-w-full", row.live && "[&>*:last-child]:after:ml-0.5 [&>*:last-child]:after:animate-pulse [&>*:last-child]:after:content-['▍']")} />;
    case "tool":
      return <ToolCard row={row} />;
    case "subagent":
      return <SubagentRow row={row} worktree={on.worktreeOf?.(row.agentId ?? row.id) ?? null} />;
    case "approval":
      if (on.stale?.has(row.id)) return <ApprovalCard row={row} agent={agent} unanswerable={staleCard()} />;
      return <ApprovalCard row={row} agent={agent} unanswerable={on.unanswerable} onAllow={on.approve && (() => on.approve!(row.id, false))} onAlways={on.approve && (() => on.approve!(row.id, true))} onDeny={on.deny && (() => on.deny!(row.id))} />;
    case "question":
      if (on.stale?.has(row.id)) return <QuestionCard row={row} unanswerable={staleCard()} />;
      return <QuestionCard row={row} unanswerable={on.unanswerable} onAnswer={on.answer && ((a) => on.answer!(row.id, a))} onSkip={on.skip && (() => on.skip!(row.id))} />;
    case "plan":
      return (
        <div className="rounded-[10px] border border-ac-line bg-ac-panel px-3 py-2 text-[13px] text-ac-soft">
          <div className="mb-1 flex items-center gap-2 text-xs font-semibold text-ac-text">
            <ListChecks className="size-3.5" /> {t("chatPane.plan")}
          </div>
          <Markdown source={row.text} />
        </div>
      );
    case "error":
      return (
        <div role="alert" className="flex items-center gap-2 rounded-[10px] border border-ac-alert bg-ac-alert-tint px-3 py-1.5 text-xs text-ac-alert-text">
          <TriangleAlert className="size-3.5" /> {row.message}
        </div>
      );
    case "notice": {
      // A clear and a missing part are worded here (the CLI stores no text for them); the rows above a clear stay unchanged (D4).
      const own = conversationNotice(row.kind, row.kind === "cleared" ? row.carry : undefined);
      if (own)
        return (
          <div data-row="notice" data-kind={row.kind} className="flex items-center gap-2 text-[11px] text-ac-faint" title={own.tip}>
            <span className="h-px flex-1 bg-ac-line" />
            {row.kind === "cleared" ? <Eraser className="size-3 shrink-0" /> : <TriangleAlert className="size-3 shrink-0" />}
            <span className="max-w-[70%] text-center">
              {own.text}
              {own.detail && <span className="block text-ac-muted">{own.detail}</span>}
            </span>
            <span className="h-px flex-1 bg-ac-line" />
          </div>
        );
      return (
        <div data-row="notice" className="flex items-center gap-2 text-[11px] text-ac-faint" title={row.kind === "task" ? t("chatPane.notice.taskTip") : t("chatPane.notice.summaryTip")}>
          <span className="h-px flex-1 bg-ac-line" />
          {row.kind === "task" ? <Check className="size-3" /> : <ListChecks className="size-3" />}
          <span className="max-w-[70%] truncate">{row.text}</span>
          <span className="h-px flex-1 bg-ac-line" />
        </div>
      );
    }
  }
}

export interface ChatHandlers {
  approve?: (id: string, always: boolean) => void;
  deny?: (id: string) => void;
  answer?: (id: string, answers: Record<string, string>) => void;
  /** Decline an open question: the agent goes on without an answer. */
  skip?: (id: string) => void;
  /** What an open card says when it cannot be answered here (read-only, not connected). */
  unanswerable?: string;
  /** A subagent's worktree name from its hook record, when it has one. */
  worktreeOf?: (agentId: string) => string | null;
  /** Cards asked before this chat opened: the agent no longer waits for them, so they say so instead of offering buttons. */
  stale?: ReadonlySet<string>;
  /** The data URLs of a message's images, where this window sent it and still has them. */
  imagesOf?: (row: { id: string; text: string; images: number }) => readonly (string | null)[] | undefined;
  /** Open an image of a message large (the image editor). */
  openImage?: (src: string, n: number) => void;
  /** Image `index` of a history message, read from the session's transcript as a data URL; null when it cannot be. */
  loadImage?: (id: string, index: number, part?: string) => Promise<string | null>;
  /** Pin a message to carry it over a clear (D10): a small control on each user and assistant message; absent: none. */
  pin?: PinHandlers;
  /** File in Space (road-to-a-memory-that-travels-with-its-owner 3.3): a control on each user and assistant message that
   *  opens the capture form with the message's text; absent: none. */
  file?: (text: string) => void;
}

/** What a card from before the chat opened says: the new connection cannot answer it, a message can. */
export const staleCard = (): string => t("chatPane.stale");

/** "12 earlier prompts — load more". Pure. */
export function earlierLabel(prompts: number): string {
  return prompts > 0 ? tp("chatPane.earlier", prompts) : t("chatPane.earlierSteps");
}

/** The strip over a conversation that does not start at its beginning: says so and loads the turns before. */
export function EarlierTurns({ prompts, load }: { prompts: number; load: () => Promise<void> }) {
  const [state, setState] = useState<"idle" | "loading" | "failed">("idle");
  const go = () => {
    setState("loading");
    load().then(
      () => setState("idle"),
      () => setState("failed"),
    );
  };
  return (
    <div className="flex h-7 shrink-0 items-center gap-2 border-b border-ac-line px-3 text-[11px] text-ac-muted">
      <span>{state === "failed" ? t("chatPane.earlierFailed") : t("chatPane.startsEarlier")}</span>
      <button type="button" disabled={state === "loading"} onClick={go} className="inline-flex h-6 items-center gap-1.5 rounded-md px-2 text-ac-text hover:bg-ac-raise disabled:opacity-70 [&_svg]:size-3.5">
        <ChevronUp />
        {state === "loading" ? t("chatPane.reading") : earlierLabel(prompts)}
      </button>
    </div>
  );
}

/** Put text on the clipboard that is still being read. The clipboard item is created inside the
 *  click, so the browser keeps the user's gesture while the text arrives. */
function copyLater(text: Promise<string>): Promise<void> {
  const c = navigator.clipboard;
  if (!c) return Promise.reject(new Error("no clipboard"));
  if (c.write && typeof ClipboardItem !== "undefined") return c.write([new ClipboardItem({ "text/plain": text.then((t) => new Blob([t], { type: "text/plain" })) })]);
  return text.then((t) => c.writeText(t));
}

/** Copies `rows` as Markdown; with `full`, the whole conversation is read first, so the copy is never a cut. */
export function copyRows(rows: readonly ChatRow[], full?: () => Promise<readonly ChatRow[]>): Promise<void> {
  return full ? copyLater(full().then((r) => sessionMarkdown(r))) : (navigator.clipboard?.writeText(sessionMarkdown(rows)) ?? Promise.reject(new Error("no clipboard")));
}

/** Copies the whole conversation as Markdown, from the source text of every row. `full`: the
 *  conversation goes back further than `rows`; it is read first, so the copy is never a cut. */
export function CopyConversation({ rows, full }: { rows: readonly ChatRow[]; full?: () => Promise<readonly ChatRow[]> }) {
  const [done, setDone] = useState(false);
  useEffect(() => {
    if (!done) return;
    const id = setTimeout(() => setDone(false), 1500);
    return () => clearTimeout(id);
  }, [done]);
  const label = done ? t("chatPane.copied") : t("chatPane.copy");
  return (
    <button
      type="button"
      aria-label={label}
      title={done ? t("chatPane.copiedTitle") : full ? t("chatPane.copyFullTitle") : t("chatPane.copyTitle")}
      disabled={!rows.length}
      onClick={() => void copyRows(rows, full).then(() => setDone(true), () => {})}
      className="inline-flex h-6 items-center gap-1.5 rounded-md px-2 text-[11px] text-ac-muted hover:bg-ac-raise hover:text-ac-text disabled:opacity-70 [&_svg]:size-3.5"
    >
      {done ? <Check /> : <ClipboardCopy />}
      {label}
    </button>
  );
}

/** The conversation before the loaded part: how many prompts, how to load them, how to read all of it. */
export interface Earlier {
  prompts: number;
  load: () => Promise<void>;
  all: () => Promise<readonly AsEvent[]>;
}

/** The prompts that give the pinned one its context: the last five up to it, and the chat's
 *  first when it is not among them; `latest`: the pinned one is the last message you sent.
 *  `numbers`: each recent prompt's place in the whole chat (#1 is the first message), counting the
 *  `before` prompts not loaded (owner, 2026-11-30: "#1, #2, #3 … dann sieht man, wenn man #178 abgeschickt hat"). Pure. */
export function promptContext(rows: readonly ChatRow[], pinned: Extract<ChatRow, { k: "user" }>, before = 0): { recent: string[]; first: string | null; latest: boolean; numbers: number[] } {
  const prompts = rows.filter((r): r is Extract<ChatRow, { k: "user" }> => r.k === "user");
  const at = prompts.findIndex((r) => r.id === pinned.id);
  const upTo = prompts.slice(0, at + 1);
  const recent = upTo.slice(-5);
  const from = before + upTo.length - recent.length + 1;
  return { recent: recent.map((r) => r.text), first: upTo.length > recent.length ? upTo[0].text : null, latest: at === prompts.length - 1, numbers: recent.map((_, i) => from + i) };
}

/** The latest prompt above the row at the top of the view; none while it is still in view. Pure. */
export function promptAbove(rows: readonly ChatRow[], top: number): Extract<ChatRow, { k: "user" }> | null {
  for (let i = Math.min(top, rows.length) - 1; i >= 0; i--) {
    const r = rows[i];
    if (r.k === "user") return r;
  }
  return null;
}

/** The prompt a terminal's own sticky line names (Claude Code shows it while the prompt is scrolled out of
 *  view, cut to the terminal's width): the latest prompt that starts with it. Pure. */
export function promptNamed(rows: readonly ChatRow[], line: string): Extract<ChatRow, { k: "user" }> | null {
  const flat = (t: string) => t.replace(/\s+/g, " ").trim();
  const head = flat(line.replace(/…\s*$/, ""));
  if (!head) return null;
  for (let i = rows.length - 1; i >= 0; i--) {
    const r = rows[i];
    if (r.k === "user" && flat(r.text).startsWith(head)) return r;
  }
  return null;
}

/** Longer than this, or on more than two lines, a single message is cut and its strip unfolds. */
const PIN_CUT = 180;

/** The prompt the view is answering, in the compact hint's strip look (owner, 2026-11-27): shown only while
 *  that prompt is out of view (owner, 2026-11-29). Two lines; Show context unfolds the chat's first message
 *  and the last five. `loadFirst` reads the first message when only the end was read. */
export function PromptStrip({ recent, first, loadFirst, latest = true, numbers }: { recent: readonly string[]; first: string | null; loadFirst?: () => Promise<string | null>; /** It is the last message you sent (else one further up, as the view is scrolled). */ latest?: boolean; /** Each recent message's number in the chat (#1 the first), when known. */ numbers?: readonly number[] }) {
  const [open, setOpen] = useState(false);
  const [loaded, setLoaded] = useState<string | null>(null);
  const text = recent[recent.length - 1] ?? "";
  if (!text) return null;
  const head = first ?? loaded;
  const no = numbers?.length === recent.length ? numbers : null;
  const more = recent.length > 1 || first != null || !!loadFirst || text.length > PIN_CUT || text.split("\n").length > 2;
  const toggle = () => {
    if (!open && loadFirst && first == null && loaded == null) void loadFirst().then((t) => setLoaded(t && !recent.includes(t) ? t : null), () => undefined);
    setOpen((o) => !o);
  };
  return (
    <div role="status" aria-label={latest ? t("chatPane.prompt.last") : t("chatPane.prompt.earlier")} className="shrink-0 border-b border-ac-line bg-ac-panel">
      <div className="flex items-center gap-3 px-4 py-1.5">
        <MessageSquare className={cn("size-4 shrink-0", latest ? "text-ac-info-text" : "text-ac-muted")} aria-hidden />
        <div className="min-w-0 flex-1">
          {/* Says which message it is (owner, 2026-11-29): the last one you sent, or one further up as the view is scrolled. */}
          <span data-prompt-label="" className="block text-[11px] leading-3 text-ac-faint">
            {latest ? t("chatPane.prompt.last") : t("chatPane.prompt.earlier")}
            {no && ` (#${no[no.length - 1]})`}
          </span>
          <p data-prompt-text="" className="line-clamp-2 whitespace-pre-wrap text-xs leading-snug text-ac-soft">
            {text}
          </p>
        </div>
        {more && (
          <Act kind="accent" expanded={open} onClick={toggle}>
            {open ? t("chatPane.prompt.hide") : t("chatPane.prompt.showContext")}
          </Act>
        )}
      </div>
      {open && (
        <ol aria-label={t("chatPane.prompt.context")} className="max-h-[50vh] overflow-y-auto border-t border-ac-line px-4 py-1.5">
          {[...(head ? [{ k: "first", t: head, n: no ? 1 : null }] : []), ...recent.map((t, i) => ({ k: `r${i}`, t, n: no ? no[i] : null }))].map((m, i) => {
            // Between the first message and the last five: the messages left out (owner, 2026-11-30: "ein … in der Mitte").
            const skipped = i === 1 && head ? (no ? no[0] - 2 : null) : 0;
            return (
              <Fragment key={m.k}>
                {skipped !== 0 && (
                  <li role="separator" aria-label={skipped ? tp("chatPane.prompt.skipped", skipped) : t("chatPane.prompt.skippedSome")} className="flex items-center gap-2 py-0.5 text-[11px] leading-3 text-ac-faint">
                    <span className="h-px flex-1 bg-ac-line" />
                    <span aria-hidden>{skipped ? t("chatPane.prompt.more", { count: skipped }) : "⋯"}</span>
                    <span className="h-px flex-1 bg-ac-line" />
                  </li>
                )}
            <li className={cn("flex py-1.5 text-xs leading-snug", i > 0 && skipped === 0 && "border-t border-ac-line")}>
              {/* Its number in the chat, in the icon's column so the texts stay aligned with the strip's (owner, 2026-11-30). */}
              <span data-prompt-no="" aria-hidden={!m.n} className={cn("w-7 shrink-0 whitespace-nowrap pr-1.5 text-right text-[11px] tabular-nums leading-[16.5px] text-ac-faint", m.k === "first" && "pt-3.5")}>
                {m.n ? `#${m.n}` : ""}
              </span>
              <span className="min-w-0 flex-1">
                {/* The same small, faint label as the strip's "Your last message" (owner, 2026-11-29). */}
                {m.k === "first" && <span data-prompt-label="" className="mb-0.5 block text-[11px] leading-3 text-ac-faint">{t("chatPane.prompt.first")}</span>}
                <span data-prompt-body="" className="block whitespace-pre-wrap text-ac-soft">
                  {m.t}
                </span>
              </span>
            </li>
              </Fragment>
            );
          })}
        </ol>
      )}
    </div>
  );
}

/** File in Space on a message (what was said, by either side); `children` unchanged without a handler. */
function Fileable({ row, file, children }: { row: ChatRow; file?: (text: string) => void; children: ReactNode }) {
  if (!file || (row.k !== "user" && row.k !== "assistant")) return <>{children}</>;
  const text = row.text;
  return (
    <div className="group relative">
      {children}
      <FileInSpaceButton onClick={() => file(text)} />
    </div>
  );
}

/** The timeline of one session. `notice` sits above it (version or read-only banner).
 *  `copyBar={false}`: the caller puts "Copy conversation" into its own header.
 *  `earlier`: the events start after the beginning; a strip says so and loads the turns before. */
export function ChatTimeline({ events, on = {}, notice, copyBar = true, agent, earlier }: { events: readonly AsEvent[]; on?: ChatHandlers; notice?: ReactNode; copyBar?: boolean; /** Who asks, on approval cards: Claude unless said. */ agent?: string; earlier?: Earlier | null }) {
  const f = useMemo(() => fold(events), [events]);
  const [top, setTop] = useState(0);
  const pinned = promptAbove(f.rows, top);
  const context = useMemo(() => (pinned ? promptContext(f.rows, pinned, earlier?.prompts ?? 0) : null), [f.rows, pinned, earlier?.prompts]);
  // Read from the end, the chat's first prompt is not among the rows: the strip reads it when it unfolds.
  const loadFirst = earlier ? () => earlier.all().then((all) => fold(all).rows.find((r) => r.k === "user")?.text ?? null) : undefined;
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {notice}
      {copyBar && f.rows.length > 0 && (
        <div className="flex h-7 shrink-0 items-center justify-end border-b border-ac-line px-3">
          <CopyConversation rows={f.rows} full={earlier ? () => earlier.all().then((all) => fold(all).rows) : undefined} />
        </div>
      )}
      {/* The prompt the view is answering, only while it is scrolled out of view (owner, 2026-11-29); "starts
          earlier" sits under it (owner, 2026-11-30). */}
      {f.rows.length > 0 && pinned && context && <PromptStrip key={pinned.id} recent={context.recent} first={context.first} latest={context.latest} numbers={context.numbers} loadFirst={context.first == null ? loadFirst : undefined} />}
      {earlier && <EarlierTurns prompts={earlier.prompts} load={earlier.load} />}
      {f.rows.length === 0 ? (
        <p className="m-auto text-[13px] text-ac-muted">{t("chatPane.empty")}</p>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col">
          <VirtualList label={t("chatPane.conversation")} className="relative min-h-0 flex-1 overflow-y-auto px-6 py-4" items={f.rows} keyOf={(r) => `${r.k}:${r.id}`} render={(r) => (
            <Fileable row={r} file={on.file}>
              <Pinnable row={r} pin={on.pin}>
                <ChatRowView row={r} on={on} agent={agent} />
              </Pinnable>
            </Fileable>
          )} onTop={setTop} />
        </div>
      )}
    </div>
  );
}
