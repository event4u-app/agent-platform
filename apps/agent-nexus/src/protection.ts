/**
 * Session protection — a per-profile policy, separate from the near-limit
 * notifications (`autoswitch`, 95 %) and the context alerts. Default ON at 98 %
 * for every profile, including ones that existed before this file did: a
 * profile with no stored entry simply reads the default.
 *
 * What it does: on a Claude profile that carries the guard hooks (guard.ts), the
 * daemon puts on the protection BRAKE when the account reaches its threshold —
 * a running turn is asked to stop, new prompts wait for another account or the
 * reset. Elsewhere (Codex, or a profile without the hooks) it only WARNS. What happens AT the limit is the
 * host's call: Claude Code's `autoContinueAtUsageLimit` makes the session wait
 * for the reset and continue by itself (an absent key reads as on in 2.1.314).
 * agent-nexus reads that setting and says which of the two will happen — never
 * "paused", because agent-nexus is not the one holding the session.
 */

import { withFileLockSync } from "./locks.js";
import * as fs from "node:fs";
import * as path from "node:path";

import { forget, keepUnknown, readStored } from "./keep-unknown.js";
import { ROOT, ensureRoot } from "./profiles.js";
import { ProviderId } from "./providers.js";
import { UsageSnapshot, sameResetCycle } from "./usage.js";

export const PROTECTION_FILE = path.join(ROOT, "protection.json");

export interface ProtectionPolicy {
  enabled: boolean;
  thresholdPct: number;
}
export const DEFAULT_PROTECTION: ProtectionPolicy = { enabled: true, thresholdPct: 98 };

type Stored = Record<string, Partial<ProtectionPolicy>>;

function key(providerId: ProviderId, name: string): string {
  return `${providerId}/${name}`;
}

function validThreshold(v: unknown): v is number {
  return typeof v === "number" && Number.isInteger(v) && v >= 1 && v <= 100;
}

interface StoredFile {
  profiles: Stored;
  /** What a profile without its own entry reads; absent = DEFAULT_PROTECTION. */
  defaults?: Partial<ProtectionPolicy>;
}

function loadFile(file: string): StoredFile {
  try {
    const raw = JSON.parse(fs.readFileSync(file, "utf8"));
    const profiles = raw && typeof raw.profiles === "object" && raw.profiles ? raw.profiles : {};
    const defaults = raw && typeof raw.defaults === "object" && raw.defaults ? raw.defaults : undefined;
    return { profiles, ...(defaults ? { defaults } : {}) };
  } catch {
    return { profiles: {} };
  }
}

function load(file: string): Stored {
  return loadFile(file).profiles;
}

/** Writes the profiles and keeps the stored default unless `defaults` replaces it. */
/** `changed`: the members the caller set on purpose, written as given. */
function save(profiles: Stored, file: string, defaults: Partial<ProtectionPolicy> | undefined = loadFile(file).defaults, changed: readonly (readonly string[])[] = []): void {
  if (file === PROTECTION_FILE) ensureRoot();
  const stored = readStored(file) as any;
  const read = loadFile(file);
  const seen = {
    schema: stored?.schema,
    ...(read.defaults ? { defaults: normalize(read.defaults) } : {}),
    profiles: Object.fromEntries(Object.entries(read.profiles).map(([k, v]) => [k, normalize(v)])),
  };
  const next = { schema: 1, ...(defaults ? { defaults } : {}), profiles };
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(keepUnknown(forget(stored, changed), seen, next), null, 2) + "\n", { mode: 0o600 });
  fs.renameSync(tmp, file);
}

function normalize(raw: Partial<ProtectionPolicy> | undefined, fallback: ProtectionPolicy = DEFAULT_PROTECTION): ProtectionPolicy {
  return {
    enabled: typeof raw?.enabled === "boolean" ? raw.enabled : fallback.enabled,
    thresholdPct: validThreshold(raw?.thresholdPct) ? raw!.thresholdPct! : fallback.thresholdPct,
  };
}

/** The policy a profile without its own entry gets — a new account. */
export function readProtectionDefault(file: string = PROTECTION_FILE): ProtectionPolicy {
  return normalize(loadFile(file).defaults);
}

export function readProtection(providerId: ProviderId, name: string, file: string = PROTECTION_FILE): ProtectionPolicy {
  const stored = loadFile(file);
  return normalize(stored.profiles[key(providerId, name)], normalize(stored.defaults));
}

/**
 * Change what new accounts get. Every existing profile without its own entry is
 * pinned first to the policy it reads now, so the change reaches only accounts
 * added afterwards — never one that already exists.
 */
