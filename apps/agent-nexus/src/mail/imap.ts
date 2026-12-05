/**
 * The login mail over IMAP4rev1 (RFC 3501), for mailboxes that are not
 * Microsoft 365. Same contract as `GraphMailSource`: a fixed search, the sender
 * allow-list checked on headers before any body is fetched, removal to the
 * special-use \Trash folder (recoverable) where the server has one.
 *
 * Mail content is untrusted data: never logged, never evaluated, and the body of
 * a message that is not a candidate (allow-listed sender, addressed to the wanted
 * address) is never requested. Neither the password nor the token is logged or
 * put into an error message.
 */

import * as net from "node:net";
import * as tls from "node:tls";
import type { Duplex } from "node:stream";

import {
  DEFAULT_INTERVAL_MS,
  DEFAULT_WAIT_MS,
  LOGIN_MAIL_SENDER_DOMAINS,
  MailAuthError,
  pickLoginLink,
  type LoginLink,
  type LoginMailSource,
  type MailMessage,
  type WaitOptions,
  sleepUnless,
} from "../login-mail.js";
import { parseMessage } from "./mime.js";
import { fetched } from "../provenance.js";

/** 8.1: what this module reads from outside is untrusted (src/provenance.ts). */
export const FETCHED = fetched("IMAP server: login mail");

export interface ImapConfig {
  host: string;
  port: number;
  secure: boolean;
  user: string;
  auth: { kind: "password"; password: () => string | null } | { kind: "xoauth2"; token: () => Promise<string> };
}

export interface ImapDeps {
  connect?: (host: string, port: number, secure: boolean) => Duplex;
  /** Per connection step and per command. */
  timeoutMs?: number;
}

export const IMAP_PRESETS = {
  gmail: { host: "imap.gmail.com", port: 993, secure: true },
  firemail: { host: "imap.firemail.de", port: 993, secure: true },
  icloud: { host: "imap.mail.me.com", port: 993, secure: true },
  gmx: { host: "imap.gmx.net", port: 993, secure: true },
  webde: { host: "imap.web.de", port: 993, secure: true },
  yahoo: { host: "imap.mail.yahoo.com", port: 993, secure: true },
  // Outlook.com and Microsoft 365: only where the account or organisation still allows password sign-in for IMAP.
  outlook: { host: "outlook.office365.com", port: 993, secure: true },
} as const;

/** The receiving server id behind a preset host, where it is known (8.3); elsewhere the topmost header counts. */
const AUTHSERV_BY_HOST: Readonly<Record<string, string>> = { "imap.gmail.com": "mx.google.com" };

const DEFAULT_TIMEOUT_MS = 15_000;
/** A login mail is small; anything far larger is not one and is not buffered. */
const MAX_LITERAL = 25 * 1024 * 1024;
/** Trash folder names for servers without SPECIAL-USE; still recoverable, unlike an expunge. */
const TRASH_NAMES = ["trash", "deleted", "deleted items", "deleted messages", "papierkorb"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];


function defaultConnect(host: string, port: number, secure: boolean): Duplex {
  return secure ? tls.connect({ host, port, servername: net.isIP(host) ? undefined : host }) : net.connect({ host, port });
}

/** Server text, kept only when reduced to a harmless alphabet and length. */
function sanitize(text: string, secrets: readonly string[]): string {
  const clean = text.replace(/[^A-Za-z0-9 .,:_-]/g, "").replace(/\s+/g, " ").trim().slice(0, 120);
  if (!clean || secrets.some((s) => s && clean.includes(s))) return "";
  return clean;
}

function hasLineBreak(s: string): boolean {
  return /[\r\n\0]/.test(s);
}

/** An IMAP quoted string; callers have already refused CR, LF and NUL. */
function quoted(s: string): string {
  return `"${s.replace(/[\\"]/g, (c) => `\\${c}`)}"`;
}

/** Quoted when 7-bit, else a literal (a non-ASCII password cannot be a quoted string). */
function astring(s: string): string | Buffer {
  return /^[\x20-\x7e]*$/.test(s) ? quoted(s) : Buffer.from(s, "utf8");
}

export function imapDate(d: Date): string {
  return `${d.getUTCDate()}-${MONTHS[d.getUTCMonth()]}-${d.getUTCFullYear()}`;
}

