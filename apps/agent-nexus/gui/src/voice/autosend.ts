/**
 * What happens with a final: insert is the default. Auto-send is a setting, off
 * unless the person turned it on; one word is never sent alone, whatever the
 * settings say.
 */

export interface AutoSendSettings {
  autoSend: boolean;
  countdownMs: number;
}

export const DEFAULT_AUTOSEND: AutoSendSettings = { autoSend: false, countdownMs: 3000 };
export const MIN_WORDS_COUNTDOWN = 3;
const MIN_WORDS_OPEN_ANSWER = 2;

export interface VoiceInput {
  mode: "voice";
  seen: boolean;
  start: number;
  engine: string;
}

export interface SendDecision {
  action: "insert" | "countdown" | "send-now";
  input: VoiceInput;
  countdownMs?: number;
}

export function countWords(text: string): number {
  return text.split(/\s+/).filter(Boolean).length;
}

export function decideSend(a: { text: string; settings: AutoSendSettings; openQuestion: boolean; start: number; engine: string }): SendDecision {
  const input: VoiceInput = { mode: "voice", seen: false, start: a.start, engine: a.engine };
  const words = countWords(a.text);
  if (!a.settings.autoSend || words < MIN_WORDS_OPEN_ANSWER) return { action: "insert", input };
  if (a.openQuestion) return { action: "send-now", input };
  if (words >= MIN_WORDS_COUNTDOWN) return { action: "countdown", input, countdownMs: a.settings.countdownMs };
  return { action: "insert", input };
}

/** How long the last spoken words must have been on screen before a send by key or button counts as seen. */
export const SEEN_MIN_MS = 800;

/** The person sent it by key or button after it was on screen. */
export function markSeen(input: VoiceInput): VoiceInput {
  return { ...input, seen: true };
}

/** The label for a send by key or button: seen only once the latest final had `SEEN_MIN_MS` on screen. */
export function seenAt(input: VoiceInput, insertedAt: number, now: number): VoiceInput {
  return now - insertedAt >= SEEN_MIN_MS ? markSeen(input) : { ...input, seen: false };
}

const WAIT_WORDS = new Set(["wait", "warte"]);

/** "wait" / "warte" spoken alone, or any key, stops the countdown. */
export function stopsCountdown(e: { kind: "key" } | { kind: "speech"; text: string }): boolean {
  if (e.kind === "key") return true;
  return WAIT_WORDS.has(e.text.trim().toLowerCase().replace(/[.,!?;:]+$/u, ""));
}
