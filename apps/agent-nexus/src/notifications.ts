/**
 * Notification event log — a small persistent ring buffer shared by the daemon
 * (auto-switch results, poll failures) and the GUI (its own limit-fetch
 * failures). It is the single source of truth for the app's bell/flyout and the
 * "internal system" fallback when desktop notifications are unavailable.
 *
 * Stored at `~/.agent-switch/notifications.json` as a plain JSON array, oldest
 * first, capped at MAX_NOTIFICATIONS. Appends deduplicate an identical event
 * within DEDUP_WINDOW_MS so a persistent failure polled every few minutes does
 * not spam the list (and does not re-fire a desktop notification each cycle).
 * An event carrying a `key` (category + account, e.g. `protection:claude/work`)
 * is additionally muted for NOTIFY_COOLDOWN_MS after it fired, whatever its
 * message says and whatever was logged in between — the repeat-interval that
 * alerting systems apply per alert identity.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { ROOT } from "./profiles.js";
import { redactSecrets } from "./activity.js";
import { DEFAULT_MUTED_NOTICES, parseMutedNotices, type NoticeCategory } from "./notice-category.js";
import { cleanJson } from "./store-guard.js";

export type NotificationKind = "success" | "error" | "warning" | "info";

export interface Notification {
  /** Unique, monotonic-ish id (`<ts>-<rand>`); the GUI diffs on `ts`. */
  id: string;
  /** Unix epoch milliseconds. */
  ts: number;
  kind: NotificationKind;
  title: string;
  message: string;
  /** Set when the daemon already fired an OS desktop notification for this
   *  event, so the GUI does not show it a second time. */
  osNotified?: boolean;
  /** Stable identity (category + account) the cooldown is keyed on. */
  key?: string;
  /** The alert-type switch that governs a keyless notice (see notice-category). */
  category?: NoticeCategory;
}

export const NOTIFICATIONS_FILE = path.join(ROOT, "notifications.json");
export const MAX_NOTIFICATIONS = 25;
/** An identical event within this window is dropped instead of re-appended. */
export const DEDUP_WINDOW_MS = 30 * 60_000;
/** A keyed event is muted this long after the same key last fired. */
export const NOTIFY_COOLDOWN_MS = 10 * 60_000;

/** The alert types the operator muted (Settings › Notifications), shared with
 *  the daemon so a muted type never pops on the desktop. */
export const NOTICE_MUTES_FILE = path.join(ROOT, "notice-mutes.json");

/** The muted alert types; DEFAULT_MUTED_NOTICES until one was stored. */
export function readMutedNotices(file: string = NOTICE_MUTES_FILE): NoticeCategory[] {
  return storedMutedNotices(file) ?? [...DEFAULT_MUTED_NOTICES];
}

/** The stored set, or null when none was stored (or it is unreadable). */
export function storedMutedNotices(file: string = NOTICE_MUTES_FILE): NoticeCategory[] | null {
  try {
    return parseMutedNotices(JSON.parse(fs.readFileSync(file, "utf8")));
  } catch {
    return null;
  }
}

export function writeMutedNotices(muted: readonly NoticeCategory[], file: string = NOTICE_MUTES_FILE): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(parseMutedNotices(muted) ?? []));
}

export function readNotifications(file: string = NOTIFICATIONS_FILE): Notification[] {
  try {
    const raw: unknown = JSON.parse(fs.readFileSync(file, "utf8"));
    return Array.isArray(raw) ? (raw as Notification[]) : [];
  } catch {
    return []; // missing / unreadable / malformed → empty, never throws
  }
}

function writeNotifications(list: Notification[], file: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(list.slice(-MAX_NOTIFICATIONS)));
}

/**
 * Append an event (kept newest-last). Deduplicates a byte-identical
 * kind+title+message against the most recent entry within DEDUP_WINDOW_MS.
 * Returns the created notification, or `null` when it was deduplicated or its
 * `key` is still cooling down (any entry with that key within NOTIFY_COOLDOWN_MS).
 *
 * `dedupe: false` skips both — for session-awareness events (Claude
 * finished / is waiting) where each occurrence is a distinct moment the user
 * wants surfaced, so a solo session's repeated turns are never swallowed.
 */
export function appendNotification(
  event: Pick<Notification, "kind" | "title" | "message" | "key" | "category">,
  now: number = Date.now(),
  file: string = NOTIFICATIONS_FILE,
  dedupe = true,
): Notification | null {
  const list = readNotifications(file);
  const last = list[list.length - 1];
  if (
    dedupe &&
    last &&
    last.kind === event.kind &&
    last.title === event.title &&
    last.message === event.message &&
    now - last.ts < DEDUP_WINDOW_MS
  ) {
    return null;
  }
  if (dedupe && event.key && list.some((n) => n.key === event.key && now - n.ts < NOTIFY_COOLDOWN_MS)) {
    return null;
  }
  // redactSecrets catches long opaque runs the detector does not; the guard catches what redactSecrets misses.
  const created = cleanJson<Notification>("notifications", {
    id: `${now}-${Math.random().toString(36).slice(2, 8)}`,
    ts: now,
    kind: event.kind,
    title: redactSecrets(event.title),
    message: redactSecrets(event.message),
    ...(event.key ? { key: event.key } : {}),
    ...(event.category ? { category: event.category } : {}),
  });
  // null: the guard is not working and the notice is held in quarantine, not written.
  if (created === null) return null;
  writeNotifications([...list, created], file);
  return created;
}

export function clearNotifications(file: string = NOTIFICATIONS_FILE): void {
  writeNotifications([], file);
}

/** Mark a stored notification as already-OS-notified (set by the daemon after it
 *  fires a desktop notification, so the GUI does not re-notify). No-op if the id
 *  is gone (trimmed out of the ring). */
export function markOsNotified(id: string, file: string = NOTIFICATIONS_FILE): void {
  const list = readNotifications(file);
  const n = list.find((x) => x.id === id);
  if (!n) return;
  n.osNotified = true;
  writeNotifications(list, file);
}
