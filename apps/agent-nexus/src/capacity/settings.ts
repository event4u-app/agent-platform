/**
 * Machine-capacity settings (docs/contracts/machine-capacity.md § Settings),
 * stored in Nexus's state.json under `capacity`, only the keys that differ from
 * their default. Each is set and reset with `agent-nexus capacity set <key>
 * <value|default>`; the hold itself with `agent-nexus capacity hold on|off`.
 *
 * The keys, defaults and parser live in packages/capacity (spawn roadmap 3.9);
 * this file keeps only where Nexus stores them.
 */

import { withFileLockSync } from "../locks.js";
import { readStored } from "../keep-unknown.js";
import { readState, STATE_FILE, writeState } from "../profiles.js";
import { CAPACITY_DEFAULTS, CAPACITY_KEYS, isCapacityValue, parseCapacityValue, type CapacityKey, type CapacitySettings } from "../vendor/capacity/settings.js";

export * from "../vendor/capacity/settings.js";

/** The stored settings over their defaults. */
export function readCapacitySettings(): CapacitySettings {
  const stored = (readStored(STATE_FILE) as { capacity?: unknown } | undefined)?.capacity;
  const out: Record<string, unknown> = { ...CAPACITY_DEFAULTS };
  if (stored && typeof stored === "object" && !Array.isArray(stored)) {
    for (const k of CAPACITY_KEYS) {
      const v = (stored as Record<string, unknown>)[k];
      if (v !== undefined && isCapacityValue(k, v)) out[k] = v;
    }
  }
  return out as unknown as CapacitySettings;
}

function store(key: CapacityKey, value: unknown | undefined): void {
  withFileLockSync(STATE_FILE, () => {
    const prev = (readStored(STATE_FILE) as { capacity?: unknown } | undefined)?.capacity;
    const next: Record<string, unknown> = prev && typeof prev === "object" && !Array.isArray(prev) ? { ...(prev as Record<string, unknown>) } : {};
    // A value equal to its default is not stored, so a later default change reaches it.
    if (value === undefined || value === CAPACITY_DEFAULTS[key]) delete next[key];
    else next[key] = value;
    const state = readState();
    state.capacity = next;
    writeState(state, [["capacity", key]]);
  });
}

/** Sets `key` from its text form, or back to its default with `default`; returns the settings after. */
export function setCapacitySetting(key: string, raw: string): CapacitySettings {
  if (!(CAPACITY_KEYS as string[]).includes(key)) throw new Error(`unknown setting ${key.slice(0, 40)} (settings: ${CAPACITY_KEYS.join(", ")})`);
  const k = key as CapacityKey;
  store(k, raw.trim().toLowerCase() === "default" ? undefined : parseCapacityValue(k, raw));
  return readCapacitySettings();
}

export function setCapacityHold(on: boolean): CapacitySettings {
  store("hold", on);
  return readCapacitySettings();
}
