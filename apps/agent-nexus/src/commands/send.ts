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
import { cleanForTerminal } from "../clips/terminal-text.js";
import { INBOX_MAX_AGE_MS, submitMessage, takeBack, waitAck } from "../bridge/inbox.js";
import { readPending } from "../bridge/pending.js";
import { InputLeases, LeaseHeld, type Holder } from "../host/lease.js";
import { HostUnavailable, TmuxHost } from "../host/tmux-host.js";
import { die, ROOT } from "../profiles.js";
import { SessionWaits, typeIntoHosted, type RuntimeOf } from "./continue.js";
import { answerApproval } from "./remote.js";
import { answerRefusal, doorExit, fromAck, holdsChat, messageInput, routeOf, unreachable, type DoorResult } from "../vendor/agent-core/index.js";

/**
 * The route, the door's answer and its exit code are the session core's
 * decisions (packages/agent-core act.ts, step 3.1); kept under this path for
 * their callers. This file reads the lease, the host and the inbox and acts.
 */
export { doorExit, fromAck, holdsChat, routeOf, unreachable, type DoorResult, type DoorStatus, type Route } from "../vendor/agent-core/index.js";

function facts(key: string): { chat: boolean; hosted: boolean } {
  const leases = new InputLeases(ROOT);
  const lease = leases.read(key);
  let hosted = false;
  let parked = false;
  if (TmuxHost.available()) {
    try {
      const host = new TmuxHost(ROOT);
      hosted = !!host.windowOf(key);
      // Parked for the chat view: its window shows a notice, so the chat owns it even while its lease is gone.
      parked = hosted && !!host.list().find((r) => r.key === key)?.parked;
    } catch (err) {
      if (!(err instanceof HostUnavailable)) throw err;
    }
  }
  return { chat: parked || holdsChat(lease, lease ? leases.stale(lease) : true), hosted };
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
 * The send path, shared by `send`, an accepted MCP proposal and `voice send`: a chat takes the
 * text through its inbox (labelled `remote`, `mcp` for a proposal, `voice` for spoken text; never seen: only the window's own bridge input is), a hosted
 * session has it typed through the input lease (spoken text is put into the input line without Enter), anything else is refused.
 * `labelOnly` refuses the hosted route; `noEnter` puts text into a hosted input line without Enter, as spoken text is (an SSH door);
 * `facts` and `host` replace the lookup and the tmux host (tests).
 */
export async function deliver(
  key: string,
  text: string,
  o: { source: string; mode?: "remote" | "mcp" | "voice"; wait: boolean; waitMs?: number; labelOnly?: boolean; noEnter?: boolean; facts?: { chat: boolean; hosted: boolean }; host?: TmuxHost; answer?: true; runtimeOf?: RuntimeOf },
): Promise<DoorResult> {
  const route = routeOf(o.facts ?? facts(key));
  if (route === "refuse") return unreachable("send", key);
  // The label-only route (an MCP caller, 8.3): keystrokes carry no label, so a hosted terminal is refused, never typed into.
  if (route === "host" && o.labelOnly)
    return { v: 1, op: "send", key, via: "host", status: "refused", code: "not_offered", reason: "a hosted session takes keystrokes, which carry no label; text from an MCP caller goes only to a chat, where its turn is marked as not typed by the person", input: null };
  if (route === "host" && (o.mode === "voice" || o.noEnter)) {
    try {
      insertIntoHosted(o.host ?? new TmuxHost(ROOT), new InputLeases(ROOT), key, { id: `cli-${process.pid}`, pid: process.pid, kind: "cli" }, text);
    } catch (err) {
      return { v: 1, op: "send", key, via: "host", status: "refused", code: "lease_held", reason: (err as Error).message };
    }
    return { v: 1, op: "send", key, via: "host", status: "delivered", reason: "put into the input line without Enter; it waits for the owner's Enter there", input: null };
  }
  if (route === "host") {
    try {
      typeIntoHosted(o.host ?? new TmuxHost(ROOT), new InputLeases(ROOT), key, { id: `cli-${process.pid}`, pid: process.pid, kind: "cli" }, text, {
        ...(o.answer ? { answer: true as const } : {}),
        ...(o.runtimeOf ? { runtimeOf: o.runtimeOf } : {}),
      });
    } catch (err) {
      // Typing at a prompt is offered only to a person answering it; the codes are the contract's closed set.
      if (err instanceof SessionWaits) {
        const how = o.source === "cli" ? `, or with: agent-nexus send ${key} <answer> --answer` : "";
        return { v: 1, op: "send", key, via: "host", status: "refused", code: "not_offered", reason: `${err.message}${how}` };
      }
      return { v: 1, op: "send", key, via: "host", status: "refused", code: "lease_held", reason: (err as Error).message };
    }
    // A terminal program takes keystrokes, not a turn's label: nothing marks this text as sent from outside.
    return { v: 1, op: "send", key, via: "host", status: "delivered", reason: "typed through the input lease", input: null };
  }
  const input: TurnInput = messageInput({ mode: o.mode });
  let nonce: string;
  try {
    nonce = submitMessage(ROOT, key, { text, source: o.source, ...(o.mode === "mcp" || o.mode === "voice" ? { mode: o.mode } : {}) });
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

/**
 * Spoken text that is nothing but a menu choice: a number of up to three digits, one letter, or yes/no/ja/nein,
 * with spaces and punctuation around it. A menu that opens after every check (clips.md C7) would take it as the
 * answer; a sentence it would not.
 */
const CHOICE = /^(?:\d{1,3}|\p{L}|yes|no|ja|nein)$/iu;
export function picksAnOption(text: string): boolean {
  return CHOICE.test(text.replace(/^[\s\p{P}]+|[\s\p{P}]+$/gu, ""));
}

/**
 * Spoken text into a hosted session's input line, submitted by nobody: keystrokes
 * carry no label, so only the owner's own Enter in the terminal sends it. A menu
 * there would take the text as a choice and a draft would absorb it, so both
 * refuse, with `continue`'s sentences.
 */
function insertIntoHosted(host: TmuxHost, leases: InputLeases, key: string, holder: Holder, text: string): void {
  // Checked on the text exactly as `paste` will put it there: a control character must not hide a bare choice.
  const pasted = cleanForTerminal(text).replace(/\n+$/, "");
  if (picksAnOption(pasted)) throw new Error(`nothing was sent: "${pasted.trim()}" alone could pick an option if a menu opens in ${key}; say it as a sentence, or type it in its window`);
  const window = host.windowOf(key);
  if (!window) throw new Error(`${key} is not hosted by Agent Nexus — type one message in its own terminal to continue it`);
  try {
    leases.acquire(key, holder);
  } catch (err) {
    if (err instanceof LeaseHeld) throw new Error(`${key} is being typed into by ${err.lease.holder.kind}; wait, or hand the input over there`);
    throw err;
  }
  try {
    leases.paste(host, key, holder, text, { emptyInput: true });
  } finally {
    leases.release(key, holder);
  }
}

export async function cmdSend(key: string | undefined, textArg: string | undefined, flags: Record<string, string | boolean>): Promise<void> {
  if (!key || textArg === undefined) die("usage: agent-nexus send <session> <text|-> [--no-wait] [--answer] [--json]");
  const text = textArg === "-" ? await readStdin() : textArg;
  // Any program can run `send` (the SDK does, with `-`): only `--answer`, a person's own choice, may type at a waiting prompt.
  report(await deliver(key, text, { source: "cli", wait: flags["no-wait"] !== true, ...(flags.answer === true ? { answer: true as const } : {}) }), flags.json === true);
}

export async function cmdAnswer(key: string | undefined, id: string | undefined, decision: string | undefined, flags: Record<string, string | boolean>): Promise<void> {
  if (!key || !id || (decision !== "allow" && decision !== "deny")) die("usage: agent-nexus answer <session> <pending-id> allow|deny [--reason TEXT] [--json]  (always-allow stays in the app)");
  const json = flags.json === true;
  const reason = typeof flags.reason === "string" ? flags.reason : undefined;
  const route = routeOf(facts(key));
  const early = answerRefusal({ route, key, id, decision });
  if (early) return report(early, json);
  const item = readPending(ROOT).find((f) => f.key === key)?.items.find((i) => i.id === id);
  const question = answerRefusal({ route, key, id, decision, tool: item?.tool });
  if (question) return report(question, json);
  let r;
  try {
    r = await answerApproval(key, id, decision, "cli", INBOX_MAX_AGE_MS + 2_000, reason);
  } catch (err) {
    return report({ v: 1, op: "answer", key, via: "chat", id, status: "refused", code: "bad_command", reason: (err as Error).message }, json);
  }
  if (r.status === "no-bridge") return report({ v: 1, op: "answer", key, via: "chat", id, status: "refused", code: "not_open", reason: `no open approval ${id} in this chat` }, json);
  report(fromAck("answer", key, { status: r.status, reason: r.reason }, { id }), json);
}
