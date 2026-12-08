/**
 * Text the owner spoke, into a running session (`agent-nexus voice send`):
 * the session core's send path with the `voice` label. A chat gets it as its
 * next turn, marked as spoken and never as seen: this path is open to any local
 * process, so only the window's own bridge input may mark a turn seen. A hosted session gets it typed through the input lease, where no
 * label reaches the keystrokes. There is no answer path here: a spoken "allow"
 * is a message, never a decision on an approval.
 */

import type { TmuxHost } from "../host/tmux-host.js";
import { deliver, type DoorResult } from "../commands/send.js";
import { readHostFacts, startersFrom, type HostFacts, type Starter } from "../start-mode.js";

/**
 * Who started this process: the person (empty), an agent session, or null when
 * the host's process table cannot be read. Null is never the person: without
 * the table an agent and a person look the same.
 */
export function startersHere(read: () => HostFacts | null = readHostFacts, env: Record<string, string | undefined> = process.env): Starter[] | null {
  const facts = read();
  return facts ? startersFrom(env, facts) : null;
}

/**
 * Why a voice verb is refused for this caller, or null. Agent output is never a
 * caller (D14): a session's own process could otherwise put words in the
 * owner's mouth, as spoken and even as seen.
 */
export function callerRefusal(starters: readonly Starter[] | null): string | null {
  if (starters === null) return "Agent Nexus cannot read this machine's process table, so it cannot yet tell an agent from a person here; voice send, voice start and lifting the mute stay off on this platform";
  if (starters.length === 0) return null;
  const named = starters.find((s) => s.kind === "session" && s.key);
  return `voice comes from the person at the desktop; this call runs inside an agent session${named && named.kind === "session" ? ` (${named.key})` : ""}, so nothing was sent or started`;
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
