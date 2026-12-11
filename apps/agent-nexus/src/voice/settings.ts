/**
 * Voice settings, `<root>/voice/settings.json` (road-to-a-voice-that-stops-when-you-do,
 * owner 2026-12-09: "everything configurable, default off"):
 *
 * - `approvals` (OQ-V3): `off` · `key-held` (allow once only while Talk is held,
 *   after the approval was read out) · `allowed` (allow once after it was read out).
 *   Never "always allow", never a mode, model or account change, in any state.
 * - `hint` (OQ-V5): a session started by voice gets one fixed sentence as an
 *   instruction beside the person's prompt.
 * - `selfOpen` (OQ-V6): in conversation mode the mic opens by itself after a
 *   question was read out, with a tone first; the first unanswered window ends the mode.
 * - `sendOthers` (step 2.6): in conversation mode a spoken "tell <session>: <text>" may go
 *   to a session other than the open chat, after the session was named and a spoken yes.
 *
 * Reading is strict and fails closed: a missing, corrupt or linked file, a
 * linked voice folder, or any value that is not exactly a known one reads as off.
 * Writing changes one key under a cross-process lock (`settings.json.lock`), reading
 * the file again inside it, and replaces the file by rename inside a voice folder
 * that is not a link: two writers never undo each other's change.
 * Way out: `agent-nexus voice settings reset` removes the file.
 */
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";

import { replaceRetrying, withRemoteLock } from "../remote.js";
import type { Starter } from "../start-mode.js";
import { writeConfined } from "../plain-dir.js";
import { voiceStore } from "./control.js";
import { callerRefusal } from "./deliver.js";

export const SETTINGS_FILE = "settings.json";

export const APPROVAL_STATES = ["off", "key-held", "allowed"] as const;
export type ApprovalsSetting = (typeof APPROVAL_STATES)[number];

export interface VoiceSettings {
  v: 1;
  approvals: ApprovalsSetting;
  hint: boolean;
  selfOpen: boolean;
  sendOthers: boolean;
}

export type VoiceSettingKey = "approvals" | "hint" | "selfOpen" | "sendOthers";
export const VOICE_SETTING_KEYS: readonly VoiceSettingKey[] = ["approvals", "hint", "selfOpen", "sendOthers"];

export const DEFAULT_VOICE_SETTINGS: Readonly<VoiceSettings> = Object.freeze({ v: 1, approvals: "off", hint: false, selfOpen: false, sendOthers: false });

/** The values a key takes on the command line; the first is the default. */
export const SETTING_VALUES: Record<VoiceSettingKey, readonly string[]> = {
  approvals: APPROVAL_STATES,
  hint: ["off", "on"],
  selfOpen: ["off", "on"],
  sendOthers: ["off", "on"],
};

/** The settings as they read from `raw`; each one that is not exactly a known value is off. Pure. */
export function parseVoiceSettings(raw: unknown): VoiceSettings {
  const o = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : null;
  if (!o || o.v !== 1) return { ...DEFAULT_VOICE_SETTINGS };
  return {
    v: 1,
    approvals: (APPROVAL_STATES as readonly unknown[]).includes(o.approvals) ? (o.approvals as ApprovalsSetting) : "off",
    hint: o.hint === true,
    selfOpen: o.selfOpen === true,
    sendOthers: o.sendOthers === true,
  };
}

/** The voice settings; off for anything that is not a plain file in a plain voice folder. Never writes. */
export function readVoiceSettings(root: string): VoiceSettings {
  const dir = path.join(root, "voice");
  const file = path.join(dir, SETTINGS_FILE);
  try {
    if (!fs.lstatSync(dir).isDirectory() || !fs.lstatSync(file).isFile()) return { ...DEFAULT_VOICE_SETTINGS };
    return parseVoiceSettings(JSON.parse(fs.readFileSync(file, "utf8")));
  } catch {
    return { ...DEFAULT_VOICE_SETTINGS };
  }
}

/** The value as stored, or throws a sentence naming what this key takes. */
function valueOf(key: string, value: string): Partial<VoiceSettings> {
  if (!(VOICE_SETTING_KEYS as readonly string[]).includes(key)) throw new Error(`unknown voice setting ${JSON.stringify(key)}; the settings are ${VOICE_SETTING_KEYS.join(", ")}`);
  const k = key as VoiceSettingKey;
  if (!SETTING_VALUES[k].includes(value)) throw new Error(`${k} takes ${SETTING_VALUES[k].join(", ")}, not ${JSON.stringify(value)}`);
  if (k === "approvals") return { approvals: value as ApprovalsSetting };
  return { [k]: value === "on" } as Partial<VoiceSettings>;
}

/** Throws when `key value` is not a setting this store takes. */
export function checkSetting(key: string, value: string): void {
  valueOf(key, value);
}

/**
 * Why `key value` is refused for this caller, or null. Raising a setting allows
 * more by voice, so agent output may not do it (D14), and where the process
 * table cannot be read it is refused; lowering one, or a reset, is open to every
 * caller because it only takes something away.
 */
export function settingRefusal(key: VoiceSettingKey, value: string, starters: readonly Starter[] | null): string | null {
  if (value === SETTING_VALUES[key][0]) return null;
  const why = callerRefusal(starters);
  return why && `raising ${key} allows more by voice: ${why}`;
}

/**
 * Sets one setting and returns all of them; throws on an unknown key or value, and changes nothing then.
 * The read and the write happen under the file's lock, so a concurrent change of another key (or an off) stands.
 */
export function setVoiceSetting(root: string, key: string, value: string): VoiceSettings {
  const change = valueOf(key, value);
  const store = voiceStore(root);
  const file = path.join(store.dir, SETTINGS_FILE);
  return withRemoteLock(file, () => {
    const next = { ...readVoiceSettings(root), ...change };
    // The rename inside replaces a planted link itself instead of writing through it,
    // and the folder is checked again around the write.
    writeConfined(store, SETTINGS_FILE, `${JSON.stringify(next, null, 2)}\n`, {
      tmpName: `.settings.${process.pid}.${crypto.randomBytes(6).toString("hex")}.tmp`,
      rename: replaceRetrying,
    });
    return next;
  });
}

/** The way out: removes the file, so every setting is off again. */
export function resetVoiceSettings(root: string): void {
  const dir = path.join(root, "voice");
  let st: fs.Stats;
  try {
    st = fs.lstatSync(dir);
  } catch {
    return;
  }
  if (st.isSymbolicLink()) throw new Error(`${dir} is a symlink; voice files stay inside the root`);
  if (!st.isDirectory()) return;
  const file = path.join(dir, SETTINGS_FILE);
  // Under the same lock as a set, so a set that read the old file cannot write it back after the reset.
  withRemoteLock(file, () => fs.rmSync(file, { force: true }));
}
