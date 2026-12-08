/** Review line comments, collected as drafts and sent to the agent as one prompt
 *  (road-to-the-workbench-second-pass 3.1). The prompt carries only what the person
 *  wrote and the file and hunk each comment is about: no hunk text, no other file, no
 *  other session's drafts. Everything here is pure so each payload rule is tested.
 *  The prompt is for the agent, so it stays English whatever the window's language. */

import { t } from "../i18n/index.js";

export interface ReviewDraft {
  id: string;
  file: string;
  /** The hunk's first line: in the new file, or with `side: "old"` in the old one (a hunk that only removes lines). */
  line: number;
  side?: "old";
  /** The checkout's toplevel when the review is of one named checkout of a session that reaches several. */
  checkout?: string;
  text: string;
}

/** Where "Send to agent" delivers: this window's chat, the terminal Agent Nexus hosts in tmux, or the clipboard. */
export type ReviewSendTarget = "chat" | "terminal" | "clipboard";

/** A prompt longer than this is refused, never cut: a cut comment would say something the person did not write. */
export const REVIEW_PROMPT_MAX = 8000;

// Escape sequences, 7- and 8-bit: CSI (incl. bracketed paste ESC[200~ / ESC[201~), OSC / DCS / PM / APC / SOS up to BEL or ST, and two-byte escapes.
const ESC_SEQ =
  /(?:\u001b\[|\u009b)[0-?]*[ -/]*[@-~]|(?:\u001b[\]PX^_]|[\u0090\u0098\u009d\u009e\u009f])[\s\S]*?(?:\u0007|\u001b\\|\u009c|$)|\u001b[ -/]*[0-~]?/g;
// C1 controls written as one code point, including the 8-bit CSI (U+009B) and OSC (U+009D).
const C1 = /[\u0080-\u009f]/g;
// Bidi overrides and isolates: they make a path or comment read differently from what it is.
const BIDI = /[‪-‮⁦-⁩]/g;
// C0 controls and DEL, newline excepted (handled per caller).
const C0_BUT_NL = /[\u0000-\u0009\u000b-\u001f\u007f]/g;

/** Comment text without control characters; line breaks kept as `\n` unless `singleLine`. */
export function cleanComment(s: string, singleLine: boolean): string {
  let out = s.replace(ESC_SEQ, "").replace(C1, "").replace(BIDI, "");
  out = out.replace(/\r\n?|[\u2028\u2029\u0085]/g, "\n").replace(/\t/g, " ").replace(C0_BUT_NL, "");
  if (singleLine) out = out.replace(/\n+/g, " ");
  else out = out.replace(/[ ]+\n/g, "\n").replace(/\n{3,}/g, "\n\n");
  return out.replace(/[ ]{2,}/g, " ").trim();
}

/** A git path as a one-line reference: every control character (newline too) shows as `?`, so the path stays recognisable but cannot break the prompt;
 *  a backtick reads as `'`, so the path cannot close the backticks it is quoted in. */
export function cleanPath(p: string): string {
  return p
    .replace(/`/g, "'")
    .replace(ESC_SEQ, "?")
    .replace(BIDI, "")
    .replace(/[\u0000-\u001f\u007f\u0080-\u009f\u2028\u2029]/g, "?")
    .trim();
}

export type ReviewPromptResult = { ok: true; text: string; count: number } | { ok: false; reason: "empty" } | { ok: false; reason: "too-long"; length: number; max: number };

/** The one prompt for `drafts`. A draft with no text left after cleaning is dropped; none left → `empty`;
 *  `singleLine` (typed into a terminal, where a newline would submit half the prompt) joins on one line. */
export function reviewPrompt(drafts: readonly ReviewDraft[], opts: { singleLine: boolean; max?: number }): ReviewPromptResult {
  const max = opts.max ?? REVIEW_PROMPT_MAX;
  const items = drafts
    .map((d) => ({ file: pathOf(d), line: Number.isFinite(d.line) ? Math.max(0, Math.trunc(d.line)) : 0, old: d.side === "old", text: cleanComment(d.text, opts.singleLine) }))
    .filter((d) => d.text.length > 0);
  if (items.length === 0) return { ok: false, reason: "empty" };
  // The path in backticks: data, never read as part of the sentence around it.
  const one = (d: (typeof items)[number]) => `In \`${d.file}\` (hunk at ${d.old ? "old line" : "line"} ${d.line}): ${d.text}`;
  const text = items.length === 1 ? one(items[0]) : items.map((d, i) => `${i + 1}. ${one(d)}`).join(opts.singleLine ? "  " : "\n");
  if (text.length > max) return { ok: false, reason: "too-long", length: text.length, max };
  return { ok: true, text, count: items.length };
}

/** The checkout's folder name (last segment of its toplevel, either separator), cleaned like a path; empty when there is none. */
function folderOf(toplevel: string): string {
  const parts = toplevel.split(/[\\/]+/).filter((x) => x.length > 0);
  return cleanPath(parts.at(-1) ?? "");
}

/** The draft's path as the agent reads it: behind its checkout's folder when the review is of a named checkout. */
function pathOf(d: ReviewDraft): string {
  const file = cleanPath(d.file);
  const folder = d.checkout ? folderOf(d.checkout) : "";
  return folder ? `${folder}/${file}` : file;
}

/** Whether `target` needs the prompt on one line. */
export const singleLineFor = (target: ReviewSendTarget) => target !== "chat";

export interface ReviewSender {
  target: ReviewSendTarget;
  send: (text: string) => Promise<void>;
}

/** The same choice as the window's own prompts (actions.ts sendPrompt / copyPrompt): the chat in this window,
 *  else the terminal Agent Nexus hosts, else the clipboard for the person to paste. */
export function reviewSender(o: {
  key: string;
  /** A chat whose send resolves `false` did not take the write; anything else (true, or nothing at all) counts as taken. */
  chat?: { send: (text: string) => unknown } | null;
  hosted: boolean;
  continueSession: (key: string, text: string) => Promise<void>;
  copy: (text: string) => Promise<void>;
  toast: (t: { tone: "info"; text: string }) => void;
}): ReviewSender {
  const chat = o.chat;
  if (chat)
    return {
      target: "chat",
      send: async (text) => {
        // Only an explicit false is a refusal: a chat that reports nothing keeps working as before.
        if ((await chat.send(text)) === false) throw new Error(t("review.chatRefused"));
      },
    };
  if (o.hosted) return { target: "terminal", send: (text) => o.continueSession(o.key, text) };
  return {
    target: "clipboard",
    send: async (text) => {
      await o.copy(text);
      o.toast({ tone: "info", text: t("review.copied") });
    },
  };
}
