/**
 * A hosted Codex window is keyed by the id the host chose; Codex writes its
 * rollout under a thread id it chooses itself. These join the two from either
 * side with the sessions list's own rule (matchHostedRows), so a command named
 * by either key reaches the same window. Only the account of a live hosted
 * Codex window is ever read.
 */

import { configDir, ROOT } from "../profiles.js";
import { matchHostedRows } from "../program-status.js";
import { listCodexSessions } from "../sessions.js";
import { HostUnavailable, TmuxHost } from "./tmux-host.js";

export interface WindowRow {
  key: string;
  provider: string;
  account: string;
  sessionId: string;
  cwd: string;
  startedAt: string;
  alive: boolean;
}

type RolloutRow = { sessionId: string; cwd: string | null; birthtimeMs: number };

const ROWS = 100;

function liveWindows(): WindowRow[] {
  if (!TmuxHost.available()) return [];
  try {
    return new TmuxHost(ROOT).list();
  } catch (err) {
    if (err instanceof HostUnavailable) return [];
    throw err;
  }
}

function accountRollouts(account: string): RolloutRow[] {
  // A Codex thread a subagent started runs in no window of its own.
  return listCodexSessions(configDir("codex", account), ROWS).filter((r) => !r.codexThreadSource);
}

function joined(account: string, hosted: readonly WindowRow[], rowsOf: (account: string) => RolloutRow[]): Map<string, string> {
  const live = hosted.filter((h) => h.provider === "codex" && h.account === account && h.alive);
  if (!live.length) return new Map();
  const rows = rowsOf(account).map((r) => ({ ...r, profile: account }));
  return new Map([...matchHostedRows(rows, live)].map(([r, h]) => [r.sessionId, h.key]));
}

/** The key of the window that runs `key`: itself when the host keys it so, a Codex rollout's window by the join, else null. */
export function windowOfSession(key: string, hosted: readonly WindowRow[] = liveWindows(), rowsOf: (account: string) => RolloutRow[] = accountRollouts): string | null {
  if (hosted.some((h) => h.key === key)) return key;
  const [provider, account, id] = key.split("/");
  if (provider !== "codex" || !account || !id) return null;
  return joined(account, hosted, rowsOf).get(id) ?? null;
}

/** The rollout's thread id a hosted Codex window writes, by the same join; null when none is matched yet. */
export function rolloutOfWindow(hostKey: string, hosted: readonly WindowRow[] = liveWindows(), rowsOf: (account: string) => RolloutRow[] = accountRollouts): string | null {
  const h = hosted.find((x) => x.key === hostKey);
  if (!h || h.provider !== "codex") return null;
  for (const [id, k] of joined(h.account, hosted, rowsOf)) if (k === hostKey) return id;
  return null;
}
