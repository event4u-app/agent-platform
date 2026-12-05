/**
 * One decision per approval, made by the bridge that owns the session
 * (spec §13.5; v3.2 Phase 2–3). Input from outside the chat view — the CLI,
 * `remote rpc` over SSH — is a request file in that bridge's inbox; the bridge
 * alone decides whether and when it applies and writes an acknowledgement:
 *
 *   `applied`  — an answer: the approval was still open in this bridge and is
 *                now answered. A message: it was sent as the next turn.
 *   `rejected` — already answered (chat card, terminal, another device), not
 *                open in this bridge, or not a valid request.
 *   `expired`  — older than 120 s before the bridge could take it; it is never
 *                applied or delivered late.
 *
 * Two kinds (road-to-one-session-behind-every-door 3.2):
 *
 *   `answer`  — allow-once or deny an open approval by its id. "Always allow"
 *               widens a rule and stays in the chat view: no field here asks
 *               for it, and a planted one is ignored.
 *   `message` — text for the next turn. A chat belongs to its window (OQ-S4,
 *               answered never), so outside text is delivered between turns
 *               only: while a turn runs it waits here, and it expires like an
 *               answer. It is labelled as outside input (`remote`), never as
 *               typed in the window, so it never counts as the owner's words.
 *
 * A written request means queued, never done.
 */

import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";

import type { TurnInput } from "../approvals.js";
import { refuseSecrets } from "../store-guard.js";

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
}

export type InboxItem = InboxAnswer | InboxMessage;

export interface InboxAck {
  status: "applied" | "rejected" | "expired";
  reason: string;
}

/** A request older than this is refused, never applied late. */
export const INBOX_MAX_AGE_MS = 120_000;
/** What a message from outside the window is labelled as on its turn (harness 8.4): not the owner's typed words. */
export const OUTSIDE_INPUT: TurnInput = { mode: "remote", seen: false };
export const MESSAGE_MAX = 64 * 1024;
export const REASON_MAX = 2_000;
const EXPIRED: InboxAck = { status: "expired", reason: "older than 120 s; not delivered" };
const ACK_KEEP_MS = 10 * 60_000;
const ID = /^[A-Za-z0-9._:-]{1,128}$/;
const NONCE = /^[0-9a-f]{32}$/;

export const inboxDir = (root: string, key: string) => path.join(root, "bridge", "inbox", crypto.createHash("sha256").update(key).digest("hex").slice(0, 32));

function write(root: string, key: string, item: Omit<InboxAnswer, "at"> | Omit<InboxMessage, "at">, now: Date): string {
  const dir = inboxDir(root, key);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const nonce = crypto.randomBytes(16).toString("hex");
  const tmp = path.join(dir, `.${nonce}.tmp`);
  fs.writeFileSync(tmp, JSON.stringify({ ...item, at: now.toISOString() }), { mode: 0o600, flag: "wx" });
  fs.renameSync(tmp, path.join(dir, `${nonce}.json`));
  return nonce;
}

/** Queue an answer for the bridge of `key`. Returns the nonce its acknowledgement is filed under. */
export function submitAnswer(root: string, key: string, r: Omit<InboxAnswer, "at" | "kind">, now: Date = new Date()): string {
  if (!ID.test(r.approvalId)) throw new Error("not a valid approval id");
  if (r.decision !== "allow" && r.decision !== "deny") throw new Error("decision is allow or deny");
  if (r.reason !== undefined && r.reason.length > REASON_MAX) throw new Error(`the reason is too long (at most ${REASON_MAX} characters)`);
  // A reason is a person's text going to a file: a credential refuses it.
  if (r.reason) refuseSecrets("bridge-inbox", r.reason);
  return write(root, key, { kind: "answer", approvalId: r.approvalId, decision: r.decision, ...(r.reason ? { reason: r.reason } : {}), source: r.source }, now);
}

/** Queue a message for the next turn of the chat that holds `key`. Returns the nonce. */
export function submitMessage(root: string, key: string, m: { text: string; source: string }, now: Date = new Date()): string {
  if (!m.text.trim()) throw new Error("nothing to send");
  if (m.text.length > MESSAGE_MAX) throw new Error(`the message is too long (at most ${MESSAGE_MAX} characters)`);
  refuseSecrets("bridge-inbox", m.text);
  return write(root, key, { kind: "message", text: m.text, source: m.source }, now);
}

export function readAck(root: string, key: string, nonce: string): InboxAck | null {
  if (!NONCE.test(nonce)) return null;
  try {
    const a = JSON.parse(fs.readFileSync(path.join(inboxDir(root, key), `${nonce}.ack`), "utf8"));
    return a && (a.status === "applied" || a.status === "rejected" || a.status === "expired") ? { status: a.status, reason: String(a.reason ?? "") } : null;
  } catch {
    return null;
  }
}

/** Take back a request no bridge has taken yet; true when it was still waiting (so it is never applied late). */
export function withdrawRequest(root: string, key: string, nonce: string): boolean {
  if (!NONCE.test(nonce)) return false;
  try {
    fs.rmSync(path.join(inboxDir(root, key), `${nonce}.json`));
    return true;
  } catch {
    return false;
  }
}

