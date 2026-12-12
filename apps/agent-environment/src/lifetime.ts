// The three clocks. Each resolves once, at start, through --for → manifest →
// global setting → built-in, and keeps that value until someone edits it; a
// changed default never touches a running environment. Only the lifetime is
// enforced in this phase; retention starts when the lifetime stops it, and the
// share clock waits for sharing (roadmap Phases 3 and 8).
import { usage } from "./errors.js";
import { CLOCK_VALUE, type ClockName } from "./manifest.js";

export type ClockSource = "flag" | "manifest" | "setting" | "built-in";

export interface Clock {
  /** A duration (30m, 8h, 7d), never, or an ISO point in time. */
  value: string;
  source: ClockSource;
  /** When it strikes, or null while it is not running (never, or not started). */
  deadline: string | null;
}

export type Clocks = Record<ClockName, Clock>;

export const BUILT_IN: Readonly<Record<ClockName, string>> = { lifetime: "8h", retention: "7d", share: "2h" };
export const BUILT_IN_REAL_SHARE = "30m";
export const BUILT_IN_WARNING = "15m";

export function parseDuration(v: string): number | null {
  const m = /^(\d+)(m|h|d)$/.exec(v);
  if (!m) return null;
  const n = Number(m[1]);
  return n * (m[2] === "m" ? 60_000 : m[2] === "h" ? 3_600_000 : 86_400_000);
}

export function checkClockValue(v: string, what: string): string {
  if (!CLOCK_VALUE.test(v) || (v !== "never" && parseDuration(v) === 0)) throw usage(`${what} takes a duration (30m, 8h, 7d), never, or an ISO time (2026-12-24T18:00:00Z)`);
  return v;
}

/** The deadline of `value` started at `from`; null for never. */
export function deadlineOf(value: string, from: Date): string | null {
  if (value === "never") return null;
  const ms = parseDuration(value);
  return ms === null ? new Date(value).toISOString() : new Date(from.getTime() + ms).toISOString();
}

export interface ClockInputs {
  flag: Partial<Record<ClockName, string>>;
  manifest: Partial<Record<ClockName, string>>;
  setting: Partial<Record<ClockName, string>>;
}

export function resolveClocks(inputs: ClockInputs, now: Date): Clocks {
  const pick = (k: ClockName): Clock => {
    for (const [source, from] of [["flag", inputs.flag], ["manifest", inputs.manifest], ["setting", inputs.setting]] as const) {
      const v = from[k];
      if (v !== undefined && CLOCK_VALUE.test(v)) return { value: v, source, deadline: null };
    }
    return { value: BUILT_IN[k], source: "built-in", deadline: null };
  };
  const clocks: Clocks = { lifetime: pick("lifetime"), retention: pick("retention"), share: pick("share") };
  clocks.lifetime.deadline = deadlineOf(clocks.lifetime.value, now);
  return clocks;
}

/** The lifetime runs again from `now` with the value it resolved; retention stops. */
export function restartLifetime(c: Clocks, now: Date): Clocks {
  return { ...c, lifetime: { ...c.lifetime, deadline: deadlineOf(c.lifetime.value, now) }, retention: { ...c.retention, deadline: null } };
}

/** The lifetime stopped the environment: it no longer runs; retention starts. */
export function startRetention(c: Clocks, now: Date): Clocks {
  return { ...c, lifetime: { ...c.lifetime, deadline: null }, retention: { ...c.retention, deadline: deadlineOf(c.retention.value, now) } };
}

export const past = (deadline: string | null, now: Date): boolean => deadline !== null && new Date(deadline).getTime() <= now.getTime();
