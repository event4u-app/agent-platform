/**
 * Crowd settings (road-to-a-capacity-measured-from-another-machine 1.2), every key
 * shipping off. The first is `heldTimings`: whether the visit timings of a run during
 * which the generator machine was short of room (a `hold` sample) are shown, marked.
 * Off, only the hold is shown. Either way such a run never counts toward a capacity.
 * The second is `targetRoom` (2.1): whether the target machine's `capacity.status` is read
 * over the owner's SSH login while a run lives (`crowd-target-machine.ts`). Off, nothing is
 * dialled and the record has no target machine.
 *
 * Store: `<state root>/crowd-settings.json` (store-manifest row `crowd-settings`), 0600,
 * written atomically, unknown keys kept. Absent or damaged reads as the defaults.
 * Way out: `crowd settings reset`, or deleting the file.
 */

import * as fs from "node:fs";
import * as path from "node:path";

import { ROOT } from "./profiles.js";

export interface CrowdSettings {
  heldTimings: boolean;
  targetRoom: boolean;
}

export type CrowdSettingKey = keyof CrowdSettings;

export const CROWD_SETTINGS_DEFAULTS: Readonly<CrowdSettings> = Object.freeze({ heldTimings: false, targetRoom: false });
export const CROWD_SETTING_KEYS = Object.keys(CROWD_SETTINGS_DEFAULTS) as CrowdSettingKey[];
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
  return { heldTimings: raw.heldTimings === true, targetRoom: raw.targetRoom === true };
}

function write(file: string, doc: Record<string, unknown>): void {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(doc, null, 2) + "\n", { mode: 0o600 });
  fs.renameSync(tmp, file);
}

/** Sets `key` from `on` / `off`; anything else is refused. */
export function setCrowdSetting(key: string, raw: string, file: string = CROWD_SETTINGS_FILE): CrowdSettings {
  if (!(CROWD_SETTING_KEYS as string[]).includes(key)) throw new Error(`crowd: there is no crowd setting ${key}; there is ${CROWD_SETTING_KEYS.join(", ")}`);
  const v = raw.trim().toLowerCase();
  if (v !== "on" && v !== "off") throw new Error(`crowd: ${key} takes on or off`);
  write(file, { ...readRaw(file), [key]: v === "on" });
  return readCrowdSettings(file);
}

/** Every known key back to its default; keys this version does not know stay. */
export function resetCrowdSettings(file: string = CROWD_SETTINGS_FILE): CrowdSettings {
  const raw = readRaw(file);
  for (const k of CROWD_SETTING_KEYS) delete raw[k];
  if (Object.keys(raw).length) write(file, raw);
  else fs.rmSync(file, { force: true });
  return readCrowdSettings(file);
}
