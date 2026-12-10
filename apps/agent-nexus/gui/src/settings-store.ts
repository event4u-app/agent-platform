/**
 * Small local (localStorage) UI preferences, guarded so a missing/blocked
 * localStorage never throws. Backend state (profiles, per-provider auto-switch)
 * lives in the CLI; these are view-level toggles only.
 */

import type { Corner, PetAnchor } from "./pet-anchor.js";
import type { NotificationKind } from "./notifications.js";
import { DEFAULT_MUTED_NOTICES, parseMutedNotices, type NoticeCategory } from "./notice-category.js";
import {
  DEFAULT_PET,
  asPetId,
  type BubbleDuration,
  type PetId,
  type PetMotion,
  type PetSize,
  type PetTier,
} from "./pet/model.js";

const AUTOSWITCH_GLOBAL_KEY = "agent-switch-autoswitch-global";

/** Global master for the auto-switch feature. Default OFF — the user must
 *  explicitly turn it on; only the literal "on" enables it. While off, the app
 *  hides the auto-switch toggle/dots and no provider can auto-switch. */
export function getAutoSwitchGlobal(): boolean {
  try {
    return localStorage.getItem(AUTOSWITCH_GLOBAL_KEY) === "on";
  } catch {
    return false;
  }
}

export function setAutoSwitchGlobalFlag(on: boolean): void {
  try {
    localStorage.setItem(AUTOSWITCH_GLOBAL_KEY, on ? "on" : "off");
  } catch {
    /* no/blocked localStorage → in-memory only for this session */
  }
}

const AUTO_REFRESH_KEY = "agent-switch-auto-refresh-limits";

/** Whether usage limits auto-refresh on the 5-minute timer. Default ON — only
 *  the literal "off" disables it (so a fresh install gets the timer). */
export function getAutoRefreshLimits(): boolean {
  try {
    return localStorage.getItem(AUTO_REFRESH_KEY) !== "off";
  } catch {
    return true;
  }
}

export function setAutoRefreshLimitsFlag(on: boolean): void {
  try {
    localStorage.setItem(AUTO_REFRESH_KEY, on ? "on" : "off");
  } catch {
    /* no/blocked localStorage → in-memory only for this session */
  }
}

const NOTIFY_ON_SWITCH_KEY = "agent-switch-notify-on-switch";

/** Whether activating (Use) or deactivating (Off) a profile records a
 *  notification — so the pet reacts and a desktop notification fires. Default ON
 *  (only the literal "off" disables it). */
export function getNotifyOnSwitch(): boolean {
  try {
    return localStorage.getItem(NOTIFY_ON_SWITCH_KEY) !== "off";
  } catch {
    return true;
  }
}

export function setNotifyOnSwitchFlag(on: boolean): void {
  try {
    localStorage.setItem(NOTIFY_ON_SWITCH_KEY, on ? "on" : "off");
  } catch {
    /* no/blocked localStorage → in-memory only for this session */
  }
}

const SESSION_MONITORING_KEY = "agent-switch-session-monitoring";

/** Whether to watch all Claude sessions and alert (pet) when Claude finishes a
 *  turn or is waiting on you. OFF by default — it installs additive hooks into
 *  each profile's Claude settings.json, so it is opt-in. Only the literal "on"
 *  enables it. */
export function getSessionMonitoring(): boolean {
  try {
    return localStorage.getItem(SESSION_MONITORING_KEY) === "on";
  } catch {
    return false;
  }
}

export function setSessionMonitoringFlag(on: boolean): void {
  try {
    localStorage.setItem(SESSION_MONITORING_KEY, on ? "on" : "off");
  } catch {
    /* no/blocked localStorage → in-memory only for this session */
  }
}

const REFRESH_INTERVAL_KEY = "agent-switch-refresh-interval-min";

/** Allowed auto-refresh intervals (minutes): 5..60 in 5-minute steps. */
export const REFRESH_INTERVAL_CHOICES = [5, 10, 15, 20, 25, 30, 35, 40, 45, 50, 55, 60] as const;
/** One read per account per 5 min: polls at 30–60 s draw lasting 429s from
 *  /api/oauth/usage (anthropics/claude-code#31637), and CodexBar uses the same
 *  5-minute fallback and 429 cooldown. */
export const DEFAULT_REFRESH_MINUTES = 5;

/** Auto-refresh interval in minutes. Drives both the countdown timer and the
 *  per-profile usage-fetch cooldown. Default 10; a stored value is clamped to
 *  the nearest allowed step so a bad/legacy entry can never break the timer. */
export function getRefreshMinutes(): number {
  try {
    const raw = Number(localStorage.getItem(REFRESH_INTERVAL_KEY));
    if (!Number.isFinite(raw) || raw <= 0) return DEFAULT_REFRESH_MINUTES;
    return REFRESH_INTERVAL_CHOICES.reduce((best, c) =>
      Math.abs(c - raw) < Math.abs(best - raw) ? c : best,
    );
  } catch {
    return DEFAULT_REFRESH_MINUTES;
  }
}

export function setRefreshMinutes(min: number): void {
  try {
    localStorage.setItem(REFRESH_INTERVAL_KEY, String(min));
  } catch {
    /* no/blocked localStorage → in-memory only for this session */
  }
}

const AUTO_UPDATE_CHECK_KEY = "agent-switch-auto-update-check";

/** Whether the app checks for a newer release automatically (on open + every
 *  24h while running) and notifies when one is found. Default ON — only the
 *  literal "off" disables it, so a fresh install gets update checks. This is a
 *  check-and-notify toggle, NOT silent self-install: installing in place needs
 *  a release kind opted into via {@link getAutoUpdateKinds}. */
export function getAutoUpdateCheck(): boolean {
  try {
    return localStorage.getItem(AUTO_UPDATE_CHECK_KEY) !== "off";
  } catch {
    return true;
  }
}

export function setAutoUpdateCheckFlag(on: boolean): void {
  try {
    localStorage.setItem(AUTO_UPDATE_CHECK_KEY, on ? "on" : "off");
  } catch {
    /* no/blocked localStorage → in-memory only for this session */
  }
}

