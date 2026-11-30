/**
 * The OAuth apps behind "Sign in with Microsoft" / "Sign in with Google", so a
 * mailbox connects with one click instead of typing an app registration
 * (owner, 2026-11-29). Both are public clients of installed apps: the Microsoft
 * one has no secret at all, and Google documents the "secret" of a Desktop-app
 * client as not confidential.
 *
 * No app is built in (owner, 2026-11-29: no publisher yet). A machine can name
 * its own in `login-mail-apps.json` under the agent-switch home — no secret in
 * it, only public client ids — and the one-click way works there. Without one,
 * the settings page offers Mail on this Mac and IMAP only.
 *
 * Microsoft: an Entra app registration, "Accounts in any organizational
 * directory and personal Microsoft accounts", public client redirect URI
 * http://127.0.0.1 (any port is accepted on loopback), "Allow public client
 * flows" on, delegated Graph permissions Mail.ReadWrite, offline_access,
 * openid, email.
 *
 * Google: a Google Cloud OAuth client of type "Desktop app", Gmail API enabled,
 * scope gmail.modify (a restricted scope: until the app is verified, Google
 * shows a warning and admits only the project's test users).
 */

import * as fs from "node:fs";
import * as path from "node:path";

import { ROOT } from "../profiles.js";
import { validClientId, validTenant } from "../login-mail.js";

export const BUILTIN_MICROSOFT_CLIENT_ID: string | null = null;

export const BUILTIN_GOOGLE_CLIENT: { clientId: string; clientSecret: string } | null = null;

export const LOCAL_APPS_FILE = path.join(ROOT, "login-mail-apps.json");

function local(file: string): Record<string, unknown> {
  try {
    const r = JSON.parse(fs.readFileSync(file, "utf8")) as unknown;
    return r && typeof r === "object" && !Array.isArray(r) ? (r as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/** The Microsoft app for "Sign in with Microsoft": this machine's own, else the built-in one. `common` takes every account kind. */
export function microsoftApp(file: string = LOCAL_APPS_FILE): { clientId: string; tenant: string } | null {
  const m = local(file).microsoft as Record<string, unknown> | undefined;
  if (m && validClientId(m.clientId)) return { clientId: m.clientId, tenant: validTenant(m.tenant) ? m.tenant : "common" };
  return BUILTIN_MICROSOFT_CLIENT_ID ? { clientId: BUILTIN_MICROSOFT_CLIENT_ID, tenant: "common" } : null;
}

/** The Google client for "Sign in with Google": this machine's own, else the built-in one. */
export function googleApp(file: string = LOCAL_APPS_FILE): { clientId: string; clientSecret: string } | null {
  const g = local(file).google as Record<string, unknown> | undefined;
  if (g && typeof g.clientId === "string" && /^[A-Za-z0-9._-]{8,200}$/.test(g.clientId) && typeof g.clientSecret === "string" && g.clientSecret) return { clientId: g.clientId, clientSecret: g.clientSecret };
  return BUILTIN_GOOGLE_CLIENT;
}

/** Which one-click ways exist on this machine. */
export const builtinApps = (file: string = LOCAL_APPS_FILE) => ({ microsoft: microsoftApp(file) !== null, google: googleApp(file) !== null });
