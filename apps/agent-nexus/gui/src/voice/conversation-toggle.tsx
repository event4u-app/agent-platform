/**
 * The per-session conversation-mode switch beside the mic (3.2, D8): on and off
 * are visible, "Talk" opens the mic by key while the mode is on, and the
 * controller's latest note for this session is one short line. Talk opens the
 * mic when it is pressed and reports while it is held (3.7 `key-held`: allow
 * once only while it is down). Presentational.
 */
import { MessagesSquare } from "lucide-react";
import { t, type TKey } from "../i18n/index.js";
import type { StartDetail } from "./conversation-store.js";

const NOTES: Record<string, TKey> = {
  "mode.on": "voice.note.mode.on",
  "mode.off": "voice.note.mode.off",
  "mode.idle": "voice.note.mode.idle",
  "mode.locked": "voice.note.mode.locked",
  "mode.unanswered": "voice.note.mode.unanswered",
  "approval.off": "voice.note.approval.off",
  "approval.not_held": "voice.note.approval.not_held",
  "approval.not_heard": "voice.note.approval.not_heard",
  "approval.none": "voice.note.approval.none",
  "approval.allowed": "voice.note.approval.allowed",
  "approval.settled": "voice.note.approval.settled",
  "approval.not_applied": "voice.note.approval.not_applied",
  "approval.applying": "voice.note.approval.applying",
  "selfopen.no_tone": "voice.note.selfopen.no_tone",
  "answer.settled": "voice.note.answer.settled",
  "approval.screen_only": "voice.note.approval.screen_only",
  "interrupt.cancelled": "voice.note.interrupt.cancelled",
  "interrupt.no_target": "voice.note.interrupt.no_target",
  "refused.approval": "voice.note.refused.approval",
  "refused.mode": "voice.note.refused.mode",
  "refused.model": "voice.note.refused.model",
  "refused.account": "voice.note.refused.account",
  "start.announced": "voice.note.start.announced",
  "start.question": "voice.note.start.question",
  "start.started": "voice.note.start.started",
  "start.failed": "voice.note.start.failed",
  "start.refused": "voice.note.start.refused",
  "start.pending": "voice.note.start.pending",
  "start.cancelled": "voice.note.start.cancelled",
  "start.no_prompt": "voice.note.start.no_prompt",
  "voice.not_open": "voice.note.voice.not_open",
  "status.summary": "voice.note.status.summary",
  "status.session": "voice.note.status.session",
  "status.ambiguous": "voice.note.status.ambiguous",
  "status.unknown": "voice.note.status.unknown",
  "later.kept": "voice.note.later.kept",
  "later.none": "voice.note.later.none",
  "ear.unavailable": "voice.note.ear.unavailable",
  "quiet.unknown": "voice.note.quiet.unknown",
  "voice.busy": "voice.note.voice.busy",
  "send.off": "voice.note.send.off",
  "send.no_text": "voice.note.send.no_text",
  "send.unknown": "voice.note.send.unknown",
  "send.ambiguous": "voice.note.send.ambiguous",
  "send.announced": "voice.note.send.announced",
  "send.quiet": "voice.note.send.quiet",
  "send.cancelled": "voice.note.send.cancelled",
  "send.target_gone": "voice.note.send.target_gone",
  "send.sent": "voice.note.send.sent",
  "send.typed": "voice.note.send.typed",
  "send.queued": "voice.note.send.queued",
  "send.failed": "voice.note.send.failed",
  "send.unsupported": "voice.note.send.unsupported",
  "send.unspoken": "voice.note.send.unspoken",
};

const STATES: Record<string, TKey> = {
  working: "voice.note.status.state.working",
  waiting: "voice.note.status.state.waiting",
  idle: "voice.note.status.state.idle",
  both: "voice.note.status.state.both",
};

/** The note's names and states as the sentence shows them: an empty list reads as "none", a state in words. */
function shown(params: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(params)) {
    if (k === "state") out[k] = Object.hasOwn(STATES, v) ? t(STATES[v]!) : v;
    else out[k] = v === "" && (k === "running" || k === "waiting") ? t("voice.note.status.none") : v;
  }
  return out;
}

