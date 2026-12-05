/**
 * The login mail, read by code (road-to-a-profile-that-stays-its-own-account,
 * Phase 6). Claude's sign-in mail carries a link, not a code; opened in the
 * browser that asked for it, it signs in. This module holds the selection
 * (sender, recipient and link allow-lists), the Microsoft Graph reader and the
 * wait across every set-up mailbox; Mail.app, Gmail and IMAP readers are
 * `src/mail/`, the mailbox list is `src/mail/mailboxes.ts`.
 *
 * Constraint 6: this is code, not an agent. A fixed query, a fixed sender
 * allow-list and a link-host allow-list; mail content is untrusted data, never
 * evaluated, never fetched (the link is handed to the account's browser only),
 * never logged. Only an allow-listed sender's mail to the account is opened, and
 * only that one message is moved to the trash when the sign-in ends (DP4). The
 * From domain alone proves nothing: a mail is a login mail only when the
 * receiving server's `Authentication-Results` vouch for its sender
 * (`src/mail/auth-results.ts`, road-to-one-harness-under-every-product 8.3).
 * Constraint 7: off until a mailbox is added. Constraint 8: a mailbox's grant or
 * password lives only in the OS keychain (`src/mail/mailboxes.ts` vaultFor).
 *
 * Refreshing the Graph token here is fine: ADR-004 is about Claude's tokens.
 */

import * as path from "node:path";

import { EXCHANGE_ONLINE, senderIntegrity } from "./mail/auth-results.js";
import { ROOT } from "./profiles.js";
import { fetched, type Provenance } from "./provenance.js";

/** 8.1: what this module reads from outside is untrusted (src/provenance.ts). */
export const FETCHED = fetched("Microsoft Graph: login mail (headers, body) and the sign-in grant");

/** Sender domains a login mail may come from (exact domain of the From address). */
export const LOGIN_MAIL_SENDER_DOMAINS = ["anthropic.com", "mail.anthropic.com"] as const;
/** Hosts a login link may point at; anything else is dropped. */
export const LOGIN_LINK_HOSTS = ["claude.ai", "www.claude.ai", "console.anthropic.com"] as const;
/** Paths of a sign-in link on those hosts (a footer link to the home page is not one). Confirmed live in 0.7/0.8. */
export const SIGN_IN_PATHS = ["/magic-link", "/login"] as const;

export const MAIL_SCOPES = "Mail.ReadWrite offline_access";
export const MAIL_TOKEN_SERVICE = "agent-switch.login-mail.graph";
export const MAIL_SETTINGS_FILE = path.join(ROOT, "login-mail.json");
export const DEFAULT_WAIT_MS = 3 * 60_000;
export const DEFAULT_INTERVAL_MS = 5_000;

export const GRAPH = "https://graph.microsoft.com/v1.0";
export const LOGIN = "https://login.microsoftonline.com";
/** A mail dated further than this past `now` is malformed, not new. */
const FUTURE_SKEW_MS = 5 * 60_000;

// ---------- the message shape (only the $select-ed fields) ----------

interface Address {
  emailAddress?: { address?: string | null } | null;
}
export interface MailMessage {
  id: string;
  receivedDateTime?: string | null;
  from?: Address | null;
  toRecipients?: Address[] | null;
  subject?: string | null;
  body?: MailBody | null;
  /** The message's `Authentication-Results` values, topmost (the receiving server's) first. */
  authenticationResults?: string[] | null;
  /** The receiving server's id when the reader knows it (Gmail: `mx.google.com`; Graph: `EXCHANGE_ONLINE`); absent, no header is trusted. */
  authserv?: string;
  /** Fetched mail is untrusted content (src/provenance.ts); readers say so on every message. */
  provenance?: Provenance;
}
export interface MailBody {
  contentType?: string | null;
  content?: string | null;
}

export interface LoginLink {
  url: string;
  messageId: string;
}

// ---------- 6.2 selection: pure ----------

const lower = (s: unknown): string => (typeof s === "string" ? s.trim().toLowerCase() : "");

function fromAllowedSender(m: MailMessage): boolean {
  const addr = lower(m.from?.emailAddress?.address);
  const at = addr.lastIndexOf("@");
  if (at <= 0) return false;
  return (LOGIN_MAIL_SENDER_DOMAINS as readonly string[]).includes(addr.slice(at + 1));
}

