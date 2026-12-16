/**
 * One hook event, taken in. Shared by the two paths a hook can reach Agent
 * Switch on: the engine's `hook` op (fed by the `as-hook` relay) and the
 * `__hook-event` CLI fallback when no engine answers. Both write the same ring
 * line and the same notice, so a reader cannot tell which path an event took.
 *
 * Acknowledgement point (road-to-agent-switch-v3-central M2, decision E1): an
 * event is acknowledged only once it is durably stored — its ring line written
 * and, on the engine path, its store row committed. "Received by the socket" is
 * not an acknowledgement, because a relay that exits on it can lose the event
 * when the engine dies before writing. "Durable" means handed to the OS (the
 * write returned), the same promise the 2.x ring append made; there is no fsync
 * per event. Once the ring line is written the answer is "stored", even if the
 * store row fails — the ring import retries it, and a relay that heard an error
 * would fall back and write the line twice.
 */

import * as path from "node:path";

import {
  appendEvent,
  childrenOf,
  clearedFrom,
  eventFile,
  hookNotice,
  hostPaneFromEnv,
  lineageFromEnv,
  pidFrom,
  profileFromConfigDir,
  readEvents,
  recordFromPayload,
  type HookEventRecord,
  type NoticeContext,
} from "./hooks.js";
import { appendNotification } from "./notifications.js";
import { codexSessionMeta } from "./sessions.js";
import { cleanJson } from "./store-guard.js";

/** The hook environment the relay forwards. Nothing else from the env leaves the hook. */
export const HOOK_ENV_KEYS = [
  "CLAUDE_CONFIG_DIR",
  "CODEX_HOME",
  "CLAUDE_PID",
  "AGENT_SWITCH_PARENT_SESSION",
  "AGENT_SWITCH_PARENT_KIND",
  "AGENT_SWITCH_PARENT_LABEL",
  "AGENT_SWITCH_PARENT_AGENT",
  "AGENT_SWITCH_HOST_PANE",
] as const;

export interface TakenIn {
  provider: string;
  account: string;
  record: HookEventRecord;
  /** The exact ring line, which the store keys its import on. */
  line: string;
}

const inside = (file: string, dir: string) => {
  const rel = path.relative(dir, file);
  return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
};

/**
 * The account a hook belongs to. Claude sets CLAUDE_CONFIG_DIR, Codex sets
 * CODEX_HOME — and a process started by the other tool inherits the other's.
 * The transcript lives in the host's own config dir, so the dir holding
 * `transcript_path` wins; without one, Claude's dir is asked first.
 */
export function hookAccount(payload: unknown, env: Record<string, string | undefined>, root: string): { provider: string; profile: string } | null {
  const dirs = [env.CLAUDE_CONFIG_DIR, env.CODEX_HOME].filter((d): d is string => !!d);
  const transcript = (payload as any)?.transcript_path;
  const ordered = typeof transcript === "string" ? [...dirs.filter((d) => inside(transcript, d)), ...dirs.filter((d) => !inside(transcript, d))] : dirs;
  for (const d of ordered) {
    const who = profileFromConfigDir(d, root);
    if (who) return who;
  }
  return null;
}

/** A subagent whose stop never reached the ring must not silence its session for good. */
export const SUBAGENT_STALE_MS = 6 * 3600_000;

/** The events that can raise a notice; every other event skips the ring read. */
const NOTICE_EVENTS = new Set(["Stop", "Notification", "StopFailure"]);

/**
 * Whether another session started this one. The explicit lineage contract
 * decides, from the env now or from the session's own SessionStart (a child
 * resumed without the vars is still a child). A takeover (`continued_from`) is
 * the same session moved. A session started inside a hosted window counts only
 * when it began fresh there (`startup`): a `/clear` or a resume in that window
 * is the user's own session. A Codex thread that is not the user's own
 * (`thread_source` in its rollout) is a subagent thread.
 */
