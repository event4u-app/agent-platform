/**
 * What the window remembers between starts, next to the appearance: the open
 * session tabs, the active one, and the Sessions window's view (spec §4a of
 * the gap report; §5.2 density). Nothing here names an account or a file.
 */

import { liveOrder, type RowSession } from "./sessions.js";
import { isPageTab, sessionOf } from "./tabs.js";

export interface WindowLayout {
  tabs: string[];
  /** Pinned tabs, page tabs (`page:<id>`) included; they come back after a restart. */
  pinned?: string[];
  active: string | null;
  comfortable: boolean;
  /** Replaced by `group` ("project"); still read so an older layout keeps its grouping. */
  groupByProject?: boolean;
  pinnedOnly: boolean;
  /** How the Sessions list is ordered; status first by default (spec §5.2). */
  sort?: "activity" | "name" | "status";
  group?: "none" | "status" | "project" | "account" | "tool";
  /** The grouping was picked in the menu; an older layout's "none" without it was never a choice, so it takes the status default. */
  groupSet?: boolean;
  /** All sessions shown as one list or by project, as last switched there; absent: follows the sidebar. */
  tableGroup?: "none" | "project";
  /** The layout's shape; absent: saved before LAYOUT_VERSION 2. */
  version?: number;
}

export interface LayoutStore {
  load(): Partial<WindowLayout> | null;
  save(l: WindowLayout): void;
}

export const LAYOUT_KEY = "agent-switch-v3-layout";

/**
 * 2: the list defaults became status order and two-line rows (5.2). Before it,
 * every save stored the old defaults (activity, one-line), so a layout without
 * a version drops exactly those once; any other stored choice stays.
 */
export const LAYOUT_VERSION = 2;

/** A stored layout, field by field; anything malformed is dropped, never thrown. Pure. */
export function parseLayout(raw: string | null): Partial<WindowLayout> | null {
  if (!raw) return null;
  let o: unknown;
  try {
    o = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!o || typeof o !== "object") return null;
  const v = o as Record<string, unknown>;
  const out: Partial<WindowLayout> = {};
  if (Array.isArray(v.tabs)) out.tabs = v.tabs.filter((t): t is string => typeof t === "string").slice(0, 20);
  if (Array.isArray(v.pinned)) out.pinned = v.pinned.filter((t): t is string => typeof t === "string").slice(0, 20);
  if (typeof v.active === "string" || v.active === null) out.active = v.active as string | null;
  for (const k of ["comfortable", "groupByProject", "pinnedOnly", "groupSet"] as const) if (typeof v[k] === "boolean") out[k] = v[k] as boolean;
  if (v.sort === "activity" || v.sort === "name" || v.sort === "status") out.sort = v.sort;
  if (v.group === "none" || v.group === "status" || v.group === "project" || v.group === "account" || v.group === "tool") out.group = v.group;
  if (v.tableGroup === "none" || v.tableGroup === "project") out.tableGroup = v.tableGroup;
  if (typeof v.version === "number") out.version = v.version;
  else {
    if (out.sort === "activity") delete out.sort;
    if (out.comfortable === false) delete out.comfortable;
  }
  return out;
}

/**
 * The tabs the window opens on: the saved ones that still exist, else the
 * first live session (needs you → CI failing → working), else none. Pure.
 */
export function startTabs(saved: Partial<WindowLayout> | null, sessions: readonly RowSession[]): { tabs: string[]; pinned?: string[]; active: string | null } {
  const known = new Set(sessions.map((s) => s.key));
  // A tab saved on any part of a cleared conversation is the conversation's tab (D5): it migrates to the root.
  const rootOf = new Map(sessions.flatMap((s) => (s.parts ?? []).map((p) => [p, s.key] as const)));
  const root = (id: string) => (isPageTab(id) ? id : `${rootOf.get(sessionOf(id)) ?? sessionOf(id)}${id.slice(sessionOf(id).length)}`);
  // A copy (`<key>#2`) comes back while its session is still there.
  const tabs = [...new Set((saved?.tabs ?? []).map(root))].filter((k) => known.has(sessionOf(k)));
  const pinned = saved?.pinned ? [...new Set(saved.pinned.map(root))] : undefined;
  const active = saved?.active ? root(saved.active) : null;
  if (tabs.length) return { tabs, ...(pinned ? { pinned } : {}), active: active && tabs.includes(active) ? active : tabs[0] };
  const first = liveOrder(sessions)[0];
  return first ? { tabs: [first.key], active: first.key } : { tabs: [], active: null };
}

/** The window's store in localStorage; a missing or blocked store remembers nothing. */
export const localLayout: LayoutStore = {
  load() {
    try {
      return parseLayout(localStorage.getItem(LAYOUT_KEY));
    } catch {
      return null;
    }
  },
  save(l) {
    try {
      localStorage.setItem(LAYOUT_KEY, JSON.stringify({ ...l, version: LAYOUT_VERSION }));
    } catch {
      /* blocked: this start only */
    }
  },
};