const AUTO_UPDATE_KINDS_KEY = "agent-switch-auto-update-kinds";
const ALL_UPDATE_KINDS = ["major", "minor", "patch"] as const;
type StoredUpdateKind = (typeof ALL_UPDATE_KINDS)[number];

/** Which release types the update check installs in place; every other kind
 *  is only announced. Default: none — installing without the user's consent is
 *  what the check toggle rules out, so a missing value (a fresh install, or a
 *  user who never touched the setting) means notify-only. A value the user
 *  stored is kept as is. Persisted as a comma list; unknown entries are dropped. */
export function getAutoUpdateKinds(): StoredUpdateKind[] {
  try {
    const raw = localStorage.getItem(AUTO_UPDATE_KINDS_KEY);
    if (raw == null) return [];
    return raw.split(",").filter((k): k is StoredUpdateKind => (ALL_UPDATE_KINDS as readonly string[]).includes(k));
  } catch {
    return [];
  }
}

export function setAutoUpdateKinds(kinds: StoredUpdateKind[]): void {
  try {
    localStorage.setItem(AUTO_UPDATE_KINDS_KEY, kinds.join(","));
  } catch {
    /* no/blocked localStorage → in-memory only for this session */
  }
}

const MINIMIZE_TO_DOCK_KEY = "agent-switch-minimize-to-dock";

/** macOS only: whether the yellow minimize button minimizes the window into the
 *  Dock (standard) or drops the app out of the Dock — same as closing. Default
 *  ON: minimizing only minimizes. Only the literal "off" makes minimizing leave
 *  the Dock (the app stays reachable from the menu-bar tray). */
export function getMinimizeToDock(): boolean {
  try {
    return localStorage.getItem(MINIMIZE_TO_DOCK_KEY) !== "off";
  } catch {
    return true;
  }
}

export function setMinimizeToDockFlag(on: boolean): void {
  try {
    localStorage.setItem(MINIMIZE_TO_DOCK_KEY, on ? "on" : "off");
  } catch {
    /* no/blocked localStorage → in-memory only for this session */
  }
}

const AUTO_CLEAR_CONTEXT_KEY = "agent-nexus-auto-clear-context";

/** Whether the window clears a chat's context on its own when the prompt cache is cold and the context is high
 *  (road-to-a-window-that-keeps-its-conversation 5.2). One setting for every account. Default OFF: only the
 *  literal "on" enables it. */
export function getAutoClearContext(): boolean {
  try {
    return localStorage.getItem(AUTO_CLEAR_CONTEXT_KEY) === "on";
  } catch {
    return false;
  }
}

export function setAutoClearContextFlag(on: boolean): void {
  try {
    localStorage.setItem(AUTO_CLEAR_CONTEXT_KEY, on ? "on" : "off");
  } catch {
    /* no/blocked localStorage → in-memory only for this session */
  }
}

const SPACE_GIVE_SESSION_KEY = "agent-nexus-space-give-session";
/** Fired on this window when the setting changes, so an open Space page follows it without a reload. */
export const SPACE_GIVE_SESSION_EVENT = "agent-nexus-space-give-session";

/** Whether the Space page offers "Give to session" (road-to-a-memory-that-travels-with-its-owner 3.3): an entry's
 *  text into a session's input field. Default OFF: only the literal "on" enables it. */
export function getSpaceGiveSession(): boolean {
  try {
    return localStorage.getItem(SPACE_GIVE_SESSION_KEY) === "on";
  } catch {
    return false;
  }
}

export function setSpaceGiveSessionFlag(on: boolean): void {
  try {
    localStorage.setItem(SPACE_GIVE_SESSION_KEY, on ? "on" : "off");
  } catch {
    /* no/blocked localStorage → in-memory only for this session */
  }
  if (typeof window !== "undefined") window.dispatchEvent(new Event(SPACE_GIVE_SESSION_EVENT));
}

const UPDATE_NOTIFIED_VERSION_KEY = "agent-switch-update-notified-version";

/** The newest version we have already toasted the user about, so an automatic
 *  check fires at most one "update available" toast per version (not on every
 *  launch/interval). Empty string = never notified. */
export function getUpdateNotifiedVersion(): string {
  try {
    return localStorage.getItem(UPDATE_NOTIFIED_VERSION_KEY) ?? "";
  } catch {
    return "";
  }
}

export function setUpdateNotifiedVersion(version: string): void {
  try {
    localStorage.setItem(UPDATE_NOTIFIED_VERSION_KEY, version);
  } catch {
    /* no/blocked localStorage → in-memory only for this session */
  }
}

const UPDATE_INSTALLED_VERSION_KEY = "agent-switch-update-installed-version";

/** The version the update check last installed in place. Settings › Updates
 *  offers the restart while it is newer than the running app. Empty = none. */
export function getUpdateInstalledVersion(): string {
  try {
    return localStorage.getItem(UPDATE_INSTALLED_VERSION_KEY) ?? "";
  } catch {
    return "";
  }
}

export function setUpdateInstalledVersion(version: string): void {
  try {
    localStorage.setItem(UPDATE_INSTALLED_VERSION_KEY, version);
  } catch {
    /* no/blocked localStorage → in-memory only for this session */
  }
}

const NEXT_USAGE_REFRESH_AT_KEY = "agent-switch-next-usage-refresh-at";

/** Wall-clock (unix ms) of the next scheduled usage refresh, persisted so a dev
 *  rebuild/reload does NOT restart the countdown (which would re-fetch and burn
 *  the rate-limited endpoint). 0 = unset. */
export function getNextUsageRefreshAt(): number {
  try {
    const n = Number(localStorage.getItem(NEXT_USAGE_REFRESH_AT_KEY));
    return Number.isFinite(n) && n > 0 ? n : 0;
  } catch {
    return 0;
  }
}

export function setNextUsageRefreshAt(ts: number): void {
  try {
    localStorage.setItem(NEXT_USAGE_REFRESH_AT_KEY, String(ts));
  } catch {
    /* no/blocked localStorage → in-memory only for this session */
  }
}

