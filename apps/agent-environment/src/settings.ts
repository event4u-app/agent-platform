// The home's global settings: the defaults new environments resolve their
// clocks from, the warning lead, the port base and the slot count. A running
// environment keeps the values it resolved at start, so a change here reaches
// only environments started afterwards. Written only through setSetting, under
// a lock and through the secret guard.
import { type Caller, requirePerson } from "./caller.js";
import { usage } from "./errors.js";
import type { GuardInput } from "./guard.js";
import { type Env, layout, openHome, readJson, withLock, writeGuarded } from "./home.js";
import { BUILT_IN, BUILT_IN_WARNING, checkClockValue, checkDuration } from "./lifetime.js";
import type { ClockName } from "./manifest.js";

export interface Settings {
  portBase: number;
  maxSlots: number;
  clocks: Partial<Record<ClockName, string>>;
  warning: string | null;
  /** Where a command without --machine runs (wherever-they-run 1.3); `local` is this machine. */
  machineDefault: string;
}

export const DEFAULT_PORT_BASE = 47100;
export const DEFAULT_MAX_SLOTS = 64;

interface KeySpec {
  builtIn: string;
  /** Checks a value given on the command line; returns what is stored. */
  check(v: string): string | number;
  describe: string;
}

const intIn = (name: string, min: number, max: number) => (v: string): number => {
  const n = Number(v);
  if (!/^\d+$/.test(v) || n < min || n > max) throw usage(`${name} takes a whole number from ${min} to ${max}`);
  return n;
};

export const SETTING_KEYS: Readonly<Record<string, KeySpec>> = {
  "clock.lifetime": { builtIn: BUILT_IN.lifetime, check: (v) => checkClockValue(v, "clock.lifetime"), describe: "how long a new environment runs before it is stopped" },
  "clock.retention": { builtIn: BUILT_IN.retention, check: (v) => checkClockValue(v, "clock.retention"), describe: "how long a stopped environment is kept before it is removed with its data" },
  "clock.share": { builtIn: BUILT_IN.share, check: (v) => checkClockValue(v, "clock.share"), describe: "how long a share lasts (class real: 30m, roadmap Phase 8)" },
  "clock.warning": { builtIn: BUILT_IN_WARNING, check: (v) => checkDuration(v, "clock.warning"), describe: "how long before a clock strikes the warning appears" },
  "ports.base": { builtIn: String(DEFAULT_PORT_BASE), check: intIn("ports.base", 1024, 65000), describe: "the first gateway port; slot n listens on base + n" },
  "slots.max": { builtIn: String(DEFAULT_MAX_SLOTS), check: intIn("slots.max", 1, 500), describe: "how many environments may hold a slot" },
  "machine.default": { builtIn: "local", check: checkDefaultMachine, describe: "where a command without --machine runs: local, or a machine of machine list" },
};

/** `local` or a machine name; whether the machine is recorded is checked when a command runs there. */
function checkDefaultMachine(v: string): string {
  if (v !== "local" && !/^[a-z0-9][a-z0-9-]{0,39}$/.test(v)) throw usage("machine.default takes local or a machine name (lower-case letters, digits and -)");
  return v;
}

function raw(env: Env): Record<string, unknown> {
  const home = openHome(env, false);
  return home ? (readJson<Record<string, unknown>>(layout(home).settings) ?? {}) : {};
}

export function readSettings(env: Env): Settings {
  const r = raw(env);
  const num = (k: string, d: number, min: number, max: number): number => {
    const v = r[k];
    return typeof v === "number" && Number.isInteger(v) && v >= min && v <= max ? v : d;
  };
  const str = (k: string): string | undefined => (typeof r[k] === "string" ? (r[k] as string) : undefined);
  const clocks: Partial<Record<ClockName, string>> = {};
  for (const k of ["lifetime", "retention", "share"] as const) {
    const v = str(`clock.${k}`);
    if (v !== undefined) clocks[k] = v;
  }
  return {
    portBase: num("ports.base", DEFAULT_PORT_BASE, 1024, 65000),
    maxSlots: num("slots.max", DEFAULT_MAX_SLOTS, 1, 500),
    clocks,
    warning: str("clock.warning") ?? null,
    machineDefault: str("machine.default") ?? "local",
  };
}

/** The warning lead in effect: the setting, else 15 minutes. */
export function warningLead(env: Env): string {
  const w = readSettings(env).warning;
  return w !== null && /^[1-9]\d*(m|h|d)$/.test(w) ? w : BUILT_IN_WARNING;
}

export interface SettingRow {
  key: string;
  value: string;
  source: "setting" | "built-in";
  describe: string;
}

export function listSettings(env: Env): SettingRow[] {
  const r = raw(env);
  return Object.entries(SETTING_KEYS).map(([key, spec]) => (r[key] !== undefined ? { key, value: String(r[key]), source: "setting" as const, describe: spec.describe } : { key, value: spec.builtIn, source: "built-in" as const, describe: spec.describe }));
}

export function settingRow(env: Env, key: string): SettingRow {
  const row = listSettings(env).find((r) => r.key === key);
  if (!row) throw usage(`no setting ${JSON.stringify(key)}; agent-environment settings lists them`);
  return row;
}

/**
 * Sets `key` to `value`, or removes it (back to the built-in) when value is
 * null. A default of never for a clock is a person's act, like --for never.
 */
export async function setSetting(env: Env, key: string, value: string | null, caller: Caller, guard?: GuardInput): Promise<SettingRow> {
  const spec = SETTING_KEYS[key];
  if (!spec) throw usage(`no setting ${JSON.stringify(key)}; agent-environment settings lists them`);
  const stored = value === null ? null : spec.check(value);
  if (stored === "never") requirePerson(caller, `a default ${key} of never`);
  // Moving every later command, and the trees and secret keys it sends, to another machine is a person's act.
  if (key === "machine.default" && stored !== null && stored !== "local") requirePerson(caller, "a default machine other than this one");
  const home = openHome(env) as string;
  await withLock(`${layout(home).settings}.lock`, { what: "the settings", waitMs: 15_000 }, () => {
    const r = raw(env);
    if (stored === null) delete r[key];
    else r[key] = stored;
    writeGuarded("environment.settings", layout(home).settings, `${JSON.stringify(r, null, 2)}\n`, guard);
  });
  return settingRow(env, key);
}
