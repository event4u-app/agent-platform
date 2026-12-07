/**
 * `agent-nexus send <session> <text|->` and `agent-nexus answer <session> <id>
 * allow|deny [--reason …]` (road-to-one-session-behind-every-door 3.3): input
 * into a session from outside its window.
 *
 * A session held by its chat window gets the request through that chat's
 * bridge inbox, and the bridge alone decides: a message between turns only
 * (OQ-S4, answered never), an answer only while the approval is open, allow
 * always once. A hosted session gets a message typed through the input lease,
 * as `continue` types it; its approvals stay in its terminal. Any other session
 * is refused with the command that hosts it.
 *
 * Provenance: a message through the inbox is labelled `remote` on its turn
 * (OUTSIDE_INPUT): the CLI cannot show a person typed it, so it never counts as
 * the owner's words, and it never claims the window typed it.
 */

import type { TurnInput } from "../approvals.js";
import { INBOX_MAX_AGE_MS, OUTSIDE_INPUT, submitMessage, takeBack, waitAck, type InboxAck } from "../bridge/inbox.js";
import { readPending } from "../bridge/pending.js";
import { InputLeases, type Lease } from "../host/lease.js";
import { HostUnavailable, TmuxHost } from "../host/tmux-host.js";
import { die, ROOT } from "../profiles.js";
import { typeIntoHosted } from "./continue.js";
import { answerApproval } from "./remote.js";

export type Route = "chat" | "host" | "refuse";
export type DoorStatus = "delivered" | "applied" | "queued" | "refused" | "expired";

/** One line per call, `--json`; `code` from the contract's planned error codes. */
export interface DoorResult {
  v: 1;
  op: "send" | "answer";
  key: string;
  via: "chat" | "host" | null;
  id?: string;
  status: DoorStatus;
  reason: string;
  code?: "not_offered" | "not_open" | "lease_held" | "bad_command";
  /** What the delivered turn is labelled as; null: the route carries no label (a hosted terminal). */
  input?: TurnInput | null;
}

/** A chat that holds the session wins: its window owns the input. Pure. */
export function routeOf(f: { chat: boolean; hosted: boolean }): Route {
  return f.chat ? "chat" : f.hosted ? "host" : "refuse";
}

/** The lease of a running chat bridge (`bridge:<pid>`, see commands/bridge.ts). Pure. */
export function holdsChat(lease: Lease | null, stale: boolean): boolean {
  return !!lease && !stale && lease.holder.id.startsWith("bridge:");
}

export function doorExit(status: DoorStatus): 0 | 1 | 2 {
  return status === "refused" ? 1 : status === "expired" ? 2 : 0;
}

export function unreachable(op: DoorResult["op"], key: string): DoorResult {
  return {
    v: 1,
    op,
    key,
    via: null,
    status: "refused",
    code: "not_offered",
    reason: `${key} is neither hosted by Agent Nexus nor open in its chat window; host it first: agent-nexus run -r ${key} --tmux (or agent-nexus host adopt ${key} while it runs in your own terminal)`,
  };
}

/** The bridge's acknowledgement as the door's answer; null: no bridge took it within 120 s (withdrawn). */
export function fromAck(op: DoorResult["op"], key: string, ack: InboxAck | null, extra: Partial<DoorResult> = {}): DoorResult {
  const base = { v: 1 as const, op, key, via: "chat" as const, ...extra };
  if (!ack) return { ...base, status: "expired", reason: "the chat did not take it within 120 s; withdrawn, not delivered" };
  if (ack.status === "expired") return { ...base, status: "expired", reason: ack.reason };
  if (ack.status === "rejected") return { ...base, status: "refused", code: "not_open", reason: ack.reason };
  return { ...base, status: op === "send" ? "delivered" : "applied", reason: ack.reason };
}

function facts(key: string): { chat: boolean; hosted: boolean } {
  const leases = new InputLeases(ROOT);
  const lease = leases.read(key);
  let hosted = false;
  if (TmuxHost.available()) {
    try {
      hosted = !!new TmuxHost(ROOT).windowOf(key);
    } catch (err) {
      if (!(err instanceof HostUnavailable)) throw err;
    }
  }
  return { chat: holdsChat(lease, lease ? leases.stale(lease) : true), hosted };
}

function report(r: DoorResult, json: boolean): void {
  if (json) console.log(JSON.stringify(r));
  else if (r.status === "refused") console.error(`Refused: ${r.reason}`);
  else if (r.status === "expired") console.error(`Expired: ${r.reason}`);
  else if (r.status === "queued") console.log(`Queued for ${r.key}: its chat delivers it between turns, or reports it expired after 120 s.`);
  else if (r.op === "send") console.log(r.via === "host" ? `Typed into ${r.key}.` : `Delivered to ${r.key} as its next turn, marked as sent from outside the window.`);
  else console.log(`${r.reason[0]!.toUpperCase()}${r.reason.slice(1)}.`);
  process.exitCode = doorExit(r.status);
}