const AGENT_CONFIG_NOTIFIED_VERSION_KEY = "agent-switch-agent-config-notified-version";

/** The newest agent-config version we have already notified about, so the
 *  hourly check fires at most one "update available" notification per version.
 *  Empty string = never notified. */
export function getAgentConfigNotifiedVersion(): string {
  try {
    return localStorage.getItem(AGENT_CONFIG_NOTIFIED_VERSION_KEY) ?? "";
  } catch {
    return "";
  }
}

export function setAgentConfigNotifiedVersion(version: string): void {
  try {
    localStorage.setItem(AGENT_CONFIG_NOTIFIED_VERSION_KEY, version);
  } catch {
    /* no/blocked localStorage → in-memory only for this session */
  }
}

const AGENT_CONFIG_CARD_DISMISSED_KEY = "agent-switch-agent-config-card-dismissed";

/** Whether the first-run agent-config card on Profiles was dismissed. A
 *  dismissal is permanent — the recommendation lives on in the Ecosystem
 *  section, which the user visits deliberately. */
export function getAgentConfigCardDismissed(): boolean {
  try {
    return localStorage.getItem(AGENT_CONFIG_CARD_DISMISSED_KEY) === "1";
  } catch {
    return false;
  }
}

export function setAgentConfigCardDismissed(): void {
  try {
    localStorage.setItem(AGENT_CONFIG_CARD_DISMISSED_KEY, "1");
  } catch {
    /* no/blocked localStorage → in-memory only for this session */
  }
}

const NOTIF_LAST_READ_KEY = "agent-switch-notif-last-read";

/** Timestamp (unix ms) of the newest notification the user has seen. The bell's
 *  unread count is the number of notifications newer than this. Default 0 (a
 *  fresh install treats every existing notification as unread). */
export function getNotifLastRead(): number {
  try {
    const raw = Number(localStorage.getItem(NOTIF_LAST_READ_KEY));
    return Number.isFinite(raw) && raw > 0 ? raw : 0;
  } catch {
    return 0;
  }
}

export function setNotifLastRead(ts: number): void {
  try {
    localStorage.setItem(NOTIF_LAST_READ_KEY, String(ts));
  } catch {
    /* no/blocked localStorage → in-memory only for this session */
  }
}

const SHARE_GLOBAL_KEY = "agent-switch-share-global";

/** Whether the global ~/.claude content (agent-config skills etc.) should be
 *  linked into every profile. Default ON — only the literal "off" disables it,
 *  so a fresh install shares by default. The GUI reconciles the real link state
 *  to this preference. */
export function getShareGlobal(): boolean {
  try {
    return localStorage.getItem(SHARE_GLOBAL_KEY) !== "off";
  } catch {
    return true;
  }
}

export function setShareGlobalFlag(on: boolean): void {
  try {
    localStorage.setItem(SHARE_GLOBAL_KEY, on ? "on" : "off");
  } catch {
    /* no/blocked localStorage → in-memory only for this session */
  }
}

const SHARE_SOURCE_KEY = "agent-switch-share-source";

/** Which tree `share on` links from: "default" (= ~/.claude) or a Claude
 *  profile name. Persisted HERE because the CLI never records an active
 *  source — `share status` only echoes a passed flag back. */
export function getShareSource(): string {
  try {
    return localStorage.getItem(SHARE_SOURCE_KEY) || "default";
  } catch {
    return "default";
  }
}

export function setShareSourceFlag(source: string): void {
  try {
    localStorage.setItem(SHARE_SOURCE_KEY, source);
  } catch {
    /* no/blocked localStorage → in-memory only for this session */
  }
}

const LOGIN_ISOLATED_KEY = "agent-switch-login-isolated";

/** Sign-ins in a Chromium-family browser use the account's own browser profile.
 *  Default on: each account keeps its own Google login (road-to-a-chat-that-reads-well 5.2). */
export function getLoginIsolated(): boolean {
  try {
    return localStorage.getItem(LOGIN_ISOLATED_KEY) !== "off";
  } catch {
    return true;
  }
}

export function setLoginIsolated(on: boolean): void {
  try {
    localStorage.setItem(LOGIN_ISOLATED_KEY, on ? "on" : "off");
  } catch {
    /* no/blocked localStorage → in-memory only for this session */
  }
}

/** A new key (owner, 2026-11-29): Agent Nexus's own sign-in window became the default, so a browser
 *  remembered under the old key does not carry over. */
const LOGIN_BROWSER_KEY = "agent-switch-login-target";

/** Where the last sign-in opened: "agent-switch" (Agent Nexus's sign-in window, the default),
 *  "default" (the system browser) or a browser id (`agent-switch browsers`). */
export function getLoginBrowser(): string {
  try {
    return localStorage.getItem(LOGIN_BROWSER_KEY) ?? "agent-switch";
  } catch {
    return "agent-switch";
  }
}

export function setLoginBrowser(id: string): void {
  try {
    localStorage.setItem(LOGIN_BROWSER_KEY, id);
  } catch {
    /* no/blocked localStorage → Agent Nexus's window next time */
  }
}

const SIGN_IN_AUTO_KEY = "agent-switch-sign-in-auto";

/** How much of a Claude sign-in Agent Nexus's window does by itself (owner, 2026-11-29):
 *  "off" fills in the address only, "email" also presses "Continue with email",
 *  "all" (the default) also presses "Authorize" on the consent page. */
export type SignInAuto = "off" | "email" | "all";

export function getSignInAuto(): SignInAuto {
  try {
    const v = localStorage.getItem(SIGN_IN_AUTO_KEY);
    return v === "off" || v === "email" ? v : "all";
  } catch {
    return "all";
  }
}

export function setSignInAuto(v: SignInAuto): void {
  try {
    localStorage.setItem(SIGN_IN_AUTO_KEY, v);
  } catch {
    /* no/blocked localStorage → the default next time */
  }
}

const DEV_MODE_KEY = "agent-switch-dev-mode";