function parseInternalDate(s: string): Date | null {
  const m = /^\s*(\d{1,2})-([A-Za-z]{3})-(\d{4}) (\d{2}):(\d{2}):(\d{2}) ([+-])(\d{2})(\d{2})$/.exec(s);
  if (!m) return null;
  const month = MONTHS.findIndex((x) => x.toLowerCase() === m[2]!.toLowerCase());
  if (month < 0) return null;
  const utc = Date.UTC(Number(m[3]), month, Number(m[1]), Number(m[4]), Number(m[5]), Number(m[6]));
  const offset = (Number(m[8]) * 60 + Number(m[9])) * 60_000 * (m[7] === "-" ? -1 : 1);
  return new Date(utc - offset);
}

interface Resp {
  /** The response's text lines joined, literal markers `{n}` kept in place. */
  text: string;
  literals: Buffer[];
}

interface Done {
  status: "OK" | "NO" | "BAD";
  text: string;
  untagged: Resp[];
}

class ImapConnection {
  private buf: Buffer = Buffer.alloc(0);
  private wake: (() => void) | null = null;
  private failure: Error | null = null;
  private tag = 0;
  capabilities = new Set<string>();

  constructor(
    private readonly sock: Duplex,
    private readonly timeoutMs: number,
  ) {
    sock.on("data", (chunk: Buffer | string) => {
      this.buf = Buffer.concat([this.buf, typeof chunk === "string" ? Buffer.from(chunk, "latin1") : chunk]);
      this.poke();
    });
    sock.on("error", (e: NodeJS.ErrnoException) => {
      const code = typeof e?.code === "string" && /^[A-Z0-9_]{1,40}$/.test(e.code) ? ` (${e.code})` : "";
      this.fail(new Error(`the mail server connection failed${code}`));
    });
    sock.on("close", () => this.fail(new Error("the mail server closed the connection")));
  }

  private poke(): void {
    const w = this.wake;
    this.wake = null;
    w?.();
  }

  fail(e: Error): void {
    this.failure ??= e;
    this.poke();
  }

  close(): void {
    this.fail(new Error("the connection was closed"));
    this.sock.destroy();
  }

  private parseOne(): Resp | null {
    let pos = 0;
    let text = "";
    const literals: Buffer[] = [];
    for (;;) {
      const eol = this.buf.indexOf("\r\n", pos);
      if (eol < 0) return null;
      const line = this.buf.toString("latin1", pos, eol);
      const lit = /\{(\d+)\}$/.exec(line);
      if (lit) {
        const n = Number(lit[1]);
        if (n > MAX_LITERAL) {
          this.fail(new Error("the mail server sent an oversized response"));
          this.sock.destroy();
          return null;
        }
        const start = eol + 2;
        if (this.buf.length < start + n) return null;
        text += line;
        literals.push(Buffer.from(this.buf.subarray(start, start + n)));
        pos = start + n;
        continue;
      }
      text += line;
      this.buf = this.buf.subarray(eol + 2);
      return { text, literals };
    }
  }

  async read(deadline: number): Promise<Resp> {
    for (;;) {
      const r = this.parseOne();
      if (r) return r;
      if (this.failure) throw this.failure;
      const left = deadline - Date.now();
      if (left <= 0) {
        this.fail(new Error("the mail server did not answer in time"));
        this.sock.destroy();
        throw this.failure!;
      }
      await new Promise<void>((resolve) => {
        const t = setTimeout(resolve, left);
        this.wake = () => {
          clearTimeout(t);
          resolve();
        };
      });
    }
  }

  private write(data: string | Buffer): void {
    this.sock.write(typeof data === "string" ? Buffer.from(data, "utf8") : data);
  }

  async greeting(): Promise<void> {
    const r = await this.read(Date.now() + this.timeoutMs);
    if (/^\* (OK|PREAUTH)\b/i.test(r.text)) return;
    throw new Error("the mail server refused the connection");
  }

  /**
   * One tagged command. A Buffer segment is sent as a literal after the server's
   * continuation; a continuation during the command is answered by `onContinue`.
   */
  async command(parts: string | (string | Buffer)[], onContinue?: (text: string) => string): Promise<Done> {
    const tag = `A${++this.tag}`;
    const deadline = Date.now() + this.timeoutMs;
    const untagged: Resp[] = [];
    const finish = (r: Resp): Done | null => {
      if (!r.text.startsWith(`${tag} `)) return null;
      const m = /^\S+ (OK|NO|BAD)\b ?(.*)$/i.exec(r.text);
      return { status: (m?.[1]?.toUpperCase() as Done["status"]) ?? "BAD", text: m?.[2] ?? "", untagged };
    };
    let line = `${tag} `;
    for (const seg of Array.isArray(parts) ? parts : [parts]) {
      if (typeof seg === "string") {
        line += seg;
        continue;
      }
      this.write(`${line}{${seg.length}}\r\n`);
      line = "";
      for (;;) {
        const r = await this.read(deadline);
        if (r.text.startsWith("+")) break;
        const done = finish(r);
        if (done) return done;
        untagged.push(r);
      }
      this.write(seg);
    }
    this.write(`${line}\r\n`);
    for (;;) {
      const r = await this.read(deadline);
      const done = finish(r);
      if (done) return done;
      if (r.text.startsWith("+")) {
        // Without a handler a continuation is answered by cancelling (RFC 3501 6.2.2 for AUTHENTICATE).
        this.write(`${onContinue ? onContinue(r.text) : "*"}\r\n`);
        continue;
      }
      untagged.push(r);
    }
  }