/** Wait for the bridge's answer to one request; null when no bridge took it in time. */
export async function waitAck(root: string, key: string, nonce: string, timeoutMs = 5_000, stepMs = 100): Promise<InboxAck | null> {
  for (let t = 0; t <= timeoutMs; t += stepMs) {
    const a = readAck(root, key, nonce);
    if (a) return a;
    await new Promise((r) => setTimeout(r, stepMs));
  }
  return null;
}

function readRequest(file: string): InboxItem | null {
  let fd: number | null = null;
  try {
    // Windows has no O_NOFOLLOW: refuse a link by lstat, then make sure the
    // file opened is the one that was checked.
    const before = fs.lstatSync(file);
    if (!before.isFile()) return null;
    fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
    const opened = fs.fstatSync(fd);
    if (!opened.isFile() || opened.ino !== before.ino || opened.dev !== before.dev) return null;
    const o = JSON.parse(fs.readFileSync(fd, "utf8"));
    if (!o || typeof o.at !== "string") return null;
    const source = typeof o.source === "string" ? o.source.slice(0, 20) : "unknown";
    if (o.kind === "message") {
      if (typeof o.text !== "string" || !o.text.trim() || o.text.length > MESSAGE_MAX) return null;
      return { kind: "message", text: o.text, source, at: o.at };
    }
    // No kind: a request written before kinds existed, an answer.
    if ((o.kind !== undefined && o.kind !== "answer") || !ID.test(o.approvalId) || (o.decision !== "allow" && o.decision !== "deny")) return null;
    const reason = typeof o.reason === "string" && o.reason ? o.reason.slice(0, REASON_MAX) : undefined;
    return { kind: "answer", approvalId: o.approvalId, decision: o.decision, ...(reason ? { reason } : {}), source, at: o.at };
  } catch {
    return null;
  } finally {
    if (fd !== null) fs.closeSync(fd);
  }
}

/**
 * Take every waiting request of one bridge, oldest first. `apply` is the
 * bridge's own decision: it runs only for a fresh, well-formed request and
 * answers its acknowledgement, or null for "not now" (a message while a turn
 * runs), which leaves the request waiting until it is taken or expires. Each
 * request is removed and acknowledged exactly once. Old acknowledgements are
 * swept. Returns how many requests were taken.
 */
export function drainInbox(root: string, key: string, apply: (r: InboxItem) => InboxAck | null, now: number = Date.now()): number {
  const dir = inboxDir(root, key);
  let names: string[];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return 0;
  }
  let n = 0;
  const reqs = names
    .filter((f) => /^[0-9a-f]{32}\.json$/.test(f))
    .flatMap((f) => {
      try {
        return [{ f, at: fs.lstatSync(path.join(dir, f)).mtimeMs }];
      } catch {
        return [];
      }
    })
    .sort((a, b) => a.at - b.at);
  for (const { f } of reqs) {
    const file = path.join(dir, f);
    const r = readRequest(file);
    const age = r ? now - Date.parse(r.at) : Infinity;
    const ack: InboxAck | null = !r ? { status: "rejected", reason: "not a valid request" } : !(age >= -5_000) || Number.isNaN(age) ? { status: "rejected", reason: "not a valid request" } : age > INBOX_MAX_AGE_MS ? EXPIRED : apply(r);
    if (ack === null) continue;
    fs.rmSync(file, { force: true });
    fs.writeFileSync(path.join(dir, f.replace(/\.json$/, ".ack")), JSON.stringify(ack), { mode: 0o600 });
    n++;
  }
  for (const f of names.filter((x) => x.endsWith(".ack"))) {
    const file = path.join(dir, f);
    try {
      if (now - fs.lstatSync(file).mtimeMs > ACK_KEEP_MS) fs.rmSync(file, { force: true });
    } catch {
      /* gone */
    }
  }
  return n;
}

/** What the inbox hands the bridge: the chat's own commands, never "always". */
export type BridgeSend = { cmd: "approve"; id: string } | { cmd: "deny"; id: string; message?: string } | { cmd: "send"; text: string; input: TurnInput };

/**
 * The bridge's half: answer through `send` only what is open in it right now;
 * deliver a message only between turns (`busy` false). Allow is always once.
 */
export function bridgeApplier(open: () => readonly string[], send: (c: BridgeSend) => void, busy: () => boolean = () => false): (r: InboxItem) => InboxAck | null {
  return (r) => {
    if (r.kind === "message") {
      if (busy()) return null;
      send({ cmd: "send", text: r.text, input: OUTSIDE_INPUT });
      return { status: "applied", reason: "delivered" };
    }
    if (!open().includes(r.approvalId)) return { status: "rejected", reason: "not open in this chat (already answered?)" };
    send(r.decision === "allow" ? { cmd: "approve", id: r.approvalId } : { cmd: "deny", id: r.approvalId, ...(r.reason ? { message: r.reason } : {}) });
    return { status: "applied", reason: r.decision === "allow" ? "allowed once" : "denied" };
  };
}