/** Developer mode — unlocks in-app test helpers (generate notifications, force
 *  an auto-switch). Default OFF. The toggle is only offered when the app runs
 *  from a dev build (`import.meta.env.DEV`), so a shipped release can neither
 *  show nor enable it. */
export function getDevMode(): boolean {
  try {
    return localStorage.getItem(DEV_MODE_KEY) === "on";
  } catch {
    return false;
  }
}

export function setDevModeFlag(on: boolean): void {
  try {
    localStorage.setItem(DEV_MODE_KEY, on ? "on" : "off");
  } catch {
    /* no/blocked localStorage → in-memory only for this session */
  }
}

const MUTED_NOTICES_KEY = "agent-switch-muted-notices";
/** Before alert types, mutes were stored per notification kind under this key. */
const LEGACY_MUTED_KINDS_KEY = "agent-switch-muted-notif-kinds";
/** The alert type each per-kind switch was labelled as. */
const LEGACY_KIND_TO_NOTICE: Record<NotificationKind, NoticeCategory> = { success: "switch", warning: "fetch", info: "threshold", error: "error" };

/** Alert types the user muted — kept off desktop, toast and the unread badge
 *  (they still land in the CLI log). The app's copy; the daemon reads the CLI's
 *  (`notify-mute`), which the settings screen writes alongside this one.
 *  Default: fetch failures only. */
export function getMutedNotices(): NoticeCategory[] {
  try {
    const stored = localStorage.getItem(MUTED_NOTICES_KEY);
    if (stored !== null) return parseMutedNotices(JSON.parse(stored)) ?? [...DEFAULT_MUTED_NOTICES];
    const legacy = localStorage.getItem(LEGACY_MUTED_KINDS_KEY);
    if (legacy !== null) {
      const raw: unknown = JSON.parse(legacy);
      if (Array.isArray(raw)) return parseMutedNotices(raw.map((k) => LEGACY_KIND_TO_NOTICE[k as NotificationKind])) ?? [];
    }
    return [...DEFAULT_MUTED_NOTICES];
  } catch {
    return [...DEFAULT_MUTED_NOTICES];
  }
}

export function setMutedNotices(muted: NoticeCategory[]): void {
  try {
    localStorage.setItem(MUTED_NOTICES_KEY, JSON.stringify(muted));
  } catch {
    /* no/blocked localStorage → in-memory only for this session */
  }
}

const PROVIDER_FILTER_KEY = "agent-switch-provider-filter";
const PROVIDER_FILTER_CHOICES = ["claude", "codex", "antigravity"] as const;
type StoredProviderFilter = (typeof PROVIDER_FILTER_CHOICES)[number];

/** Last provider filter chosen in the Profiles section, so Profiles reopens on
 *  the provider the user last worked with. Default "claude"; an unknown stored
 *  value falls back to the default. */
export function getProviderFilter(): StoredProviderFilter {
  try {
    const raw = localStorage.getItem(PROVIDER_FILTER_KEY) ?? "";
    return (PROVIDER_FILTER_CHOICES as readonly string[]).includes(raw) ? (raw as StoredProviderFilter) : "claude";
  } catch {
    return "claude";
  }
}

export function setProviderFilter(id: StoredProviderFilter): void {
  try {
    localStorage.setItem(PROVIDER_FILTER_KEY, id);
  } catch {
    /* no/blocked localStorage → in-memory only for this session */
  }
}

/* ------------------------------------------------------------------------ *
 * Desktop pet. All keys are shared between the main window and the pet
 * window (same origin → same localStorage); the pet window applies changes
 * live via the cross-window `storage` event, so no restart is ever needed.
 * ------------------------------------------------------------------------ */

const PET_ENABLED_KEY = "agent-switch-pet-enabled";

/** Desktop-pet master toggle. Default ON — only the literal "off" disables;
 *  the default presence below keeps the pet invisible except around
 *  notifications, so "on" is unobtrusive out of the box. */
export function getPetEnabled(): boolean {
  try {
    return localStorage.getItem(PET_ENABLED_KEY) !== "off";
  } catch {
    return true;
  }
}

export function setPetEnabledFlag(on: boolean): void {
  try {
    localStorage.setItem(PET_ENABLED_KEY, on ? "on" : "off");
  } catch {
    /* no/blocked localStorage → in-memory only for this session */
  }
}

const PET_PRESENCE_KEY = "agent-switch-pet-presence";
const PET_PRESENCES = ["message-only", "always"] as const;
export type PetPresence = (typeof PET_PRESENCES)[number];

/** When the pet is on screen: "message-only" (default) — it appears for a
 *  notification and hides again once the bubble is gone; "always" — the
 *  permanent companion. */
export function getPetPresence(): PetPresence {
  try {
    const raw = localStorage.getItem(PET_PRESENCE_KEY) ?? "";
    return (PET_PRESENCES as readonly string[]).includes(raw) ? (raw as PetPresence) : "message-only";
  } catch {
    return "message-only";
  }
}

export function setPetPresenceFlag(p: PetPresence): void {
  try {
    localStorage.setItem(PET_PRESENCE_KEY, p);
  } catch {
    /* no/blocked localStorage → in-memory only for this session */
  }
}

const PET_WELCOMED_KEY = "agent-switch-pet-welcomed";

/** Whether the one-time welcome bubble was already shown. */
export function getPetWelcomed(): boolean {
  try {
    return localStorage.getItem(PET_WELCOMED_KEY) === "1";
  } catch {
    return true; // no storage → never nag
  }
}

export function setPetWelcomedFlag(): void {
  try {
    localStorage.setItem(PET_WELCOMED_KEY, "1");
  } catch {
    /* no/blocked localStorage → in-memory only for this session */
  }
}

const PET_CHOICE_KEY = "agent-switch-pet-choice";

/** Which bundled pet is shown. Unknown/legacy values fall back to the default. */
export function getPetChoice(): PetId {
  try {
    return asPetId(localStorage.getItem(PET_CHOICE_KEY));
  } catch {
    return DEFAULT_PET;
  }
}

