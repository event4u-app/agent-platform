/**
 * The runtime state of ONE hosted session, from its key (defect G2): what
 * `typeIntoHosted` reads before it types text + Enter into the window. The same
 * sources `sessions --json` uses (src/commands/sessions.ts), for one key:
 *
 * - Claude: a question open in the transcript, a hook `Notification` that asks
 *   (a permission prompt, a question) after the last transcript write, and the
 *   host registry's own word (`waiting` at a permission prompt).
 * - Codex: the window's own OSC 7501 report since its start (`blocked`).
 *
 * A `StopFailure` (a turn that died at a limit) is deliberately not a wait here:
 * the program is back at its input line, and the resume after a reset types there.
 * Null where nothing can be told (another provider, no such account, a Codex
 * window that never reported): the caller then types as before.
 */

import * as fs from "node:fs";
import * as path from "node:path";

import { liveSessions } from "./api.js";
import { eventFile, notificationAsks, readEvents } from "./hooks.js";
import type { TmuxHost } from "./host/tmux-host.js";
import { programStatusFile, readProgramStatus } from "./program-status.js";
import { configDir, ROOT } from "./profiles.js";
import { runtimeState, type RuntimeState } from "./runtime-state.js";
import { locateSession, openQuestion } from "./sessions.js";

export interface HostedWait {
  state: RuntimeState;
  /** What the session waits for, as a phrase ("a permission prompt"); set with `needs-you`. */
  waitsFor?: string;
}

export interface RuntimeOfKeyOptions {
  root?: string;
  /** The hosted window's record (Codex: when it started). */
  host?: Pick<TmuxHost, "record">;
  /** An account's Claude config dir; default the profile's own. */
  configDirOf?: (account: string) => string;
  now?: number;
}

/** The runtime state of a hosted session, by its key, or null where it cannot be told. */
export function runtimeOfKey(key: string, o: RuntimeOfKeyOptions = {}): HostedWait | null {
  const [provider, account, id] = key.split("/");
  if (!provider || !account || !id) return null;
  const root = o.root ?? ROOT;
  const now = o.now ?? Date.now();
  if (provider === "claude") return claudeState(root, account, id, o.configDirOf ?? ((a) => configDir("claude", a)), now);
  if (provider === "codex") return codexState(root, key, id, o.host, now);
  return null;
}

function claudeState(root: string, account: string, id: string, configDirOf: (account: string) => string, now: number): HostedWait | null {
  const cfg = configDirOf(account);
  if (!fs.existsSync(cfg)) return null;
  const loc = locateSession(cfg, id);
  let mtimeMs = 0;
  try {
    if (loc) mtimeMs = fs.statSync(loc.jsonl).mtimeMs;
  } catch {
    /* no transcript yet */
  }
  const question = loc ? openQuestion(loc.jsonl) : null;
  let last: ReturnType<typeof readEvents>[number] | undefined;
  for (const e of readEvents(eventFile(root, "claude", account))) if (e.sessionId === id) last = e;
  // Two seconds of slack, as waitingSessions: the notification and its transcript line land together.
  const prompt = last && last.event === "Notification" && notificationAsks(last.notificationType) && Date.parse(last.at) + 2000 >= mtimeMs ? last : null;
  const host = liveSessions(path.resolve(cfg)).find((s) => s.sessionId === id);
  // Hosted: its window is the evidence that it runs, whatever the pid files say (Windows has none).
  const state = runtimeState({ live: true, waiting: !!(question || prompt), hostStatus: host?.status ?? undefined, hostStatusAt: host?.statusUpdatedAt ?? undefined, mtimeMs }, now);
  if (!state) return null;
  if (state.state !== "needs-you") return { state };
  const waitsFor = question ? "a question" : prompt ? (prompt.notificationType === "permission_prompt" ? "a permission prompt" : prompt.notificationType ? "a question" : "a prompt") : "a permission prompt";
  return { state, waitsFor };
}

function codexState(root: string, key: string, id: string, host: RuntimeOfKeyOptions["host"], now: number): HostedWait | null {
  const rec = host?.record(key);
  if (!rec) return null;
  const report = readProgramStatus(programStatusFile(root, id));
  // A report from an earlier program in this window does not describe this one.
  if (!report || report.at < Date.parse(rec.startedAt)) return null;
  const state = runtimeState({ live: true, programState: report.state, programAt: report.at, mtimeMs: 0 }, now);
  if (!state) return null;
  return state.state === "needs-you" ? { state, waitsFor: "an approval or a question in its window" } : { state };
}
