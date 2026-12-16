/**
 * A judge (a session started read-only, swarm 4.5) keeps its restrictions only
 * in its own hosted window: its settings file, strict MCP and plan for Claude,
 * the read-only sandbox for Codex. A takeover, a move to another terminal or a
 * switch to the chat would resume its conversation without them, so each of
 * those refuses a judge (review H7, H8) before anything is stopped, parked or moved.
 */

import type { HostedSession } from "./tmux-host.js";
import { windowOfSession, type WindowRow } from "./codex-window.js";

/** The reason every refusal names. */
export const JUDGE_STAYS = "a judge's window stays read-only; end it and evaluate again";

type Row = Pick<HostedSession, "key" | "provider" | "account" | "sessionId" | "cwd" | "startedAt" | "readOnly"> & { alive?: boolean };
type RolloutRows = (account: string) => { sessionId: string; cwd: string | null; birthtimeMs: number }[];

/**
 * The read-only hosted session that holds the conversation `key` (or one of its
 * `parts`): by its own key, else, for a Codex thread, by the sessions list's join
 * of rollouts to windows, which counts a judge whose program ended as well. Null
 * when none does. Pure over `rowsOf`.
 */
export function judgeOf<R extends Row>(key: string, hosted: readonly R[], parts: readonly string[] = [key], rowsOf?: RolloutRows): R | null {
  const keys = new Set([key, ...parts]);
  const own = hosted.find((h) => h.readOnly === true && keys.has(h.key));
  if (own) return own;
  if (!hosted.some((h) => h.readOnly === true && h.provider === "codex")) return null;
  const windows: WindowRow[] = hosted.map((h) => ({ key: h.key, provider: h.provider, account: h.account, sessionId: h.sessionId, cwd: h.cwd, startedAt: h.startedAt, alive: h.readOnly === true || h.alive !== false }));
  for (const k of keys) {
    if (!k.startsWith("codex/")) continue;
    const w = rowsOf ? windowOfSession(k, windows, rowsOf) : windowOfSession(k, windows);
    const h = w ? hosted.find((x) => x.key === w) : undefined;
    if (h?.readOnly === true) return h;
  }
  return null;
}

/**
 * Why a takeover must not run, or null: the session it names is a judge (on any
 * account), or the window it would respawn (`--hosted`, or the window it runs
 * in when taken over in place) is one. Pure over `rowsOf`.
 */
export function judgeTakeoverRefusal(providerId: string, sessionId: string, hosted: readonly Row[], o: { hosted?: string; pane?: string }, rowsOf?: RolloutRows): string | null {
  for (const k of [o.hosted, o.pane]) {
    const h = k ? hosted.find((x) => x.key === k) : undefined;
    if (h?.readOnly === true) return `${h.key}: ${JUDGE_STAYS}`;
  }
  const byId = hosted.find((h) => h.readOnly === true && h.sessionId === sessionId);
  if (byId) return `${byId.key}: ${JUDGE_STAYS}`;
  if (providerId !== "codex") return null;
  // A Codex thread id is not the window's id: try it on the account of every Codex judge.
  for (const account of new Set(hosted.filter((h) => h.readOnly === true && h.provider === "codex").map((h) => h.account))) {
    const h = judgeOf(`codex/${account}/${sessionId}`, hosted, undefined, rowsOf);
    if (h) return `${h.key}: ${JUDGE_STAYS}`;
  }
  return null;
}