export function setPetChoice(id: PetId): void {
  try {
    localStorage.setItem(PET_CHOICE_KEY, id);
  } catch {
    /* no/blocked localStorage → in-memory only for this session */
  }
}

const PET_TIER_KEY = "agent-switch-pet-routing-tier";
const PET_TIERS = ["pet-only", "hybrid", "os-only"] as const;

/** Notification routing tier: pet-only (pet replaces desktop + toast),
 *  hybrid (pet + the normal pipeline, default), os-only (pet is decoration). */
export function getPetTier(): PetTier {
  try {
    const raw = localStorage.getItem(PET_TIER_KEY) ?? "";
    return (PET_TIERS as readonly string[]).includes(raw) ? (raw as PetTier) : "hybrid";
  } catch {
    return "hybrid";
  }
}

export function setPetTierFlag(tier: PetTier): void {
  try {
    localStorage.setItem(PET_TIER_KEY, tier);
  } catch {
    /* no/blocked localStorage → in-memory only for this session */
  }
}

const PET_KINDS_KEY = "agent-switch-pet-react-kinds";
const ALL_PET_KINDS: NotificationKind[] = ["success", "error", "warning", "info"];

/** Kinds the pet reacts to — independent of the desktop mutes, so "pet reacts
 *  to errors only" is expressible. Default: all four. */
export function getPetReactKinds(): NotificationKind[] {
  try {
    const stored = localStorage.getItem(PET_KINDS_KEY);
    if (stored === null) return [...ALL_PET_KINDS];
    const raw: unknown = JSON.parse(stored);
    return Array.isArray(raw)
      ? (raw.filter((k) => (ALL_PET_KINDS as string[]).includes(k as string)) as NotificationKind[])
      : [...ALL_PET_KINDS];
  } catch {
    return [...ALL_PET_KINDS];
  }
}

export function setPetReactKinds(kinds: NotificationKind[]): void {
  try {
    localStorage.setItem(PET_KINDS_KEY, JSON.stringify(kinds));
  } catch {
    /* no/blocked localStorage → in-memory only for this session */
  }
}

const PET_BUBBLES_KEY = "agent-switch-pet-bubbles";

/** Speech bubbles on notification events. Default ON — only "off" disables. */
export function getPetBubbles(): boolean {
  try {
    return localStorage.getItem(PET_BUBBLES_KEY) !== "off";
  } catch {
    return true;
  }
}

export function setPetBubblesFlag(on: boolean): void {
  try {
    localStorage.setItem(PET_BUBBLES_KEY, on ? "on" : "off");
  } catch {
    /* no/blocked localStorage → in-memory only for this session */
  }
}

const PET_BUBBLE_DURATION_KEY = "agent-switch-pet-bubble-duration";
const BUBBLE_DURATIONS = ["short", "normal", "long"] as const;

export function getPetBubbleDuration(): BubbleDuration {
  try {
    const raw = localStorage.getItem(PET_BUBBLE_DURATION_KEY) ?? "";
    return (BUBBLE_DURATIONS as readonly string[]).includes(raw) ? (raw as BubbleDuration) : "normal";
  } catch {
    return "normal";
  }
}

export function setPetBubbleDurationFlag(d: BubbleDuration): void {
  try {
    localStorage.setItem(PET_BUBBLE_DURATION_KEY, d);
  } catch {
    /* no/blocked localStorage → in-memory only for this session */
  }
}

const PET_SIZE_KEY = "agent-switch-pet-size";
const PET_SIZES = ["small", "medium", "large"] as const;

export function getPetSize(): PetSize {
  try {
    const raw = localStorage.getItem(PET_SIZE_KEY) ?? "";
    return (PET_SIZES as readonly string[]).includes(raw) ? (raw as PetSize) : "medium";
  } catch {
    return "medium";
  }
}

export function setPetSizeFlag(s: PetSize): void {
  try {
    localStorage.setItem(PET_SIZE_KEY, s);
  } catch {
    /* no/blocked localStorage → in-memory only for this session */
  }
}

export const MOTION_KEY = "agent-nexus-motion";
const LEGACY_PET_MOTION_KEY = "agent-switch-pet-motion";
const MOTIONS = ["auto", "on", "off"] as const;
const MOTION_EVENT = "agent-nexus:motion";

const asMotion = (raw: string | null): PetMotion | null => ((MOTIONS as readonly string[]).includes(raw ?? "") ? (raw as PetMotion) : null);

/** The one animation setting, for the pet and the boards: auto (default —
 *  animate unless the OS prefers reduced motion), on (always animate), off
 *  (first frames only; the pet's reactions still switch the shown row).
 *  Removing the key returns auto. A value the pet-only setting held under
 *  `agent-switch-pet-motion` is copied here once and that key is removed, so
 *  removing the new key is a real way back to auto. */
export function getMotion(): PetMotion {
  try {
    const own = asMotion(localStorage.getItem(MOTION_KEY));
    if (own) return own;
    const old = asMotion(localStorage.getItem(LEGACY_PET_MOTION_KEY));
    if (!old) return "auto";
    localStorage.setItem(MOTION_KEY, old);
    localStorage.removeItem(LEGACY_PET_MOTION_KEY);
    return old;
  } catch {
    return "auto";
  }
}

/** Whether animation plays: off never, on always, auto unless the system asks for reduced motion. Pure. */
export function motionAnimates(motion: PetMotion, systemReduces: boolean): boolean {
  return motion === "off" ? false : motion === "on" ? true : !systemReduces;
}

export function setMotionFlag(m: PetMotion): void {
  try {
    localStorage.setItem(MOTION_KEY, m);
  } catch {
    /* no/blocked localStorage → in-memory only for this session */
  }
  // The storage event reaches other windows only; tell this one's open boards.
  if (typeof window !== "undefined") window.dispatchEvent(new Event(MOTION_EVENT));
}

