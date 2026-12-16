/**
 * `agent-nexus clip send <ID|ALIAS> <HOST>` and `agent-nexus clip receive`
 * (docs/contracts/clips.md § "To another machine"). The sender runs the owner's
 * own `ssh`, which runs `agent-nexus clip receive --json` on the other side; the
 * clip travels on stdin as one JSON line, never on argv. Nothing listens.
 */

import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import type { Readable } from "node:stream";

import { checkTexts, fileTexts, uncheckedMessage } from "../clips/guard.js";
import { MAX_FILE_BYTES, MAX_TEXT_BYTES, type Clip, type ClipKind, type ClipStore, type RecognitionBudget } from "../clips/store.js";
import { liveRemote, type RemoteSettings } from "../remote.js";
import { guardWrite, requireGuard } from "../vendor/secret-guard/index.js";

/** No leading `-` (ssh would read it as an option) and none of a shell's or a URL's characters. */
const HOST = /^[A-Za-z0-9][A-Za-z0-9._@:-]{0,253}$/;
export const validHost = (h: string): boolean => HOST.test(h);

export const RECEIVE_COMMAND: readonly string[] = Object.freeze(["agent-nexus", "clip", "receive", "--json"]);

/** BatchMode: a password or host-key prompt would wait for a person who is not there. `command` is fixed by the caller. */
export function sshArgs(host: string, command: readonly string[] = RECEIVE_COMMAND, options: readonly string[] = []): string[] {
  if (!validHost(host)) throw new Error(`not a host: ${JSON.stringify(host.slice(0, 80))}`);
  return ["-o", "BatchMode=yes", "-o", "ConnectTimeout=15", ...options.flatMap((o) => ["-o", o]), "--", host, ...command];
}

/** What one `ssh` call gave back. `stdout` is its last `stdoutCap` bytes at most; `overflow`: so much more came that the call was ended. */
export interface SshRun {
  code: number | null;
  stdout: string;
  stderr: string;
  error?: NodeJS.ErrnoException;
  timedOut: boolean;
  overflow: boolean;
}

export interface SshCall {
  host: string;
  command: readonly string[];
  stdin: string;
  timeoutMs: number;
  /** The stdout tail kept: the reply is the last line, so earlier output (a login banner) is dropped first. */
  stdoutCap: number;
  /** Tests only: the program and leading args that stand in for `ssh`. */
  ssh?: { command: string; args: string[] };
  /** The PATH `ssh` is looked up on; default this process's. */
  path?: string;
  /** More `-o` options, from a fixed list in the caller (never from a person or the far side). */
  options?: readonly string[];
}

/** Output past the kept tail that is still read before the call counts as runaway and is ended. */
export const STDOUT_RUNAWAY = 4 * 1024 * 1024;

/** Runs the owner's `ssh` from PATH with an argument list (no shell); stdin is written and closed. */
export function sshCall(c: SshCall): Promise<SshRun> {
  const command = c.ssh?.command ?? "ssh";
  const argv = [...(c.ssh?.args ?? []), ...sshArgs(c.host, c.command, c.options)];
  return new Promise((resolve) => {
    const out: Buffer[] = [];
    let kept = 0;
    let total = 0;
    let stderr = "";
    let timedOut = false;
    let overflow = false;
    let done = false;
    const env = c.path === undefined ? undefined : { ...process.env, PATH: c.path };
    const child = spawn(command, argv, { stdio: ["pipe", "pipe", "pipe"], windowsHide: true, ...(env ? { env } : {}) });
    const finish = (v: { code: number | null; error?: NodeJS.ErrnoException }) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      let tail = Buffer.concat(out);
      // A trimmed head can start inside a line; that partial line is never the reply.
      if (total > kept) tail = tail.subarray(tail.indexOf(0x0a) + 1);
      resolve({ ...v, stdout: tail.toString("utf8"), stderr, timedOut, overflow });
    };
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
      // A helper ssh started (a ProxyCommand) can outlive it and keep these pipes open: close this side's ends,
      // so `close` comes and nothing here holds the process.
      child.stdout.destroy();
      child.stderr.destroy();
      child.stdin.destroy();
    }, c.timeoutMs);
    child.stdout.on("data", (d: Buffer) => {
      if (overflow) return;
      total += d.length;
      if (total > c.stdoutCap + STDOUT_RUNAWAY) {
        overflow = true;
        child.kill("SIGKILL");
        return;
      }
      out.push(d);
      kept += d.length;
      while (kept > c.stdoutCap) {
        const head = out[0]!;
        const drop = Math.min(head.length, kept - c.stdoutCap);
        if (drop === head.length) out.shift();
        else out[0] = head.subarray(drop);
        kept -= drop;
      }
    });
    child.stderr.on("data", (d) => {
      if (stderr.length < 16 * 1024) stderr += String(d);
    });
    // A receiver that refuses before reading closes the pipe; its answer still decides.
    child.stdin.on("error", () => {});
    child.on("error", (error) => finish({ code: null, error }));
    child.on("close", (code) => finish({ code }));
    child.stdin.end(c.stdin);
  });
}

