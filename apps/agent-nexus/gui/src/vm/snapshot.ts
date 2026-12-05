/**
 * The last data a window read, kept in localStorage so the app opens with it
 * (a restart, a reload, the tray opening) and swaps in fresh data once that is
 * read, instead of starting empty. Both webviews share one localStorage, so the
 * tray opens with what the main window last read. Never a source of truth: an
 * entry is shown only until the first read of this run replaces it. A
 * snapshot holds session titles and summaries, so it passes the credential
 * check before it is kept (privacy 2.2); one the check refuses is not kept.
 */

import { guardedSetItem } from "../store-guard.js";

const PREFIX = "agent-switch.snapshot.v1.";
const VERSION = 1;
/** Older than this, the data is too stale to show: an empty start with skeletons is more honest. */
export const SNAPSHOT_MAX_AGE_MS = 7 * 24 * 3_600_000;
/** Larger than this, the write is skipped: localStorage is small and shared with other caches. */
export const SNAPSHOT_MAX_BYTES = 2_000_000;

export function readSnapshot<T>(key: string, now = Date.now()): T | null {
  try {
    const raw = localStorage.getItem(PREFIX + key);
    if (!raw) return null;
    const e = JSON.parse(raw) as { v?: unknown; at?: unknown; data?: unknown };
    if (e.v !== VERSION || typeof e.at !== "number" || e.data == null || now - e.at > SNAPSHOT_MAX_AGE_MS) return null;
    return e.data as T;
  } catch {
    return null;
  }
}

export function saveSnapshot(key: string, data: unknown, now = Date.now()): void {
  try {
    const raw = JSON.stringify({ v: VERSION, at: now, data });
    if (raw.length > SNAPSHOT_MAX_BYTES) return;
    guardedSetItem("webview-storage", PREFIX + key, raw);
  } catch {
    /* full or blocked storage: the next start is empty, nothing else changes */
  }
}

/** Remove every snapshot (sign-out, Settings › Stored data). Returns how many went; a blocked storage removes none. */
export function clearSnapshots(): number {
  try {
    const keys: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k?.startsWith(PREFIX)) keys.push(k);
    }
    for (const k of keys) localStorage.removeItem(k);
    return keys.length;
  } catch {
    return 0;
  }
}
