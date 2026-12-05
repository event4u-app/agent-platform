/**
 * No member above its starter's mode (road-to-one-harness-under-every-product
 * 4.8). A swarm member, a session one session starts for another, or any other
 * hosted start never runs in a permission mode above the session or person that
 * started it. The check runs inside `host start` itself, where every such start
 * lands, and reads the starter's mode from the starter's own record (its newest
 * transcript line, else its account's default): what a caller passes along is
 * never taken as the ceiling.
 *
 * The order is how much a mode lets the agent do without the person:
 *   plan < default < acceptEdits < auto < dontAsk < bypassPermissions.
 * `dontAsk` sits next to `bypassPermissions` because, like it, nobody is asked
 * (see bridge/permission-mode.ts). A mode this code does not know ranks above
 * every known one, so it is never under a ceiling.
 *
 * Local types on purpose: `packages/harness` will carry the shared ones; this
 * module switches to them in a later step.
 */

import { findTranscript, lastPermissionMode, settingsDefaultMode } from "./bridge/permission-mode.js";
import { configDir } from "./profiles.js";
import type { ProviderId } from "./providers.js";

export const MODE_ORDER = ["plan", "default", "acceptEdits", "auto", "dontAsk", "bypassPermissions"] as const;
export type StartMode = (typeof MODE_ORDER)[number];

/** A known mode (`manual` is Claude's other name for `default`), or null. Pure. */
export function normalMode(raw: unknown): StartMode | null {
  if (raw === "manual") return "default";
  return (MODE_ORDER as readonly unknown[]).includes(raw) ? (raw as StartMode) : null;
}

/** Position in {@link MODE_ORDER}; an unknown mode is above all of them. Pure. */
export function modeRank(raw: unknown): number {
  const m = normalMode(raw);
  return m === null ? MODE_ORDER.length : MODE_ORDER.indexOf(m);
}

/** Who started this process: the person, or a session (named when its key is known). */
export type Starter = { kind: "person" } | { kind: "session"; key: string | null };

const SESSION_KEY = /^[a-z][a-z0-9-]*\/[^/\s]{1,64}\/[A-Za-z0-9][A-Za-z0-9-]{3,63}$/;
/** Set by the agent programs in every process they run (Claude Code, Codex). */
const INSIDE_AGENT = ["CLAUDECODE", "CODEX_THREAD_ID", "CODEX_SANDBOX"];

/**
 * The starter, from the environment the agent program or Agent Nexus's host
 * set. The lineage contract's parent wins over the hosted window's key (a helper
 * started inside a window names its own parent). Pure.
 */
export function starterFromEnv(env: Record<string, string | undefined>): Starter {
  const named = [env.AGENT_SWITCH_PARENT_SESSION, env.AGENT_SWITCH_HOST_PANE].find((v) => typeof v === "string" && v !== "");
  if (named !== undefined) return { kind: "session", key: SESSION_KEY.test(named) ? named : null };
  if (INSIDE_AGENT.some((k) => typeof env[k] === "string" && env[k] !== "")) return { kind: "session", key: null };
  return { kind: "person" };
}

/** The highest mode a start may take, or null when the person started it (no ceiling); `why` says where it came from. */
export interface Ceiling {
  mode: StartMode | null;
  why: string;
}

/**
 * The ceiling for a start by `starter`. A session's mode is read through
 * `readMode` (its own record); when that says nothing usable, the ceiling is
 * `default`, the mode a session starts in when nothing else is set. Pure.
 */
export function starterCeiling(starter: Starter, readMode: (key: string) => string | null): Ceiling {
  if (starter.kind === "person") return { mode: null, why: "started by the person" };
  if (!starter.key) return { mode: "default", why: "started from inside an agent session whose mode cannot be read, so it counts as default" };
  const mode = normalMode(readMode(starter.key));
  if (!mode) return { mode: "default", why: `the starting session ${starter.key} records no known mode, so it counts as default` };
  return { mode, why: `the starting session ${starter.key} runs in ${mode}` };
}

/** A start asked for a mode above its starter's. The message is the reason, shown as is. */
export class ModeAboveStarter extends Error {}

/**
 * The permission-mode arguments for one start of `provider`. `asked` is the
 * mode the caller wants; `accountDefault` reads the mode the account would
 * start in by itself. Throws {@link ModeAboveStarter} when `asked` is above the
 * ceiling; a start that asked nothing but whose account would land above the
 * ceiling is held to the ceiling. Pure.
 */
export function startModeArgs(provider: ProviderId, asked: string | undefined, ceiling: Ceiling, accountDefault: () => string | null): string[] {
  if (asked !== undefined) {
    const mode = normalMode(asked);
    if (!mode) throw new Error(`${asked} is not a permission mode (one of ${MODE_ORDER.join(", ")})`);
    if (provider !== "claude") throw new Error(`a permission mode is set only for Claude members; ${provider} starts in its own configured mode`);
    if (ceiling.mode !== null && modeRank(mode) > modeRank(ceiling.mode)) {
      throw new ModeAboveStarter(`refused: permission mode ${mode} is above ${ceiling.mode}, the mode of what started it (${ceiling.why}). A member never runs in a mode above its starter's.`);
    }
    return ["--permission-mode", mode];
  }
  if (provider !== "claude" || ceiling.mode === null) return [];
  return modeRank(accountDefault() ?? "default") > modeRank(ceiling.mode) ? ["--permission-mode", ceiling.mode] : [];
}

/** A hosted Claude session's mode from disk: its newest transcript line, else its account's default; null for anything else. */
export function sessionModeFromDisk(key: string): string | null {
  if (!SESSION_KEY.test(key)) return null;
  const [provider, account, sessionId] = key.split("/") as [string, string, string];
  if (provider !== "claude") return null;
  const dir = configDir("claude", account);
  return lastPermissionMode(findTranscript(dir, sessionId)) ?? settingsDefaultMode(dir);
}

/** The ceiling of this process's starter, read from disk. */
export function ceilingHere(env: Record<string, string | undefined> = process.env): Ceiling {
  return starterCeiling(starterFromEnv(env), sessionModeFromDisk);
}