export function setProtectionDefault(
  patch: Partial<ProtectionPolicy>,
  existing: readonly { provider: ProviderId; name: string }[],
  file: string = PROTECTION_FILE,
): ProtectionPolicy {
  return withFileLockSync(file, () => {
    if (patch.thresholdPct !== undefined && !validThreshold(patch.thresholdPct)) {
      throw new Error("threshold must be a whole number between 1 and 100");
    }
    const stored = loadFile(file);
    const before = normalize(stored.defaults);
    for (const p of existing) {
      const k = key(p.provider, p.name);
      if (!(k in stored.profiles)) stored.profiles[k] = before;
    }
    const next = normalize({ ...before, ...patch });
    save(stored.profiles, file, next, Object.keys(patch).map((k) => ["defaults", k]));
    return next;
  });
}

export function setProtection(
  providerId: ProviderId,
  name: string,
  patch: Partial<ProtectionPolicy>,
  file: string = PROTECTION_FILE,
): ProtectionPolicy {
  return withFileLockSync(file, () => {
    if (patch.thresholdPct !== undefined && !validThreshold(patch.thresholdPct)) {
      throw new Error("threshold must be a whole number between 1 and 100");
    }
    const stored = loadFile(file);
    const all = stored.profiles;
    const next = normalize({ ...normalize(all[key(providerId, name)], normalize(stored.defaults)), ...patch });
    all[key(providerId, name)] = next;
    save(all, file, undefined, Object.keys(patch).map((k) => ["profiles", key(providerId, name), k]));
    return next;
  });
}

/** Carry a profile's policy across a rename; drop it on remove. */
export function renameProtection(providerId: ProviderId, from: string, to: string, file: string = PROTECTION_FILE): void {
  return withFileLockSync(file, () => {
    const all = load(file);
    if (!(key(providerId, from) in all)) return;
    all[key(providerId, to)] = all[key(providerId, from)];
    delete all[key(providerId, from)];
    save(all, file);
  });
}

export function forgetProtection(providerId: ProviderId, name: string, file: string = PROTECTION_FILE): void {
  return withFileLockSync(file, () => {
    const all = load(file);
    if (!(key(providerId, name) in all)) return;
    delete all[key(providerId, name)];
    save(all, file);
  });
}

/**
 * The threshold warning for one profile, or null. Pure. Fires once per reset
 * cycle of the window that crossed (`lastCycle` = what was announced before).
 */
export function protectionNotice(
  target: string,
  snap: UsageSnapshot,
  policy: ProtectionPolicy,
  lastCycle: string | undefined,
  hostWaits?: AutoContinueState,
  /** The profile carries the protection brake (guard.ts): its sessions pause instead. */
  brake = false,
): { cycle: string; title: string; message: string } | null {
  if (!policy.enabled) return null;
  const hit = snap.windows.find((w) => typeof w.utilization === "number" && w.utilization >= policy.thresholdPct);
  if (!hit) return null;
  const cycle = `${hit.key}@${hit.resetsAt ?? ""}`;
  if (lastCycle) {
    const at = lastCycle.indexOf("@");
    if (lastCycle.slice(0, at) === hit.key && sameResetCycle(lastCycle.slice(at + 1), hit.resetsAt ?? "")) return null;
  }
  if (brake)
    return {
      cycle,
      title: "Session protection: sessions paused",
      message:
        `${target} reached ${hit.utilization}% of its ${hit.label} limit (protection threshold ${policy.thresholdPct}%). ` +
        `A running session is asked to stop after its current step; new messages wait until the session moves to another account or the limit resets.`,
    };
  return {
    cycle,
    title: "Session protection: limit almost reached",
    message:
      `${target} reached ${hit.utilization}% of its ${hit.label} limit (protection threshold ${policy.thresholdPct}%). ` +
      `This is a warning only — agent-nexus does not pause running sessions.` +
      (hostWaits === "on" || hostWaits === "default"
        ? " At 100 % Claude waits at the limit and continues after the reset."
        : hostWaits === "off"
          ? " Claude's auto-continue is off — at 100 % the session stops at the limit."
          : ""),
  };
}

/**
 * The protection notice for an account only while something runs on it — a turn
 * or a waiting prompt (owner, 2026-12-01). An idle account gets none, and since
 * nothing is returned its cycle is not marked: the warning still comes once a
 * session starts in the same window.
 */
export function activeProtectionNotice(active: boolean, ...args: Parameters<typeof protectionNotice>): ReturnType<typeof protectionNotice> {
  return active ? protectionNotice(...args) : null;
}

// ---------- the host's own wait at the limit ----------

/** `autoContinueAtUsageLimit` in a profile's settings.json: `on` / `off` when
 *  set, `default` when absent (Claude Code treats that as on), `unknown` when
 *  the file cannot be parsed. */
