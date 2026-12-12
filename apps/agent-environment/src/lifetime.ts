// The three clocks. Each resolves once, at start, through --for → manifest →
// global setting → built-in, and keeps that value until someone edits it; a
// changed default never touches a running environment. The lifetime stops the
// environment; the retention then removes it with its data; the share clock
// runs only while it is shared (roadmap Phase 8). All three count wall time,
// also while the machine sleeps (OQ-8).
import { type Caller, requirePerson } from "./caller.js";
import { refused, usage } from "./errors.js";
import { CLOCK_VALUE, type ClockName } from "./manifest.js";

export type ClockSource = "flag" | "manifest" | "setting" | "built-in" | "labels";

export interface Clock {
  /** A duration (30m, 8h, 7d), never, or an ISO point in time. */
  value: string;
  source: ClockSource;
  /** When it strikes, or null while it is not running (never, or not started). */
  deadline: string | null;
  /** Lifetime only: when this run began; a project's maximum counts from here. */
  started?: string | null;
  /** Lifetime only: how often an agent extended this run (OQ-7). */
  extensions?: number;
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
  if (!CLOCK_VALUE.test(v) || (v !== "never" && parseDuration(v) === 0) || (parseDuration(v) === null && v !== "never" && Number.isNaN(Date.parse(v))))
    throw usage(`${what} takes a duration (30m, 8h, 7d), never, or an ISO time (2026-12-24T18:00:00Z)`);
  return v;
}

export function checkDuration(v: string, what: string): string {
  const ms = parseDuration(v);
  if (ms === null || ms === 0) throw usage(`${what} takes a duration: 30m, 8h, 7d`);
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
  /** The manifest's maximum lifetime (a duration); a default longer than it is cut to it. */
  maximum?: string | null;
}

/** Whether `value` started at `from` would run past `maximum` (a duration). */
export function exceeds(value: string, maximum: string, from: Date): boolean {
  const max = parseDuration(maximum) as number;
  const d = deadlineOf(value, from);
  return d === null || Date.parse(d) - from.getTime() > max;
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
  const max = inputs.maximum ?? null;
  // A default (not a flag) never runs past the project's maximum: it is cut to it.
  if (max && clocks.lifetime.source !== "flag" && exceeds(clocks.lifetime.value, max, now)) clocks.lifetime = { value: max, source: "manifest", deadline: null };
  clocks.lifetime.deadline = deadlineOf(clocks.lifetime.value, now);
  clocks.lifetime.started = now.toISOString();
  clocks.lifetime.extensions = 0;
  return clocks;
}

/** The lifetime runs again from `now` with the value it resolved; retention stops. */
export function restartLifetime(c: Clocks, now: Date): Clocks {
  return { ...c, lifetime: { ...c.lifetime, deadline: deadlineOf(c.lifetime.value, now), started: now.toISOString(), extensions: 0 }, retention: { ...c.retention, deadline: null } };
}

/** The lifetime stopped the environment: it no longer runs; retention starts. */
export function startRetention(c: Clocks, now: Date): Clocks {
  return { ...c, lifetime: { ...c.lifetime, deadline: null }, retention: { ...c.retention, deadline: deadlineOf(c.retention.value, now) } };
}

/** The clocks once a share ended: the share's deadline runs only while shared. */
export function endShare(c: Clocks): Clocks {
  return { ...c, share: { ...c.share, deadline: null } };
}

export const past = (deadline: string | null, now: Date): boolean => deadline !== null && new Date(deadline).getTime() <= now.getTime();

// ---- opening rules (roadmap 3.7, OQ-7) -------------------------------------------

export interface LifetimeRules {
  /** The manifest's lifetime.maximum, a duration; null when the project sets none. */
  maximum: string | null;
  /** The lifetime a project gives without a flag: manifest, else setting, else built-in. */
  defaultLifetime: string;
}

/**
 * Judges a new lifetime deadline (null: never) for a run that began at
 * `started` and strikes at `current`. A person may do anything. An agent may
 * shorten freely; never is refused; with a maximum it may go up to `started +
 * maximum`; without one it may extend once, by at most the default lifetime.
 * Returns whether this counts as an agent's extension.
 */
export function judgeLifetime(caller: Caller, rules: LifetimeRules, run: { started: string | null; current: string | null; extensions: number }, next: string | null, now: Date): { extension: boolean } {
  if (next === null) {
    requirePerson(caller, "a lifetime of never");
    return { extension: false };
  }
  if (caller.person) return { extension: false };
  const base = run.current ?? now.toISOString();
  if (Date.parse(next) <= Date.parse(base)) return { extension: false };
  const started = run.started ?? now.toISOString();
  if (rules.maximum) {
    const limit = Date.parse(started) + (parseDuration(rules.maximum) as number);
    if (Date.parse(next) > limit)
      throw refused(`a lifetime past the project's maximum (${rules.maximum} from ${started}, so until ${new Date(limit).toISOString()}) is a person's act; ${caller.why}. Run it yourself, outside an agent session.`, { needs: "person", maximum: rules.maximum });
    return { extension: true };
  }
  if (run.extensions >= 1) throw refused(`an agent extends a lifetime once when the project sets no maximum; this one was extended already. A person may extend it further; ${caller.why}.`, { needs: "person" });
  const by = Date.parse(next) - Date.parse(base);
  if (by > (parseDuration(rules.defaultLifetime) ?? 0))
    throw refused(`without a project maximum an agent extends by at most the default lifetime (${rules.defaultLifetime}); a longer extension is a person's act; ${caller.why}.`, { needs: "person" });
  return { extension: true };
}