/** The refusal for a call that never got a readable answer, or undefined when the answer decides. */
export function sshFailure(r: SshRun, host: string): Refusal | undefined {
  if (r.error) {
    if (r.error.code === "ENOENT") return { ok: false, reason: "no-ssh", message: "ssh was not found on PATH; install OpenSSH's client" };
    return { ok: false, reason: "ssh-failed", message: `ssh could not be started (${r.error.code ?? "error"})` };
  }
  if (r.overflow) return { ok: false, reason: "too-large", message: `${host} answered with more than this side reads; nothing of it was kept` };
  if (r.timedOut) return { ok: false, reason: "timeout", message: `${host} did not answer in time` };
  return undefined;
}

/** A refusal the far side answered, with the host in front; undefined when it did not refuse. */
export function farRefusal(reply: Record<string, unknown> | undefined, host: string): Refusal | undefined {
  if (!reply || reply.ok !== false) return undefined;
  const reason = typeof reply.reason === "string" && /^[a-z-]{1,40}$/.test(reply.reason) ? reply.reason : "refused";
  return { ok: false, reason, message: `${host}: ${typeof reply.message === "string" ? oneLine(reply.message) : "refused"}` };
}

/** The refusal for an exit that carried no answer: ssh's own failure, or no agent-nexus on the far PATH. */
export function exitFailure(r: SshRun, host: string): Refusal {
  if (r.code === 255) return { ok: false, reason: "ssh-failed", message: `ssh to ${host} failed${r.stderr.trim() ? `: ${oneLine(r.stderr.trim().split(/\r?\n/).at(-1)!)}` : ""}` };
  if (r.code === 127) return { ok: false, reason: "no-receiver", message: `agent-nexus was not found on ${host}'s PATH for a command run over ssh` };
  return { ok: false, reason: "bad-reply", message: `${host} gave no answer agent-nexus reads (exit ${r.code ?? "none"}); is agent-nexus there current?` };
}

export const INBOX = "Inbox";
export const SOURCE_APP = "remote:ssh";
const KINDS: readonly ClipKind[] = ["text", "file", "image"];
const MAX_NAME = 255;
const MAX_MIME = 100;
const b64len = (n: number) => Math.ceil(n / 3) * 4;
/** The largest clip in base64 plus room for the other fields: a longer line is refused unread. */
export const FRAME_CAP = b64len(Math.max(MAX_FILE_BYTES, MAX_TEXT_BYTES)) + 8 * 1024;
const DEFAULT_TIMEOUT_MS = 120_000;

const sha256 = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");

export interface Outgoing {
  kind: ClipKind;
  bytes: Uint8Array;
  name?: string;
  mime?: string;
}

/** One line, no line break. */
export function encodeFrame(c: Outgoing): string {
  return JSON.stringify({ v: 1, kind: c.kind, ...(c.name ? { name: c.name } : {}), ...(c.mime ? { mime: c.mime } : {}), sha256: sha256(c.bytes), data: Buffer.from(c.bytes).toString("base64") });
}

export type Refusal = { ok: false; reason: string; message: string; categories?: string[] };
export type Decoded = { ok: true; kind: ClipKind; bytes: Uint8Array; name?: string; mime?: string } | Refusal;