/** The receiving server vouches for the From domain (8.3); a spoofed From does not pass. */
function senderVerified(m: MailMessage): boolean {
  return senderIntegrity(m.from?.emailAddress?.address, m.authenticationResults, m.authserv ? { authservId: m.authserv } : {}).verified;
}

/** The `Authentication-Results` values of a Graph message's `internetMessageHeaders`, in order. Pure. */
export function graphAuthResults(headers: unknown): string[] {
  return (Array.isArray(headers) ? headers : [])
    .filter((h): h is { name: string; value: string } => !!h && typeof h.name === "string" && typeof h.value === "string" && h.name.toLowerCase() === "authentication-results")
    .map((h) => h.value);
}

function addressedTo(m: MailMessage, address: string): boolean {
  const want = lower(address);
  return !!want && (m.toRecipients ?? []).some((r) => lower(r?.emailAddress?.address) === want);
}

/** A validated sign-in link, normalised, or null. */
export function signInLink(candidate: string): string | null {
  let u: URL;
  try {
    u = new URL(candidate);
  } catch {
    return null;
  }
  if (u.protocol !== "https:" || u.username || u.password || u.port !== "") return null;
  if (!(LOGIN_LINK_HOSTS as readonly string[]).includes(u.hostname)) return null;
  if (!SIGN_IN_PATHS.some((p) => u.pathname === p || u.pathname.startsWith(`${p}/`))) return null;
  return u.href;
}