/** Calls `fn` when the motion setting changes, in this window or another. Returns the unsubscribe. */
export function onMotionChange(fn: () => void): () => void {
  window.addEventListener("storage", fn);
  window.addEventListener(MOTION_EVENT, fn);
  return () => {
    window.removeEventListener("storage", fn);
    window.removeEventListener(MOTION_EVENT, fn);
  };
}

export const ARENA_EXCHANGE_KEY = "agent-nexus-arena-exchange";
const ARENA_EXCHANGES = ["off", "after-verdict", "live"] as const;
export type ArenaExchange = (typeof ARENA_EXCHANGES)[number];
const ARENA_EXCHANGE_EVENT = "agent-nexus:arena-exchange";

/** What an arena board shows of the exchange the run recorded (attacks, answers, revision, checks):
 *  off (default — the board as it was), after-verdict (only matches with a recorded verdict), live
 *  (open matches too). Removing the key returns off; an unknown value is off. */
export function getArenaExchange(): ArenaExchange {
  try {
    const raw = localStorage.getItem(ARENA_EXCHANGE_KEY) ?? "";
    return (ARENA_EXCHANGES as readonly string[]).includes(raw) ? (raw as ArenaExchange) : "off";
  } catch {
    return "off";
  }
}

export function setArenaExchange(v: ArenaExchange): void {
  try {
    localStorage.setItem(ARENA_EXCHANGE_KEY, v);
  } catch {
    /* no/blocked localStorage → in-memory only for this session */
  }
  if (typeof window !== "undefined") window.dispatchEvent(new Event(ARENA_EXCHANGE_EVENT));
}

/** Calls `fn` when the setting changes, in this window or another. Returns the unsubscribe. */
export function onArenaExchangeChange(fn: () => void): () => void {
  window.addEventListener("storage", fn);
  window.addEventListener(ARENA_EXCHANGE_EVENT, fn);
  return () => {
    window.removeEventListener("storage", fn);
    window.removeEventListener(ARENA_EXCHANGE_EVENT, fn);
  };
}

export const BOARD_FIGURES_KEY = "agent-nexus-board-figures";
const BOARD_FIGURES = ["off", "on"] as const;
export type BoardFigures = (typeof BOARD_FIGURES)[number];
const BOARD_FIGURES_EVENT = "agent-nexus:board-figures";

/** Whether council seat and arena line cards carry the chosen pet in the pose of the card's state
 *  (roadmap 4.1, an experiment): off (default — no figure, no image). Removing the key returns off;
 *  an unknown value is off. */
export function getBoardFigures(): BoardFigures {
  try {
    const raw = localStorage.getItem(BOARD_FIGURES_KEY) ?? "";
    return (BOARD_FIGURES as readonly string[]).includes(raw) ? (raw as BoardFigures) : "off";
  } catch {
    return "off";
  }
}

export function setBoardFigures(v: BoardFigures): void {
  try {
    localStorage.setItem(BOARD_FIGURES_KEY, v);
  } catch {
    /* no/blocked localStorage → in-memory only for this session */
  }
  if (typeof window !== "undefined") window.dispatchEvent(new Event(BOARD_FIGURES_EVENT));
}

/** Calls `fn` when the setting changes, in this window or another. Returns the unsubscribe. */
export function onBoardFiguresChange(fn: () => void): () => void {
  window.addEventListener("storage", fn);
  window.addEventListener(BOARD_FIGURES_EVENT, fn);
  return () => {
    window.removeEventListener("storage", fn);
    window.removeEventListener(BOARD_FIGURES_EVENT, fn);
  };
}

const PET_LABEL_KEY = "agent-switch-pet-label";

/** Dev-only state label under the pet (`<pet> · <reaction>`). Default OFF —
 *  only the literal "on" enables; production builds never show it regardless. */
export function getPetLabel(): boolean {
  try {
    return localStorage.getItem(PET_LABEL_KEY) === "on";
  } catch {
    return false;
  }
}

export function setPetLabelFlag(on: boolean): void {
  try {
    localStorage.setItem(PET_LABEL_KEY, on ? "on" : "off");
  } catch {
    /* no/blocked localStorage → in-memory only for this session */
  }
}

const PET_POS_KEY = "agent-switch-pet-pos";

/** Last dragged pet-window position (physical px), or null = default corner.
 *  Written by the pet window on move; cleared by "Reset pet position". */
export function getPetPos(): { x: number; y: number } | null {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(PET_POS_KEY) ?? "null");
    if (raw && typeof raw === "object" && Number.isFinite((raw as { x: unknown }).x) && Number.isFinite((raw as { y: unknown }).y)) {
      return { x: (raw as { x: number }).x, y: (raw as { y: number }).y };
    }
    return null;
  } catch {
    return null;
  }
}

export function setPetPos(pos: { x: number; y: number }): void {
  try {
    localStorage.setItem(PET_POS_KEY, JSON.stringify(pos));
  } catch {
    /* no/blocked localStorage → in-memory only for this session */
  }
}

export function clearPetPos(): void {
  try {
    localStorage.removeItem(PET_POS_KEY);
    localStorage.removeItem(PET_ANCHOR_KEY);
  } catch {
    /* no/blocked localStorage → in-memory only for this session */
  }
}

const PET_ANCHOR_KEY = "agent-switch-pet-anchor";

/** The dragged position as an offset from the nearest screen corner (see
 *  pet-anchor.ts) — what the pet is restored from; null = none saved yet. */
export function getPetAnchor(): PetAnchor | null {
  try {
    const raw = JSON.parse(localStorage.getItem(PET_ANCHOR_KEY) ?? "null") as Partial<PetAnchor> | null;
    const corners: Corner[] = ["top-left", "top-right", "bottom-left", "bottom-right"];
    if (raw && corners.includes(raw.corner as Corner) && Number.isFinite(raw.dx) && Number.isFinite(raw.dy)) {
      return { corner: raw.corner as Corner, dx: raw.dx!, dy: raw.dy!, screen: typeof raw.screen === "string" ? raw.screen : null };
    }
    return null;
  } catch {
    return null;
  }
}

