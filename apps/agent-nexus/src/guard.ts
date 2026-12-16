/**
 * The protection brake (owner, 2026-12-01): when an account reaches its
 * protection threshold, its Claude sessions stop taking work instead of
 * warning in a popup.
 *
 *  - A running turn gets a message in its chat (hook `additionalContext`): the
 *    account is at its limit — finish the step, say where it stopped, end the
 *    turn. If it carries on past a short grace, the next tool call is refused.
 *  - A new prompt is refused, with how to go on: move the session to another
 *    account (a live switch or a takeover); after that the session runs on.
 *  - The brake lifts by itself at the window's reset.
 *
 * Mechanics: the daemon writes `<config dir>/.agent-nexus-guard.json` while the
 * account behind that profile is over its threshold and removes it otherwise; a
 * live switch removes it at once (another account is behind the profile then).
 * The guard hooks run on every prompt and tool call, so their command checks
 * for that file in the shell and starts agent-nexus only when it exists.
 *
 * Claude only. Codex 0.172 has a PreToolUse hook that can refuse a tool call
 * (tests/hook-envelopes.test.ts); whether one can hold a prompt was not measured,
 * and no guard is installed in Codex profiles.
 */

import * as fs from "node:fs";
import * as path from "node:path";

import type { ProtectionPolicy } from "./protection.js";
import type { UsageSnapshot } from "./usage.js";

export const GUARD_FILE = ".agent-nexus-guard.json";
/** Tool calls a session may still make after it was told, to finish its step. */
export const GRACE_TOOLS = 3;
/** …or this long, whichever comes first. */
export const GRACE_MS = 2 * 60_000;

export interface GuardState {
  /** The account the profile runs on, for the words. */
  account: string;
  window: string;
  pct: number;
  threshold: number;
  /** ISO; absent when the window gave none. Past it, the brake is off. */
  resetsAt?: string;
  since: string;
  /** Per session: when it was told, and how many tool calls it made since. */
  told?: Record<string, { at: string; tools: number }>;
}

/** The window that trips the brake, or null. Pure. */
export function tripped(account: string, snap: UsageSnapshot, policy: ProtectionPolicy, now: number): Omit<GuardState, "since" | "told"> | null {
  if (!policy.enabled) return null;
  const hit = snap.windows.find((w) => typeof w.utilization === "number" && w.utilization >= policy.thresholdPct && !(w.resetsAt && Date.parse(w.resetsAt) <= now));
  if (!hit) return null;
  return { account, window: hit.label, pct: Math.round(hit.utilization as number), threshold: policy.thresholdPct, ...(hit.resetsAt ? { resetsAt: hit.resetsAt } : {}) };
}

export function guardPath(configDir: string): string {
  return path.join(configDir, GUARD_FILE);
}

export function readGuard(configDir: string): GuardState | null {
  try {
    const g = JSON.parse(fs.readFileSync(guardPath(configDir), "utf8"));
    return g && typeof g.account === "string" && typeof g.pct === "number" ? (g as GuardState) : null;
  } catch {
    return null;
  }
}

function writeGuardFile(configDir: string, g: GuardState): void {
  const file = guardPath(configDir);
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(g, null, 2) + "\n", { mode: 0o600 });
  fs.renameSync(tmp, file);
}

export function clearGuard(configDir: string): boolean {
  try {
    fs.unlinkSync(guardPath(configDir));
    return true;
  } catch {
    return false;
  }
}

/**
 * The daemon's side: put the brake on or take it off for one profile. Keeps the
 * per-session record while the same window stays over; a new window starts fresh.
 * Returns what changed, for the log.
 */
export function syncGuard(configDir: string, trip: Omit<GuardState, "since" | "told"> | null, now: number): "on" | "off" | null {
  const cur = readGuard(configDir);
  if (!trip) return cur && clearGuard(configDir) ? "off" : null;
  const same = cur && cur.window === trip.window && cur.resetsAt === trip.resetsAt;
  if (same && cur.pct === trip.pct && cur.account === trip.account && cur.threshold === trip.threshold) return null;
  writeGuardFile(configDir, { ...trip, since: same ? cur.since : new Date(now).toISOString(), ...(same && cur.told ? { told: cur.told } : {}) });
  return same ? null : "on";
}

export interface HookAnswer {
  /** JSON for Claude Code on stdout; empty: let it through, say nothing. */
  stdout: string;
}

const ALLOW: HookAnswer = { stdout: "" };

function resetWords(g: GuardState, now: number): string {
  if (!g.resetsAt) return "";
  const mins = Math.max(1, Math.round((Date.parse(g.resetsAt) - now) / 60_000));
  return mins >= 60 ? ` It resets in ${Math.floor(mins / 60)} h ${mins % 60} min.` : ` It resets in ${mins} min.`;
}

