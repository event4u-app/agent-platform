/**
 * One page of a session's history, as `timeline --json` answers it (ADR-010):
 * bookkeeping dropped and counted, the newest drawn rows kept, token-shaped text
 * masked. Shared by the CLI's own read and the engine's (`timeline` op), so both
 * answer the same bytes. Pure.
 */

import { redactSecrets } from "../activity.js";
import type { AsEvent } from "./events.js";

export const DEFAULT_PAGE = 200;

/** Events the chat never draws (bookkeeping lines, thinking blocks): dropped before a page
 *  is cut, so the budget goes to the conversation. They are counted in `hidden`. */
const BOOKKEEPING: ReadonlySet<AsEvent["t"]> = new Set(["unknown", "thinking"]);
/** Tools drawn by another event's row (their subagent row, their question card), as the chat folds them. */
const DRAWN_ELSEWHERE = new Set(["Agent", "Task", "AskUserQuestion"]);

/** The event starts a row of the chat (a prompt, an answer, a tool card, a subagent, a card). Pure. */
export function drawsRow(e: AsEvent): boolean {
  switch (e.t) {
    case "message":
    case "subagent.started":
    case "approval.requested":
    case "question.requested":
    case "plan":
    case "error":
    case "notice":
      return true;
    case "tool.started":
      return !DRAWN_ELSEWHERE.has(e.name);
    default:
      return false;
  }
}

export interface Page {
  events: AsEvent[];
  /** Index of the first event among the kept events (bookkeeping dropped). */
  from: number;
  total: number;
  /** User prompts before `from`: what loading earlier turns brings back. */
  earlierPrompts: number;
  /** Dropped bookkeeping events of the whole session, by kind. */
  hidden: Record<string, number>;
}

/**
 * One page, newest last: up to `limit` drawn rows ending before index `before`,
 * or every event from index `from` on when it is given. Bookkeeping is dropped
 * first, so indices count only kept events and stay stable as the session grows. Pure.
 */
export function page(events: readonly AsEvent[], limit = DEFAULT_PAGE, before?: number, from?: number): Page {
  const hidden: Record<string, number> = {};
  const kept: AsEvent[] = [];
  for (const e of events) {
    if (!BOOKKEEPING.has(e.t)) kept.push(e);
    else {
      const k = e.t === "unknown" ? e.kind : e.t;
      hidden[k] = (hidden[k] ?? 0) + 1;
    }
  }
  const end = Math.max(0, Math.min(before ?? kept.length, kept.length));
  let start = end;
  if (from !== undefined) start = Math.max(0, Math.min(from, end));
  else for (let rows = 0; start > 0 && rows < limit; ) if (drawsRow(kept[--start])) rows++;
  let earlierPrompts = 0;
  for (let i = 0; i < start; i++) {
    const e = kept[i];
    if (e.t === "message" && e.role === "user") earlierPrompts++;
  }
  return { events: kept.slice(start, end), from: start, total: kept.length, earlierPrompts, hidden };
}

/** Fields that name or link an event, never text from the transcript. */
const EVENT_REFS = new Set(["t", "id", "toolId", "parentToolId", "agentId", "kind", "role", "decision", "at", "resetsAt"]);

/**
 * Every text of the events with token-shaped strings masked, as `sessions preview` shows a turn. Only
 * the event's own reference fields (its top level) stay untouched; below it, a field named like one
 * (a tool input's `id`) is transcript text, and so is every object key. Pure.
 */
export function redactEvents(events: readonly AsEvent[]): AsEvent[] {
  const walk = (v: unknown): unknown => {
    if (typeof v === "string") return redactSecrets(v);
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [redactSecrets(k), walk(x)]));
    return v;
  };
  return events.map((e) => Object.fromEntries(Object.entries(e).map(([k, x]) => [k, EVENT_REFS.has(k) && typeof x === "string" ? x : walk(x)])) as AsEvent);
}