export function setPetAnchor(anchor: PetAnchor): void {
  try {
    localStorage.setItem(PET_ANCHOR_KEY, JSON.stringify(anchor));
  } catch {
    /* no/blocked localStorage → in-memory only for this session */
  }
}

const TOOL_NOTIFIED_KEY = "agent-switch-tool-notified-versions";

/** Per-tool "update available" dedupe: the latest version already notified
 *  about, keyed by tool id — the Tooling sweep fires at most one notification
 *  per tool per version (mirrors the agent-config + self-update dedupes). */
export function getToolNotifiedVersion(id: string): string {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(TOOL_NOTIFIED_KEY) ?? "{}");
    const v = raw && typeof raw === "object" ? (raw as Record<string, unknown>)[id] : undefined;
    return typeof v === "string" ? v : "";
  } catch {
    return "";
  }
}

export function setToolNotifiedVersion(id: string, version: string): void {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(TOOL_NOTIFIED_KEY) ?? "{}");
    const map = raw && typeof raw === "object" ? (raw as Record<string, string>) : {};
    map[id] = version;
    localStorage.setItem(TOOL_NOTIFIED_KEY, JSON.stringify(map));
  } catch {
    /* no/blocked localStorage → in-memory only for this session */
  }
}

const PET_POS_LOCK_KEY = "agent-switch-pet-pos-lock";

/** Lock the pet's position: dragging is disabled (the reset buttons still
 *  work — they are deliberate). Default OFF — only the literal "on" locks. */
export function getPetPosLock(): boolean {
  try {
    return localStorage.getItem(PET_POS_LOCK_KEY) === "on";
  } catch {
    return false;
  }
}

export function setPetPosLockFlag(on: boolean): void {
  try {
    localStorage.setItem(PET_POS_LOCK_KEY, on ? "on" : "off");
  } catch {
    /* no/blocked localStorage → in-memory only for this session */
  }
}

const PET_PREV_POS_KEY = "agent-switch-pet-prev-pos";

/** One-step position history: the position the pet had BEFORE the most recent
 *  move/reset — written at drag start and before a corner reset, consumed by
 *  "Reset to last position" (which swaps the two, so it toggles). */
export function getPetPrevPos(): { x: number; y: number } | null {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(PET_PREV_POS_KEY) ?? "null");
    if (raw && typeof raw === "object" && Number.isFinite((raw as { x: unknown }).x) && Number.isFinite((raw as { y: unknown }).y)) {
      return { x: (raw as { x: number }).x, y: (raw as { y: number }).y };
    }
    return null;
  } catch {
    return null;
  }
}

export function setPetPrevPos(pos: { x: number; y: number }): void {
  try {
    localStorage.setItem(PET_PREV_POS_KEY, JSON.stringify(pos));
  } catch {
    /* no/blocked localStorage → in-memory only for this session */
  }
}

const HIDE_SUMMARIES_KEY = "agent-switch-hide-summaries";

/** Suppress session summaries in the Sessions list (the one pre-existing
 *  transcript-content egress to the GUI). Default OFF — summaries show unless
 *  the user opts to hide them. */
export function getHideSummaries(): boolean {
  try {
    return localStorage.getItem(HIDE_SUMMARIES_KEY) === "on";
  } catch {
    return false;
  }
}

export function setHideSummariesFlag(on: boolean): void {
  try {
    localStorage.setItem(HIDE_SUMMARIES_KEY, on ? "on" : "off");
  } catch {
    /* no/blocked localStorage → in-memory only for this session */
  }
}

const TRAY_SHOW_DISABLED_KEY = "agent-switch-tray-show-disabled";

/** Whether the menu-bar popover lists disabled accounts. Default OFF — the
 *  popover is small, so only the literal "on" shows them. */
export function getTrayShowDisabled(): boolean {
  try {
    return localStorage.getItem(TRAY_SHOW_DISABLED_KEY) === "on";
  } catch {
    return false;
  }
}

export function setTrayShowDisabledFlag(on: boolean): void {
  try {
    localStorage.setItem(TRAY_SHOW_DISABLED_KEY, on ? "on" : "off");
  } catch {
    /* no/blocked localStorage → in-memory only for this session */
  }
}

const LANGUAGE_KEY = "agent-switch-language";

/** GUI language preference. "system" follows the OS/browser language; only the
 *  literals "en" and "de" pin one, so a missing or unknown stored value (a fresh
 *  install, an older build) migrates to "system". */
export type LanguagePref = "system" | "en" | "de";

export function getLanguagePref(): LanguagePref {
  try {
    const v = localStorage.getItem(LANGUAGE_KEY);
    return v === "en" || v === "de" ? v : "system";
  } catch {
    return "system";
  }
}

export function setLanguagePrefFlag(pref: LanguagePref): void {
  try {
    if (pref === "system") localStorage.removeItem(LANGUAGE_KEY);
    else localStorage.setItem(LANGUAGE_KEY, pref);
  } catch {
    /* no/blocked localStorage → in-memory only for this session */
  }
}

// ---- v3 window ----

const UI_WINDOW_KEY = "agent-switch-ui-window";
export type UiWindow = "v3" | "2.11";

/** Which main window opens. v3 unless the user chose the previous one. */
export function getUiWindow(): UiWindow {
  try {
    return localStorage.getItem(UI_WINDOW_KEY) === "2.11" ? "2.11" : "v3";
  } catch {
    return "v3";
  }
}

export function setUiWindow(w: UiWindow): void {
  try {
    localStorage.setItem(UI_WINDOW_KEY, w);
  } catch {
    /* no/blocked localStorage → in-memory only for this session */
  }
}

const LIMIT_AUTO_OPEN_KEY = "agent-switch-limit-auto-open";

/** Open the decision sheet by itself when a session reaches its limit. Default
 *  off (owner, 2026-12-01: the popup interrupts); Settings › Protection turns it on. */
export function getLimitAutoOpen(): boolean {
  try {
    return localStorage.getItem(LIMIT_AUTO_OPEN_KEY) === "on";
  } catch {
    return false;
  }
}

