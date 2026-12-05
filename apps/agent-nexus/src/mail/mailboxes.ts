/**
 * The login mailboxes (owner, 2026-11-29): Mail on this Mac (Apple Mail's own
 * accounts, nothing stored here), any IMAP server (password or app password),
 * and Microsoft 365 / Outlook or Gmail through Agent Nexus's own sign-in app
 * once one ships. `login` waits in all of them at once for the mail to the
 * account's address, so there is nothing to route: a mailbox that never gets
 * that mail simply never finds it.
 *
 * The file holds no secret. IMAP passwords and OAuth grants live in the OS
 * keychain, one entry per mailbox ({@link vaultFor}).
 */

import * as fs from "node:fs";
import * as path from "node:path";

import { ensureRoot } from "../profiles.js";
import * as keychain from "../keychain.js";
import { refuseSecretsIn } from "../store-guard.js";
import { MAIL_SETTINGS_FILE, MAIL_TOKEN_SERVICE, validClientId, validTenant, type TokenVault } from "../login-mail.js";

export type MailboxKind = "mail-app" | "microsoft" | "google" | "imap";

export interface MailAppMailbox {
  kind: "mail-app";
}
export interface MicrosoftMailbox {
  kind: "microsoft";
  clientId: string;
  tenant: string;
}
export interface GoogleMailbox {
  kind: "google";
  clientId: string;
}
export interface ImapMailbox {
  kind: "imap";
  host: string;
  port: number;
  secure: boolean;
  user: string;
}

export type Mailbox = (MailAppMailbox | MicrosoftMailbox | GoogleMailbox | ImapMailbox) & {
  id: string;
  /** The mailbox's own address, as the provider reports it (or as entered for IMAP); null for Mail on this Mac. */
  address: string | null;
  addedAt: string;
};

export interface MailConfig {
  v: 3;
  mailboxes: Mailbox[];
}

/** Mail on this Mac is one source however many accounts Mail has. */
export const MAIL_APP_ID = "mail-app";

const ID = /^[a-z0-9][a-z0-9-]{0,39}$/;
const HOST = /^[A-Za-z0-9][A-Za-z0-9.-]{0,252}$/;
const ADDRESS = /^[^\s@"'<>()\\,;]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/;

export const validId = (s: unknown): s is string => typeof s === "string" && ID.test(s);
export const validHost = (s: unknown): s is string => typeof s === "string" && HOST.test(s) && !s.includes("..");
export const validAddress = (s: unknown): s is string => typeof s === "string" && ADDRESS.test(s);
export const validPort = (n: unknown): n is number => typeof n === "number" && Number.isInteger(n) && n > 0 && n < 65536;
/** IMAP user names are often the address, sometimes not; no line breaks or quotes ever reach the wire. */
export const validUser = (s: unknown): s is string => typeof s === "string" && s.length > 0 && s.length <= 254 && !/[\r\n"\\]/.test(s);

const str = (v: unknown) => (typeof v === "string" && v ? v : null);

function parseMailbox(r: unknown): Mailbox | null {
  if (!r || typeof r !== "object") return null;
  const o = r as Record<string, unknown>;
  const addedAt = str(o.addedAt) ?? new Date(0).toISOString();
  if (o.kind === "mail-app") return { id: MAIL_APP_ID, kind: "mail-app", address: null, addedAt };
  if (!validId(o.id) || o.id === MAIL_APP_ID) return null;
  const base = { id: o.id, address: validAddress(o.address) ? o.address.toLowerCase() : null, addedAt };
  if (o.kind === "microsoft" && validClientId(o.clientId) && validTenant(o.tenant)) return { ...base, kind: "microsoft", clientId: o.clientId, tenant: o.tenant };
  if (o.kind === "google" && typeof o.clientId === "string" && /^[A-Za-z0-9._-]{8,200}$/.test(o.clientId)) return { ...base, kind: "google", clientId: o.clientId };
  if (o.kind === "imap" && validHost(o.host) && validPort(o.port) && validUser(o.user)) return { ...base, kind: "imap", host: o.host, port: o.port, secure: o.secure !== false, user: o.user };
  return null;
}

/** The configured mailboxes; version 2's list reads as is (its address routing is gone). */
export function readMailConfig(file: string = MAIL_SETTINGS_FILE): MailConfig {
  let r: Record<string, unknown>;
  try {
    r = (JSON.parse(fs.readFileSync(file, "utf8")) ?? {}) as Record<string, unknown>;
  } catch {
    return { v: 3, mailboxes: [] };
  }
  if ((r.v !== 3 && r.v !== 2) || !Array.isArray(r.mailboxes)) return { v: 3, mailboxes: [] };
  const seen = new Set<string>();
  const mailboxes = r.mailboxes.map(parseMailbox).filter((m): m is Mailbox => !!m && !seen.has(m.id) && (seen.add(m.id), true));
  return { v: 3, mailboxes };
}

/**
 * Writes the mailbox list. A mailbox not stored before is what a person typed
 * (address, IMAP host and user): a credential in it refuses the whole write
 * (StoreRefused) and nothing is saved. Mailboxes already stored pass as they are,
 * so removing one is never blocked by another.
 */
export function writeMailConfig(next: MailConfig, file: string = MAIL_SETTINGS_FILE): void {
  const stored = new Set(readMailConfig(file).mailboxes.map((m) => JSON.stringify(m)));
  refuseSecretsIn("login-mail", next.mailboxes.filter((m) => !stored.has(JSON.stringify(m))));
  if (file === MAIL_SETTINGS_FILE) ensureRoot();
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ v: 3, mailboxes: next.mailboxes }, null, 2) + "\n", { mode: 0o600 });
  fs.renameSync(tmp, file);
}

/** A fresh id from the provider and address: readable in `mail status`, unique in the config. */
export function newMailboxId(kind: Exclude<MailboxKind, "mail-app">, address: string | null, taken: readonly string[]): string {
  const stem = (address?.split("@")[0] ?? kind).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 24) || kind;
  const base = `${kind === "microsoft" ? "ms" : kind}-${stem}`;
  let id = base;
  for (let i = 2; taken.includes(id); i++) id = `${base}-${i}`;
  return id;
}

/** The keychain service of one mailbox: everything secret about it, as one JSON value. */
export function vaultService(id: string): string {
  return `${MAIL_TOKEN_SERVICE.replace(/\.graph$/, "")}.${id}`;
}

export function vaultFor(id: string): TokenVault {
  const service = vaultService(id);
  return {
    get: () => keychain.getPassword(service),
    set: (v) => keychain.addPassword(service, v),
    delete: () => keychain.deletePassword(service),
  };
}

/** How a mailbox is named in messages: Mail on this Mac, else its address, else its id. */
export const mailboxName = (m: Mailbox): string => (m.kind === "mail-app" ? "Mail" : m.address ?? m.id);
