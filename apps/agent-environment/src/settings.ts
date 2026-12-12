// The home's global settings. This file only reads them; `settings set` comes
// with the full lifetime (roadmap 3.2) and writes through writeGuarded.
import { type Env, layout, openHome, readJson } from "./home.js";
import type { ClockName } from "./manifest.js";

export interface Settings {
  portBase: number;
  maxSlots: number;
  clocks: Partial<Record<ClockName, string>>;
  warning: string | null;
}

export const DEFAULT_PORT_BASE = 47100;
export const DEFAULT_MAX_SLOTS = 64;

export function readSettings(env: Env): Settings {
  const home = openHome(env, false);
  const raw = home ? (readJson<Record<string, unknown>>(layout(home).settings) ?? {}) : {};
  const num = (k: string, d: number, min: number, max: number): number => {
    const v = raw[k];
    return typeof v === "number" && Number.isInteger(v) && v >= min && v <= max ? v : d;
  };
  const str = (k: string): string | undefined => (typeof raw[k] === "string" ? (raw[k] as string) : undefined);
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
  };
}
