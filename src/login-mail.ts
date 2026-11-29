/**
 * The login mail, read by code (road-to-a-profile-that-stays-its-own-account,
 * Phase 6). Claude's sign-in mail carries a link, not a code; opened in the
 * browser that asked for it, it signs in. This module finds that one mail in a
 * dedicated Microsoft 365 mailbox and moves it to Deleted Items afterwards
 * (Graph's DELETE on a message, recoverable — DP4).
 *
 * Constraint 6: this is code, not an agent. A fixed query, a fixed sender
 * allow-list and a link-host allow-list; mail content is untrusted data, never
 * evaluated, never fetched (the link is handed to the account's browser only),
 * never logged. Constraint 7: off until `agent-switch mail setup` ran — without
 * settings and a stored sign-in, {@link loginMailSource} returns null before any
 * network call. Constraint 8 / no token in a file: the Microsoft tokens live only
 * in the OS keychain under {@link MAIL_TOKEN_SERVICE}.
 *
 * Refreshing the Graph token here is fine: ADR-004 is about Claude's tokens.
 */

import * as fs from "node:fs";
import * as path from "node:path";

import { ROOT, ensureRoot } from "./profiles.js";
import * as keychain from "./keychain.js";

/** Sender domains a login mail may come from (exact domain of the From address). */
export const LOGIN_MAIL_SENDER_DOMAINS = ["anthropic.com", "mail.anthropic.com"] as const;
/** Hosts a login link may point at; anything else is dropped. */
export const LOGIN_LINK_HOSTS = ["claude.ai", "www.claude.ai", "console.anthropic.com"] as const;
/** Paths of a sign-in link on those hosts (a footer link to the home page is not one). Confirmed live in 0.7/0.8. */
export const SIGN_IN_PATHS = ["/magic-link", "/login"] as const;

export const MAIL_SCOPES = "Mail.ReadWrite offline_access";
export const MAIL_TOKEN_SERVICE = "agent-switch.login-mail.graph";
export const MAIL_SETTINGS_FILE = path.join(ROOT, "login-mail.json");
export const MAIL_USED_FILE = path.join(ROOT, "login-mail-used.json");
export const DEFAULT_WAIT_MS = 3 * 60_000;
export const DEFAULT_INTERVAL_MS = 5_000;
/** An opened link's mail is removed this long after it was opened, if the sign-in did not commit first. */
export const UNUSED_REMOVE_MS = 10 * 60_000;
export const SETUP_HINT = "agent-switch mail setup --client-id <app id> --tenant <tenant>";

const GRAPH = "https://graph.microsoft.com/v1.0";
const LOGIN = "https://login.microsoftonline.com";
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
 * The login link for `address`: a mail from an allow-listed Anthropic domain,
 * addressed to `address`, received at or after `since`, newest first, whose
 * body holds an allow-listed sign-in link. Null when none qualifies.
 */