async function readStdin(): Promise<string> {
  const parts: Buffer[] = [];
  for await (const chunk of process.stdin) parts.push(chunk as Buffer);
  return Buffer.concat(parts).toString("utf8");
}

/**
 * The send path, shared by `send` and an accepted MCP proposal: a chat takes the
 * text through its inbox (labelled `remote`, or `mcp` for a proposal), a hosted
 * session has it typed through the input lease, anything else is refused.
 */
export async function deliver(key: string, text: string, o: { source: string; mode?: "remote" | "mcp"; wait: boolean; waitMs?: number }): Promise<DoorResult> {
  const route = routeOf(facts(key));
  if (route === "refuse") return unreachable("send", key);
  if (route === "host") {
    try {
      typeIntoHosted(new TmuxHost(ROOT), new InputLeases(ROOT), key, { id: `cli-${process.pid}`, pid: process.pid, kind: "cli" }, text);
    } catch (err) {
      return { v: 1, op: "send", key, via: "host", status: "refused", code: "lease_held", reason: (err as Error).message };
    }
    // A terminal program takes keystrokes, not a turn's label: nothing marks this text as sent from outside.
    return { v: 1, op: "send", key, via: "host", status: "delivered", reason: "typed through the input lease", input: null };
  }
  const input: TurnInput = o.mode === "mcp" ? { mode: "mcp", seen: false } : OUTSIDE_INPUT;
  let nonce: string;
  try {
    nonce = submitMessage(ROOT, key, { text, source: o.source, ...(o.mode === "mcp" ? { mode: "mcp" as const } : {}) });
  } catch (err) {
    return { v: 1, op: "send", key, via: "chat", status: "refused", code: "bad_command", reason: (err as Error).message };
  }
  if (!o.wait) return { v: 1, op: "send", key, via: "chat", status: "queued", reason: "waiting for the chat to decide", input };
  const ack = await waitAck(ROOT, key, nonce, o.waitMs ?? INBOX_MAX_AGE_MS + 2_000, 100);
  if (ack) return fromAck("send", key, ack, { input });
  // No bridge took it: take it back so it is never delivered late; a bridge that claimed it first answers instead.
  const back = await takeBack(ROOT, key, nonce);
  if (back === null) return { v: 1, op: "send", key, via: "chat", status: "refused", code: "not_open", reason: "the chat took the message but did not acknowledge it; check the chat for whether it was delivered", input };
  return fromAck("send", key, back === "withdrawn" ? null : back, { input });
}

export async function cmdSend(key: string | undefined, textArg: string | undefined, flags: Record<string, string | boolean>): Promise<void> {
  if (!key || textArg === undefined) die("usage: agent-nexus send <session> <text|-> [--no-wait] [--json]");
  const text = textArg === "-" ? await readStdin() : textArg;
  report(await deliver(key, text, { source: "cli", wait: flags["no-wait"] !== true }), flags.json === true);
}

export async function cmdAnswer(key: string | undefined, id: string | undefined, decision: string | undefined, flags: Record<string, string | boolean>): Promise<void> {
  if (!key || !id || (decision !== "allow" && decision !== "deny")) die("usage: agent-nexus answer <session> <pending-id> allow|deny [--reason TEXT] [--json]  (always-allow stays in the app)");
  const json = flags.json === true;
  const reason = typeof flags.reason === "string" ? flags.reason : undefined;
  const route = routeOf(facts(key));
  if (route === "refuse") return report({ ...unreachable("answer", key), id }, json);
  if (route === "host") return report({ v: 1, op: "answer", key, via: "host", id, status: "refused", code: "not_offered", reason: `a hosted session's approvals are answered in its terminal: agent-nexus host attach ${key}` }, json);
  const item = readPending(ROOT).find((f) => f.key === key)?.items.find((i) => i.id === id);
  // A question has answers, not a yes: allowing it from outside would run it unanswered. Deny skips it, as in the chat.
  if (item?.tool === "AskUserQuestion" && decision === "allow") return report({ v: 1, op: "answer", key, via: "chat", id, status: "refused", code: "not_offered", reason: "a question is answered in its chat window; from outside it can only be skipped (deny)" }, json);
  let r;
  try {
    r = await answerApproval(key, id, decision, "cli", INBOX_MAX_AGE_MS + 2_000, reason);
  } catch (err) {
    return report({ v: 1, op: "answer", key, via: "chat", id, status: "refused", code: "bad_command", reason: (err as Error).message }, json);
  }
  if (r.status === "no-bridge") return report({ v: 1, op: "answer", key, via: "chat", id, status: "refused", code: "not_open", reason: `no open approval ${id} in this chat` }, json);
  report(fromAck("answer", key, { status: r.status, reason: r.reason }, { id }), json);
}
