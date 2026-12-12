// Generated from packages/capacity by its bin/vendor.mjs. Do not edit; change the package and re-run.
/**
 * The machine-capacity settings as values: their keys, defaults, accepted ranges
 * and parser. Pure; where they are stored is the product's own business (Nexus:
 * its state.json under `capacity`, docs/contracts/machine-capacity.md).
 *
 * Defaults: AI council 2026-12-10. The hold ships OFF — off is shadow, a
 * readout and nothing held — until the owner decides OQ-RA2 / OQ-RA1.
 */

export const RESERVE_PERCENTS = [10, 15, 20] as const;
export type ReservePercent = (typeof RESERVE_PERCENTS)[number];
export const MAC_PRESSURE_HOLDS = ["warn", "critical", "off"] as const;
export type MacPressureHold = (typeof MAC_PRESSURE_HOLDS)[number];

export interface CapacitySettings {
  /** Whether Nexus holds a non-interactive start on `hold`; off: readout only (shadow). */
  hold: boolean;
  /** The active candidate: hold when less than this share of memory stays free after the reservations. */
  reservePercent: ReservePercent;
  /** What one admitted start counts as until its measured weight replaces it. */
  reservationMiB: number;
  reservationTtlSeconds: number;
  /** PSI memory `some avg10` (percent) at or above which starts hold; null: report only. */
  psiMemoryHold: number | null;
  /** PSI CPU `some avg10` (percent); null: report only. */
  psiCpuHold: number | null;
  /** The macOS pressure level at or above which starts hold. */
  macPressureHold: MacPressureHold;
  /** Load average per core at or above which starts hold; null: report only. */
  loadPerCoreHold: number | null;
}

/** Council 2026-12-10: hold off; r15 of r10/r15/r20; 1 GiB per start for 90 s; PSI memory 10; CPU reported only; macOS warn; load 2 per core. */
export const CAPACITY_DEFAULTS: CapacitySettings = Object.freeze({
  hold: false,
  reservePercent: 15,
  reservationMiB: 1024,
  reservationTtlSeconds: 90,
  psiMemoryHold: 10,
  psiCpuHold: null,
  macPressureHold: "warn",
  loadPerCoreHold: 2,
}) as CapacitySettings;

export type CapacityKey = keyof CapacitySettings;
export const CAPACITY_KEYS = Object.keys(CAPACITY_DEFAULTS) as CapacityKey[];

const OFF = new Set(["off", "none", "null"]);

function num(key: string, raw: string, min: number, max: number, nullable: boolean): number | null {
  if (nullable && OFF.has(raw)) return null;
  const n = Number(raw);
  if (!/^\d+(\.\d+)?$/.test(raw) || !Number.isFinite(n) || n < min || n > max) throw new Error(`${key} takes a number from ${min} to ${max}${nullable ? ", or off" : ""}`);
  return n;
}

/** The typed value of `raw` for `key`; throws with the accepted range. Pure. */
export function parseCapacityValue<K extends CapacityKey>(key: K, raw: string): CapacitySettings[K] {
  const v = raw.trim().toLowerCase();
  const out = ((): unknown => {
    switch (key) {
      case "hold":
        if (v === "on" || v === "true") return true;
        if (v === "off" || v === "false") return false;
        throw new Error("hold takes on or off");
      case "reservePercent":
        if ((RESERVE_PERCENTS as readonly number[]).includes(Number(v)) && /^\d+$/.test(v)) return Number(v);
        throw new Error("reservePercent takes 10, 15 or 20");
      case "reservationMiB":
        return num(key, v, 1, 1024 * 1024, false);
      case "reservationTtlSeconds":
        return num(key, v, 1, 3600, false);
      case "psiMemoryHold":
      case "psiCpuHold":
        return num(key, v, 0, 100, true);
      case "loadPerCoreHold":
        return num(key, v, 0, 1000, true);
      case "macPressureHold":
        if ((MAC_PRESSURE_HOLDS as readonly string[]).includes(v)) return v;
        throw new Error("macPressureHold takes warn, critical or off");
      default:
        throw new Error(`unknown setting ${String(key).slice(0, 40)} (settings: ${CAPACITY_KEYS.join(", ")})`);
    }
  })();
  return out as CapacitySettings[K];
}

/** Whether `v` is a value `key` may hold; anything else in the file reads as the default. Pure. */
export function isCapacityValue(key: CapacityKey, v: unknown): boolean {
  if (v === null) return key === "psiMemoryHold" || key === "psiCpuHold" || key === "loadPerCoreHold";
  if (typeof v === "boolean") return key === "hold";
  if (typeof v === "string") return key === "macPressureHold" && (MAC_PRESSURE_HOLDS as readonly string[]).includes(v);
  if (typeof v !== "number" || !Number.isFinite(v)) return false;
  try {
    return parseCapacityValue(key, String(v)) === v;
  } catch {
    return false;
  }
}
