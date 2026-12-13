import type { ClockSource, EnvState } from "./contract.js";
import { t, type TKey } from "./i18n/index.js";
import { parts } from "./lifetime.js";

/** "2 h 5 min", "3 d 4 h", "12 min"; "now" once the deadline passed. */
export function leftText(ms: number): string {
  if (ms <= 0) return t("env.left.due");
  const { d, h, m } = parts(ms);
  if (d > 0) return t("env.left.dh", { d, h });
  if (h > 0) return t("env.left.hm", { h, m });
  if (m > 0) return t("env.left.m", { m });
  return t("env.left.lt1");
}

const STATE_KEYS: Record<EnvState, TKey> = {
  starting: "env.state.starting",
  ready: "env.state.ready",
  degraded: "env.state.degraded",
  failed: "env.state.failed",
  stopped: "env.state.stopped",
  parked: "env.state.parked",
};

export function stateText(s: EnvState): string {
  return STATE_KEYS[s] ? t(STATE_KEYS[s]) : s;
}

const SOURCE_KEYS: Record<ClockSource, TKey> = {
  flag: "env.source.flag",
  manifest: "env.source.manifest",
  setting: "env.source.setting",
  "built-in": "env.source.built-in",
};

export function sourceText(s: ClockSource): string {
  return t(SOURCE_KEYS[s] ?? "env.source.built-in");
}

/** A machine's tier in words (wherever-they-run 1.1). */
export function tierText(tier: string): string {
  return tier === "own-site" ? t("env.machine.tier.own-site") : tier === "own-remote" ? t("env.machine.tier.own-remote") : t("env.machine.tier.rented");
}
