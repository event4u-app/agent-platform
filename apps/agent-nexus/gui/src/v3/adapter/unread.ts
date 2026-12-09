/**
 * Unread state and the last-reply preview of a session row (road-to-the-workbench-second-pass 6.3).
 * A row is unread when its last reply (`sessions --json` `lastReply.at`) is newer than the person's
 * mark for that session — the reply time it had when they last had the session open — or, for a
 * session never opened, newer than the moment these marks started (`since`, set on the first run so
 * an upgrade does not light up every row). A reply without a time of its own (`at: null`) is never unread.
 *
 * Marks age out instead of following the listing: the listing is limited (the newest sessions per
 * account), so a session can drop out of it and come back, and a mark pruned on absence would make its
 * old reply read unread again. A mark goes when it is older than SEEN_AGE_MS (or past SEEN_CAP), and
 * every reply older than SEEN_AGE_MS counts as read: a mark below that floor says nothing the floor does
 * not, so aging it out never lights up a reply. Pure.
 */

import type { SessionRow } from "../../transforms.js";

/** Per session key, the reply time last seen; `since`: when marking started (the first run). */
export interface SeenMarks {
  since: number;
  marks: Readonly<Record<string, number>>;
}

/** The most marks kept; the oldest go first. */
export const SEEN_CAP = 500;
/** Marks older than this go, and a reply older than this is read (30 days). */
export const SEEN_AGE_MS = 30 * 24 * 60 * 60 * 1000;

/** A row's `lastReply`, when it is well-formed; an older engine sends none. `at: null`: the reply has no time of its own. Pure. */
export function lastReplyOf(r: SessionRow): { text: string; at: number | null } | null {
  const v = (r as { lastReply?: unknown }).lastReply;
  if (!v || typeof v !== "object") return null;
  const { text, at } = v as { text?: unknown; at?: unknown };
  if (typeof text !== "string" || !text) return null;
  if (at === null) return { text, at: null };
  return typeof at === "number" && Number.isFinite(at) ? { text, at } : null;
}

/** The preview line and the unread dot for a row. `hideSummaries`: Settings › Hide session summaries hides the preview too. Pure. */
export function rowReading(r: SessionRow, key: string, seen: SeenMarks | null, hideSummaries: boolean, now: number): { preview: string | null; unread: boolean; replyAt: number | null } {
  const reply = lastReplyOf(r);
  if (!reply) return { preview: null, unread: false, replyAt: null };
  const preview = hideSummaries ? null : reply.text;
  if (reply.at === null || !seen) return { preview, unread: false, replyAt: reply.at };
  const mark = Math.max(seen.marks[key] ?? seen.since, now - SEEN_AGE_MS);
  return { preview, unread: reply.at > mark, replyAt: reply.at };
}

/** The marks with `key` seen up to `at`; the same value when that changes nothing. Pure. */
export function markSeen(m: SeenMarks, key: string, at: number): SeenMarks {
  if ((m.marks[key] ?? -Infinity) >= at) return m;
  return { since: m.since, marks: { ...m.marks, [key]: at } };
}

/** The marks no older than SEEN_AGE_MS, at most `cap`, newest kept; never by whether a session is listed.
 *  The same value when nothing goes. Pure. */
export function ageSeen(m: SeenMarks, now: number, cap: number = SEEN_CAP): SeenMarks {
  const floor = now - SEEN_AGE_MS;
  const entries = Object.entries(m.marks).filter(([, at]) => at >= floor);
  const kept = entries.length > cap ? [...entries].sort((a, b) => b[1] - a[1]).slice(0, cap) : entries;
  if (kept.length === Object.keys(m.marks).length) return m;
  return { since: m.since, marks: Object.fromEntries(kept) };
}
