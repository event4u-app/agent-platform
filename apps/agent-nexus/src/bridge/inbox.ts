/**
 * One decision per approval, made by the bridge that owns the session
 * (spec §13.5; v3.2 Phase 2–3). Input from outside the chat view — the CLI,
 * `remote rpc` over SSH — is a request file in that bridge's inbox; the bridge
 * alone decides whether and when it applies and writes an acknowledgement:
 *
 *   `applied`  — an answer: the approval was still open in this bridge and is
 *                now answered. A message: it was sent as the next turn. A
 *                draft: it was handed to the window for its composer, not sent.
 *   `rejected` — already answered (chat card, terminal, another device), not
 *                open in this bridge, or not a valid request.
 *   `expired`  — older than 120 s before the bridge could take it; it is never
 *                applied or delivered late.
 *
 * Three kinds (road-to-one-session-behind-every-door 3.2; clips C7 for the third):
 *
 *   `answer`  — allow-once or deny an open approval by its id. "Always allow"
 *               widens a rule and stays in the chat view: no field here asks
 *               for it, and a planted one is ignored.
 *   `message` — text for the next turn. A chat belongs to its window (OQ-S4,
 *               answered never), so outside text is delivered between turns
 *               only: while a turn runs it waits here, and it expires like an
 *               answer. It is labelled as outside input (`remote`), never as
 *               typed in the window, so it never counts as the owner's words.
 *   `draft`   — text (and clip images, by their blob digest) for the composer
 *               (`clip paste --into`). Never a turn: the bridge writes one
 *               `{bridge: "draft"}` line and the window appends it to what is
 *               typed; the person sends. Not held back by a running turn.
 *               An attachment is a sha256 and a name, never a path: the bridge
 *               builds `<root>/clips/blobs/<sha256>` itself and takes it only
 *               as a regular file reached without a link (`clipBlobPath`).
 *
 * A written request means queued, never done.
 */

import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";

import { inboxVerdict, type DraftAttachment, type InboxAck, type InboxAnswer, type InboxDraft, type InboxItem, type InboxMessage } from "../vendor/agent-core/index.js";
import { confineDir, stillConfined, writeConfined, type ConfinedDir } from "../plain-dir.js";
import { existingConfined, listConfined, readConfinedText, removeConfined } from "../plain-read.js";
import { refuseSecrets } from "../store-guard.js";

// The request and acknowledgement shapes, the 120 s rule, the outside label and
// the bridge's own decision are the session core's (packages/agent-core act.ts,
// step 3.1), kept under this path for their callers; this file is the files.
export {
  bridgeApplier,
  INBOX_MAX_AGE_MS,
  OUTSIDE_INPUT,
  type BridgeSend,
  type DraftAttachment,
  type DraftImage,
  type DraftOut,
  type InboxAck,
  type InboxAnswer,
  type InboxDecision,
  type InboxDraft,
  type InboxItem,
  type InboxMessage,
} from "../vendor/agent-core/index.js";
export const MESSAGE_MAX = 64 * 1024;
export const REASON_MAX = 2_000;
/**
 * The largest request file the bridge reads: a MESSAGE_MAX text in which every
 * character takes six bytes of JSON (`\u0001`), plus room for the other fields.
 * A bigger file is refused unread, whatever its kind.
 */
export const REQUEST_MAX_BYTES = MESSAGE_MAX * 6 + 64 * 1024;
const EXPIRED: InboxAck = { status: "expired", reason: "older than 120 s; not delivered" };
const ACK_KEEP_MS = 10 * 60_000;
const ID = /^[A-Za-z0-9._:-]{1,128}$/;
const NONCE = /^[0-9a-f]{32}$/;
/** At most this many images go with one draft, and a name this long. */
export const DRAFT_ATTACHMENTS_MAX = 10;
const NAME_MAX = 255;

export const inboxDir = (root: string, key: string) => path.join(root, "bridge", "inbox", crypto.createHash("sha256").update(key).digest("hex").slice(0, 32));

