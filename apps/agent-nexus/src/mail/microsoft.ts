/**
 * "Sign in with Microsoft" for a login mailbox: OAuth 2.0 authorization code
 * with PKCE and a loopback redirect, through Agent Nexus's own app
 * ({@link BUILTIN_MICROSOFT_CLIENT_ID}) on the `common` endpoint, so work,
 * school and personal Outlook accounts all sign in on Microsoft's own page with
 * nothing to type. Offered only where this build or machine has that app.
 */

import * as crypto from "node:crypto";

import { GRAPH, LOGIN, MAIL_SCOPES, MailAuthError, errorCode, storeToken, type FetchLike, type TokenVault } from "../login-mail.js";
import { DEFAULT_SIGN_IN_TIMEOUT_MS, httpLoopbackListen, type LoopbackHandler, type LoopbackListen } from "./gmail.js";
import { fetched } from "../provenance.js";

/** 8.1: what this module reads from outside is untrusted (src/provenance.ts). */
export const FETCHED = fetched("Microsoft sign-in and Graph: the mailbox address");

/** Every account kind; refreshes go to the same endpoint. */
export const COMMON_TENANT = "common";
const HINT = "Settings › Login mail";
const SCOPES = `${MAIL_SCOPES} openid email`;

const page = (line: string) => `<!doctype html><html><head><meta charset="utf-8"><title>agent-nexus</title></head><body><p>${line}</p></body></html>`;
const PAGE_DONE = page("You can close this window and return to agent-nexus.");
const PAGE_FAILED = page("This sign-in did not go through. You can close this window and return to agent-nexus.");
const PAGE_NOT_FOUND = page("Not found.");

const b64url = (b: Buffer) => b.toString("base64url");
const safeCode = (s: string | null) => (s && /^[A-Za-z_.]{1,64}$/.test(s) ? s : "unknown");
const form = (o: Record<string, string>) => new URLSearchParams(o).toString();
const FORM = { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" };

export interface MicrosoftSignInDeps {
  fetch: FetchLike;
  vault: TokenVault;
  openUrl: (url: string) => void;
  say?: (line: string) => void;
  listen?: LoopbackListen;
  now?: () => Date;
  timeoutMs?: number;
}

/** Signs the mailbox in through the browser, keeps the grant in the vault and reads the mailbox's address. */
export async function microsoftLoopbackSignIn(clientId: string, d: MicrosoftSignInDeps, tenant = COMMON_TENANT): Promise<{ mailbox: string | null }> {
  const now = d.now ?? (() => new Date());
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
    // A request without our state is not Microsoft's answer to this run: refuse it and keep waiting.
    if (done || u.searchParams.get("state") !== state) return { status: 400, html: PAGE_FAILED };
    const code = u.searchParams.get("code");
    const err = u.searchParams.get("error");
    done = true;
    if (err || !code) {
      rejectCode(new MailAuthError(`Microsoft did not grant the sign-in (${safeCode(err)}). Try again in ${HINT}.`));
      return { status: 400, html: PAGE_FAILED };
    }
    resolveCode(code);
    return { status: 200, html: PAGE_DONE };
  };

  const server = await (d.listen ?? httpLoopbackListen)(handler);
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    const redirectUri = `http://127.0.0.1:${server.port}/`;
    const q = new URLSearchParams({
      client_id: clientId,
      response_type: "code",
      redirect_uri: redirectUri,
      response_mode: "query",
      scope: SCOPES,
      state,
      code_challenge: challenge,
      code_challenge_method: "S256",
      prompt: "select_account",
    });
    const authUrl = `${LOGIN}/${tenant}/oauth2/v2.0/authorize?${q.toString()}`;
    d.say?.(`Opening Microsoft's sign-in in the browser — sign in there as the mailbox to read. If nothing opens, visit: ${authUrl}`);
    const ms = d.timeoutMs ?? DEFAULT_SIGN_IN_TIMEOUT_MS;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new MailAuthError(`the Microsoft sign-in did not finish within ${Math.max(1, Math.round(ms / 60_000))} minutes; try again in ${HINT}.`)), ms);
    });
    try {
      d.openUrl(authUrl);
    } catch {
      d.say?.("Could not open the browser; open the address above yourself.");
    }
    const code = await Promise.race([callback, timeout]);
    const res = await d.fetch(`${LOGIN}/${tenant}/oauth2/v2.0/token`, {
      method: "POST",
      headers: FORM,
      body: form({ grant_type: "authorization_code", client_id: clientId, code, redirect_uri: redirectUri, code_verifier: verifier, scope: SCOPES }),
    });
    if (!res.ok) throw new MailAuthError(`Microsoft refused the sign-in (${await errorCode(res)}); nothing was stored.`);
    const access = storeToken(d.vault, ((await res.json()) ?? {}) as Record<string, unknown>, null, now());
    const me = await d.fetch(`${GRAPH}/me?$select=mail,userPrincipalName`, { method: "GET", headers: { Authorization: `Bearer ${access}`, Accept: "application/json" } });
    const m = me.ok ? (((await me.json().catch(() => null)) ?? {}) as Record<string, unknown>) : {};
    const mailbox = typeof m.mail === "string" && m.mail ? m.mail : typeof m.userPrincipalName === "string" && m.userPrincipalName ? m.userPrincipalName : null;
    return { mailbox };
  } finally {
    if (timer) clearTimeout(timer);
    server.close();
  }
}
