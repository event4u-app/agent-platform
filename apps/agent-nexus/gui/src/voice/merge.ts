/**
 * Live text of one dictated utterance. A partial is only ever shown, dimmed at
 * the caret; it is never part of the draft value, so nothing sent can contain
 * one. The final is inserted at the caret as it is when it arrives, so what the
 * person typed before and after meanwhile stays where it is.
 */

import type { VoiceEvent } from "./protocol.js";

export interface Utterance {
  utt: string | null;
  partial: string;
}

export const emptyUtterance: Utterance = { utt: null, partial: "" };

export interface Segment {
  text: string;
  dim: boolean;
}

const startsSpace = (s: string) => /^\s/.test(s);
const endsSpace = (s: string) => /\s$/.test(s);

/** Single spaces between the draft and the spoken words, never doubled. */
function spaced(before: string, text: string, after: string): { lead: string; trail: string } {
  return {
    lead: before !== "" && !endsSpace(before) && !startsSpace(text) ? " " : "",
    trail: after !== "" && !startsSpace(after) && !endsSpace(text) ? " " : "",
  };
}

const clamp = (caret: number, length: number) => Math.max(0, Math.min(Number.isFinite(caret) ? caret : length, length));

/** The draft with the partial dimmed at the caret; the non-dim segments join to the draft itself. */
export function display(draft: string, caret: number, partial: string): Segment[] {
  const c = clamp(caret, draft.length);
  const before = draft.slice(0, c);
  const after = draft.slice(c);
  if (partial === "") return draft === "" ? [] : [{ text: draft, dim: false }];
  const { lead, trail } = spaced(before, partial, after);
  const segs: Segment[] = [
    { text: before, dim: false },
    { text: lead + partial + trail, dim: true },
    { text: after, dim: false },
  ];
  return segs.filter((s) => s.text !== "");
}

export function joinSegments(segs: Segment[]): string {
  return segs.map((s) => s.text).join("");
}

export function insertAtCaret(draft: string, caret: number, text: string): { text: string; caret: number } {
  const c = clamp(caret, draft.length);
  const before = draft.slice(0, c);
  const after = draft.slice(c);
  const { lead, trail } = spaced(before, text, after);
  const put = lead + text;
  return { text: before + put + trail + after, caret: c + put.length };
}

/** Feed one ear event; `insert` is the final text to put at the caret, once. */
export function reduceUtterance(u: Utterance, e: VoiceEvent): { utterance: Utterance; insert: string | null } {
  if (e.t === "voice.partial") {
    if (u.utt !== null && u.utt !== e.utt && u.partial !== "") return { utterance: u, insert: null };
    return { utterance: { utt: e.utt, partial: e.text }, insert: null };
  }
  if (e.t === "voice.final") {
    if (u.utt !== null && u.utt !== e.utt) return { utterance: u, insert: null };
    return { utterance: emptyUtterance, insert: e.text === "" ? null : e.text };
  }
  return { utterance: u, insert: null };
}
