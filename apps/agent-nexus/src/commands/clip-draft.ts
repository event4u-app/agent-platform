/**
 * `agent-nexus clip send <ID|ALIAS> <HOST> --draft <SESSION>` and `agent-nexus clip draft-receive`
 * (docs/contracts/clips.md § "Draft into a session on another machine"). The clip always goes into the
 * other machine's Inbox first (`clip receive`); the draft is a second, separate call that only names that
 * Inbox clip and the session. The other machine decides alone: its own `remote clip-drafts` switch (off by
 * default), its own input lease at typing time, an empty input line only, a bracketed paste, never Enter.
 * Anything uncertain there answers a reason and the clip stays in its Inbox.
 */

import { createHash } from "node:crypto";
import * as os from "node:os";
import type { Readable } from "node:stream";

import type { ClipStore } from "../clips/store.js";
import { pasteText } from "../clips/terminal-text.js";
import type { RemoteSettings } from "../remote.js";
import { farRefusal, INBOX, readFrame, replyOf, SOURCE_APP, sshCall, sshFailure, exitFailure, validHost, type Refusal } from "./clip-remote.js";

export const DRAFT_COMMAND: readonly string[] = Object.freeze(["agent-nexus", "clip", "draft-receive", "--json"]);

/** A hosted session's key, `provider/account/session-id`: nothing a person could mistype into another session's name. */
const SESSION = /^[a-z][a-z0-9-]{0,31}\/[A-Za-z0-9._@+-]{1,64}\/[A-Za-z0-9-]{8,64}$/;
export const validSession = (s: string): boolean => SESSION.test(s);

const DRAFT_FRAME_CAP = 4 * 1024;
const DRAFT_TIMEOUT_MS = 30_000;
const FIELDS = new Set(["v", "clip", "sha256", "session", "from"]);

/** This machine's name as the far session's marker shows it: the host name cut to the host pattern, or a plain word. */
export function senderLabel(hostname: string = os.hostname()): string {
  const name = hostname.split(".")[0]!.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 63);
  return name && validHost(name) ? name : "another-machine";
}

export interface DraftFrame {
  clip: number;
  sha256: string;
  session: string;
  from: string;
}

export function encodeDraftFrame(f: DraftFrame): string {
  return JSON.stringify({ v: 1, clip: f.clip, sha256: f.sha256, session: f.session, from: f.from });
}

const badInput = (message: string): Refusal => ({ ok: false, reason: "bad-input", message: `${message}; nothing was typed` });

/** Strict, like the clip frame: an unknown field, another version or a value outside its pattern refuses it. */
export function decodeDraftFrame(line: string): ({ ok: true } & DraftFrame) | Refusal {
  let f: Record<string, unknown>;
  try {
    f = JSON.parse(line);
  } catch {
    return badInput("the draft did not arrive as one JSON line");
  }
  if (!f || typeof f !== "object" || Array.isArray(f)) return badInput("the draft did not arrive as a JSON object");
  if (f.v !== 1) return badInput("the draft came in a frame version this side does not read");
  if (Object.keys(f).some((k) => !FIELDS.has(k))) return badInput("the draft came with a field this side does not know");
  if (!Number.isSafeInteger(f.clip) || (f.clip as number) < 1) return badInput("the draft names no clip");
  if (typeof f.sha256 !== "string" || !/^[0-9a-f]{64}$/.test(f.sha256)) return badInput("the draft came without the clip's sha-256");
  if (typeof f.session !== "string" || !validSession(f.session)) return badInput("the draft names no session key");
  if (typeof f.from !== "string" || !validHost(f.from) || f.from.length > 63) return badInput("the draft does not say where it came from");
  return { ok: true, clip: f.clip as number, sha256: f.sha256, session: f.session, from: f.from };
}

export type Drafted = { ok: true; host: string; session: string };

export interface DraftOptions {
  host: string;
  frame: DraftFrame;
  /** Tests only: the program and leading args that stand in for `ssh`. */
  ssh?: { command: string; args: string[] };
  timeoutMs?: number;
}

