/**
 * Text the owner spoke, into a running session (`agent-nexus voice send`):
 * the session core's send path with the `voice` label. A chat gets it as its
 * next turn, marked as spoken and never as seen: this path is open to any local
 * process, so only the window's own bridge input may mark a turn seen. A hosted
 * session gets it put into its input line through the input lease, without
 * Enter: keystrokes carry no label, so only the owner's own Enter submits it.
 * There is no answer path here: a spoken "allow" is a message, never a decision
 * on an approval.
 *
 * The CLI confers no owner authority. Every turn this path produces counts as
 * not typed by the owner (countsAsOwner false), as plain `send` and `run -p` do.
 */

import type { TmuxHost } from "../host/tmux-host.js";
import { deliver, type DoorResult } from "../commands/send.js";
import { readHostFacts, startersFrom, type HostFacts, type Starter } from "../start-mode.js";

/**
 * Who started this process: nobody the host table names (empty), an agent
 * session, or null when the host's process table cannot be read. Empty is not
 * proof of a person: a same-user process with no agent markers looks the same.
 */
export function startersHere(read: () => HostFacts | null = readHostFacts, env: Record<string, string | undefined> = process.env): Starter[] | null {
  const facts = read();
  return facts ? startersFrom(env, facts) : null;
}

/**
 * Why a voice verb is refused for this caller, or null. Agent output is never a
 * caller (D14): a session's own process could otherwise put words in the
 * owner's mouth, marked as spoken. Passing is not evidence that a person is
 * present; it is only the absence of a known agent. Fail-closed where the
 * process table cannot be read.
 */
export function callerRefusal(starters: readonly Starter[] | null): string | null {
  if (starters === null) return "Agent Nexus cannot read this machine's process table, so it cannot tell an agent's call from any other here; voice send and voice start stay off on this platform until voice exists there";
  if (starters.length === 0) return null;
  const named = starters.find((s) => s.kind === "session" && s.key);
  return `agent output is never a voice caller; this call runs inside an agent session${named && named.kind === "session" ? ` (${named.key})` : ""}, so nothing was sent or started`;
}

export interface VoiceSendOptions {
  wait?: boolean;
  waitMs?: number;
  /** Tests: the route facts, the tmux host and the caller. */
  facts?: { chat: boolean; hosted: boolean };
  host?: TmuxHost;
  startedBy?: () => Starter[] | null;
}

export async function voiceSend(key: string, text: string, o: VoiceSendOptions): Promise<DoorResult> {
  const refused = callerRefusal((o.startedBy ?? startersHere)());
  if (refused) return { v: 1, op: "send", key, via: null, status: "refused", code: "not_offered", reason: refused };
  return deliver(key, text, {
    source: "voice",
    mode: "voice",
    wait: o.wait ?? true,
    ...(o.waitMs !== undefined ? { waitMs: o.waitMs } : {}),
    ...(o.facts ? { facts: o.facts } : {}),
    ...(o.host ? { host: o.host } : {}),
  });
}
