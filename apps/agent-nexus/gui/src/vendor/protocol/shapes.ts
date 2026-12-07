// Generated from packages/protocol by its bin/vendor.mjs. Do not edit; change the package and re-run.
/**
 * The shapes both desktop products use to talk to their CLIs and to the agent-config
 * server. Declarations only: the GUIs import them type-only, so nothing here is
 * bundled, and changing one fails `tsc` in both products until each is handled.
 */

export type ProviderId = "claude" | "codex" | "antigravity";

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
