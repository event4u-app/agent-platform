/**
 * The login mail from a Gmail mailbox (Gmail API), with Google's OAuth 2.0 for
 * installed apps (loopback redirect + PKCE). Same discipline as the Microsoft
 * source in ../login-mail.ts: a fixed, narrow query, the sender and recipient
 * re-checked by {@link pickLoginLink}, mail content is untrusted data (never
 * evaluated, never logged), and errors carry our own message naming the fix —
 * never a response body, a token or the client secret.
 *
 * One keychain entry per mailbox holds everything the refresh needs:
 * `{ access_token, refresh_token, expires_at, client_secret }`. A Desktop-app
 * client secret is not confidential by Google's own definition, but it still
 * stays out of files.
 */

import * as crypto from "node:crypto";
import * as http from "node:http";
import type { AddressInfo } from "node:net";

import {
  DEFAULT_INTERVAL_MS,
  DEFAULT_WAIT_MS,
  LOGIN_MAIL_SENDER_DOMAINS,
  MailAuthError,
  pickLoginLink,
  type FetchLike,
  type FetchResponse,
  type LoginLink,
  type LoginMailSource,
  type MailMessage,
  type TokenVault,
  type WaitOptions,
  sleepUnless,
} from "../login-mail.js";
import { fetched } from "../provenance.js";

/** 8.1: what this module reads from outside is untrusted (src/provenance.ts). */
export const FETCHED = fetched("Gmail API: login mail and the sign-in grant");

/** `gmail.modify` is the narrowest scope that can move a message to Trash. */
export const GMAIL_SCOPE = "https://www.googleapis.com/auth/gmail.modify";
export const GMAIL_SCOPES = `${GMAIL_SCOPE} openid email`;
export const GMAIL_SIGN_IN_HINT = "Settings › Login mail";
/** Message ids this source hands out carry this prefix, so they cannot be confused with Graph ids. */
export const GMAIL_ID_PREFIX = "gmail:";
export const DEFAULT_SIGN_IN_TIMEOUT_MS = 5 * 60_000;

const AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const GMAIL = "https://gmail.googleapis.com/gmail/v1/users/me";

export interface GoogleClient {
  clientId: string;
  clientSecret: string;
}

// ---------- the vault entry ----------

interface StoredGoogleToken {
  access_token: string;
  refresh_token: string | null;
  expires_at: number;
  client_secret: string | null;
}

function parseStored(raw: string | null): StoredGoogleToken | null {
  if (!raw) return null;
  try {
    const r = JSON.parse(raw) as Record<string, unknown>;
    if (typeof r.access_token !== "string" || !r.access_token) return null;
    const s = (v: unknown) => (typeof v === "string" && v ? v : null);
    return { access_token: r.access_token, refresh_token: s(r.refresh_token), expires_at: typeof r.expires_at === "number" ? r.expires_at : 0, client_secret: s(r.client_secret) };
  } catch {
    return null;
  }
}

function storeToken(vault: TokenVault, json: Record<string, unknown>, previousRefresh: string | null, clientSecret: string | null, now: Date): string {
  const access = typeof json.access_token === "string" ? json.access_token : "";
  if (!access) throw new MailAuthError(`Google returned no access grant. Sign in again: ${GMAIL_SIGN_IN_HINT}`);
  const expiresIn = typeof json.expires_in === "number" ? json.expires_in : Number(json.expires_in) || 3600;
  const stored: StoredGoogleToken = {
    access_token: access,
    // Google's refresh answer carries no new refresh token; the old one stays valid.
    refresh_token: typeof json.refresh_token === "string" && json.refresh_token ? json.refresh_token : previousRefresh,
    expires_at: now.getTime() + expiresIn * 1000,
    client_secret: clientSecret,
  };
  if (!vault.set(JSON.stringify(stored))) throw new MailAuthError("the keychain did not take the mailbox sign-in (it is kept only there, so nothing was stored).");
  return access;
}