const badInput = (message: string): Refusal => ({ ok: false, reason: "bad-input", message: `${message}; nothing was saved` });
/** One character class, no repeated group: a regex group per 4 characters overflows V8's stack on a large clip. */
const BASE64_CHARS = /^[A-Za-z0-9+/]*={0,2}$/;
/** Canonical, padded base64 only, checked by length, one class test and a re-encode; the bytes, or undefined. */
export function base64Bytes(data: string): Uint8Array | undefined {
  if (data.length % 4 !== 0 || !BASE64_CHARS.test(data)) return undefined;
  const bytes = Buffer.from(data, "base64");
  return bytes.toString("base64") === data ? new Uint8Array(bytes) : undefined;
}
const FIELDS = new Set(["v", "kind", "name", "mime", "sha256", "data"]);
const strictUtf8 = new TextDecoder("utf-8", { fatal: true });

/** Strict: any field it does not know, a bad encoding or a hash that does not match refuses the frame. */
export function decodeFrame(line: string): Decoded {
  let f: Record<string, unknown>;
  try {
    f = JSON.parse(line);
  } catch {
    return badInput("the clip did not arrive as one JSON line");
  }
  if (!f || typeof f !== "object" || Array.isArray(f)) return badInput("the clip did not arrive as a JSON object");
  if (f.v !== 1) return badInput("the clip came in a frame version this side does not read");
  if (Object.keys(f).some((k) => !FIELDS.has(k))) return badInput("the clip came with a field this side does not know");
  if (typeof f.kind !== "string" || !KINDS.includes(f.kind as ClipKind)) return badInput("the clip's kind is not text, file or image");
  if (f.name !== undefined && (typeof f.name !== "string" || f.name.length > 4 * MAX_NAME)) return badInput("the clip's name is not a short string");
  if (f.mime !== undefined && (typeof f.mime !== "string" || f.mime.length > MAX_MIME)) return badInput("the clip's type is not a short string");
  if (typeof f.sha256 !== "string" || !/^[0-9a-f]{64}$/.test(f.sha256)) return badInput("the clip came without its sha-256");
  const bytes = typeof f.data === "string" ? base64Bytes(f.data) : undefined;
  if (!bytes) return badInput("the clip's bytes are not base64");
  if (sha256(bytes) !== f.sha256) return badInput("the clip's bytes do not match its sha-256");
  if (f.kind === "text") {
    try {
      strictUtf8.decode(bytes);
    } catch {
      return badInput("the text clip is not UTF-8");
    }
  }
  return { ok: true, kind: f.kind as ClipKind, bytes, ...(f.name !== undefined ? { name: f.name as string } : {}), ...(f.mime !== undefined ? { mime: f.mime as string } : {}) };
}

/** The sender's name is a claim: only its last path part, without control characters, at most 255. */
export function safeName(name: string | undefined): string | undefined {
  if (typeof name !== "string") return undefined;
  const base = (name.split(/[\\/]/).at(-1) ?? "").replace(/[\u0000-\u001f\u007f-\u009f]/g, "").trim();
  if (!base || base === "." || base === "..") return undefined;
  return base.slice(0, MAX_NAME);
}

/** `collection` only when the receiver says the clip is in Inbox; a peer's other strings are never kept. */
export type Sent = { ok: true; host: string; clip: number; remote: { id: number; kind: ClipKind; bytes: number; sha256: string; collection?: typeof INBOX } };

export interface SendOptions {
  store: ClipStore;
  clip: Clip;
  host: string;
  remote: RemoteSettings;
  /** Tests only: the program and leading args that stand in for `ssh`. */
  ssh?: { command: string; args: string[] };
  timeoutMs?: number;
  /** `--yes`: a picture text recognition did not check may go (one it reads a credential in never goes). */
  confirmUnchecked?: boolean;
}

export interface OutgoingOptions {
  /** A picture text recognition did not check goes anyway: the person looked at it and said so (`--yes`). */
  confirmUnchecked?: boolean;
  /** The command that confirms, named in the refusal. */
  confirm?: string;
  /** Text recognition at send time runs within this budget (a sync); past it the recorded check decides. */
  budget?: RecognitionBudget;
}

