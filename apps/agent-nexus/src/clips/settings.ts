import { randomBytes } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";

import { ClipsError } from "./errors.js";

export interface ClipSettings {
  on: boolean;
  retentionDays: number;
  ignoreApps: string[];
  limits: { textBytes: number; fileBytes: number };
}

/** The highest limits a setting may hold: the contract's caps (text 1 MB, a file 20 MB like attachments). */
export const MAX_TEXT_BYTES = 1_048_576;
export const MAX_FILE_BYTES = 20_971_520;

// Password managers' bundle ids: their copies are never kept, also when they
// set no concealed marker.
const PASSWORD_MANAGERS = [
  "com.agilebits.onepassword7",
  "com.agilebits.onepassword-osx",
  "com.1password.1password",
  "com.bitwarden.desktop",
  "com.lastpass.LastPass",
  "com.dashlane.Dashlane",
  "in.sinew.Enpass-Desktop",
  "org.keepassxc.keepassxc",
  "com.apple.keychainaccess",
  "com.apple.Passwords",
  "com.nordpass.macos.NordPass",
  "com.proton.pass",
];

export const DEFAULT_SETTINGS: Readonly<ClipSettings> = Object.freeze({
  on: false,
  retentionDays: 30,
  ignoreApps: PASSWORD_MANAGERS,
  limits: { textBytes: MAX_TEXT_BYTES, fileBytes: MAX_FILE_BYTES },
});

const defaults = (): ClipSettings => ({ ...DEFAULT_SETTINGS, ignoreApps: [...DEFAULT_SETTINGS.ignoreApps], limits: { ...DEFAULT_SETTINGS.limits } });

const okDays = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= 1 && (v as number) <= 3650;
const okApps = (v: unknown): v is string[] => Array.isArray(v) && v.length <= 500 && v.every((a) => typeof a === "string" && a.trim().length > 0 && a.length <= 200);
const okLimit = (v: unknown, max: number): v is number => Number.isInteger(v) && (v as number) >= 1 && (v as number) <= max;

function problems(s: ClipSettings): string[] {
  const out: string[] = [];
  if (typeof s.on !== "boolean") out.push("on must be true or false");
  if (!okDays(s.retentionDays)) out.push("retentionDays must be a whole number of days from 1 to 3650");
  if (!okApps(s.ignoreApps)) out.push("ignoreApps must be a list of app ids");
  if (!s.limits || typeof s.limits !== "object") out.push("limits must be an object");
  else {
    if (!okLimit(s.limits.textBytes, MAX_TEXT_BYTES)) out.push(`limits.textBytes must be a whole number from 1 to ${MAX_TEXT_BYTES}`);
    if (!okLimit(s.limits.fileBytes, MAX_FILE_BYTES)) out.push(`limits.fileBytes must be a whole number from 1 to ${MAX_FILE_BYTES}`);
  }
  return out;
}

/** settings.json: missing or unreadable fields read as their defaults. */
export function readSettings(file: string): ClipSettings {
  const d = defaults();
  let raw: Partial<ClipSettings>;
  try {
    raw = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return d;
  }
  if (!raw || typeof raw !== "object") return d;
  const limits = raw.limits && typeof raw.limits === "object" ? raw.limits : d.limits;
  return {
    on: typeof raw.on === "boolean" ? raw.on : d.on,
    retentionDays: okDays(raw.retentionDays) ? raw.retentionDays : d.retentionDays,
    ignoreApps: okApps(raw.ignoreApps) ? [...raw.ignoreApps] : d.ignoreApps,
    limits: {
      textBytes: okLimit(limits.textBytes, MAX_TEXT_BYTES) ? limits.textBytes : d.limits.textBytes,
      fileBytes: okLimit(limits.fileBytes, MAX_FILE_BYTES) ? limits.fileBytes : d.limits.fileBytes,
    },
  };
}

/** `current` with `patch` applied, or a ClipsError naming every invalid field. */
export function mergeSettings(current: ClipSettings, patch: Partial<ClipSettings>): ClipSettings {
  const next: ClipSettings = {
    ...current,
    ...patch,
    limits: { ...current.limits, ...(patch.limits ?? {}) },
    ignoreApps: patch.ignoreApps === undefined ? current.ignoreApps : patch.ignoreApps,
  };
  const bad = problems(next);
  if (bad.length) throw new ClipsError("bad-setting", bad.join("; "));
  return { ...next, ignoreApps: [...next.ignoreApps] };
}

export function settingsBody(s: ClipSettings): string {
  return `${JSON.stringify(s, null, 2)}\n`;
}

export function writeSettings(file: string, s: ClipSettings, opts: { exclusive?: boolean } = {}): void {
  const body = settingsBody(s);
  if (opts.exclusive) {
    try {
      fs.writeFileSync(file, body, { mode: 0o600, flag: "wx" });
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
    }
    return;
  }
  writeSettingsBody(file, body);
}

/** The temp names writeSettingsBody leaves when a process dies mid-write (`settings.json.<hex>.tmp`). */
export const SETTINGS_TEMP = /^settings\.json\.[0-9a-f]+\.tmp$/;

/**
 * Writes `data` to a new `<prefix>.<random hex>.tmp` in `dir`, opened with
 * O_CREAT|O_EXCL|O_WRONLY (and O_NOFOLLOW where the OS has it), 0600: a name
 * planted in the folder, a link included, is never written through.
 */
export function writeTemp(dir: string, prefix: string, data: string | Uint8Array): string {
  const tmp = path.join(dir, `${prefix}.${randomBytes(8).toString("hex")}.tmp`);
  const fd = fs.openSync(tmp, fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_WRONLY | (fs.constants.O_NOFOLLOW ?? 0), 0o600);
  let ok = false;
  try {
    fs.writeFileSync(fd, data);
    fs.fchmodSync(fd, 0o600);
    ok = true;
  } finally {
    fs.closeSync(fd);
    if (!ok) fs.rmSync(tmp, { force: true });
  }
  return tmp;
}

/** Temp file, 0600, rename: a reader sees the old body or the new one, never a part. */
export function writeSettingsBody(file: string, body: string): void {
  const tmp = writeTemp(path.dirname(file), path.basename(file), body);
  try {
    fs.renameSync(tmp, file);
  } catch (e) {
    fs.rmSync(tmp, { force: true });
    throw e;
  }
}