async function errorCode(res: FetchResponse): Promise<string> {
  try {
    const e = ((await res.json()) ?? {}) as Record<string, unknown>;
    const inner = e.error as Record<string, unknown> | undefined;
    const code = typeof e.error === "string" ? e.error : typeof inner?.status === "string" ? (inner.status as string) : "";
    return /^[A-Za-z_.]{1,64}$/.test(code) ? code : `HTTP ${res.status}`;
  } catch {
    return `HTTP ${res.status}`;
  }
}

const form = (o: Record<string, string>) => new URLSearchParams(o).toString();
const FORM = { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" };

/** A usable Gmail access grant, refreshed when it ends within a minute. Throws {@link MailAuthError} naming the fix. */
export async function googleAccessToken(client: Pick<GoogleClient, "clientId">, vault: TokenVault, fetch: FetchLike, now: () => Date = () => new Date()): Promise<string> {
  const stored = parseStored(vault.get());
  if (!stored) throw new MailAuthError(`not signed in to the login mailbox. Sign in: ${GMAIL_SIGN_IN_HINT}`);
  if (stored.expires_at - 60_000 > now().getTime()) return stored.access_token;
  if (!stored.refresh_token || !stored.client_secret) throw new MailAuthError(`the mailbox sign-in ended. Sign in again: ${GMAIL_SIGN_IN_HINT}`);
  const res = await fetch(TOKEN_URL, {
    method: "POST",
    headers: FORM,
    body: form({ grant_type: "refresh_token", client_id: client.clientId, client_secret: stored.client_secret, refresh_token: stored.refresh_token }),
  });
  if (!res.ok) {
    const code = await errorCode(res);
    // A Google outage is transient: a plain Error lets the polling loop keep going.
    if (res.status >= 500) throw new Error(`Google could not refresh the mailbox sign-in now (${code})`);
    throw new MailAuthError(`the mailbox sign-in ended (Google: ${code}). Sign in again: ${GMAIL_SIGN_IN_HINT}`);
  }
  return storeToken(vault, ((await res.json()) ?? {}) as Record<string, unknown>, stored.refresh_token, stored.client_secret, now());
}

// ---------- loopback sign-in ----------

export interface LoopbackResponse {
  status: number;
  html: string;
}
/** Called with the request's method and path+query; answers synchronously. */
export type LoopbackHandler = (method: string, requestUrl: string) => LoopbackResponse;
export type LoopbackListen = (handler: LoopbackHandler) => Promise<{ port: number; close(): void }>;

const page = (line: string) => `<!doctype html><html><head><meta charset="utf-8"><title>agent-nexus</title></head><body><p>${line}</p></body></html>`;
const PAGE_DONE = page("You can close this window and return to agent-nexus.");
const PAGE_FAILED = page("This sign-in did not go through. You can close this window and return to agent-nexus.");
const PAGE_NOT_FOUND = page("Not found.");

/** Binds 127.0.0.1 only, on an ephemeral port; the page never reflects request input. */
export const httpLoopbackListen: LoopbackListen = (handler) =>
  new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      let r: LoopbackResponse;
      try {
        r = handler(req.method ?? "GET", req.url ?? "/");
      } catch {
        r = { status: 500, html: PAGE_FAILED };
      }
      res.writeHead(r.status, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "Referrer-Policy": "no-referrer", "X-Content-Type-Options": "nosniff" });
      res.end(r.html);
    });
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const port = (server.address() as AddressInfo).port;
      resolve({
        port,
        close: () => {
          server.close();
          server.closeAllConnections?.();
        },
      });
    });
  });

export interface GoogleSignInDeps {
  fetch: FetchLike;
  vault: TokenVault;
  openUrl: (url: string) => void;
  say?: (line: string) => void;
  listen?: LoopbackListen;
  now?: () => Date;
  timeoutMs?: number;
}

const b64url = (b: Buffer) => b.toString("base64url");
const safeCode = (s: string | null) => (s && /^[A-Za-z_.]{1,64}$/.test(s) ? s : "unknown");

/**
 * OAuth 2.0 for installed apps: Google's own page signs in (in the browser),
 * the redirect lands on a one-shot 127.0.0.1 listener, `state` and PKCE S256
 * bind the answer to this run. Keeps the grant in the vault and reads the
 * mailbox's address from the Gmail profile.
 */