  async ok(parts: string | (string | Buffer)[], what: string): Promise<Done> {
    const done = await this.command(parts);
    if (done.status !== "OK") {
      const why = sanitize(done.text, []);
      throw new Error(`the mail server refused ${what}${why ? ` (${why})` : ""}`);
    }
    return done;
  }

  async loadCapabilities(): Promise<void> {
    const done = await this.ok("CAPABILITY", "CAPABILITY");
    const caps = new Set<string>();
    for (const r of done.untagged) {
      const m = /^\* CAPABILITY (.*)$/i.exec(r.text);
      if (m) for (const c of m[1]!.split(/\s+/)) if (c) caps.add(c.toUpperCase());
    }
    this.capabilities = caps;
  }

  async logout(): Promise<void> {
    try {
      this.sock.write(Buffer.from(`A${++this.tag} LOGOUT\r\n`));
      await this.read(Date.now() + Math.min(this.timeoutMs, 2_000)).catch(() => undefined);
    } catch {
      /* best effort; the socket is destroyed by the caller */
    }
  }
}

interface Session {
  conn: ImapConnection;
  uidValidity: string;
  detach: () => void;
}

function authFailed(text: string, secrets: readonly string[]): MailAuthError {
  const why = sanitize(text, secrets);
  return new MailAuthError(`the mail server refused the sign-in${why ? ` (${why})` : ""}. Check the IMAP user and app password: Settings › Login mail`);
}

async function authenticate(conn: ImapConnection, o: ImapConfig): Promise<void> {
  if (hasLineBreak(o.user)) throw new MailAuthError("the IMAP user name contains a line break; set it up again: Settings › Login mail");
  if (o.auth.kind === "password") {
    const password = o.auth.password();
    if (!password) throw new MailAuthError("no IMAP password is stored; set it up: Settings › Login mail");
    if (hasLineBreak(password)) throw new MailAuthError("the IMAP password contains a line break; set it up again: Settings › Login mail");
    if (conn.capabilities.has("LOGINDISABLED")) throw new Error("the mail server allows no sign-in on this connection (it wants STARTTLS); use its TLS port, usually 993");
    const done = await conn.command(["LOGIN ", astring(o.user), " ", astring(password)]);
    if (done.status !== "OK") throw authFailed(done.text, [password, o.user]);
    return;
  }
  const token = await o.auth.token();
  if (!token || hasLineBreak(token)) throw new MailAuthError("no usable mailbox sign-in grant; sign in again: Settings › Login mail");
  const initial = Buffer.from(`user=${o.user}\x01auth=Bearer ${token}\x01\x01`, "utf8").toString("base64");
  let sent = conn.capabilities.has("SASL-IR");
  // On failure the server sends a continuation with an error payload; an empty line ends the exchange.
  const done = await conn.command(sent ? `AUTHENTICATE XOAUTH2 ${initial}` : "AUTHENTICATE XOAUTH2", () => {
    if (sent) return "";
    sent = true;
    return initial;
  });
  if (done.status !== "OK") throw authFailed(done.text, [token, initial, o.user]);
}

async function open(o: ImapConfig, deps: ImapDeps, signal?: AbortSignal): Promise<Session> {
  const timeoutMs = deps.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const sock = (deps.connect ?? defaultConnect)(o.host, o.port, o.secure);
  const conn = new ImapConnection(sock, timeoutMs);
  const onAbort = () => conn.close();
  signal?.addEventListener("abort", onAbort, { once: true });
  try {
    if (signal?.aborted) throw new Error("aborted");
    await conn.greeting();
    await conn.loadCapabilities();
    await authenticate(conn, o);
    await conn.loadCapabilities();
    const sel = await conn.ok("SELECT INBOX", "SELECT INBOX");
    let uidValidity = "";
    for (const r of sel.untagged) {
      const m = /\[UIDVALIDITY (\d+)\]/i.exec(r.text);
      if (m) uidValidity = m[1]!;
    }
    if (!uidValidity) throw new Error("the mail server sent no UIDVALIDITY for INBOX");
    return { conn, uidValidity, detach: () => signal?.removeEventListener("abort", onAbort) };
  } catch (e) {
    signal?.removeEventListener("abort", onAbort);
    await conn.logout();
    conn.close();
    throw e;
  }
}