export function setLimitAutoOpen(on: boolean): void {
  try {
    localStorage.setItem(LIMIT_AUTO_OPEN_KEY, on ? "on" : "off");
  } catch {
    /* no/blocked localStorage → in-memory only for this session */
  }
}

const CHAT_MARKDOWN_KEY = "agent-switch-chat-markdown";

/** Render agent replies in the v3 chat as formatted markdown. Default on; off
 *  shows every reply as plain text (roadmap road-to-a-chat-that-reads-well 2.6). */
export function getChatMarkdown(): boolean {
  try {
    return localStorage.getItem(CHAT_MARKDOWN_KEY) !== "off";
  } catch {
    return true;
  }
}

export function setChatMarkdown(on: boolean): void {
  try {
    localStorage.setItem(CHAT_MARKDOWN_KEY, on ? "on" : "off");
  } catch {
    /* no/blocked localStorage → in-memory only for this session */
  }
}

const APPEARANCE_KEY = "agent-switch-appearance";

/** The stored v3 appearance as JSON, or null; the caller validates and migrates. */
export function getAppearanceRaw(): string | null {
  try {
    return localStorage.getItem(APPEARANCE_KEY);
  } catch {
    return null;
  }
}

export function setAppearanceRaw(json: string): void {
  try {
    localStorage.setItem(APPEARANCE_KEY, json);
  } catch {
    /* no/blocked localStorage → in-memory only for this session */
  }
}

const FOCUS_TERMINAL_KEY = "agent-switch-focus-terminal";

/** Open-in settings: bring the session's terminal tab to the front on open. Default on. */
export function getFocusTerminal(): boolean {
  try {
    return localStorage.getItem(FOCUS_TERMINAL_KEY) !== "off";
  } catch {
    return true;
  }
}

export function setFocusTerminalFlag(on: boolean): void {
  try {
    localStorage.setItem(FOCUS_TERMINAL_KEY, on ? "on" : "off");
  } catch {
    /* no/blocked localStorage → in-memory only for this session */
  }
}

const LINKS_AS_ACCOUNT_KEY = "agent-switch-links-as-account";

/** Open-in settings: a session's links open in its account's browser seat. Default off. */
export function getLinksAsAccount(): boolean {
  try {
    return localStorage.getItem(LINKS_AS_ACCOUNT_KEY) === "on";
  } catch {
    return false;
  }
}

export function setLinksAsAccountFlag(on: boolean): void {
  try {
    localStorage.setItem(LINKS_AS_ACCOUNT_KEY, on ? "on" : "off");
  } catch {
    /* no/blocked localStorage → in-memory only for this session */
  }
}

const START_CHOICE_KEY = "agent-switch-start-choice";

/** The last New session choice in one folder ("Remembered for this project"). */
export interface RememberedStart {
  tool: "claude" | "codex" | "antigravity";
  model: string;
  thinking: string;
  where: "terminal" | "hosted";
  /** The advisor model (a name) for a tool that has one; absent: none. */
  advisor?: string;
}

function readStartChoices(): Record<string, unknown> {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(START_CHOICE_KEY) ?? "{}");
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/** What was chosen at the last start in `folder`; null when nothing (readable) was. */
export function getStartChoice(folder: string): RememberedStart | null {
  const c = readStartChoices()[folder] as Partial<RememberedStart> | undefined;
  if (!c || typeof c !== "object") return null;
  const ok = ["claude", "codex", "antigravity"].includes(c.tool as string) && typeof c.model === "string" && typeof c.thinking === "string" && (c.where === "terminal" || c.where === "hosted");
  return ok ? { tool: c.tool!, model: c.model!, thinking: c.thinking!, where: c.where!, ...(typeof c.advisor === "string" && c.advisor ? { advisor: c.advisor } : {}) } : null;
}

export function setStartChoice(folder: string, choice: RememberedStart): void {
  try {
    localStorage.setItem(START_CHOICE_KEY, JSON.stringify({ ...readStartChoices(), [folder]: { tool: choice.tool, model: choice.model, thinking: choice.thinking, where: choice.where, ...(choice.advisor ? { advisor: choice.advisor } : {}) } }));
  } catch {
    /* no/blocked localStorage → nothing remembered */
  }
}

const SESSION_SEEN_KEY = "agent-nexus-session-seen";

/** Per session key, the reply time last seen in the window, and when marking started (6.3 unread state).
 *  Ids and numbers only. Way out: aged out after 30 days and capped by the caller (v3/adapter/unread.ts ageSeen),
 *  `clearSeenMarks`, and uninstall --force (the webview storage). */
export interface StoredSeenMarks {
  since: number;
  marks: Record<string, number>;
}

/** The stored marks; the first load (nothing stored, or unreadable) starts them at `now` and stores that,
 *  so every reply written before counts as read. */
export function loadSeenMarks(now: number): StoredSeenMarks {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(SESSION_SEEN_KEY) ?? "null");
    const o = v && typeof v === "object" && !Array.isArray(v) ? (v as { since?: unknown; marks?: unknown }) : null;
    if (o && typeof o.since === "number" && Number.isFinite(o.since)) {
      const raw = o.marks && typeof o.marks === "object" && !Array.isArray(o.marks) ? (o.marks as Record<string, unknown>) : {};
      const marks: Record<string, number> = {};
      for (const [k, at] of Object.entries(raw)) if (typeof at === "number" && Number.isFinite(at)) marks[k] = at;
      return { since: o.since, marks };
    }
  } catch {
    /* unreadable: start over */
  }
  const fresh = { since: now, marks: {} };
  saveSeenMarks(fresh);
  return fresh;
}

export function saveSeenMarks(m: { since: number; marks: Readonly<Record<string, number>> }): void {
  try {
    localStorage.setItem(SESSION_SEEN_KEY, JSON.stringify({ since: m.since, marks: m.marks }));
  } catch {
    /* no/blocked localStorage → in-memory only for this session */
  }
}

export function clearSeenMarks(): void {
  try {
    localStorage.removeItem(SESSION_SEEN_KEY);
  } catch {
    /* nothing stored */
  }
}