export function outgoing(store: ClipStore, clip: Clip, opts: OutgoingOptions = {}): Outgoing | Refusal {
  const bytes = clip.kind === "text" ? new Uint8Array(Buffer.from(clip.text ?? "", "utf8")) : store.readBlob(clip.sha!);
  const cap = clip.kind === "text" ? MAX_TEXT_BYTES : MAX_FILE_BYTES;
  if (bytes.length > cap) return { ok: false, reason: "too-large", message: `clip ${clip.id} is over the ${cap}-byte limit; nothing was sent` };
  // Checked again before it leaves: the store's guard ran at add time, and its rules may have grown since.
  const texts = clip.kind === "text" ? [clip.text ?? ""] : fileTexts(bytes);
  if (clip.name) texts.push(clip.name);
  if (clip.mime) texts.push(clip.mime);
  const checked = checkTexts(requireGuard(guardWrite), texts);
  if (!checked.ok) return { ok: false, reason: "secret", message: checked.message.replace("Nothing was saved", "Nothing was sent"), categories: checked.categories };
  // Text in pictures (C4, step 7.5): read again now when a recognizer is here; a credential never leaves, not even
  // with the confirm; a picture nothing could read leaves only with it.
  const pic = store.pictureCheck(clip, bytes, opts.budget ? { budget: opts.budget } : {});
  if (pic.picture && pic.state === "secret") return { ok: false, reason: "secret", message: pic.message.replace("Nothing was saved", "Nothing was sent"), categories: pic.categories };
  if (pic.picture && pic.state === "unchecked" && !opts.confirmUnchecked)
    return { ok: false, reason: "unchecked-image", message: uncheckedMessage(`clip ${clip.id}`, opts.confirm ?? `agent-nexus clip send ${clip.id} <HOST> --yes`) };
  return { kind: clip.kind, bytes, ...(clip.name ? { name: clip.name } : {}), ...(clip.mime ? { mime: clip.mime } : {}) };
}

/** The receiver's answer: the last stdout line that is a `{v:1, ok}` object (a login script may print before it). */
export function replyOf(stdout: string): Record<string, unknown> | undefined {
  const lines = stdout.split(/\r?\n/).filter((l) => l.trim());
  for (let i = lines.length - 1; i >= 0; i--) {
    try {
      const j = JSON.parse(lines[i]!);
      if (j && typeof j === "object" && j.v === 1 && typeof j.ok === "boolean") return j;
    } catch {
      /* not the reply */
    }
  }
  return undefined;
}

const oneLine = (s: string) => s.replace(/[\u0000-\u001f\u007f-\u009f]+/g, " ").trim().slice(0, 200);

/** What refuses a send before the clip is even looked up. */
function precheck(host: string, remote: RemoteSettings): Refusal | undefined {
  if (!remote.clips) return { ok: false, reason: "off", message: "sending clips over SSH is off; turn it on with `agent-nexus remote clips on` (the receiving machine needs it on too)" };
  if (!validHost(host)) return { ok: false, reason: "bad-host", message: "a host is a name from your ssh config or user@host: letters, digits, '.', '_', '@', ':' or '-', not starting with '-'" };
  return undefined;
}

export async function sendClip(o: SendOptions): Promise<Sent | Refusal> {
  const pre = precheck(o.host, o.remote);
  if (pre) return pre;
  const out = outgoing(o.store, o.clip, { confirmUnchecked: o.confirmUnchecked === true, confirm: `agent-nexus clip send ${o.clip.id} ${o.host} --yes` });
  if ("ok" in out) return out;
  const frame = encodeFrame(out) + "\n";
  const timeoutMs = o.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  // Read again right before dialing: `remote clips off` while the clip was prepared stops it here.
  if (!o.remote.clips) return precheck(o.host, o.remote)!;
  const r = await sshCall({ host: o.host, command: RECEIVE_COMMAND, stdin: frame, timeoutMs, stdoutCap: 64 * 1024, ...(o.ssh ? { ssh: o.ssh } : {}) });

  const where = o.host;
  if (r.timedOut && !r.error) return { ok: false, reason: "timeout", message: `${where} did not answer within ${Math.round(timeoutMs / 1000)} s; the clip may have arrived, check \`agent-nexus clip list --collection ${INBOX}\` there` };
  const failed = sshFailure(r, where);
  if (failed) return failed;
  const reply = replyOf(r.stdout);
  const refused = farRefusal(reply, where);
  if (refused) return refused;
  if (reply && reply.ok === true && r.code === 0) {
    const want = sha256(out.bytes);
    const id = reply.id;
    if (reply.sha256 !== want || !Number.isSafeInteger(id) || (id as number) < 1 || reply.kind !== out.kind || reply.bytes !== out.bytes.length)
      return { ok: false, reason: "bad-reply", message: `${where} answered, but not with the clip that was sent` };
    return { ok: true, host: where, clip: o.clip.id, remote: { id: id as number, kind: out.kind, bytes: out.bytes.length, sha256: want, ...(reply.collection === INBOX ? { collection: INBOX } : {}) } };
  }
  return exitFailure(r, where);
}