export type AutoContinueState = "on" | "off" | "default" | "unknown";

export const AUTO_CONTINUE_KEY = "autoContinueAtUsageLimit";

function readSettingsFile(configDir: string): { exists: boolean; data: Record<string, unknown> | null } {
  const file = path.join(configDir, "settings.json");
  let raw: string;
  try {
    raw = fs.readFileSync(file, "utf8");
  } catch {
    return { exists: false, data: {} };
  }
  try {
    const o = JSON.parse(raw);
    return { exists: true, data: o && typeof o === "object" && !Array.isArray(o) ? o : null };
  } catch {
    return { exists: true, data: null };
  }
}

export function autoContinueState(configDir: string): AutoContinueState {
  const { data } = readSettingsFile(configDir);
  if (data === null) return "unknown";
  const v = data[AUTO_CONTINUE_KEY];
  return v === true ? "on" : v === false ? "off" : "default";
}

/**
 * Set `autoContinueAtUsageLimit` in a profile's settings.json. A shared
 * settings.json is a link (src/share.ts): writing through it updates the shared
 * source and keeps the link, so every sharing profile gets the value. Refuses a
 * file it cannot parse rather than replacing the user's settings.
 */
export function setAutoContinue(configDir: string, on: boolean): void {
  const { data } = readSettingsFile(configDir);
  if (data === null) throw new Error(`${path.join(configDir, "settings.json")} is not valid JSON — fix it first, nothing was changed`);
  fs.mkdirSync(configDir, { recursive: true });
  // writeFileSync follows a symlink, so a shared link stays a link.
  fs.writeFileSync(path.join(configDir, "settings.json"), JSON.stringify({ ...data, [AUTO_CONTINUE_KEY]: on }, null, 2) + "\n", { mode: 0o600 });
}

/**
 * Remove `autoContinueAtUsageLimit` so the profile inherits Claude Code's own
 * default again — `off` is a pinned value, not the absence of one. Writes only
 * when the key is present; same shared-link and invalid-JSON handling as
 * `setAutoContinue`.
 */
export function clearAutoContinue(configDir: string): void {
  const { exists, data } = readSettingsFile(configDir);
  if (data === null) throw new Error(`${path.join(configDir, "settings.json")} is not valid JSON — fix it first, nothing was changed`);
  if (!exists || !(AUTO_CONTINUE_KEY in data)) return;
  const { [AUTO_CONTINUE_KEY]: _removed, ...rest } = data;
  fs.writeFileSync(path.join(configDir, "settings.json"), JSON.stringify(rest, null, 2) + "\n", { mode: 0o600 });
}

// ---------- `protection wait … --all` ----------

/** The file a profile's settings.json write lands in: through a shared link to its source. */
function realSettingsFile(configDir: string): string {
  const file = path.join(configDir, "settings.json");
  try {
    return fs.realpathSync(file);
  } catch {
    try {
      return path.join(fs.realpathSync(configDir), "settings.json");
    } catch {
      return path.resolve(file);
    }
  }
}

export interface WaitTarget {
  /** The real settings file one write changes. */
  file: string;
  /** The config dir the write goes through (the first profile's). */
  configDir: string;
  /** Every profile whose settings.json is this file, in the order given. */
  profiles: string[];
  before: AutoContinueState;
}

/** Group profiles by the real settings file they read, so a shared link is one target. */
export function waitTargets(profiles: readonly { name: string; configDir: string }[]): WaitTarget[] {
  const byFile = new Map<string, WaitTarget>();
  for (const p of profiles) {
    const file = realSettingsFile(p.configDir);
    const t = byFile.get(file);
    if (t) t.profiles.push(p.name);
    else byFile.set(file, { file, configDir: p.configDir, profiles: [p.name], before: autoContinueState(p.configDir) });
  }
  return [...byFile.values()];
}

export interface WaitResult extends WaitTarget {
  ok: boolean;
  error?: string;
}

/**
 * Write every previewed target. Each is checked again right before its write: a
 * target whose real file is no longer the previewed one is skipped as failed, so
 * nothing is written that the preview did not show. One failure never stops the rest.
 */
export function applyWait(targets: readonly WaitTarget[], state: "on" | "off" | "default"): WaitResult[] {
  return targets.map((t) => {
    if (realSettingsFile(t.configDir) !== t.file) return { ...t, ok: false, error: "the settings file changed since the preview — run the preview again" };
    try {
      if (state === "default") clearAutoContinue(t.configDir);
      else setAutoContinue(t.configDir, state === "on");
      return { ...t, ok: true };
    } catch (e) {
      return { ...t, ok: false, error: (e as Error).message };
    }
  });
}