export async function googleLoopbackSignIn(client: GoogleClient, d: GoogleSignInDeps): Promise<{ mailbox: string | null }> {
  const now = d.now ?? (() => new Date());
  const listen = d.listen ?? httpLoopbackListen;
  const verifier = b64url(crypto.randomBytes(32));
  const challenge = b64url(crypto.createHash("sha256").update(verifier).digest());
  const state = b64url(crypto.randomBytes(16));

  let resolveCode!: (code: string) => void;
  let rejectCode!: (e: Error) => void;
  const callback = new Promise<string>((resolve, reject) => {
    resolveCode = resolve;
    rejectCode = reject;
  });
  let done = false;
  const handler: LoopbackHandler = (method, requestUrl) => {
    let u: URL;
    try {
      u = new URL(requestUrl, "http://127.0.0.1");
    } catch {
      return { status: 400, html: PAGE_FAILED };
    }
    if (method !== "GET" || u.pathname !== "/") return { status: 404, html: PAGE_NOT_FOUND };
    // A request without our state is not Google's answer to this run: refuse it and keep waiting.
    if (done || u.searchParams.get("state") !== state) return { status: 400, html: PAGE_FAILED };
    const code = u.searchParams.get("code");
    const err = u.searchParams.get("error");
    if (err || !code) {
      done = true;
      rejectCode(new MailAuthError(`Google did not grant the sign-in (${safeCode(err)}). Try again in ${GMAIL_SIGN_IN_HINT}.`));
      return { status: 400, html: PAGE_FAILED };
    }
    done = true;
    resolveCode(code);
    return { status: 200, html: PAGE_DONE };
  };

  const server = await listen(handler);
  const timers: ReturnType<typeof setTimeout>[] = [];
  try {
    const redirectUri = `http://127.0.0.1:${server.port}/`;
    const q = new URLSearchParams({
      client_id: client.clientId,
      redirect_uri: redirectUri,
      response_type: "code",
      scope: GMAIL_SCOPES,
      state,
      code_challenge: challenge,
      code_challenge_method: "S256",
      access_type: "offline",
      prompt: "consent",
    });
    const authUrl = `${AUTH_URL}?${q.toString()}`;
    d.say?.(`Opening Google's sign-in in the browser — sign in there as the mailbox to read. If nothing opens, visit: ${authUrl}`);
    const timeout = new Promise<never>((_, reject) => {
      const ms = d.timeoutMs ?? DEFAULT_SIGN_IN_TIMEOUT_MS;
      timers.push(setTimeout(() => reject(new MailAuthError(`the Google sign-in did not finish within ${Math.max(1, Math.round(ms / 60_000))} minutes; try again in ${GMAIL_SIGN_IN_HINT}.`)), ms));
    });
    try {
      d.openUrl(authUrl);
    } catch {
      d.say?.("Could not open the browser; open the address above yourself.");
    }
    const code = await Promise.race([callback, timeout]);

    const res = await d.fetch(TOKEN_URL, {
      method: "POST",
      headers: FORM,
      body: form({ grant_type: "authorization_code", code, client_id: client.clientId, client_secret: client.clientSecret, redirect_uri: redirectUri, code_verifier: verifier }),
    });
    if (!res.ok) throw new MailAuthError(`Google refused the sign-in (${await errorCode(res)}); nothing was stored. Check the OAuth client id and secret (a "Desktop app" client).`);
    const access = storeToken(d.vault, ((await res.json()) ?? {}) as Record<string, unknown>, null, client.clientSecret, now());
    const me = await d.fetch(`${GMAIL}/profile`, { method: "GET", headers: { Authorization: `Bearer ${access}`, Accept: "application/json" } });
    const p = me.ok ? (((await me.json().catch(() => null)) ?? {}) as Record<string, unknown>) : {};
    return { mailbox: typeof p.emailAddress === "string" && p.emailAddress ? p.emailAddress : null };
  } finally {
    for (const t of timers) clearTimeout(t);
    server.close();
  }
}

// ---------- Gmail message → MailMessage ----------

