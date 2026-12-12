/**
 * Crowd settings (road-to-a-capacity-measured-from-another-machine 1.2); every switch
 * ships off. The first is `heldTimings`: whether the visit timings of a run during
 * which the generator machine was short of room (a `hold` sample) are shown, marked.
 * Off, only the hold is shown. Either way such a run never counts toward a capacity.
 * The second is `targetRoom` (2.1): whether the target machine's `capacity.status` is read
 * over the owner's SSH login while a run lives (`crowd-target-machine.ts`). Off, nothing is
 * dialled and the record has no target machine.
 * The third is `rampSteps` (capacity roadmap CA6): the steps a crowd ramp uses when
 * `crowd ramp ask` names none, 1,5,10,15,20 by default, never above the crowd ceiling.
 * The ramps switch itself is not here: only the person turns ramps on (`crowd ramp on`),
 * and it lives in the ramp store the crowd seam guards (src/crowd-ramp.ts).
 *
 * Store: `<state root>/crowd-settings.json` (store-manifest row `crowd-settings`), 0600,
 * written atomically, unknown keys kept. Absent or damaged reads as the defaults.
 * Way out: `crowd settings reset`, or deleting the file.
 */

import * as fs from "node:fs";
import * as path from "node:path";

import { DEFAULT_RAMP_STEPS, parseSteps } from "./crowd-ramp.js";
import { withFileLockSync } from "./locks.js";
import { ROOT } from "./profiles.js";

export interface CrowdSettings {
  heldTimings: boolean;
  targetRoom: boolean;
  rampSteps: number[];
}

export type CrowdSettingKey = keyof CrowdSettings;

export const CROWD_SETTINGS_DEFAULTS: Readonly<CrowdSettings> = Object.freeze({ heldTimings: false, targetRoom: false, rampSteps: [...DEFAULT_RAMP_STEPS] });
export const CROWD_SETTING_KEYS = Object.keys(CROWD_SETTINGS_DEFAULTS) as CrowdSettingKey[];
/** The keys that take on / off. */
const SWITCHES: readonly CrowdSettingKey[] = ["heldTimings", "targetRoom"];

/** The words a setting is shown with. */
export function settingText(key: CrowdSettingKey, s: CrowdSettings): string {
  return key === "rampSteps" ? s.rampSteps.join(",") : s[key] ? "on" : "off";
}

/** Whether `key` holds its default in `s`. */
export const isDefault = (key: CrowdSettingKey, s: CrowdSettings): boolean => JSON.stringify(s[key]) === JSON.stringify(CROWD_SETTINGS_DEFAULTS[key]);
export const CROWD_SETTINGS_FILE = path.join(ROOT, "crowd-settings.json");

function readRaw(file: string): Record<string, unknown> {
  try {
    const o = JSON.parse(fs.readFileSync(file, "utf8"));
    return o && typeof o === "object" && !Array.isArray(o) ? (o as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/** The settings over their defaults; only a real `true` switches a key on. */
export function readCrowdSettings(file: string = CROWD_SETTINGS_FILE): CrowdSettings {
  const raw = readRaw(file);
  const list = Array.isArray(raw.rampSteps) && raw.rampSteps.every((n) => Number.isSafeInteger(n)) ? (raw.rampSteps as number[]) : null;
  const steps = list ? parseSteps(list.join(",")) : null;
  return { heldTimings: raw.heldTimings === true, targetRoom: raw.targetRoom === true, rampSteps: steps && "steps" in steps ? steps.steps : [...DEFAULT_RAMP_STEPS] };
}

function write(file: string, doc: Record<string, unknown>): void {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(doc, null, 2) + "\n", { mode: 0o600 });
  fs.renameSync(tmp, file);
}

/** Sets a switch from `on` / `off`, or `rampSteps` from `1,5,10`; anything else is refused. */
export function setCrowdSetting(key: string, raw: string, file: string = CROWD_SETTINGS_FILE): CrowdSettings {
  // One read-change-write at a time across processes: two settings changed at once both land.
  return withFileLockSync(file, () => setLocked(key, raw, file));
}

function setLocked(key: string, raw: string, file: string): CrowdSettings {
  if (key === "ramps") throw new Error("crowd: ramps are turned on by the person only, with `agent-nexus crowd ramp on` from their own terminal (and off with `crowd ramp off`)");
  if (!(CROWD_SETTING_KEYS as string[]).includes(key)) throw new Error(`crowd: there is no crowd setting ${key}; there is ${CROWD_SETTING_KEYS.join(", ")}`);
  if (key === "rampSteps") {
    const steps = parseSteps(raw);
    if ("refused" in steps) throw new Error(`crowd: ${steps.refused}`);
    write(file, { ...readRaw(file), rampSteps: steps.steps });
    return readCrowdSettings(file);
  }
  if (!SWITCHES.includes(key as CrowdSettingKey)) throw new Error(`crowd: ${key} cannot be set here`);
  const v = raw.trim().toLowerCase();
  if (v !== "on" && v !== "off") throw new Error(`crowd: ${key} takes on or off`);
  write(file, { ...readRaw(file), [key]: v === "on" });
  return readCrowdSettings(file);
}

/** Every known key back to its default; keys this version does not know stay. */
export function resetCrowdSettings(file: string = CROWD_SETTINGS_FILE): CrowdSettings {
  return withFileLockSync(file, () => resetLocked(file));
}

function resetLocked(file: string): CrowdSettings {
  const raw = readRaw(file);
  for (const k of CROWD_SETTING_KEYS) delete raw[k];
  if (Object.keys(raw).length) write(file, raw);
  else fs.rmSync(file, { force: true });
  return readCrowdSettings(file);
}
