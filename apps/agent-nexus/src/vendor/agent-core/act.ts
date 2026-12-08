// Generated from packages/agent-core by its bin/vendor.mjs. Do not edit; change the package and re-run.
/**
 * The decision halves of the acting operations (S-D6, step 3.1): which route a
 * `send` or `answer` takes, what the bridge's acknowledgement means for the
 * door, the inbox's 120 s rule, the bridge's own decision on a request from
 * outside, start admission and `host end`'s refusal. Pure: Agent Nexus reads
 * the lease, the host and the inbox and does what the answer says
 * (src/commands/send.ts, src/bridge/inbox.ts, src/start-admission.ts,
 * src/commands/host.ts).
 */

import type { LeaseFacts } from './ref.js';

/** How a turn reached the agent (Agent Nexus: src/approvals.ts TurnInput). */
export interface TurnInput {
  mode: "typed" | "voice" | "remote" | "mcp";
  /** The person saw the text on screen before it was sent. */
  seen: boolean;
}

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

/** The bridge's answer to a request from outside (Agent Nexus: src/bridge/inbox.ts). */
export interface InboxAck {
  status: "applied" | "rejected" | "expired";
  reason: string;
}

export type InboxDecision = "allow" | "deny";

export interface InboxAnswer {
  kind: "answer";
  approvalId: string;
  decision: InboxDecision;
  /** Sent to the agent with a deny, as the chat's own deny message is. */
  reason?: string;
  /** Who asked: `cli`, `ssh`. Shown in the chat, never trusted for authority. */
  source: string;
  at: string;
}

export interface InboxMessage {
  kind: "message";
  text: string;
  source: string;
  at: string;
  /** How the turn is labelled: `mcp` for an accepted MCP proposal, `voice` for text the owner spoke; absent: `remote`. Never `typed`. */
  mode?: "remote" | "mcp" | "voice";
}

/**
 * A clip's image in a draft request: the stored blob's digest (lowercase hex
 * sha256), never a path. The bridge builds the blob's path itself and checks it
 * when it decides (clips C7).
 */
export interface DraftAttachment {
  sha256: string;
  name: string;
}

/** A clip image as the bridge hands it to the window: the checked blob path, read by the window into an inline image. */
export interface DraftImage {
  path: string;
  name: string;
}

/**
 * Text (and clip images) for the chat's composer, from outside the window
 * (`clip paste --into`, clips C7). Never a turn: the window appends it to what
 * is typed and the person presses send.
 */
export interface InboxDraft {
  kind: "draft";
  text: string;
  attachments?: DraftAttachment[];
  source: string;
  at: string;
}

export type InboxItem = InboxAnswer | InboxMessage | InboxDraft;

/** What the bridge writes for the window to put into the composer. */
export interface DraftOut {
  text: string;
  attachments: DraftImage[];
}

/** What the inbox hands the bridge: the chat's own commands, never "always". */
export type BridgeSend = { cmd: "approve"; id: string } | { cmd: "deny"; id: string; message?: string } | { cmd: "send"; text: string; input: TurnInput };

/** A request older than this is refused, never applied late. */
export const INBOX_MAX_AGE_MS = 120_000;
/** What a message from outside the window is labelled as on its turn: not the owner's typed words. */
export const OUTSIDE_INPUT: TurnInput = { mode: "remote", seen: false };

/**
 * The label a message from the inbox carries on its turn: never `typed`, never
 * seen. Any local process can write the inbox, so a `seen` field in a request
 * is ignored; only the window's own bridge input marks a turn as seen.
 */
export function messageInput(m: Pick<InboxMessage, "mode">): TurnInput {
  if (m.mode === "mcp") return { mode: "mcp", seen: false };
  if (m.mode === "voice") return { mode: "voice", seen: false };
  return OUTSIDE_INPUT;
}

/** A chat that holds the session wins: its window owns the input. */
export function routeOf(f: { chat: boolean; hosted: boolean }): Route {
  return f.chat ? "chat" : f.hosted ? "host" : "refuse";
}

