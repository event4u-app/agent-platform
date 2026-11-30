/**
 * Which alert-type switch (Settings › Notifications) governs a notice. The CLI
 * daemon uses it to keep a muted type off the desktop; the GUI uses it for its
 * toasts, desktop notices and the bell. Mirrored in `gui/src/notice-category.ts`
 * (the GUI's tsconfig only includes gui/src); a test keeps the two identical.
 */

export type NoticeCategory = "switch" | "fetch" | "threshold" | "error";

export const NOTICE_CATEGORIES: readonly NoticeCategory[] = ["switch", "fetch", "threshold", "error"];

/** Never set: only fetch failures are muted. A read that failed once is a
 *  diagnostic for the list, not something to interrupt anyone for. */
export const DEFAULT_MUTED_NOTICES: readonly NoticeCategory[] = ["fetch"];

/** The `key` prefix (category + account) each producer writes. */
const BY_KEY_PREFIX: Readonly<Record<string, NoticeCategory>> = {
  switch: "switch",
  arm: "switch",
  "codex-auto-reset": "switch",
  "fetch-failed": "fetch",
  threshold: "threshold",
  "limit-near": "threshold",
};

export function isNoticeCategory(v: unknown): v is NoticeCategory {
  return typeof v === "string" && (NOTICE_CATEGORIES as readonly string[]).includes(v);
}

/** The switch that governs this notice, or null when none does (session
 *  notices, limit asks, limit resets, protection): those always come through. */
export function noticeCategory(n: { kind: string; key?: string; category?: string }): NoticeCategory | null {
  if (n.kind === "error") return "error";
  if (isNoticeCategory(n.category)) return n.category;
  return (n.key && BY_KEY_PREFIX[n.key.split(":")[0]]) || null;
}

export function isNoticeMuted(n: { kind: string; key?: string; category?: string }, muted: readonly string[]): boolean {
  const c = noticeCategory(n);
  return c !== null && muted.includes(c);
}

/** Valid categories from a stored value, or null when it is not a list. */
export function parseMutedNotices(raw: unknown): NoticeCategory[] | null {
  return Array.isArray(raw) ? raw.filter(isNoticeCategory) : null;
}