function decodeEntities(s: string): string {
  return s
    .replace(/&#x([0-9a-f]+);/gi, (_, h: string) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d: string) => String.fromCodePoint(parseInt(d, 10)))
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

/** The first allow-listed sign-in link of a body, in document order: hrefs first, then bare URLs. */
export function extractLoginLink(body: MailBody | null | undefined): string | null {
  const content = typeof body?.content === "string" ? body.content : "";
  if (!content) return null;
  const candidates: string[] = [];
  if (lower(body?.contentType) === "html") {
    for (const m of content.matchAll(/href\s*=\s*(["'])(.*?)\1/gis)) candidates.push(decodeEntities(m[2]!.trim()));
  }
  for (const m of content.matchAll(/https:\/\/[^\s<>"'()]+/g)) candidates.push(decodeEntities(m[0].replace(/[.,;:!?]+$/, "")));
  for (const c of candidates) {
    const ok = signInLink(c);
    if (ok) return ok;
  }
  return null;
}

export interface PickOptions {
  address: string;
  since: Date;
  now: Date;
  /** Message ids already used; never picked again. */
  exclude?: readonly string[];
}

/**
 * The login link for `address`: a mail from an allow-listed Anthropic domain
 * whose sender the receiving server vouches for, addressed to `address`,
 * received at or after `since`, newest first, whose body holds an allow-listed
 * sign-in link. Null when none qualifies.
 */
export function pickLoginLink(messages: readonly MailMessage[], o: PickOptions): LoginLink | null {
  const since = o.since.getTime();
  const latest = o.now.getTime() + FUTURE_SKEW_MS;
  const excluded = new Set(o.exclude ?? []);
  const dated = messages
    .filter((m) => m && typeof m.id === "string" && m.id && !excluded.has(m.id))
    .map((m) => ({ m, at: Date.parse(m.receivedDateTime ?? "") }))
    // A message no reader labelled (8.1) is not one a reader handed over: never picked.
    .filter(({ m, at }) => m.provenance === "untrusted" && Number.isFinite(at) && at >= since && at <= latest && fromAllowedSender(m) && senderVerified(m) && addressedTo(m, o.address))
    .sort((a, b) => b.at - a.at);
  for (const { m } of dated) {
    const url = extractLoginLink(m.body);
    if (url) return { url, messageId: m.id };
  }
  return null;
}

// ---------- 6.1 the source ----------

export interface WaitOptions {
  timeoutMs?: number;
  intervalMs?: number;
  signal?: AbortSignal;
  exclude?: readonly string[];
  now?: () => Date;
  sleep?: (ms: number) => Promise<void>;
}

export interface LoginMailSource {
  /** Poll for the login link to `address` received after `since`; null on timeout or abort. */
  waitForLink(address: string, since: Date, opts?: WaitOptions): Promise<LoginLink | null>;
  /** Move exactly that message to Deleted Items. */
  remove(messageId: string): Promise<void>;
}

export interface FetchInit {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
}
export interface FetchResponse {
  status: number;
  ok: boolean;
  json(): Promise<unknown>;
}
export type FetchLike = (url: string, init?: FetchInit) => Promise<FetchResponse>;

/** An error whose message is ours (never a response body, never a token) and names the fix. */
export class MailAuthError extends Error {}

/** Wait `ms`, or less when `signal` aborts: a sign-in that ended must not keep `login` waiting out a poll interval. */
export function sleepUnless(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise<void>((resolve) => {
    if (signal?.aborted) return resolve();
    const done = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal?.addEventListener("abort", done, { once: true });
  });
}

export async function errorCode(res: FetchResponse): Promise<string> {
  try {
    const e = ((await res.json()) ?? {}) as Record<string, unknown>;
    const code = typeof e.error === "string" ? e.error : typeof (e.error as Record<string, unknown> | undefined)?.code === "string" ? ((e.error as Record<string, unknown>).code as string) : "";
    return /^[A-Za-z_.]{1,64}$/.test(code) ? code : `HTTP ${res.status}`;
  } catch {
    return `HTTP ${res.status}`;
  }
}

export class GraphMailSource implements LoginMailSource {
  constructor(private readonly d: { fetch: FetchLike; token: () => Promise<string> }) {}

  private async get(url: string): Promise<FetchResponse> {
    return this.d.fetch(url, { method: "GET", headers: { Authorization: `Bearer ${await this.d.token()}`, Accept: "application/json" } });
  }

  async waitForLink(address: string, since: Date, opts: WaitOptions = {}): Promise<LoginLink | null> {
    const now = opts.now ?? (() => new Date());
    const sleep = opts.sleep ?? ((ms: number) => sleepUnless(ms, opts.signal));
    const interval = opts.intervalMs ?? DEFAULT_INTERVAL_MS;
    const deadline = now().getTime() + (opts.timeoutMs ?? DEFAULT_WAIT_MS);
    const q = new URLSearchParams({
      $filter: `receivedDateTime ge ${since.toISOString()}`,
      // Headers only: a body is read only for a mail an allow-listed sender sent to `address` (owner, 2026-11-29).
      $select: "id,receivedDateTime,from,toRecipients",
      $orderby: "receivedDateTime desc",
      $top: "10",
    });
    const url = `${GRAPH}/me/mailFolders/inbox/messages?${q.toString()}`;
    for (;;) {
      if (opts.signal?.aborted) return null;
      let res: FetchResponse | null = null;
      try {
        res = await this.get(url);
      } catch (e) {
        if (e instanceof MailAuthError) throw e;
        res = null; // transient (offline): keep polling until the deadline
      }
      if (res && (res.status === 401 || res.status === 403)) throw new MailAuthError(`the mailbox refused the read (${await errorCode(res)}). Sign in again: Settings › Login mail`);
      if (res?.ok) {
        const list = ((await res.json().catch(() => null)) ?? {}) as { value?: unknown };
        const heads = (Array.isArray(list.value) ? (list.value as MailMessage[]) : []).filter((m) => m && typeof m.id === "string" && fromAllowedSender(m) && addressedTo(m, address));
        const full: MailMessage[] = [];
        for (const m of heads) {
          if (opts.exclude?.includes(m.id)) continue;
          // The headers ride along with the body: the receiving server's Authentication-Results decide the sender (8.3).
          const b = await this.get(`${GRAPH}/me/messages/${encodeURIComponent(m.id)}?$select=body,internetMessageHeaders`).catch(() => null);
          if (b && (b.status === 401 || b.status === 403)) throw new MailAuthError(`the mailbox refused the read (${await errorCode(b)}). Sign in again: Settings › Login mail`);
          const one = b?.ok ? (((await b.json().catch(() => null)) ?? {}) as { body?: MailBody; internetMessageHeaders?: unknown }) : {};
          // Set here, after the listing's fields: a receiver id or label in the server's JSON never counts.
          full.push({ ...m, body: one.body ?? null, authenticationResults: graphAuthResults(one.internetMessageHeaders), authserv: EXCHANGE_ONLINE, provenance: "untrusted" });
        }
        const found = pickLoginLink(full, { address, since, now: now(), exclude: opts.exclude });
        if (found) return found;
      }
      if (opts.signal?.aborted) return null;
      const left = deadline - now().getTime();
      if (left <= 0) return null;
      await sleep(Math.min(interval, left));
    }
  }

  async remove(messageId: string): Promise<void> {
    const res = await this.d.fetch(`${GRAPH}/me/messages/${encodeURIComponent(messageId)}`, { method: "DELETE", headers: { Authorization: `Bearer ${await this.d.token()}` } });
    if (res.ok || res.status === 404) return;
    throw new Error(`the mailbox did not remove the message (${await errorCode(res)})`);
  }
}

// ---------- settings (agent-nexus's own; absent = off) ----------

/** The app registration a Graph grant belongs to. */
export interface MailSettings {
  clientId: string;
  tenant: string;
}

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TENANT = /^[A-Za-z0-9][A-Za-z0-9.-]{0,252}$/;
export const validClientId = (s: unknown): s is string => typeof s === "string" && GUID.test(s);
export const validTenant = (s: unknown): s is string => typeof s === "string" && TENANT.test(s) && !s.includes("..");

// ---------- the token vault: the OS keychain only ----------

export interface TokenVault {
  get(): string | null;
  set(value: string): boolean;
  delete(): boolean;
}

interface StoredToken {
  access_token: string;
  refresh_token: string | null;
  expires_at: number;
}

function parseStored(raw: string | null): StoredToken | null {
  if (!raw) return null;
  try {
    const r = JSON.parse(raw) as Record<string, unknown>;
    if (typeof r.access_token !== "string" || !r.access_token) return null;
    return { access_token: r.access_token, refresh_token: typeof r.refresh_token === "string" ? r.refresh_token : null, expires_at: typeof r.expires_at === "number" ? r.expires_at : 0 };
  } catch {
    return null;
  }
}

export function storeToken(vault: TokenVault, json: Record<string, unknown>, previousRefresh: string | null, now: Date): string {
  const access = typeof json.access_token === "string" ? json.access_token : "";
  if (!access) throw new MailAuthError("Microsoft returned no access grant. Sign in again: Settings › Login mail");
  const expiresIn = typeof json.expires_in === "number" ? json.expires_in : Number(json.expires_in) || 3600;
  const stored: StoredToken = { access_token: access, refresh_token: typeof json.refresh_token === "string" ? json.refresh_token : previousRefresh, expires_at: now.getTime() + expiresIn * 1000 };
  if (!vault.set(JSON.stringify(stored))) throw new MailAuthError("the keychain did not take the mailbox sign-in (it is kept only there, so nothing was stored).");
  return access;
}

const form = (o: Record<string, string>) => new URLSearchParams(o).toString();
const FORM = { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" };

/** A usable Graph access grant, refreshed when it ends within a minute. Throws {@link MailAuthError} naming the fix. */
export async function accessToken(settings: MailSettings, vault: TokenVault, fetch: FetchLike, now: () => Date = () => new Date()): Promise<string> {
  const stored = parseStored(vault.get());
  if (!stored) throw new MailAuthError(`not signed in to the login mailbox. Sign in: Settings › Login mail`);
  if (stored.expires_at - 60_000 > now().getTime()) return stored.access_token;
  if (!stored.refresh_token) throw new MailAuthError("the mailbox sign-in ended. Sign in again: Settings › Login mail");
  const res = await fetch(`${LOGIN}/${settings.tenant}/oauth2/v2.0/token`, {
    method: "POST",
    headers: FORM,
    body: form({ grant_type: "refresh_token", client_id: settings.clientId, refresh_token: stored.refresh_token, scope: MAIL_SCOPES }),
  });
  if (!res.ok) throw new MailAuthError(`the mailbox sign-in ended (Microsoft: ${await errorCode(res)}). Sign in again: Settings › Login mail`);
  return storeToken(vault, ((await res.json()) ?? {}) as Record<string, unknown>, stored.refresh_token, now());
}

// ---------- 6.4 assisted mode: every set-up mailbox at once ----------

/** A mailbox's reader and the name it is shown under. */
export interface NamedSource {
  name: string;
  source: LoginMailSource;
}

export interface FoundLink {
  link: LoginLink;
  from: NamedSource;
}

/**
 * The first login link any of `sources` finds; the others stop then. A mailbox
 * that refuses the read is named once and left out; the rest keep waiting.
 */
export async function firstLink(sources: readonly NamedSource[], address: string, since: Date, wait: WaitOptions, say: (line: string) => void): Promise<{ found: FoundLink | null; unread: number }> {
  const ac = new AbortController();
  const stop = () => ac.abort();
  wait.signal?.addEventListener("abort", stop, { once: true });
  let unread = 0;
  try {
    const found = await new Promise<FoundLink | null>((resolve) => {
      let left = sources.length;
      if (!left) return resolve(null);
      for (const s of sources) {
        s.source
          .waitForLink(address, since, { ...wait, signal: ac.signal })
          .then(
            (link) => {
              if (link) {
                ac.abort();
                resolve({ link, from: s });
              }
            },
            (e: unknown) => {
              unread++;
              say(`Login mail: ${s.name}: ${e instanceof MailAuthError ? e.message : "could not be read"}.`);
            },
          )
          .finally(() => {
            if (--left === 0) resolve(null);
          });
      }
    });
    return { found, unread };
  } finally {
    wait.signal?.removeEventListener("abort", stop);
  }
}

export interface MailLinkDeps {
  sources: readonly NamedSource[];
  /** Open the link in the account's own browser seat. */
  open(url: string): Promise<void>;
  /** One activity line per use: the outcome, never the link. */
  activity(action: string, ok: boolean): void;
  say(line: string): void;
}

export interface MailLinkRun {
  /** Settles once the wait ended (link opened, timeout, error or abort). */
  opened: Promise<void>;
  /** The sign-in ended; `committed` = the staged sign-in was saved. The used mail goes to the trash either way. */
  finish(committed: boolean): Promise<void>;
}

/** Wait for the login link to `address` in every mailbox, open it in the seat, trash its mail when the sign-in ends. */
export function startMailLink(address: string, since: Date, d: MailLinkDeps, wait: Omit<WaitOptions, "signal" | "exclude"> = {}): MailLinkRun {
  const ac = new AbortController();
  let used: FoundLink | null = null;
  let outcome: { action: string; ok: boolean } | null = null;
  const minutes = Math.round((wait.timeoutMs ?? DEFAULT_WAIT_MS) / 60_000);
  const manual = "Finish the sign-in by hand, as always (open the mail's link yourself).";

  const opened = (async () => {
    const { found, unread } = await firstLink(d.sources, address, since, { ...wait, signal: ac.signal }, d.say);
    if (!found) {
      if (ac.signal.aborted) outcome = { action: "sign-in ended before a login mail arrived", ok: false };
      else if (unread === d.sources.length) (d.say(manual), (outcome = { action: "login mail not read; manual sign-in", ok: false }));
      else (d.say(`No login mail arrived within ${minutes} minutes. ${manual}`), (outcome = { action: `no login mail within ${minutes} minutes; manual sign-in`, ok: false }));
      return;
    }
    used = found;
    d.say(`Login mail found in ${found.from.name}; opening its sign-in link.`);
    try {
      await d.open(found.link.url);
    } catch {
      d.say("Could not open this account's browser; open the mail's link yourself.");
    }
  })();

  return {
    opened,
    async finish(committed: boolean) {
      ac.abort();
      await opened;
      if (used) {
        // The link is single-use: once opened, its mail has done its job whatever the sign-in's verdict.
        let removed = true;
        try {
          await used.from.source.remove(used.link.messageId);
        } catch (e) {
          removed = false;
          d.say(`The login mail stays in ${used.from.name}: ${e instanceof Error ? e.message : "it could not be moved to the trash"}.`);
        }
        const where = removed ? "mail moved to the trash" : "mail left in place";
        outcome = committed ? { action: `signed in with the login mail's link; ${where}`, ok: true } : { action: `login mail's link opened, sign-in not saved; ${where}`, ok: false };
      }
      if (outcome) d.activity(outcome.action, outcome.ok);
    },
  };
}
