// Time arithmetic the views share. The CLI decides every deadline; these only
// read the ones it reports and build the `--for` value a choice stands for.
import { RUNNING_STATES, type Clock, type EnvironmentRecord } from "./contract.js";

const UNIT_MS = { m: 60_000, h: 3_600_000, d: 86_400_000 } as const;

/** Milliseconds of `30m`, `8h`, `7d`; null for anything else, zero and a leading zero (the windows' allowlists refuse `04h`). */
export function parseDuration(v: string): number | null {
  const m = /^([1-9]\d{0,4})(m|h|d)$/.exec(v.trim());
  if (!m) return null;
  const ms = Number(m[1]) * UNIT_MS[m[2] as keyof typeof UNIT_MS];
  return ms > 0 ? ms : null;
}

export const DURATION_PRESETS: readonly string[] = ["30m", "2h", "4h", "8h", "1d", "7d"];

/** What the person picked in the lifetime picker. */
export type LifetimeChoice = { kind: "duration"; value: string } | { kind: "until"; at: Date } | { kind: "never" };

/** The `--for` value of a choice; null when the choice is not valid at `now`. */
export function forValue(choice: LifetimeChoice, now: Date): string | null {
  if (choice.kind === "never") return "never";
  if (choice.kind === "duration") return parseDuration(choice.value) === null ? null : choice.value.trim();
  const t = choice.at.getTime();
  if (Number.isNaN(t) || t <= now.getTime()) return null;
  // Whole seconds: the CLI's ISO form, no fraction to round differently.
  return new Date(Math.floor(t / 1000) * 1000).toISOString().replace(".000Z", "Z");
}

/** The picker's starting choice for a resolved default. `never` falls back to
 *  the built-in lifetime when the caller may not keep an environment forever. */
export function initialChoice(value: string, person: boolean): LifetimeChoice {
  if (value === "never") return person ? { kind: "never" } : { kind: "duration", value: "8h" };
  if (parseDuration(value) !== null) return { kind: "duration", value };
  const at = new Date(value);
  return Number.isNaN(at.getTime()) ? { kind: "duration", value: "8h" } : { kind: "until", at };
}

/** Milliseconds until `deadline` (negative once passed), or null for none. */
export function msLeft(deadline: string | null, now: Date): number | null {
  if (!deadline) return null;
  const t = new Date(deadline).getTime();
  return Number.isNaN(t) ? null : t - now.getTime();
}

/** The clock that counts for an environment in its state: the lifetime while
 *  it runs, the retention once it is stopped or parked, none while it failed. */
export function activeClock(env: EnvironmentRecord): { name: "lifetime" | "retention"; clock: Clock } | null {
  if (RUNNING_STATES.includes(env.state)) return { name: "lifetime", clock: env.clocks.lifetime };
  if (env.state === "stopped" || env.state === "parked") return { name: "retention", clock: env.clocks.retention };
  return null;
}

/** Split milliseconds into whole days, hours and minutes (rounded down). */
export function parts(ms: number): { d: number; h: number; m: number } {
  const total = Math.max(0, Math.floor(ms / 60_000));
  return { d: Math.floor(total / 1440), h: Math.floor((total % 1440) / 60), m: total % 60 };
}