async function close(s: Session): Promise<void> {
  s.detach();
  await s.conn.logout();
  s.conn.close();
}

async function withSession<T>(o: ImapConfig, deps: ImapDeps, fn: (s: Session) => Promise<T>, signal?: AbortSignal): Promise<T> {
  const s = await open(o, deps, signal);
  try {
    return await fn(s);
  } finally {
    await close(s);
  }
}

interface HeaderInfo {
  uid: string;
  internalDate: Date | null;
  from: string | null;
  to: string[];
  date: Date | null;
}

function fetchUid(r: Resp): string | null {
  return /^\* \d+ FETCH \(.*?\bUID (\d+)/i.exec(r.text)?.[1] ?? null;
}

/** The single body section of a FETCH response: a literal, or a quoted string for tiny ones. */
function fetchSection(r: Resp): Buffer | null {
  if (r.literals.length > 0) return r.literals[0]!;
  const q = /BODY\[[^\]]*\] "((?:[^"\\]|\\.)*)"/i.exec(r.text);
  return q ? Buffer.from(q[1]!.replace(/\\(.)/g, "$1"), "latin1") : null;
}

function senderAllowed(address: string | null): boolean {
  if (!address) return false;
  const at = address.lastIndexOf("@");
  return at > 0 && (LOGIN_MAIL_SENDER_DOMAINS as readonly string[]).includes(address.slice(at + 1));
}

async function searchCandidates(s: Session, since: Date): Promise<string[]> {
  // SINCE compares dates only, in the server's time zone; a day earlier keeps the edge and the exact time is checked later.
  const day = imapDate(new Date(since.getTime() - 24 * 3600_000));
  const uids = new Set<string>();
  for (const domain of LOGIN_MAIL_SENDER_DOMAINS) {
    const done = await s.conn.ok(`UID SEARCH SINCE ${day} FROM ${quoted(domain)}`, "the search");
    for (const r of done.untagged) {
      const m = /^\* SEARCH\b(.*)$/i.exec(r.text);
      if (m) for (const u of m[1]!.trim().split(/\s+/)) if (/^\d+$/.test(u)) uids.add(u);
    }
  }
  return [...uids].sort((a, b) => Number(a) - Number(b));
}

async function fetchHeaders(s: Session, uids: readonly string[]): Promise<HeaderInfo[]> {
  if (uids.length === 0) return [];
  const done = await s.conn.ok(`UID FETCH ${uids.join(",")} (INTERNALDATE BODY.PEEK[HEADER.FIELDS (FROM TO CC DATE)])`, "the header fetch");
  const wanted = new Set(uids);
  const out: HeaderInfo[] = [];
  for (const r of done.untagged) {
    const uid = fetchUid(r);
    if (!uid || !wanted.has(uid)) continue;
    const section = fetchSection(r);
    if (!section) continue;
    const internal = /INTERNALDATE "([^"]+)"/i.exec(r.text)?.[1];
    const h = parseMessage(section);
    out.push({ uid, internalDate: internal ? parseInternalDate(internal) : null, from: h.from, to: h.to, date: h.date });
  }
  return out;
}

async function fetchRaw(s: Session, uid: string): Promise<Buffer | null> {
  const done = await s.conn.ok(`UID FETCH ${uid} BODY.PEEK[]`, "the message fetch");
  for (const r of done.untagged) if (fetchUid(r) === uid) return fetchSection(r);
  return null;
}

const messageId = (uidValidity: string, uid: string) => `imap:${uidValidity}:${uid}`;

async function pollOnce(s: Session, address: string, since: Date, now: Date, exclude: readonly string[], authserv: string | undefined): Promise<LoginLink | null> {
  const want = address.trim().toLowerCase();
  const excluded = new Set(exclude);
  const headers = await fetchHeaders(s, await searchCandidates(s, since));
  const candidates = headers
    .map((h) => ({ h, id: messageId(s.uidValidity, h.uid), at: h.internalDate ?? h.date }))
    .filter(({ h, id, at }) => !excluded.has(id) && at !== null && at.getTime() >= since.getTime() && senderAllowed(h.from) && h.to.includes(want))
    .sort((a, b) => b.at!.getTime() - a.at!.getTime());
  for (const { h, id, at } of candidates) {
    const raw = await fetchRaw(s, h.uid);
    if (!raw) continue;
    const parsed = parseMessage(raw);
    const msg: MailMessage = {
      id,
      receivedDateTime: at!.toISOString(),
      from: { emailAddress: { address: h.from } },
      toRecipients: h.to.map((a) => ({ emailAddress: { address: a } })),
      body: parsed.body,
      authenticationResults: parsed.authenticationResults,
      ...(authserv ? { authserv } : {}),
      provenance: "untrusted",
    };
    const found = pickLoginLink([msg], { address, since, now, exclude });
    if (found) return found;
  }
  return null;
}