/** The lease of a running chat bridge (`bridge:<pid>`). */
export function holdsChat(lease: LeaseFacts | null, stale: boolean): boolean {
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

/** Why an answer from outside is refused before it is written, or null. `tool`: the open request's tool, once read. */
export function answerRefusal(a: { route: Route; key: string; id: string; decision: InboxDecision; tool?: string }): DoorResult | null {
  if (a.route === "refuse") return { ...unreachable("answer", a.key), id: a.id };
  if (a.route === "host") return { v: 1, op: "answer", key: a.key, via: "host", id: a.id, status: "refused", code: "not_offered", reason: hostedAnswerReason(a.key) };
  // A question has answers, not a yes: allowing it from outside would run it unanswered. Deny skips it, as in the chat.
  if (a.tool === "AskUserQuestion" && a.decision === "allow") return { v: 1, op: "answer", key: a.key, via: "chat", id: a.id, status: "refused", code: "not_offered", reason: "a question is answered in its chat window; from outside it can only be skipped (deny)" };
  return null;
}

export const hostedAnswerReason = (key: string): string => `a hosted session's approvals are answered in its terminal: agent-nexus host attach ${key}`;

/**
 * What the bridge does with a request of age `age` ms (measured at the moment of
 * the decision): `invalid` for an unreadable one or one dated more than 5 s in
 * the future, `expired` after 120 s, else `take` it.
 */
export function inboxVerdict(valid: boolean, age: number): "take" | "expired" | "invalid" {
  if (!valid || !(age >= -5_000) || Number.isNaN(age)) return "invalid";
  return age > INBOX_MAX_AGE_MS ? "expired" : "take";
}

/**
 * The bridge's half: answer through `send` only what is open in it right now;
 * deliver a message only between turns (`busy` false; null = not now). Allow is
 * always once. A draft goes to `draft` only — never through `send` — and is not
 * held back by a running turn: the composer is the person's, not the agent's.
 * Without `draft` a draft is rejected. A draft's images are looked up by digest
 * through `blob` at this moment (the host checks the stored file); one it does
 * not hold rejects the whole draft. `applied` means handed to the window, not
 * that the window has shown it.
 */
export function bridgeApplier(open: () => readonly string[], send: (c: BridgeSend) => void, busy: () => boolean = () => false, draft?: (d: DraftOut) => void, blob: (sha256: string) => string | null = () => null): (r: InboxItem) => InboxAck | null {
  return (r) => {
    if (r.kind === "draft") {
      if (!draft) return { status: "rejected", reason: "this chat does not take a draft" };
      const wanted = r.attachments ?? [];
      if (!r.text.trim() && !wanted.length) return { status: "rejected", reason: "nothing to put in the message" };
      const attachments: DraftImage[] = [];
      for (const a of wanted) {
        const p = blob(a.sha256);
        if (!p) return { status: "rejected", reason: "a clip image is not in the store" };
        attachments.push({ path: p, name: a.name });
      }
      draft({ text: r.text, attachments });
      return { status: "applied", reason: "handed to the chat window, not sent" };
    }
    if (r.kind === "message") {
      if (busy()) return null;
      send({ cmd: "send", text: r.text, input: messageInput(r) });
      return { status: "applied", reason: "delivered" };
    }
    if (!open().includes(r.approvalId)) return { status: "rejected", reason: "not open in this chat (already answered?)" };
    send(r.decision === "allow" ? { cmd: "approve", id: r.approvalId } : { cmd: "deny", id: r.approvalId, ...(r.reason ? { message: r.reason } : {}) });
    return { status: "applied", reason: r.decision === "allow" ? "allowed once" : "denied" };
  };
}

/** Why a routed start may not go ahead (its sign-in changed between pick and start), or null. */
export function admissionRefusal(key: string, atPick: string | null, atStart: string | null): string | null {
  if (atPick === atStart) return null;
  return `${key} changed its sign-in between the pick and the start (${atPick ?? "signed out"} → ${atStart ?? "signed out"}); start again to pick anew`;
}

/** Why `host end <key>` is refused, or null: only a session the host runs can be ended there. */
export function endRefusal(key: string, hostedKeys: readonly string[]): string | null {
  return hostedKeys.includes(key) ? null : `no hosted session ${key}`;
}