const SHA256 = /^[0-9a-f]{64}$/;

/**
 * The stored clip blob of digest `sha256` in this root, or null. The path is
 * built here from the digest, never taken from a request, and taken only when
 * it is a regular file whose real path is exactly `<real root>/clips/blobs/<sha256>`:
 * a link (or a Windows junction) as the blob, as `blobs` or as `clips` points
 * somewhere else and is refused.
 */
export function clipBlobPath(root: string, sha256: string): string | null {
  if (!SHA256.test(sha256)) return null;
  try {
    const want = path.join(fs.realpathSync.native(root), "clips", "blobs", sha256);
    if (!fs.lstatSync(want).isFile()) return null;
    return fs.realpathSync.native(want) === want ? want : null;
  } catch {
    return null;
  }
}

/** The `[{sha256, name}]` of a draft request, or null when any entry is not one. Pure. */
function draftAttachments(v: unknown): DraftAttachment[] | null {
  if (v === undefined) return [];
  if (!Array.isArray(v) || v.length > DRAFT_ATTACHMENTS_MAX) return null;
  const out: DraftAttachment[] = [];
  for (const a of v) {
    if (!a || typeof a.sha256 !== "string" || !SHA256.test(a.sha256) || typeof a.name !== "string" || !a.name || a.name.length > NAME_MAX) return null;
    out.push({ sha256: a.sha256, name: a.name });
  }
  return out;
}

/**
 * The chat's inbox folder with no link anywhere below the root: bridge/,
 * bridge/inbox/ and the chat's folder are each a real folder or created as one.
 * Checked again around the write itself (`writeConfined`), so a parent swapped
 * for a link after this check does not carry the message out of the root.
 */
function confinedInboxDir(root: string, key: string): ConfinedDir {
  fs.mkdirSync(root, { recursive: true, mode: 0o700 });
  const real = fs.realpathSync.native(root);
  const parts = path.relative(real, inboxDir(real, key)).split(path.sep);
  return confineDir(real, parts, (dir) => `${dir} is a symlink; a message is written only inside ${real}`);
}

/** The chat's inbox folder as it stands, never created; null when missing or reached through a link: nothing is read or removed there. */
function existingInboxDir(root: string, key: string): ConfinedDir | null {
  try {
    const real = fs.realpathSync.native(root);
    return existingConfined(real, path.relative(real, inboxDir(real, key)).split(path.sep), (dir) => `${dir} is a symlink; the inbox is read only inside ${real}`);
  } catch {
    return null;
  }
}