/** A controller note code as one sentence in the window's language; an unknown code reads as a generic line. */
export function noteText(code: string, params?: Record<string, string> | null): string {
  if (Object.hasOwn(NOTES, code)) return t(NOTES[code]!, params ? shown(params) : undefined);
  return t(code.startsWith("refused.") ? "voice.note.refused" : "voice.note.unknown");
}

export interface ConversationControl {
  on: boolean;
  /** The latest note code for this session, or null. */
  note: string | null;
  /** What the note names beside its code (session names for a status answer). */
  noteParams?: Record<string, string> | null;
  /** An announced start waiting for "yes": what it would start, shown because a speaker leaves the folder out. */
  start?: StartDetail | null;
  onToggle: () => void;
  onSpeak: () => void;
  /** Talk went down (true) or up (false). */
  onHold?: (held: boolean) => void;
}

const START_FIELDS = [
  ["agent", "voice.start.card.agent"],
  ["project", "voice.start.card.project"],
  ["folder", "voice.start.card.folder"],
  ["account", "voice.start.card.account"],
] as const satisfies readonly (readonly [keyof StartDetail, TKey])[];

const TALK_KEYS = new Set([" ", "Enter"]);

export function ConversationToggle({ on, note, noteParams = null, start = null, onToggle, onSpeak, onHold }: ConversationControl) {
  const noteLine = note ? noteText(note, noteParams) : null;
  const release = () => onHold?.(false);
  return (
    <span className="inline-flex items-center gap-1.5" data-conversation={on ? "on" : "off"}>
      {start && (
        <span role="group" aria-label={t("voice.start.card.aria")} data-conversation-start="" className="inline-flex max-w-[360px] flex-wrap gap-x-2 rounded-lg border border-ac-line2 bg-ac-raise px-2 py-1 text-[11px] text-ac-soft">
          {START_FIELDS.map(([k, label]) => (
            <span key={k} className="truncate" title={start[k]}>
              <span className="text-ac-faint">{t(label)}</span> {start[k]}
            </span>
          ))}
        </span>
      )}
      {note && (
        <span role="status" aria-live="polite" data-conversation-note="" className="max-w-[260px] truncate text-[11px] text-ac-muted" title={noteLine ?? undefined}>
          {noteLine}
        </span>
      )}
      <button
        type="button"
        aria-pressed={on}
        aria-label={t("voice.conversation.aria")}
        title={t("voice.conversation.title")}
        onClick={onToggle}
        className={`inline-flex h-8 items-center gap-1.5 rounded-lg border px-2 text-xs ${on ? "border-ac-brand-line bg-ac-brand-tint text-ac-brand-text" : "border-ac-line2 bg-ac-raise text-ac-faint"}`}
      >
        <MessagesSquare className="size-4" aria-hidden />
        <span aria-hidden="true">{t(on ? "voice.conversation.on" : "voice.conversation.off")}</span>
      </button>
      {on && (
        <button
          type="button"
          title={t("voice.conversation.talk.title")}
          onPointerDown={() => {
            onHold?.(true);
            onSpeak();
          }}
          onPointerUp={release}
          onPointerLeave={release}
          onPointerCancel={release}
          onBlur={release}
          onKeyDown={(e) => {
            if (!TALK_KEYS.has(e.key)) return;
            // The press is the key going down; the button's own click on the key is not a second press.
            e.preventDefault();
            if (e.repeat) return;
            onHold?.(true);
            onSpeak();
          }}
          onKeyUp={(e) => {
            if (!TALK_KEYS.has(e.key)) return;
            e.preventDefault();
            release();
          }}
          // A click without a press before it (assistive technology) still opens the mic; one after a pointer press does not.
          onClick={(e) => e.detail === 0 && onSpeak()}
          className="h-8 rounded-lg border border-ac-line2 px-2 text-xs text-ac-soft"
        >
          {t("voice.conversation.talk")}
        </button>
      )}
    </span>
  );
}