interface GmailHeader {
  name?: string | null;
  value?: string | null;
}
interface GmailPart {
  mimeType?: string | null;
  filename?: string | null;
  headers?: GmailHeader[] | null;
  body?: { data?: string | null; attachmentId?: string | null } | null;
  parts?: GmailPart[] | null;
}
export interface GmailMessage {
  id?: string | null;
  internalDate?: string | null;
  payload?: GmailPart | null;
}

const ADDR_SPEC = /^[^\s@<>",]+@[^\s@<>",]+$/;

function headerAddresses(value: string | null | undefined): string[] {
  if (typeof value !== "string") return [];
  const out: string[] = [];
  for (const part of value.split(",")) {
    const angle = /<([^<>]*)>/.exec(part);
    const a = (angle ? angle[1]! : part).trim();
    if (ADDR_SPEC.test(a)) out.push(a);
  }
  return out;
}

function header(p: GmailPart | null | undefined, name: string): string[] {
  return (p?.headers ?? []).filter((h) => typeof h?.name === "string" && h.name.toLowerCase() === name).map((h) => (typeof h.value === "string" ? h.value : ""));
}

function decodeData(data: string | null | undefined): string {
  if (typeof data !== "string" || !data) return "";
  try {
    return Buffer.from(data, "base64url").toString("utf8");
  } catch {
    return "";
  }
}

function collectBodies(p: GmailPart | null | undefined, out: { html: string | null; text: string | null }, depth: number): void {
  if (!p || depth > 12) return;
  const type = typeof p.mimeType === "string" ? p.mimeType.toLowerCase() : "";
  // Attachments are never read; only the inline text of the mail.
  const inline = !p.filename && !p.body?.attachmentId;
  if (inline && type === "text/html" && out.html === null) out.html = decodeData(p.body?.data);
  else if (inline && type === "text/plain" && out.text === null) out.text = decodeData(p.body?.data);
  for (const c of p.parts ?? []) collectBodies(c, out, depth + 1);
}

const GMAIL_ID = /^[A-Za-z0-9_-]{1,128}$/;
/** The id Gmail's receiving servers stamp on their own `Authentication-Results` (8.3). */
export const GMAIL_AUTHSERV = "mx.google.com";

/** The fields {@link pickLoginLink} needs; To and Cc both count as recipients. */
export function gmailToMailMessage(g: GmailMessage): MailMessage | null {
  if (!g || typeof g.id !== "string" || !GMAIL_ID.test(g.id)) return null;
  const internal = Number(g.internalDate);
  const dateHeader = Date.parse(header(g.payload, "date")[0] ?? "");
  const at = Number.isFinite(internal) && internal > 0 ? internal : dateHeader;
  const from = headerAddresses(header(g.payload, "from")[0])[0] ?? null;
  const recipients = [...header(g.payload, "to"), ...header(g.payload, "cc")].flatMap(headerAddresses);
  const bodies = { html: null as string | null, text: null as string | null };
  collectBodies(g.payload, bodies, 0);
  return {
    id: `${GMAIL_ID_PREFIX}${g.id}`,
    receivedDateTime: Number.isFinite(at) ? new Date(at).toISOString() : null,
    from: from ? { emailAddress: { address: from } } : null,
    toRecipients: recipients.map((address) => ({ emailAddress: { address } })),
    body: bodies.html !== null ? { contentType: "html", content: bodies.html } : bodies.text !== null ? { contentType: "text", content: bodies.text } : null,
    // The message's own headers in order; only Gmail's (mx.google.com) decides the sender (8.3).
    authenticationResults: header(g.payload, "authentication-results"),
    authserv: GMAIL_AUTHSERV,
    provenance: "untrusted",
  };
}