function isChildSession(rec: HookEventRecord, payload: unknown, env: Record<string, string | undefined>, who: { provider: string; profile: string }, start: HookEventRecord | undefined): boolean {
  const key = rec.sessionId ? `${who.provider}/${who.profile}/${rec.sessionId}` : undefined;
  if (lineageFromEnv(env, rec.sessionId, key)?.source === "lineage") return true;
  if (start?.lineage?.source === "lineage") return true;
  if (start?.lineage?.kind === "started_by" && start.source === "startup") return true;
  const transcript = (payload as any)?.transcript_path;
  if (who.provider === "codex" && typeof transcript === "string" && transcript.endsWith(".jsonl")) {
    const ts = codexSessionMeta(transcript)?.threadSource;
    if (ts && ts !== "user") return true;
  }
  return false;
}

/** Where this event stands in its session tree (see `NoticeContext`). Reads the ring only for an event that can raise a notice. */
function noticeContext(
  rec: HookEventRecord,
  payload: unknown,
  env: Record<string, string | undefined>,
  who: { provider: string; profile: string },
  file: string,
  now: Date,
): NoticeContext {
  if (!NOTICE_EVENTS.has(rec.event)) return {};
  if (typeof (payload as any)?.agent_id === "string") return { inSubagent: true };
  const events = rec.sessionId ? readEvents(file) : [];
  const start = [...events].reverse().find((e) => e.event === "SessionStart" && e.sessionId === rec.sessionId);
  if (isChildSession(rec, payload, env, who, start)) return { child: true };
  if (rec.event !== "Stop" || !rec.sessionId) return {};
  const cutoff = now.getTime() - SUBAGENT_STALE_MS;
  return { subagentsRunning: childrenOf(events, rec.sessionId).filter((c) => c.state === "running" && (!c.startedAt || Date.parse(c.startedAt) >= cutoff)).length };
}

/** Write one hook payload to its account's ring and raise its notice. Null when it belongs to no account here. */
export function takeInHook(payload: unknown, env: Record<string, string | undefined>, root: string, now = new Date()): TakenIn | null {
  const who = hookAccount(payload, env, root);
  if (!who) return null;
  const rec = recordFromPayload(payload, now.toISOString());
  const file = eventFile(root, who.provider, who.profile);
  if (rec.event === "SessionStart") {
    // CLAUDE_PID names a Claude process; a Codex session started from one only inherited it.
    const hostPid = who.provider === "claude" ? pidFrom(env.CLAUDE_PID) : undefined;
    if (hostPid) rec.hostPid = hostPid;
    const cleared = clearedFrom(rec, rec.source === "clear" ? readEvents(file) : []);
    const lineage = cleared
      ? ({ parent: `${who.provider}/${who.profile}/${cleared}`, kind: "cleared", source: "hook" } as const)
      : lineageFromEnv(env, rec.sessionId, rec.sessionId ? `${who.provider}/${who.profile}/${rec.sessionId}` : undefined);
    if (lineage) rec.lineage = lineage;
    // The hosting window, kept apart from lineage: a swarm member's lineage is the swarm, its window is what binds its thread.
    const pane = hostPaneFromEnv(env);
    if (pane) rec.hostPane = pane;
  }
  const line = appendEvent(file, rec);
  // Session awareness: each turn is a distinct moment, so never deduplicated.
  try {
    // A notice carries a session's title: checked here, and again by appendNotification.
    const notice = cleanJson("notifications", hookNotice(rec, who, noticeContext(rec, payload, env, who, file, now)));
    if (notice) appendNotification(notice, now.getTime(), path.join(root, "notifications.json"), false);
  } catch {
    // the event is stored; a lost notice must not make a caller write it twice
  }
  // The record as written (the guard may have redacted a field); a held record keeps its own line for the import key.
  const stored = line === null ? rec : (JSON.parse(line) as HookEventRecord);
  return { provider: who.provider, account: who.profile, record: stored, line: line ?? JSON.stringify(rec) };
}