/** `collection` only when the clip really is in Inbox. */
export type Received = { ok: true; id: number; kind: ClipKind; bytes: number; sha256: string; collection?: typeof INBOX };

/** One line from `input` (or all of it when no line break comes), refused once it passes the cap. */
export async function readFrame(input: Readable, cap: number): Promise<string | Refusal> {
  const parts: Buffer[] = [];
  let total = 0;
  for await (const chunk of input) {
    const b = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string);
    const nl = b.indexOf(0x0a);
    const piece = nl >= 0 ? b.subarray(0, nl) : b;
    total += piece.length;
    if (total > cap + 1) {
      input.destroy();
      return { ok: false, reason: "too-large", message: `the clip is over the ${cap}-byte frame limit; nothing was saved` };
    }
    parts.push(piece);
    if (nl >= 0) {
      input.destroy();
      break;
    }
  }
  let line = Buffer.concat(parts);
  if (line.length > 0 && line[line.length - 1] === 0x0d) line = line.subarray(0, line.length - 1);
  try {
    return strictUtf8.decode(line);
  } catch {
    return badInput("the message is not UTF-8");
  }
}

export interface ReceiveOptions {
  /** Read at the start and again once the frame is in, right before the add: pass `liveRemote()` to see a switch turned off meanwhile. */
  remote: RemoteSettings;
  /** The store without creating it; null while clips were never turned on. */
  open: () => ClipStore | null;
}

const OFF_REMOTE: Refusal = { ok: false, reason: "off", message: "receiving clips over SSH is off on this machine; turn it on there with `agent-nexus remote clips on`" };
const OFF_CLIPS: Refusal = { ok: false, reason: "off", message: "clips are off on this machine; turn them on there with `agent-nexus clip on`" };

/** Reads one frame and keeps it through the store's own guard, into the Inbox. Never runs anything else. */
export async function receiveClip(input: Readable, o: ReceiveOptions): Promise<Received | Refusal> {
  if (!o.remote.clips) return OFF_REMOTE;
  const store = o.open();
  if (!store || !store.settings.get().on) return OFF_CLIPS;
  const line = await readFrame(input, FRAME_CAP);
  if (typeof line !== "string") return line;
  const d = decodeFrame(line);
  if (!d.ok) return d;
  // Read again once the frame is in: `remote clips off` or `clip off` meanwhile saves nothing.
  if (!o.remote.clips) return OFF_REMOTE;
  if (!store.settings.get().on) return OFF_CLIPS;
  const name = safeName(d.name);
  const meta = { ...(name ? { name } : {}), ...(d.mime ? { mime: d.mime } : {}), sourceApp: SOURCE_APP };
  const r = d.kind === "text" ? store.add({ kind: "text", text: Buffer.from(d.bytes).toString("utf8"), ...meta }) : store.add({ kind: d.kind, file: d.bytes, ...meta });
  if (!r.ok) return { ok: false, reason: r.reason, message: r.message, ...(r.categories ? { categories: r.categories } : {}) };
  // The clip is kept from here on: a failure filing it is a kept clip outside Inbox, never a refusal.
  const filed = fileInInbox(store, r.clip.id);
  return { ok: true, id: r.clip.id, kind: r.clip.kind, bytes: r.clip.bytes, sha256: sha256(d.bytes), ...(filed ? { collection: INBOX } : {}) };
}

const FILE_ATTEMPTS = 3;

/** Finds or makes Inbox and puts the clip in it; tried again when a concurrent delete or create gets between. True only once it is in. */
export function fileInInbox(store: ClipStore, clip: number): boolean {
  for (let i = 0; i < FILE_ATTEMPTS; i++) {
    try {
      let inbox = store.listCollections().find((c) => c.name === INBOX)?.id;
      if (inbox === undefined) {
        try {
          inbox = store.createCollection(INBOX);
        } catch {
          continue; // another receiver made it in between, or the write failed: look again
        }
      }
      store.addToCollection(inbox, clip);
      return true;
    } catch {
      // Inbox went away between the lookup and the add: look again.
    }
  }
  return false;
}

export interface Outcome {
  body: Record<string, unknown>;
  human: string;
  code: number;
}