interface Folder {
  name: string;
  flags: string[];
}

function parseList(r: Resp): Folder | null {
  const m = /^\* LIST \(([^)]*)\) (?:"(?:[^"\\]|\\.)*"|NIL) (.*)$/i.exec(r.text);
  if (!m) return null;
  const flags = m[1]!.split(/\s+/).filter(Boolean).map((f) => f.toLowerCase());
  const rest = m[2]!.trim();
  let name: string;
  if (/^\{\d+\}$/.test(rest) && r.literals.length > 0) name = r.literals[r.literals.length - 1]!.toString("latin1");
  else if (rest.startsWith('"') && rest.endsWith('"')) name = rest.slice(1, -1).replace(/\\(.)/g, "$1");
  else name = rest;
  return hasLineBreak(name) || !name ? null : { name, flags };
}

async function findTrash(s: Session): Promise<string | null> {
  const done = await s.conn.ok('LIST "" "*"', "the folder list");
  const folders = done.untagged.map(parseList).filter((f): f is Folder => f !== null);
  const special = folders.find((f) => f.flags.includes("\\trash"));
  if (special) return special.name;
  const byName = folders.find((f) => TRASH_NAMES.includes((f.name.split(/[/.]/).pop() ?? "").toLowerCase()));
  return byName?.name ?? null;
}

async function removeUid(s: Session, uid: string): Promise<void> {
  const trash = await findTrash(s);
  const caps = s.conn.capabilities;
  if (trash && trash.toUpperCase() !== "INBOX") {
    if (caps.has("MOVE")) {
      await s.conn.ok(`UID MOVE ${uid} ${quoted(trash)}`, "the move to the trash folder");
      return;
    }
    await s.conn.ok(`UID COPY ${uid} ${quoted(trash)}`, "the copy to the trash folder");
  }
  await s.conn.ok(`UID STORE ${uid} +FLAGS.SILENT (\\Deleted)`, "the delete flag");
  await s.conn.ok(caps.has("UIDPLUS") ? `UID EXPUNGE ${uid}` : "EXPUNGE", "the expunge");
}

export class ImapMailSource implements LoginMailSource {
  constructor(
    private readonly o: ImapConfig,
    private readonly deps: ImapDeps = {},
  ) {}

  async waitForLink(address: string, since: Date, opts: WaitOptions = {}): Promise<LoginLink | null> {
    const now = opts.now ?? (() => new Date());
    const sleep = opts.sleep ?? ((ms: number) => sleepUnless(ms, opts.signal));
    const interval = opts.intervalMs ?? DEFAULT_INTERVAL_MS;
    const deadline = now().getTime() + (opts.timeoutMs ?? DEFAULT_WAIT_MS);
    for (;;) {
      if (opts.signal?.aborted) return null;
      try {
        const found = await withSession(this.o, this.deps, (s) => pollOnce(s, address, since, now(), opts.exclude ?? [], AUTHSERV_BY_HOST[this.o.host.toLowerCase()]), opts.signal);
        if (found) return found;
      } catch (e) {
        if (e instanceof MailAuthError) throw e;
        // transient (offline, timeout, server hiccup): keep polling until the deadline
      }
      if (opts.signal?.aborted) return null;
      const left = deadline - now().getTime();
      if (left <= 0) return null;
      await sleep(Math.min(interval, left));
    }
  }

  async remove(id: string): Promise<void> {
    const m = /^imap:(\d+):(\d+)$/.exec(id);
    if (!m) return; // not an IMAP id: nothing of ours to remove
    const [, validity, uid] = m;
    await withSession(this.o, this.deps, async (s) => {
      // Another UIDVALIDITY means the UIDs were reassigned; this uid may now be a different message.
      if (s.uidValidity !== validity) return;
      await removeUid(s, uid!);
    });
  }
}

/** Connect, sign in, select INBOX, log out. MailAuthError on a refused sign-in, Error on anything else. */
export async function verifyImapLogin(o: ImapConfig, deps: ImapDeps = {}): Promise<void> {
  await withSession(o, deps, async () => undefined);
}
