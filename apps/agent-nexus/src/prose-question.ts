/**
 * A question asked in plain text (owner, 2026-11-26): a turn that ends on numbered options with
 * a recommendation, or on a question, waits on the user as surely as an AskUserQuestion does —
 * the session is idle only because its turn is over. `needs` lists it under Needs you.
 */

import * as fs from "node:fs";

/** How much of the transcript's end is read: the last turn's text, never the whole file. */
const TAIL = 64 * 1024;

const RECOMMENDATION = /^\s*(?:\*\*)?(?:Empfehlung|Recommendation)(?:\*\*)?\s*:/im;

/**
 * The uuid of the assistant message the transcript ends on when that message asks the user
 * something, else null. Asks: its last paragraph ends on "?", or it carries a
 * "Recommendation:" / "Empfehlung:" line (an options block). Ends anywhere else — a tool call
 * (the turn still runs), the user's next message (answered) — asks nothing. Pure.
 */
export function proseQuestionIn(tail: string): string | null {
  let last: { type: "user" | "assistant"; uuid: string | null; text: string; tool: boolean } | null = null;
  // The first line may be cut off by the tail window; it fails to parse and is skipped.
  for (const line of tail.split("\n")) {
    let d: { type?: string; uuid?: string; isMeta?: boolean; message?: { content?: unknown } };
    try {
      d = JSON.parse(line);
    } catch {
      continue;
    }
    if ((d.type !== "user" && d.type !== "assistant") || d.isMeta) continue;
    const content = d.message?.content;
    const parts = typeof content === "string" ? [{ type: "text", text: content }] : Array.isArray(content) ? (content as { type?: string; text?: string }[]) : [];
    const text = parts.filter((p) => p?.type === "text" && typeof p.text === "string").map((p) => p.text).join("\n");
    last = { type: d.type, uuid: typeof d.uuid === "string" ? d.uuid : null, text, tool: parts.some((p) => p?.type === "tool_use") };
  }
  if (!last || last.type !== "assistant" || last.tool) return null;
  const text = last.text.trim();
  if (!text) return null;
  const paragraphs = text.split(/\n\s*\n/);
  const asks = /\?\s*$/.test(paragraphs[paragraphs.length - 1]) || RECOMMENDATION.test(text);
  return asks ? (last.uuid ?? "prose") : null;
}

/** {@link proseQuestionIn} on the end of a transcript file; null when it cannot be read. */
export function proseQuestion(file: string): string | null {
  try {
    const fd = fs.openSync(file, "r");
    try {
      const size = fs.fstatSync(fd).size;
      const len = Math.min(size, TAIL);
      const buf = Buffer.alloc(len);
      fs.readSync(fd, buf, 0, len, size - len);
      return proseQuestionIn(buf.toString("utf8"));
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return null;
  }
}