/** The second call: names the Inbox clip and the session; the far side types it or answers why not. */
export async function draftRemote(o: DraftOptions): Promise<Drafted | Refusal> {
  const r = await sshCall({ host: o.host, command: DRAFT_COMMAND, stdin: encodeDraftFrame(o.frame) + "\n", timeoutMs: o.timeoutMs ?? DRAFT_TIMEOUT_MS, stdoutCap: 64 * 1024, ...(o.ssh ? { ssh: o.ssh } : {}) });
  const failed = sshFailure(r, o.host);
  if (failed) return failed;
  const reply = replyOf(r.stdout);
  const refused = farRefusal(reply, o.host);
  if (refused) return refused;
  if (reply && reply.ok === true && r.code === 0) {
    if (reply.session !== o.frame.session) return { ok: false, reason: "bad-reply", message: `${o.host} answered, but not for the session the draft named` };
    return { ok: true, host: o.host, session: o.frame.session };
  }
  return exitFailure(r, o.host);
}

/** What types on the far side; the CLI's is `typeDraft`, a test may hand in its own. */
export type Typist = (session: string, text: string, from: string) => Promise<{ ok: true } | Refusal>;

export interface ServeDraftOptions {
  /** Read at the start and again once the frame is in: pass `liveRemote()`. */
  remote: RemoteSettings;
  open: () => ClipStore | null;
  type: Typist;
}

const OFF_REMOTE: Refusal = { ok: false, reason: "off", message: "clips over SSH are off on this machine; turn them on there with `agent-nexus remote clips on`" };
const OFF_DRAFTS: Refusal = { ok: false, reason: "drafts-off", message: "drafts from paired machines are off on this machine; the clip is in its Inbox (turn drafts on there with `agent-nexus remote clip-drafts on`)" };
const OFF_CLIPS: Refusal = { ok: false, reason: "off", message: "clips are off on this machine; turn them on there with `agent-nexus clip on`" };
const NOT_FOUND: Refusal = { ok: false, reason: "not-found", message: "no clip received over SSH in the Inbox here matches the draft; nothing was typed" };

/** The far side: checks the switches, the clip (in Inbox, from `remote:ssh`, same bytes), then hands it to `type`. */
export async function serveDraft(input: Readable, o: ServeDraftOptions): Promise<{ ok: true; session: string } | Refusal> {
  if (!o.remote.clips) return OFF_REMOTE;
  if (!o.remote.clipDrafts) return OFF_DRAFTS;
  const store = o.open();
  if (!store || !store.settings.get().on) return OFF_CLIPS;
  const line = await readFrame(input, DRAFT_FRAME_CAP);
  if (typeof line !== "string") return line;
  const f = decodeDraftFrame(line);
  if (!f.ok) return f;
  // Read again once the frame is in: a switch turned off meanwhile types nothing.
  if (!o.remote.clips) return OFF_REMOTE;
  if (!o.remote.clipDrafts) return OFF_DRAFTS;
  const clip = store.get(f.clip);
  const inbox = store.listCollections().find((c) => c.name === INBOX)?.id;
  // Only a clip that came over ssh into the Inbox, with the bytes the sender sent: never any other clip here.
  if (!clip || clip.kind !== "text" || clip.sourceApp !== SOURCE_APP || inbox === undefined || !store.inCollection(inbox, clip.id)) return NOT_FOUND;
  if (createHash("sha256").update(Buffer.from(clip.text ?? "", "utf8")).digest("hex") !== f.sha256) return NOT_FOUND;
  const text = clip.text ?? "";
  const out = store.checkOutgoing(pasteText(text));
  if (!out.ok) return { ok: false, reason: "secret", message: "the clip looks like it holds a credential now; it stays in the Inbox, nothing was typed", categories: out.categories };
  const typed = await o.type(f.session, text, f.from);
  if (!typed.ok) return typed;
  // Typed already: whatever fails from here on must not turn into a refusal, or a retry types it twice.
  try {
    store.markUsed(clip.id);
  } catch {
    /* the use count is a nicety */
  }
  return { ok: true, session: f.session };
}