/** What the running turn is told — once per session and window. */
export function pauseMessage(g: GuardState): string {
  return (
    `Agent Nexus usage protection: the account "${g.account}" is at ${g.pct}% of its ${g.window} limit (protection threshold ${g.threshold}%). ` +
    `Pause now: finish only the step you are in the middle of, start nothing new, then end your turn with two lines — where you stopped and what comes next. ` +
    `The user continues this session on another account.`
  );
}

/**
 * One guard hook call. `payload` is Claude Code's stdin JSON. Pure but for the
 * guard file, which it reads and (to count a session's tool calls) writes.
 */
export function guardHook(configDir: string, payload: unknown, now: number = Date.now()): HookAnswer {
  const g = readGuard(configDir);
  if (!g) return ALLOW;
  if (g.resetsAt && Date.parse(g.resetsAt) <= now) {
    clearGuard(configDir);
    return ALLOW;
  }
  const p = (payload ?? {}) as Record<string, unknown>;
  const event = typeof p.hook_event_name === "string" ? p.hook_event_name : "";
  const session = typeof p.session_id === "string" ? p.session_id : "";

  if (event === "UserPromptSubmit") {
    return {
      stdout: JSON.stringify({
        decision: "block",
        reason:
          `Paused by Agent Nexus: "${g.account}" is at ${g.pct}% of its ${g.window} limit (protection at ${g.threshold}%).${resetWords(g, now)} ` +
          `To go on now, move this session to another account — in Agent Nexus, or: agent-nexus takeover ${session || "<session>"} --to <account>. ` +
          `Protection for this account is in Agent Nexus › Settings › Protection.`,
      }),
    };
  }

  if (event !== "PreToolUse" && event !== "PostToolUse") return ALLOW;
  const told = g.told?.[session];
  if (!told) {
    writeGuardFile(configDir, { ...g, told: { ...(g.told ?? {}), [session]: { at: new Date(now).toISOString(), tools: 0 } } });
    return { stdout: JSON.stringify({ hookSpecificOutput: { hookEventName: event, additionalContext: pauseMessage(g) } }) };
  }
  if (event === "PostToolUse") return ALLOW;
  if (told.tools >= GRACE_TOOLS || now - Date.parse(told.at) >= GRACE_MS) {
    return {
      stdout: JSON.stringify({
        hookSpecificOutput: {
          hookEventName: "PreToolUse",
          permissionDecision: "deny",
          permissionDecisionReason: `Paused by Agent Nexus usage protection ("${g.account}" is at its limit). Do not call more tools: end your turn now with where you stopped and what comes next.`,
        },
      }),
    };
  }
  writeGuardFile(configDir, { ...g, told: { ...g.told, [session]: { ...told, tools: told.tools + 1 } } });
  return ALLOW;
}

// ---------- the hook entries in settings.json ----------

export const GUARD_EVENTS = ["UserPromptSubmit", "PreToolUse", "PostToolUse"] as const;
export const GUARD_MARKER = "asw_guard";

/** Runs on every prompt and tool call: the shell checks for the guard file and
 *  starts agent-nexus only while the brake is on, so a free account pays a `test`. */
export function guardCommand(bin = "agent-nexus"): string {
  return `f="\${CLAUDE_CONFIG_DIR:-$HOME/.claude}/${GUARD_FILE}"; if [ -e "$f" ]; then exec ${bin} __guard; fi`;
}

export function buildGuardEntry(bin = "agent-nexus"): Record<string, unknown> {
  return { asw_managed: true, [GUARD_MARKER]: true, hooks: [{ type: "command", command: guardCommand(bin), timeout: 10, asw_managed: true }] };
}

const isGuard = (e: any): boolean => !!e && typeof e === "object" && e[GUARD_MARKER] === true;

type Settings = Record<string, any>;

/** One guard entry per guard event (and, given a bin, with that bin's command). Pure. */
export function guardHooksInstalled(settings: Settings, bin?: string): boolean {
  return GUARD_EVENTS.every((ev) => {
    const arr = settings.hooks?.[ev];
    return Array.isArray(arr) && arr.filter(isGuard).length === 1 && (bin === undefined || arr.some((e: any) => isGuard(e) && e.hooks?.[0]?.command === guardCommand(bin)));
  });
}

/** Pure: settings with exactly one current guard entry per guard event; the user's entries kept in place. */
export function withGuardHooks(settings: Settings, bin = "agent-nexus"): Settings {
  const hooks: Settings = { ...(settings.hooks ?? {}) };
  for (const ev of GUARD_EVENTS) {
    const arr: any[] = Array.isArray(hooks[ev]) ? hooks[ev] : [];
    hooks[ev] = [...arr.filter((e) => !isGuard(e)), buildGuardEntry(bin)];
  }
  return { ...settings, hooks };
}