/** The search pre-filter; null when the address cannot be quoted safely. */
export function gmailQuery(address: string, since: Date): string | null {
  if (typeof address !== "string" || !ADDR_SPEC.test(address) || /['"()\\{}]/.test(address)) return null;
  const after = Math.floor(since.getTime() / 1000);
  if (!Number.isFinite(after)) return null;
  return `from:(${LOGIN_MAIL_SENDER_DOMAINS.join(" OR ")}) to:"${address}" after:${after}`;
}

function bareId(messageId: string): string {
  const id = messageId.startsWith(GMAIL_ID_PREFIX) ? messageId.slice(GMAIL_ID_PREFIX.length) : messageId;
  if (!GMAIL_ID.test(id)) throw new Error("not a Gmail message id");
  return id;
}

const refused = async (res: FetchResponse) => new MailAuthError(`the mailbox refused the read (${await errorCode(res)}). Sign in again: ${GMAIL_SIGN_IN_HINT}`);

export class GmailMailSource implements LoginMailSource {
  constructor(private readonly d: { fetch: FetchLike; token: () => Promise<string> }) {}

  private async get(url: string): Promise<FetchResponse | null> {
    const token = await this.d.token();
    try {
      return await this.d.fetch(url, { method: "GET", headers: { Authorization: `Bearer ${token}`, Accept: "application/json" } });
    } catch {
      return null; // transient (offline)
    }
  }

  async waitForLink(address: string, since: Date, opts: WaitOptions = {}): Promise<LoginLink | null> {
    const query = gmailQuery(address, since);
    if (!query) return null;
    const now = opts.now ?? (() => new Date());
    const sleep = opts.sleep ?? ((ms: number) => sleepUnless(ms, opts.signal));
    const interval = opts.intervalMs ?? DEFAULT_INTERVAL_MS;
    const deadline = now().getTime() + (opts.timeoutMs ?? DEFAULT_WAIT_MS);
    const excluded = new Set(opts.exclude ?? []);
    const listUrl = `${GMAIL}/messages?${new URLSearchParams({ q: query, maxResults: "10" }).toString()}`;
    // A fetched message does not change; it is read once per wait.
    const seen = new Map<string, MailMessage>();
    for (;;) {
      if (opts.signal?.aborted) return null;
      let res: FetchResponse | null = null;
      try {
        res = await this.get(listUrl);
      } catch (e) {
        if (e instanceof MailAuthError) throw e;
        res = null;
      }
      if (res && (res.status === 401 || res.status === 403)) throw await refused(res);
      if (res?.ok) {
        const body = ((await res.json().catch(() => null)) ?? {}) as { messages?: unknown };
        const ids = (Array.isArray(body.messages) ? body.messages : [])
          .map((m) => (m && typeof (m as { id?: unknown }).id === "string" ? ((m as { id: string }).id) : ""))
          .filter((id) => GMAIL_ID.test(id) && !excluded.has(`${GMAIL_ID_PREFIX}${id}`));
        const messages: MailMessage[] = [];
        for (const id of ids.slice(0, 10)) {
          if (opts.signal?.aborted) return null;
          let m = seen.get(id);
          if (!m) {
            let r: FetchResponse | null = null;
            try {
              r = await this.get(`${GMAIL}/messages/${encodeURIComponent(id)}?format=full`);
            } catch (e) {
              if (e instanceof MailAuthError) throw e;
            }
            if (r && (r.status === 401 || r.status === 403)) throw await refused(r);
            if (!r?.ok) continue;
            const converted = gmailToMailMessage(((await r.json().catch(() => null)) ?? {}) as GmailMessage);
            if (!converted || converted.id !== `${GMAIL_ID_PREFIX}${id}`) continue;
            seen.set(id, converted);
            m = converted;
          }
          messages.push(m);
        }
        const found = pickLoginLink(messages, { address, since, now: now(), exclude: opts.exclude });
        if (found) return found;
      }
      if (opts.signal?.aborted) return null;
      const left = deadline - now().getTime();
      if (left <= 0) return null;
      await sleep(Math.min(interval, left));
    }
  }

  /** Moves the message to Trash (recoverable for 30 days). */
  async remove(messageId: string): Promise<void> {
    const id = bareId(messageId);
    const res = await this.d.fetch(`${GMAIL}/messages/${encodeURIComponent(id)}/trash`, { method: "POST", headers: { Authorization: `Bearer ${await this.d.token()}`, Accept: "application/json" } });
    if (res.ok || res.status === 404) return;
    throw new Error(`the mailbox did not remove the message (${await errorCode(res)})`);
  }
}