/** Every kind goes through the confined folder: a parent swapped for a link after the check does not carry it out of the root. */
function write(root: string, key: string, item: Omit<InboxAnswer, "at"> | Omit<InboxMessage, "at"> | Omit<InboxDraft, "at">, now: Date): string {
  const nonce = crypto.randomBytes(16).toString("hex");
  const body = JSON.stringify({ ...item, at: now.toISOString() });
  writeConfined(confinedInboxDir(root, key), `${nonce}.json`, body, { tmpName: `.${nonce}.tmp` });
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
export function submitMessage(root: string, key: string, m: { text: string; source: string; mode?: "remote" | "mcp" | "voice" }, now: Date = new Date()): string {
  if (!m.text.trim()) throw new Error("nothing to send");
  if (m.text.length > MESSAGE_MAX) throw new Error(`the message is too long (at most ${MESSAGE_MAX} characters)`);
  refuseSecrets("bridge-inbox", m.text);
  return write(root, key, { kind: "message", text: m.text, source: m.source, ...labelOf(m) }, now);
}

/**
 * The label a message is written and read with: `mcp`, `voice`, or nothing for
 * `remote`. Any local process can write this folder, so a request never carries
 * `seen`, and one read with it is read without it.
 */
function labelOf(m: { mode?: unknown }): Pick<InboxMessage, "mode"> {
  if (m.mode === "mcp") return { mode: "mcp" };
  if (m.mode === "voice") return { mode: "voice" };
  return {};
}

/**
 * Queue text and clip images for the composer of the chat that holds `key`
 * (clips C7). Refused before anything is written: nothing in it, text over
 * MESSAGE_MAX, a credential in the text or a name, an attachment whose digest
 * names no blob of `root`. Returns the nonce.
 */
export function submitDraft(root: string, key: string, d: { text: string; attachments?: DraftAttachment[]; source: string }, now: Date = new Date()): string {
  const attachments = draftAttachments(d.attachments ?? []);
  if (attachments === null || attachments.some((a) => !clipBlobPath(root, a.sha256))) throw new Error("an attachment is not a clip image of this store");
  if (!d.text.trim() && !attachments.length) throw new Error("nothing to put in the message");
  if (d.text.length > MESSAGE_MAX) throw new Error(`the text is too long (at most ${MESSAGE_MAX} characters)`);
  // The text sits in a file until the bridge takes it: a credential refuses it, as a message's does.
  if (d.text) refuseSecrets("bridge-inbox", d.text);
  for (const a of attachments) refuseSecrets("bridge-inbox", a.name);
  return write(root, key, { kind: "draft", text: d.text, ...(attachments.length ? { attachments } : {}), source: d.source }, now);
}

/** Remove an acknowledgement once its sender has read it (the way out of the inbox; old ones are swept anyway). */
export function dropAck(root: string, key: string, nonce: string): void {
  if (!NONCE.test(nonce)) return;
  removeConfined(existingInboxDir(root, key), `${nonce}.ack`);
}

export function readAck(root: string, key: string, nonce: string): InboxAck | null {
  if (!NONCE.test(nonce)) return null;
  const c = existingInboxDir(root, key);
  const raw = c && readConfinedText(c, `${nonce}.ack`, 64 * 1024);
  if (!raw) return null;
  try {
    const a = JSON.parse(raw);
    return a && (a.status === "applied" || a.status === "rejected" || a.status === "expired") ? { status: a.status, reason: String(a.reason ?? "") } : null;
  } catch {
    return null;
  }
}

/**
 * Take back a request no bridge has claimed yet; true when it was still waiting,
 * so it is never applied. False once a bridge claimed it (renamed it to
 * `.taken`): that bridge alone answers it, with an acknowledgement.
 */
export function withdrawRequest(root: string, key: string, nonce: string): boolean {
  if (!NONCE.test(nonce)) return false;
  const c = existingInboxDir(root, key);
  if (!c || !stillConfined(c)) return false;
  try {
    // Not removeConfined: a request already claimed is gone from this name, and that must read as false.
    const file = path.join(c.dir, `${nonce}.json`);
    if (!fs.lstatSync(file).isFile()) return false;
    fs.rmSync(file);
    return true;
  } catch {
    return false;
  }
}

/**
 * Withdraw, or learn what the bridge that claimed the request decided:
 * `"withdrawn"` (never applied), the acknowledgement, or null when a claim is
 * still unanswered after `timeoutMs` (the bridge stopped mid-take; outcome unknown).
 * A request a busy bridge put back unclaimed is withdrawn on the next try.
 */
export async function takeBack(root: string, key: string, nonce: string, timeoutMs = 1_000, stepMs = 50): Promise<InboxAck | "withdrawn" | null> {
  for (let t = 0; ; t += stepMs) {
    if (withdrawRequest(root, key, nonce)) return "withdrawn";
    const a = readAck(root, key, nonce);
    if (a) return a;
    if (t >= timeoutMs) return null;
    await new Promise((r) => setTimeout(r, stepMs));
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
    // Size before reading: a planted huge file is refused unread (the caller removes it).
    if (!before.isFile() || before.size > REQUEST_MAX_BYTES) return null;
    fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
    const opened = fs.fstatSync(fd);
    if (!opened.isFile() || opened.ino !== before.ino || opened.dev !== before.dev || opened.size > REQUEST_MAX_BYTES) return null;
    // Exactly the size checked, never more: a file that grows meanwhile is refused.
    const buf = Buffer.alloc(opened.size + 1);
    let len = 0;
    for (let k; len < buf.length && (k = fs.readSync(fd, buf, len, buf.length - len, null)) > 0; ) len += k;
    if (len !== opened.size) return null;
    const o = JSON.parse(buf.toString("utf8", 0, len));
    if (!o || typeof o.at !== "string") return null;
    const source = typeof o.source === "string" ? o.source.slice(0, 20) : "unknown";
    if (o.kind === "draft") {
      const attachments = draftAttachments(o.attachments);
      if (typeof o.text !== "string" || o.text.length > MESSAGE_MAX || attachments === null || (!o.text.trim() && !attachments.length)) return null;
      return { kind: "draft", text: o.text, ...(attachments.length ? { attachments } : {}), source, at: o.at };
    }
    if (o.kind === "message") {
      if (typeof o.text !== "string" || !o.text.trim() || o.text.length > MESSAGE_MAX) return null;
      return { kind: "message", text: o.text, source, at: o.at, ...labelOf(o) };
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
 * Take every waiting request of one bridge, oldest first. A request is claimed
 * first — renamed to `.taken`, which only one party can do — so a sender's
 * withdrawal and this take never both succeed: what was withdrawn is never
 * applied, and what is applied cannot be withdrawn. `apply` is the bridge's own
 * decision: it runs only for a fresh, well-formed request it claimed, its age
 * measured at that moment, and answers the acknowledgement, or null for "not
 * now" (a message while a turn runs), which puts the request back unclaimed
 * until it is taken, withdrawn or expires. Each request is acknowledged exactly
 * once. Old acknowledgements, and claims a stopped bridge left, are swept.
 * Returns how many requests were taken.
 */
export function drainInbox(root: string, key: string, apply: (r: InboxItem) => InboxAck | null, now: number = Date.now()): number {
  // The chat folder as it stands, reached through no link; every step below checks it is still that folder.
  const c = existingInboxDir(root, key);
  if (!c) return 0;
  const dir = c.dir;
  const names = listConfined(c);
  const started = Date.now();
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
    // Swapped for a link since the listing: claim nothing more there.
    if (!stillConfined(c)) return n;
    const file = path.join(dir, f);
    const taken = file.replace(/\.json$/, ".taken");
    try {
      fs.renameSync(file, taken);
    } catch {
      continue; // withdrawn, or another take won
    }
    const r = readRequest(taken);
    // Claimed and read through a folder swapped meanwhile: not ours to answer, left where it is.
    if (!stillConfined(c)) return n;
    // Age at the moment of the decision, not when this drain began.
    const age = r ? now + (Date.now() - started) - Date.parse(r.at) : Infinity;
    const verdict = inboxVerdict(r !== null, age);
    const ack: InboxAck | null = verdict === "invalid" || !r ? { status: "rejected", reason: "not a valid request" } : verdict === "expired" ? EXPIRED : apply(r);
    if (ack === null) {
      // Not now: back to waiting, withdrawable again.
      try {
        if (stillConfined(c)) fs.renameSync(taken, file);
      } catch {
        /* gone */
      }
      continue;
    }
    try {
      writeConfined(c, f.replace(/\.json$/, ".ack"), JSON.stringify(ack));
    } catch {
      // The folder changed while the ack was written: nothing stored behind it, nothing more taken.
      return n;
    }
    removeConfined(c, path.basename(taken));
    n++;
  }
  for (const f of names.filter((x) => x.endsWith(".ack") || x.endsWith(".taken"))) {
    try {
      if (now - fs.lstatSync(path.join(dir, f)).mtimeMs > ACK_KEEP_MS) removeConfined(c, f);
    } catch {
      /* gone */
    }
  }
  return n;
}
