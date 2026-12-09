/**
 * Which account a start should use when several could: the one that would
 * lose the most of its rest at its next reset. An account's "need" is the rest
 * of its longest window divided by the hours until that window resets — the
 * pace it would have to be used at to run dry exactly at the reset. Using the
 * highest need first spreads the work so every account is spent by its reset
 * instead of one running out while another resets unused.
 *
 * An account at its limit in any window (at or over its protection threshold)
 * can't take work now and is never picked. Accounts whose needs are level
 * (within {@link LEVEL_TOLERANCE}) are a tie the caller breaks — plain starts
 * prefer the plain-start account, pools a member without a live session.
 */

import type { UsageSnapshot, UsageWindow } from "./usage.js";

const HOUR_MS = 3_600_000;
/** A window without a reset time is assumed to reset a full week out. */
const UNKNOWN_RESET_H = 7 * 24;
/** Needs closer than this (relative) count as level. */
export const LEVEL_TOLERANCE = 0.05;

/** A window whose reset already passed: dropped from the weighing, with how long ago. */
export interface PassedWindow {
  window: string;
  agoMs: number;
}

export type Weighed =
  | { usable: true; need: number; rest: number; resetH: number | null; window: string; key: string; peak: number; passed: PassedWindow[] }
  | { usable: false; why: string };

/** The account's week is the all-models week; a per-model window never defines need. */
function accountWeek(windows: UsageWindow[]): UsageWindow | null {
  const known = windows.filter((w) => typeof w.utilization === "number");
  const week = known.find((w) => w.key === "seven_day");
  if (week) return week;
  return longest(known);
}

function longest(known: UsageWindow[]): UsageWindow | null {
  if (!known.length) return null;
  const withReset = known.filter((w) => w.resetsAt && !isNaN(Date.parse(w.resetsAt)));
  if (withReset.length) return withReset.reduce((a, b) => (Date.parse(b.resetsAt!) > Date.parse(a.resetsAt!) ? b : a));
  return known.reduce((a, b) => ((b.utilization as number) > (a.utilization as number) ? b : a));
}

const resetMs = (w: UsageWindow): number => (w.resetsAt ? Date.parse(w.resetsAt) : NaN);

/**
 * Weighs an account. A window whose reset has passed is dropped first — it is
 * no longer full, whatever the snapshot last saw — and reported in `passed`.
 * Every caller goes through here, so none can weigh a stale window. When every
 * window has reset, the account has its full room back (rest 100, reset time
 * unknown, so the slowest pace).
 */
export function weigh(snapshot: UsageSnapshot, now: number, thresholdPct: number): Weighed {
  const dropped = snapshot.windows.filter((w) => !isNaN(resetMs(w)) && resetMs(w) <= now);
  const live = snapshot.windows.filter((w) => !dropped.includes(w));
  const passed: PassedWindow[] = dropped.map((w) => ({ window: windowName(w), agoMs: now - resetMs(w) }));
  const capped = live.find((w) => typeof w.utilization === "number" && w.utilization >= thresholdPct);
  if (capped) return { usable: false, why: `at ${capped.utilization}% of its ${windowName(capped)} window (limit ${thresholdPct}%)` };
  // The week itself has reset: the account has the whole week back. A per-model
  // window must not step in as the account's week (step 1.1).
  const weekReset = dropped.find((d) => d.key === "seven_day" && typeof d.utilization === "number");
  if (weekReset && !live.some((x) => x.key === "seven_day")) {
    const peak = Math.max(0, ...live.map((x) => (typeof x.utilization === "number" ? x.utilization : 0)));
    return { usable: true, need: 100 / UNKNOWN_RESET_H, rest: 100, resetH: null, window: windowName(weekReset), key: weekReset.key, peak, passed };
  }
  const w = accountWeek(live);
  if (!w) {
    const reset = dropped.filter((d) => typeof d.utilization === "number");
    if (!reset.length) return { usable: false, why: "usage unknown" };
    const last = reset.reduce((a, b) => (resetMs(b) > resetMs(a) ? b : a));
    return { usable: true, need: 100 / UNKNOWN_RESET_H, rest: 100, resetH: null, window: windowName(last), key: last.key, peak: 0, passed };
  }
  const rest = Math.max(0, 100 - (w.utilization as number));
  const resetH = !isNaN(resetMs(w)) ? Math.max(1, (resetMs(w) - now) / HOUR_MS) : null;
  // The fullest window breaks a level tie: equal room this week, but one is about
  // to hit its 5h limit.
  const peak = Math.max(...live.map((x) => (typeof x.utilization === "number" ? x.utilization : 0)));
  return { usable: true, need: rest / (resetH ?? UNKNOWN_RESET_H), rest, resetH, window: windowName(w), key: w.key, peak, passed };
}

const WINDOW_NAME: Record<string, string> = { five_hour: "5h", seven_day: "7d", monthly: "30d" };

/** Named by key: a window read back from the usage history carries its key as label. */
function windowName(w: UsageWindow): string {
  return WINDOW_NAME[w.key] ?? w.label;
}

export function level(a: number, b: number): boolean {
  const hi = Math.max(a, b);
  return hi === 0 || Math.abs(a - b) / hi <= LEVEL_TOLERANCE;
}

export function describe(name: string, w: Extract<Weighed, { usable: true }>): string {
  const reset = w.resetH == null ? "reset time unknown" : w.resetH >= 48 ? `resets in ${Math.round(w.resetH / 24)} d` : `resets in ${Math.round(w.resetH)} h`;
  const of = w.key === "seven_day" ? "the week" : `its ${w.window} window`;
  return `${name}: ${Math.round(w.rest)}% of ${of} left, ${reset} (${w.need.toFixed(1)} %/h to use it up)`;
}

/** " · 5h reset 2 min ago" for each dropped window, "" when none. `ago` renders the age. */
export function passedNote(w: Extract<Weighed, { usable: true }>, ago: (ms: number) => string): string {
  return w.passed.map((p) => ` · ${p.window} reset ${ago(p.agoMs)}`).join("");
}
