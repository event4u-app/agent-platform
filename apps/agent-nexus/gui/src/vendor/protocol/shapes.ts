// Generated from packages/protocol by its bin/vendor.mjs. Do not edit; change the package and re-run.
/**
 * The shapes both desktop products use to talk to their CLIs and to the agent-config
 * server. Declarations only: the GUIs import them type-only, so nothing here is
 * bundled, and changing one fails `tsc` in both products until each is handled.
 */

export type ProviderId = "claude" | "codex" | "antigravity";

/** The stored profile label values (CLI data, never translated). */
export type ProfileLabel = "Work" | "Personal" | "Other";

/** Which accounts (by label) auto-switch may switch to; "all" = no filter. */
export type AutoSwitchTag = "all" | ProfileLabel;

export interface AutoSwitch {
  enabled: boolean;
  threshold: number;
  tag: AutoSwitchTag;
}

/** Auto-switch is per provider; `status --json` returns every provider's config
 *  so the UI can show each tab's state at once. */
export type AutoSwitchMap = Record<ProviderId, AutoSwitch>;

/** Discovery status of the agent-config local server (mirrors Rust `AcStatus`). */
export type AcStatus =
  | { status: "notInstalled" }
  | { status: "notRunning" }
  | { status: "live"; port: number; pid: number; version: string | null }
  | { status: "wedged"; pid: number; port: number };

/** Typed error union (mirrors Rust `AcError`); `invoke` rejects with one of these. */
export type AcError =
  | { kind: "notInstalled" }
  | { kind: "notRunning" }
  | { kind: "wedged"; pid: number }
  | { kind: "spawnFailed"; exitCode: number | null; stderr: string }
  | { kind: "startTimeout"; waitedMs: number; exitCode: number | null; stderr: string }
  | { kind: "tokenRotated" }
  | { kind: "tokenUnreadable"; message: string }
  | { kind: "request"; message: string };

export interface AcApiResponse {
  status: number;
  body: string;
}

export interface LauncherRow {
  app: string;
  provider: ProviderId;
  profile: string;
  path: string;
  exists: boolean;
}

/** Context-alert config (`alerts status --json`). `contextThresholds` are the
 *  context-fill percentages that record a crossing into the notification log.
 *  (The CLI command is `alerts`, distinct from `notify` which records a raw
 *  notification event.) */
export interface NotifyConfig {
  notify: boolean;
  contextThresholds: number[];
}

/** One profile as `sync status --json` reports it (src/follow.ts). */
export interface FollowTarget {
  key: string;
  source: string;
  state: "applied" | "pending-app-running" | "pending-approval" | "differs" | "failed" | "off" | "unsynced";
  detail: string;
}

export interface FollowStatus {
  ran: boolean;
  confirmNew: boolean;
  targets: FollowTarget[];
}

/** A pool as `pool --json` reports it. */
export interface PoolRow {
  id: string;
  name: string;
  /** `provider/name` keys, insertion order. */
  members: string[];
  createdAt: string;
}

/** `pool list --json` adds the folder rules that point at each pool. */
export interface PoolListRow extends PoolRow {
  /** `<path> (<provider>)` per rule. */
  rules: string[];
}

export interface PoolProposal {
  id: string;
  name: string;
  members: string[];
  /** A pool with this id exists already — confirming skips it. */
  exists: boolean;
}

/** One Claude Desktop instance from `desktop --json`: the accounts that ran
 *  sessions in it; `profile` null = the regular app. */
export interface DesktopInstanceRow {
  profile: string | null;
  dir: string;
  accounts: { accountUuid: string; profile: string | null }[];
  mismatch: boolean;
}

export interface DoctorCheckRow {
  id: string;
  status: "ok" | "warn" | "error" | "info";
  title: string;
  detail: string;
  fix?: string;
}

export type ActivityEntryKind =
  | "switch"
  | "rebind"
  | "login"
  | "redeem"
  | "autostart"
  | "guard"
  | "update"
  | "protection"
  | "pool"
  | "remove"
  | "launcher"
  | "settings";

export interface ActivityEntry {
  at: string;
  kind: ActivityEntryKind;
  /** `provider/name`, a pool id, or null. */
  target: string | null;
  action: string;
  reason: string;
  ok: boolean;
}

export type GuardPolicy = "block" | "warn" | "off";

export interface GuardStatus {
  policy: GuardPolicy;
  /** Profiles loaded by a live session right now (sessions > 1 = doubled). */
  loaded: { provider: ProviderId; name: string; sessions: number }[];
}

export type ToolingId = "agent-config" | "rtk" | "claude" | "codex" | "agy";
export type ToolingIdentity = "token-killer" | "unknown-rtk" | "unverified";

/** Mirrors the CLI's ToolStatus (src/tooling.ts) exactly. Absence is encoded as
 *  `present: false`; `identity` appears only for tools with a name-collision
 *  risk (today: rtk). */
export interface ToolingEntry {
  id: ToolingId;
  present: boolean;
  version: string | null;
  path: string | null;
  healthy: boolean;
  identity?: ToolingIdentity;
  /** One actionable sentence when unhealthy; empty string when healthy. */
  hint: string;
}

/** One stored usage-history sample (written hourly by the background service). */
export interface UsageHistorySample {
  at: string;
  windows: { key: string; utilization: number | null }[];
}

/** One profile's usage-history series from `usage history --provider <p> --json`. */
export interface UsageHistoryProfile {
  profile: string;
  samples: UsageHistorySample[];
}

export interface SwitchRequestRow {
  id: string;
  rev: number;
  /** `provider/account/sessionId`, or null for whatever runs on the account. */
  session: string | null;
  /** `provider/name`. */
  account: string;
  /** `pace` carries `etaFull` (hours until full) and `burnPerHour`. Absent kind = limit. */
  reason: { kind?: "limit" | "pace"; window: string; fill: number | null; resetsAt: string | null; etaFull?: number; burnPerHour?: number };
  raisedBy: string;
  raisedAt: string;
  expiresAt: string;
  state: string;
  /** Pace: `spareAtReset` = the % of that account's room that would expire unused. */
  candidates: { target: string; provider: string; fill: number | null; resetsAt: string | null; how: string[]; spareAtReset?: number }[];
  decision?: { kind: string; target?: string; how?: string; by: string; at: string };
  outcome?: { at: string; ok: boolean; detail: string; newSession?: string; resume?: string };
}