export function pickLoginLink(messages: readonly MailMessage[], o: PickOptions): LoginLink | null {
  const since = o.since.getTime();
  const latest = o.now.getTime() + FUTURE_SKEW_MS;
  const excluded = new Set(o.exclude ?? []);
  const dated = messages
    .filter((m) => m && typeof m.id === "string" && m.id && !excluded.has(m.id))
    .map((m) => ({ m, at: Date.parse(m.receivedDateTime ?? "") }))
    .filter(({ m, at }) => Number.isFinite(at) && at >= since && at <= latest && fromAllowedSender(m) && addressedTo(m, o.address))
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

const realSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

async function errorCode(res: FetchResponse): Promise<string> {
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
    const sleep = opts.sleep ?? realSleep;
    const interval = opts.intervalMs ?? DEFAULT_INTERVAL_MS;
    const deadline = now().getTime() + (opts.timeoutMs ?? DEFAULT_WAIT_MS);
    const q = new URLSearchParams({
      $filter: `receivedDateTime ge ${since.toISOString()}`,
      $select: "id,receivedDateTime,from,toRecipients,body",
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
      if (res && (res.status === 401 || res.status === 403)) throw new MailAuthError(`the mailbox refused the read (${await errorCode(res)}). Sign in again: agent-switch mail setup`);
      if (res?.ok) {
        const body = ((await res.json().catch(() => null)) ?? {}) as { value?: unknown };
        const found = pickLoginLink(Array.isArray(body.value) ? (body.value as MailMessage[]) : [], { address, since, now: now(), exclude: opts.exclude });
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

// ---------- settings (agent-switch's own; absent = off) ----------

export interface MailSettings {
  clientId: string;
  tenant: string;
  mailbox: string | null;
  dedicatedConfirmedAt: string | null;
}

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TENANT = /^[A-Za-z0-9][A-Za-z0-9.-]{0,252}$/;
export const validClientId = (s: unknown): s is string => typeof s === "string" && GUID.test(s);
export const validTenant = (s: unknown): s is string => typeof s === "string" && TENANT.test(s) && !s.includes("..");

export function readMailSettings(file: string = MAIL_SETTINGS_FILE): MailSettings | null {
  let r: Record<string, unknown>;
  try {
    r = (JSON.parse(fs.readFileSync(file, "utf8")) ?? {}) as Record<string, unknown>;
  } catch {
    return null;
  }
  if (!validClientId(r.clientId) || !validTenant(r.tenant)) return null;
  const s = (v: unknown) => (typeof v === "string" && v ? v : null);
  return { clientId: r.clientId, tenant: r.tenant, mailbox: s(r.mailbox), dedicatedConfirmedAt: s(r.dedicatedConfirmedAt) };
}

export function writeMailSettings(next: MailSettings, file: string = MAIL_SETTINGS_FILE): void {
  if (file === MAIL_SETTINGS_FILE) ensureRoot();
  const out: MailSettings = { clientId: next.clientId, tenant: next.tenant, mailbox: next.mailbox, dedicatedConfirmedAt: next.dedicatedConfirmedAt };
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(out, null, 2) + "\n", { mode: 0o600 });
  fs.renameSync(tmp, file);
}

// ---------- the token vault: the OS keychain only ----------

export interface TokenVault {
  get(): string | null;
  set(value: string): boolean;
  delete(): boolean;
}

/** agent-switch's own keychain entry (macOS). Elsewhere there is no keychain helper yet, so the feature stays off. */
export function keychainVault(): TokenVault {
  return {
    get: () => keychain.getPassword(MAIL_TOKEN_SERVICE),
    set: (v) => keychain.addPassword(MAIL_TOKEN_SERVICE, v),
    delete: () => keychain.deletePassword(MAIL_TOKEN_SERVICE),
  };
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

function storeToken(vault: TokenVault, json: Record<string, unknown>, previousRefresh: string | null, now: Date): string {
  const access = typeof json.access_token === "string" ? json.access_token : "";
  if (!access) throw new MailAuthError("Microsoft returned no access grant. Sign in again: agent-switch mail setup");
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
  if (!stored) throw new MailAuthError(`not signed in to the login mailbox. Sign in: agent-switch mail setup`);
  if (stored.expires_at - 60_000 > now().getTime()) return stored.access_token;
  if (!stored.refresh_token) throw new MailAuthError("the mailbox sign-in ended. Sign in again: agent-switch mail setup");
  const res = await fetch(`${LOGIN}/${settings.tenant}/oauth2/v2.0/token`, {
    method: "POST",
    headers: FORM,
    body: form({ grant_type: "refresh_token", client_id: settings.clientId, refresh_token: stored.refresh_token, scope: MAIL_SCOPES }),
  });
  if (!res.ok) throw new MailAuthError(`the mailbox sign-in ended (Microsoft: ${await errorCode(res)}). Sign in again: agent-switch mail setup`);
  return storeToken(vault, ((await res.json()) ?? {}) as Record<string, unknown>, stored.refresh_token, now());
}

export interface DeviceCodeDeps {
  fetch: FetchLike;
  vault: TokenVault;
  say: (line: string) => void;
  sleep?: (ms: number) => Promise<void>;
  now?: () => Date;
}

/**
 * OAuth 2.0 device-code sign-in to the mailbox: prints the code and the URL
 * (Microsoft's own page signs in; constraint 4), polls the token endpoint, keeps
 * the grant in the vault and reads the mailbox's address.
 */
export async function deviceCodeSignIn(settings: MailSettings, d: DeviceCodeDeps): Promise<{ mailbox: string | null }> {
  const sleep = d.sleep ?? realSleep;
  const now = d.now ?? (() => new Date());
  const base = `${LOGIN}/${settings.tenant}/oauth2/v2.0`;
  const dc = await d.fetch(`${base}/devicecode`, { method: "POST", headers: FORM, body: form({ client_id: settings.clientId, scope: MAIL_SCOPES }) });
  if (!dc.ok) throw new MailAuthError(`Microsoft refused the device sign-in (${await errorCode(dc)}). Check --client-id and --tenant, and that the app registration allows public client flows.`);
  const j = ((await dc.json()) ?? {}) as Record<string, unknown>;
  const deviceCode = typeof j.device_code === "string" ? j.device_code : "";
  const userCode = typeof j.user_code === "string" ? j.user_code : "";
  const uri = typeof j.verification_uri === "string" ? j.verification_uri : "";
  if (!deviceCode || !userCode || !/^https:\/\//.test(uri)) throw new MailAuthError("Microsoft's device sign-in answer was incomplete; nothing was stored.");
  d.say(`Open ${uri} and enter the code ${userCode} — sign in there as the dedicated login mailbox.`);
  let interval = (typeof j.interval === "number" ? j.interval : 5) * 1000;
  const ends = now().getTime() + (typeof j.expires_in === "number" ? j.expires_in : 900) * 1000;
  for (;;) {
    if (now().getTime() >= ends) throw new MailAuthError("the device code expired before the sign-in finished; run agent-switch mail setup again.");
    await sleep(interval);
    const res = await d.fetch(`${base}/token`, {
      method: "POST",
      headers: FORM,
      body: form({ grant_type: "urn:ietf:params:oauth:grant-type:device_code", client_id: settings.clientId, device_code: deviceCode }),
    });
    if (res.ok) {
      const access = storeToken(d.vault, ((await res.json()) ?? {}) as Record<string, unknown>, null, now());
      const me = await d.fetch(`${GRAPH}/me?$select=mail,userPrincipalName`, { method: "GET", headers: { Authorization: `Bearer ${access}`, Accept: "application/json" } });
      const m = me.ok ? (((await me.json()) ?? {}) as Record<string, unknown>) : {};
      const mailbox = typeof m.mail === "string" && m.mail ? m.mail : typeof m.userPrincipalName === "string" && m.userPrincipalName ? m.userPrincipalName : null;
      return { mailbox };
    }
    const code = await errorCode(res);
    if (code === "authorization_pending") continue;
    if (code === "slow_down") {
      interval += 5000;
      continue;
    }
    throw new MailAuthError(`the mailbox sign-in did not finish (Microsoft: ${code}); nothing was stored.`);
  }
}

/** The configured source, or null — decided without any network call. */
export function loginMailSource(o: { settings: MailSettings | null; vault: TokenVault; fetch: FetchLike }): LoginMailSource | null {
  if (!o.settings || !parseStored(o.vault.get())) return null;
  const settings = o.settings;
  return new GraphMailSource({ fetch: o.fetch, token: () => accessToken(settings, o.vault, o.fetch) });
}

/** `mail status`: state and mailbox address; reads the vault only to know whether a sign-in exists. */
export function mailStatusLines(settings: MailSettings | null, vaultRaw: string | null): string[] {
  if (!settings) return ["Login mail: not set up (off). Nothing reads mail; `login` works as always.", `Set up a dedicated mailbox that receives only login mail: ${SETUP_HINT}`];
  const signedIn = parseStored(vaultRaw) !== null;
  return [
    `Login mail: ${signedIn ? "on" : "set up, not signed in"} — Microsoft Graph, tenant ${settings.tenant}, app ${settings.clientId}.`,
    `Mailbox: ${settings.mailbox ?? "(not read yet)"}${settings.dedicatedConfirmedAt ? `, confirmed as receiving only login mail on ${settings.dedicatedConfirmedAt.slice(0, 10)}` : ""}.`,
    signedIn ? "Signed in (kept in the keychain only). Use it with: agent-switch login <name> --mail-link" : "Sign in: agent-switch mail setup",
  ];
}

export function mailStatusJson(settings: MailSettings | null, vaultRaw: string | null): { configured: boolean; signedIn: boolean; mailbox: string | null; tenant: string | null } {
  return { configured: !!settings, signedIn: !!settings && parseStored(vaultRaw) !== null, mailbox: settings?.mailbox ?? null, tenant: settings?.tenant ?? null };
}

// ---------- used message ids (ids only, no content) ----------

export interface UsedStore {
  ids(): string[];
  add(id: string, now?: Date): void;
  drop(id: string): void;
}

export function usedStoreAt(file: string = MAIL_USED_FILE): UsedStore {
  const read = (): { id: string; at: string }[] => {
    try {
      const r = JSON.parse(fs.readFileSync(file, "utf8")) as { used?: unknown };
      return Array.isArray(r.used) ? r.used.filter((u): u is { id: string; at: string } => !!u && typeof u.id === "string" && typeof u.at === "string").map((u) => ({ id: u.id, at: u.at })) : [];
    } catch {
      return [];
    }
  };
  const write = (used: { id: string; at: string }[]) => {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ used }, null, 2) + "\n", { mode: 0o600 });
    fs.renameSync(tmp, file);
  };
  return {
    ids: () => read().map((u) => u.id),
    add: (id, now = new Date()) => write([...read().filter((u) => u.id !== id), { id, at: now.toISOString() }]),
    drop: (id) => write(read().filter((u) => u.id !== id)),
  };
}

/** Remove every message an earlier run recorded as used; a failed removal stays recorded. */
export async function sweepUsed(source: LoginMailSource, used: UsedStore): Promise<number> {
  let n = 0;
  for (const id of used.ids()) {
    try {
      await source.remove(id);
      used.drop(id);
      n++;
    } catch {
      /* stays recorded for the next run */
    }
  }
  return n;
}

// ---------- 6.4 assisted mode ----------

export interface MailLinkDeps {
  source: LoginMailSource;
  used: UsedStore;
  /** Open the link in the account's own browser seat. */
  open(url: string): Promise<void>;
  /** One activity line per use: the outcome, never the link. */
  activity(action: string, ok: boolean): void;
  say(line: string): void;
  setTimer(fn: () => void, ms: number): () => void;
}

export interface MailLinkRun {
  /** Settles once the wait ended (link opened, timeout, error or abort). */
  opened: Promise<void>;
  /** The sign-in ended; `committed` = the staged sign-in was saved. */
  finish(committed: boolean): Promise<void>;
}

/** Wait for the login link to `address`, open it in the seat, remove its mail after the commit or {@link UNUSED_REMOVE_MS}. */
export function startMailLink(address: string, since: Date, d: MailLinkDeps, wait: Omit<WaitOptions, "signal" | "exclude"> = {}): MailLinkRun {
  const ac = new AbortController();
  let usedId: string | null = null;
  let cancelTimer: (() => void) | null = null;
  let outcome: { action: string; ok: boolean } | null = null;
  const minutes = Math.round((wait.timeoutMs ?? DEFAULT_WAIT_MS) / 60_000);

  const removeNow = async (): Promise<boolean> => {
    const id = usedId;
    if (!id) return true;
    try {
      await d.source.remove(id);
      d.used.drop(id);
      usedId = null;
      return true;
    } catch {
      d.say("Could not move the login mail to Deleted Items now; the next `login --mail-link` run will.");
      return false;
    }
  };

  const opened = (async () => {
    let link: LoginLink | null;
    try {
      link = await d.source.waitForLink(address, since, { ...wait, signal: ac.signal, exclude: d.used.ids() });
    } catch (e) {
      const why = e instanceof MailAuthError ? e.message : "the mailbox could not be read";
      d.say(`Login mail: ${why}. Finish the sign-in by hand, as always (open the mail's link yourself).`);
      outcome = { action: "login mail not read; manual sign-in", ok: false };
      return;
    }
    if (!link) {
      if (!ac.signal.aborted) d.say(`No login mail arrived within ${minutes} minutes. Finish the sign-in by hand, as always (open the mail's link yourself).`);
      outcome = { action: ac.signal.aborted ? "sign-in ended before a login mail arrived" : `no login mail within ${minutes} minutes; manual sign-in`, ok: false };
      return;
    }
    usedId = link.messageId;
    d.used.add(link.messageId);
    d.say("Login mail found; opening its sign-in link in this account's browser.");
    try {
      await d.open(link.url);
    } catch {
      d.say("Could not open this account's browser; open the mail's link yourself.");
    }
    cancelTimer = d.setTimer(() => void removeNow(), UNUSED_REMOVE_MS);
  })();

  return {
    opened,
    async finish(committed: boolean) {
      ac.abort();
      await opened;
      if (usedId) {
        if (committed) {
          cancelTimer?.();
          const removed = await removeNow();
          outcome = { action: removed ? "signed in with the login mail's link; mail moved to Deleted Items" : "signed in with the login mail's link; mail removal pending", ok: true };
        } else {
          outcome = { action: "login mail's link opened, sign-in not saved; mail removed after 10 minutes or on the next --mail-link run", ok: false };
        }
      }
      if (outcome) d.activity(outcome.action, outcome.ok);
    },
  };
}