/**
 * Types into a hosted session on this machine: never into a chat (its window alone knows whether its
 * message box is empty), only as the input-lease holder taken now, only into an empty input line, as one
 * bracketed paste, never Enter. Marks the window with where the draft came from and when.
 */
export const typeDraft = (root: string): Typist => async (session, text, from) => {
  const { InputLeases, LeaseHeld, NotHolder, TypeFailed } = await import("../host/lease.js");
  const { TmuxHost } = await import("../host/tmux-host.js");
  const { holdsChat } = await import("../vendor/agent-core/index.js");
  const { picksAnOption } = await import("./send.js");
  const leases = new InputLeases(root);
  const tail = "; the clip is in the Inbox there, nothing was typed";
  if (picksAnOption(pasteText(text))) return { ok: false, reason: "choice", message: `the clip alone could pick an option if a menu opens in ${session}${tail}` };
  const lease = leases.read(session);
  const chatOpen: Refusal = { ok: false, reason: "chat-open", message: `${session} is open in a chat in the window; whether its message box is empty cannot be told from here${tail}` };
  if (lease && holdsChat(lease, leases.stale(lease))) return chatOpen;
  const notHosted: Refusal = { ok: false, reason: "not-hosted", message: `${session} is not a session Agent Nexus hosts on this machine${tail}` };
  if (!TmuxHost.available()) return notHosted;
  const host = new TmuxHost(root);
  let window: string | null = null;
  try {
    window = host.windowOf(session);
  } catch {
    window = null;
  }
  if (!window) return notHosted;
  // Parked for the chat view: the window shows a notice, and a bridge lease that is gone or stale says nothing.
  if (host.list().find((r) => r.key === session)?.parked) return chatOpen;
  const holder = { id: `remote-draft-${process.pid}`, pid: process.pid, kind: "remote" };
  try {
    leases.acquire(session, holder);
  } catch (err) {
    if (err instanceof LeaseHeld) return { ok: false, reason: "lease-held", message: `${session} is being typed into by ${err.lease.holder.kind}${tail}` };
    throw err;
  }
  try {
    leases.paste(host, session, holder, text, { emptyInput: true });
  } catch (err) {
    if (err instanceof NotHolder) return { ok: false, reason: "lease-held", message: `${session} was taken over while the draft waited${tail}` };
    if (err instanceof TypeFailed) {
      const reason = err.code === "failed" ? "paste-failed" : err.code;
      return { ok: false, reason, message: `${err.message.replace(/^nothing was sent: /, "")}${tail}` };
    }
    throw err;
  } finally {
    leases.release(session, holder);
  }
  const mark = `draft from ${from} at ${new Date().toISOString()}, not sent`;
  // Typed already: a marker that fails must not turn into a refusal, or a retry types it twice.
  try {
    host.run(["set-option", "-w", "-t", window, "@nexus-draft", mark]);
    // Shown to whoever watches the window now; with nobody attached, tmux has no client to show it on.
    host.run(["display-message", "-d", "8000", "-t", window, mark]);
  } catch {
    /* tmux went away after the paste */
  }
  return { ok: true };
};

/** `clip draft-receive`: what `ssh <host> agent-nexus clip draft-receive --json` runs on this side. */
export async function clipDraftReceive(open: () => ClipStore | null, remote: RemoteSettings, root: string): Promise<{ body: Record<string, unknown>; human: string; code: number }> {
  let store: ClipStore | null = null;
  try {
    const r = await serveDraft(process.stdin, { remote, open: () => (store = open()), type: typeDraft(root) });
    if (!r.ok) return { body: { v: 1, ok: false, reason: r.reason, message: r.message, ...(r.categories ? { categories: r.categories } : {}) }, human: r.message, code: 2 };
    return { body: { v: 1, ok: true, session: r.session }, human: `Put the clip into ${r.session}, not sent.`, code: 0 };
  } finally {
    (store as ClipStore | null)?.close();
  }
}