export const refusal = (r: Refusal, code = 2): Outcome => ({ body: { v: 1, ok: false, reason: r.reason, message: r.message, ...(r.categories ? { categories: r.categories } : {}) }, human: r.message, code });

/** `clip send <ID|ALIAS> <HOST>`; `find` resolves a clip ref in the store `open` gives. */
export async function clipSend(pos: string[], open: () => ClipStore | null, find: (s: ClipStore, ref: string) => Clip | undefined, opts: { confirmUnchecked?: boolean; draft?: string; devices?: () => string[] } = {}): Promise<Outcome> {
  const [ref, host] = pos;
  const usage = "usage: agent-nexus clip send <ID|ALIAS> <HOST> [--draft SESSION] [--yes] [--json]";
  if (!ref || !host || pos.length > 2) return { body: { v: 1, ok: false, reason: "usage", message: usage }, human: usage, code: 2 };
  const remote = liveRemote();
  const pre = precheck(host, remote);
  if (pre) return refusal(pre);
  const draft = opts.draft;
  if (draft !== undefined) {
    const { validSession } = await import("./clip-draft.js");
    if (!validSession(draft)) return refusal({ ok: false, reason: "bad-session", message: "--draft takes a hosted session's key, provider/account/session-id (agent-nexus host list shows them); nothing was sent" });
    // Typing into a session goes only to a machine the owner paired by name (clip devices add): never to any host ssh reaches.
    const paired = opts.devices ? opts.devices() : (await import("./clip-devices.js")).readDevices();
    if (!paired.includes(host)) return refusal({ ok: false, reason: "not-paired", message: `${host} is not a paired machine; a draft goes only to one you paired with \`agent-nexus clip devices add ${host}\`; nothing was sent` });
  }
  const store = open();
  try {
    const clip = store ? find(store, ref) : undefined;
    if (!store || !clip) return refusal({ ok: false, reason: "not-found", message: `no clip ${ref}` }, 1);
    if (draft !== undefined) process.stderr.write(`agent-nexus: clip ${clip.id} goes into the Inbox on ${host} first, then as a draft into ${draft} there (never sent)\n`);
    const r = await sendClip({ store, clip, host, remote, confirmUnchecked: opts.confirmUnchecked === true });
    if (!r.ok) return refusal(r);
    const sent = `Sent clip ${r.clip} to ${host}; it is clip ${r.remote.id} ${r.remote.collection ? `in ${r.remote.collection}` : "outside Inbox"} there.`;
    if (draft === undefined) return { body: { v: 1, ...r }, human: sent, code: 0 };
    const d = await draftInto(host, draft, clip, r);
    const line = d.ok ? `Put it into ${draft} on ${host} as a draft, not sent; press Enter there to send it.` : `Not typed into ${draft}: ${d.message}`;
    return { body: { v: 1, ...r, draft: d.ok ? d : { ok: false, reason: d.reason, message: d.message } }, human: `${sent}\n${line}`, code: 0 };
  } finally {
    store?.close();
  }
}

/** The draft after the Inbox: only a text clip that arrived in Inbox, and only the clip the far side named. */
async function draftInto(host: string, session: string, clip: Clip, r: Sent) {
  if (clip.kind !== "text") return { ok: false as const, reason: "not-text", message: `clip ${clip.id} is a ${clip.kind}; only a text clip goes into a terminal, it is in the Inbox there` };
  if (r.remote.collection !== INBOX) return { ok: false as const, reason: "not-in-inbox", message: "the clip arrived but could not be put into the Inbox there, so it is not typed anywhere" };
  const { draftRemote, senderLabel } = await import("./clip-draft.js");
  return draftRemote({ host, frame: { clip: r.remote.id, sha256: r.remote.sha256, session, from: senderLabel() } });
}

/** `clip receive`: what `ssh <host> agent-nexus clip receive --json` runs on this side. */
export async function clipReceive(open: () => ClipStore | null): Promise<Outcome> {
  let store: ClipStore | null = null;
  try {
    const r = await receiveClip(process.stdin, {
      remote: liveRemote(),
      open: () => (store = open()),
    });
    if (!r.ok) return refusal(r);
    return { body: { v: 1, ...r }, human: r.collection ? `Received clip ${r.id} into ${r.collection}.` : `Received clip ${r.id}; it could not be put into ${INBOX}.`, code: 0 };
  } finally {
    (store as ClipStore | null)?.close();
  }
}
