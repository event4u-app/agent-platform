/**
 * `agent-nexus mail …` and the `login` wiring of the login mail. The readers
 * are `src/mail/mailapp.ts` (Mail on this Mac), `src/mail/imap.ts`,
 * `src/login-mail.ts` (Microsoft Graph) and `src/mail/gmail.ts`; the mailbox list
 * is `src/mail/mailboxes.ts`. Nothing here runs in the service: every read of a
 * mailbox is a command the owner started, in the terminal or from Settings ›
 * Login mail.
 *
 * Secrets (an IMAP password) are read from stdin, never from argv, where `ps`
 * would show them; they are kept in the keychain only. `--json` prints one
 * event per line for the app: `open-url`, `info`, `done`, `error`.
 */

import { spawn } from "node:child_process";

import { die } from "../profiles.js";
import { refuseSecretsIn, StoreRefused } from "../store-guard.js";
import type { ProviderId } from "../providers.js";
import { MailAuthError, accessToken, GraphMailSource, startMailLink, validClientId, validTenant, type FetchLike, type LoginMailSource, type MailLinkRun, type NamedSource, type TokenVault } from "../login-mail.js";
import { GmailMailSource, googleAccessToken, googleLoopbackSignIn } from "../mail/gmail.js";
import { builtinApps, googleApp, microsoftApp } from "../mail/builtin-apps.js";
import { microsoftLoopbackSignIn } from "../mail/microsoft.js";
import { IMAP_PRESETS, ImapMailSource, verifyImapLogin, type ImapConfig } from "../mail/imap.js";
import { MailApp, MailAppSource, type MailAppAccount } from "../mail/mailapp.js";
import { MAIL_APP_ID, mailboxName, newMailboxId, readMailConfig, validAddress, validHost, validId, validPort, validUser, vaultFor, writeMailConfig, type Mailbox, type MailboxKind } from "../mail/mailboxes.js";
import { cmdBrowserOpen } from "./browser.js";
import { logActivity } from "./shared.js";
import { signInEscape } from "../sign-in-window.js";
import { fetched } from "../provenance.js";

/** 8.1: what this module reads from outside is untrusted (src/provenance.ts). */
export const FETCHED = fetched("the mail commands’ HTTP calls (Microsoft and Google sign-in, mailbox reads)");

type Flags = Record<string, string | boolean>;

const USAGE = [
  "usage: agent-nexus mail status [--json]",
  "       agent-nexus mail add mail-app [--json]   (the accounts in Apple Mail; macOS asks once)",
  "       agent-nexus mail add imap (--preset gmail|outlook|firemail|icloud|gmx|webde|yahoo | --host <h> --port <n> [--no-tls]) --user <u> [--address <a>] --password-stdin [--json]",
  "       agent-nexus mail add microsoft|google [--json]   (Agent Nexus's own sign-in app, in the browser; only where this build has one)",
  "       agent-nexus mail test <id> [--json]",
  "       agent-nexus mail remove <id>",
].join("\n");

const realFetch: FetchLike = (url, init) => fetch(url, init);

export async function cmdMail(sub: string | undefined, positional: string[], flags: Flags): Promise<void> {
  switch (sub) {
    case undefined:
    case "status":
      return mailStatus(!!flags.json);
    case "add":
      if (flags["spec-stdin"]) return mailAddFromSpec();
      return mailAdd(positional[0], flags);
    case "test":
      return mailTest(positional[0], !!flags.json);
    case "remove":
      return mailRemove(positional[0]);
    default:
      die(USAGE);
  }
}

// ---------- status ----------

/** A mailbox as `mail status --json` and the app see it: no secret, only whether one is stored. */
export function mailboxJson(m: Mailbox, signedIn: boolean) {
  const where = m.kind === "imap" ? { host: m.host, port: m.port, user: m.user } : {};
  return { id: m.id, kind: m.kind, address: m.address, signedIn, addedAt: m.addedAt, ...where };
}

const KIND_LABEL: Record<MailboxKind, string> = { "mail-app": "Mail on this Mac", microsoft: "Microsoft 365 / Outlook", google: "Gmail", imap: "IMAP" };

const signedIn = (m: Mailbox) => m.kind === "mail-app" || !!vaultFor(m.id).get();

/** Apple Mail's accounts while Mail runs; null when it is not running (it is started at the next sign-in, not for a status). */
async function mailAppState(mail = new MailApp()): Promise<{ running: boolean; accounts: string[] | null; error: string | null }> {
  try {
    if (!(await mail.running())) return { running: false, accounts: null, error: null };
    return { running: true, accounts: addressesOf(await mail.accounts()), error: null };
  } catch (e) {
    return { running: true, accounts: null, error: e instanceof MailAuthError ? e.message : "Mail did not answer" };
  }
}
const addressesOf = (accounts: MailAppAccount[]) => accounts.filter((a) => a.enabled).flatMap((a) => a.addresses);

async function mailStatus(json: boolean): Promise<void> {
  const { mailboxes } = readMailConfig();
  const rows = mailboxes.map((m) => mailboxJson(m, signedIn(m)));
  const mailApp = mailboxes.some((m) => m.kind === "mail-app") && process.platform === "darwin" ? await mailAppState() : null;
  if (json) return void console.log(JSON.stringify({ mailboxes: rows, builtIn: builtinApps(), mailApp }));
  if (!rows.length) {
    console.log("Login mail: no mailbox set up (off). Nothing reads mail; `login` works as always.");
    console.log("Add one in Settings › Login mail, or: agent-nexus mail add mail-app | imap …");
    return;
  }
  for (const r of rows) {
    if (r.kind === "mail-app") {
      const accounts = mailApp?.error ?? (mailApp?.accounts ? `accounts ${mailApp.accounts.join(", ") || "(none)"}` : "Mail is not running; it is started hidden at the next sign-in");
      console.log(`${r.id}: ${KIND_LABEL[r.kind]} — ${accounts}`);
      continue;
    }
    const where = r.kind === "imap" ? ` ${r.user}@${r.host}:${r.port}` : "";
    console.log(`${r.id}: ${KIND_LABEL[r.kind]}${where} — ${r.address ?? "(address not read yet)"}, ${r.signedIn ? "signed in" : "not signed in"}`);
  }
  console.log("`login` waits in every mailbox for the login mail to the account's address.");
}

// ---------- add ----------

type Say = (event: Record<string, unknown>, text: string) => void;
const sayer = (json: boolean): Say => (event, text) => console.log(json ? JSON.stringify(event) : text);

function fail(json: boolean, message: string): never {
  if (json) {
    console.log(JSON.stringify({ event: "error", message }));
    process.exit(1);
  }
  die(message);
}

/** One line from stdin: the app writes the secret and a line break and cannot close the pipe; a shell pipe ends it with EOF. */
async function readSecret(): Promise<string> {
  if (process.stdin.isTTY) return "";
  let buf = "";
  process.stdin.setEncoding("utf8");
  for await (const chunk of process.stdin) {
    buf += chunk;
    if (buf.includes("\n") || buf.length > 4096) break;
  }
  process.stdin.pause();
  return buf.split(/\r?\n/)[0] ?? "";
}

/**
 * The mailbox passes the guard before its secret touches the keychain: re-adding a stored mailbox
 * replaces its keychain entry, and a refusal after that would leave the old config with the new secret.
 */
function checkMailbox(m: Mailbox, json: boolean, onRefused?: () => void): void {
  try {
    refuseSecretsIn("login-mail", m);
  } catch (e) {
    if (!(e instanceof StoreRefused)) throw e;
    onRefused?.();
    fail(json, e.message);
  }
}

function save(m: Mailbox, say: Say, how: string, detail?: string, json = false): void {
  const config = readMailConfig();
  try {
    writeMailConfig({ v: 3, mailboxes: [...config.mailboxes.filter((x) => x.id !== m.id), m] });
  } catch (e) {
    if (!(e instanceof StoreRefused)) throw e;
    // A mailbox that was never saved keeps no secret in the keychain either.
    if (m.kind !== "mail-app" && !config.mailboxes.some((x) => x.id === m.id)) vaultFor(m.id).delete();
    fail(json, e.message);
  }
  logActivity("settings", null, `login mailbox added (${m.kind})`, how);
  say({ event: "done", mailbox: mailboxJson(m, true) }, `Login mail is on for ${mailboxName(m)}${detail ? ` (${detail})` : ""}. \`login\` now opens the login mail's link by itself.`);
}

async function mailAdd(kind: string | undefined, flags: Flags, secretIn?: string): Promise<void> {
  const json = !!flags.json;
  const say = sayer(json);
  if (process.platform !== "darwin") fail(json, "Login mail is macOS-only for now (Apple Mail and the keychain). `login` works as always.");
  const config = readMailConfig();
  const taken = config.mailboxes.map((m) => m.id);
  const how = json ? "added in Settings › Login mail" : "user ran `agent-nexus mail add`";
  const now = new Date().toISOString();

  if (kind === "mail-app") {
    say({ event: "info", text: "Asking Mail for its accounts…" }, "Asking Mail for its accounts (macOS may ask whether Agent Nexus may use Mail)…");
    let accounts: string[];
    try {
      const mail = new MailApp();
      accounts = addressesOf(await mail.accounts());
    } catch (e) {
      fail(json, e instanceof MailAuthError ? e.message : "Mail did not answer. Open Mail once and try again.");
    }
    if (!accounts.length) fail(json, "Mail has no account yet. Add your mail accounts in System Settings › Internet Accounts (with Mail ticked), then try again.");
    return save({ id: MAIL_APP_ID, kind: "mail-app", address: null, addedAt: now }, say, how, `accounts ${accounts.join(", ")}`, json);
  }

  // A sign-in runs under a temporary keychain entry; once the provider names the address it moves to the
  // mailbox's id — the existing one when that address was set up before (signing in again replaces it).
  const tempId = `${kind ?? "x"}-signing-in-${process.pid}`;
  const settle = (k: "microsoft" | "google", mailbox: string | null, box: (id: string, address: string | null) => Mailbox): Mailbox => {
    const address = mailbox?.toLowerCase() ?? null;
    const id = (address && config.mailboxes.find((m) => m.kind === k && m.address === address)?.id) || newMailboxId(k, address, taken);
    const m = box(id, address);
    const v = vaultFor(tempId);
    checkMailbox(m, json, () => v.delete());
    vaultFor(id).set(v.get() ?? "");
    v.delete();
    return m;
  };
  const openInBrowser = (url: string) => {
    say({ event: "open-url", url }, `Opening the sign-in in your browser. If it does not open: ${url}`);
    // The app opens it itself; in a terminal the default browser does.
    if (!json) spawn("open", [url], { stdio: "ignore", detached: true }).on("error", () => {}).unref();
  };
  const noApp = (who: string) => fail(json, `Sign in with ${who} needs Agent Nexus's own app, which this build does not have yet. Use Mail on this Mac or IMAP.`);

  if (kind === "microsoft") {
    const app = microsoftApp();
    if (!app) return noApp("Microsoft");
    const vault = vaultFor(tempId);
    let mailbox: string | null;
    try {
      ({ mailbox } = await microsoftLoopbackSignIn(app.clientId, { fetch: realFetch, vault, openUrl: openInBrowser }, app.tenant));
    } catch (e) {
      vault.delete();
      fail(json, `Microsoft sign-in: ${e instanceof MailAuthError ? e.message : "Microsoft could not be reached"}`);
    }
    const m = settle("microsoft", mailbox, (id, address) => ({ id, kind: "microsoft", clientId: app.clientId, tenant: app.tenant, address, addedAt: now }));
    return save(m, say, how, undefined, json);
  }

  if (kind === "google") {
    const app = googleApp();
    if (!app) return noApp("Google");
    const vault = vaultFor(tempId);
    let mailbox: string | null;
    try {
      ({ mailbox } = await googleLoopbackSignIn(app, { fetch: realFetch, vault, openUrl: openInBrowser }));
    } catch (e) {
      vault.delete();
      fail(json, `Google sign-in: ${e instanceof MailAuthError ? e.message : "Google could not be reached"}`);
    }
    const m = settle("google", mailbox, (id, address) => ({ id, kind: "google", clientId: app.clientId, address, addedAt: now }));
    return save(m, say, how, undefined, json);
  }

  if (kind === "imap") {
    const preset = typeof flags.preset === "string" ? (IMAP_PRESETS as Record<string, { host: string; port: number; secure: boolean }>)[flags.preset] : undefined;
    if (typeof flags.preset === "string" && !preset) fail(json, `Unknown --preset ${flags.preset}; known: ${Object.keys(IMAP_PRESETS).join(", ")}.`);
    const host = preset?.host ?? flags.host;
    const port = preset?.port ?? (typeof flags.port === "string" ? Number(flags.port) : 993);
    const secure = preset?.secure ?? !flags["no-tls"];
    const user = flags.user;
    const address = typeof flags.address === "string" ? flags.address.toLowerCase() : typeof user === "string" && validAddress(user) ? user.toLowerCase() : null;
    if (!validHost(host) || !validPort(port)) fail(json, "IMAP needs --host and --port (or --preset).");
    if (!validUser(user)) fail(json, "IMAP needs --user (usually the mail address).");
    if (address && !validAddress(address)) fail(json, `--address ${address} is not a mail address.`);
    const password = secretIn ?? (flags["password-stdin"] ? await readSecret() : "");
    if (!password) fail(json, "IMAP needs the password (an app password where the provider asks for one) on stdin: --password-stdin.");
    const cfg: ImapConfig = { host, port, secure, user, auth: { kind: "password", password: () => password } };
    say({ event: "info", text: `Signing in to ${host}…` }, `Signing in to ${host}:${port}…`);
    try {
      await verifyImapLogin(cfg);
    } catch (e) {
      fail(json, e instanceof MailAuthError ? `${host} refused the sign-in: ${e.message}` : `${host}:${port} could not be reached (${secure ? "TLS" : "plain"}).`);
    }
    const id = config.mailboxes.find((m) => m.kind === "imap" && m.host === host && m.user === user)?.id ?? newMailboxId("imap", address, taken);
    const m: Mailbox = { id, kind: "imap", host, port, secure, user, address, addedAt: now };
    checkMailbox(m, json);
    if (!vaultFor(id).set(JSON.stringify({ password }))) fail(json, "The keychain did not take the password (it is kept only there), so nothing was saved.");
    return save(m, say, how, undefined, json);
  }

  fail(json, USAGE);
}

/**
 * `mail add --spec-stdin --json`: the app's way in. The whole add — kind, connection and secret — arrives
 * as one JSON line on stdin, so the app's spawn scope is this one fixed command line, not any arguments
 * (a spawn scope with free arguments would also start `bridge` in a mode the bridge scope refuses).
 */
async function mailAddFromSpec(): Promise<void> {
  let spec: Record<string, unknown>;
  try {
    spec = (JSON.parse(await readSecret()) ?? {}) as Record<string, unknown>;
  } catch {
    return fail(true, "The app sent no readable mailbox description.");
  }
  const str = (k: string) => (typeof spec[k] === "string" && (spec[k] as string).trim() ? (spec[k] as string).trim() : undefined);
  const flags: Flags = { json: true };
  const set = (flag: string, v: string | undefined) => void (v !== undefined && (flags[flag] = v));
  const kind = str("kind");
  if (kind === "imap") {
    set("preset", str("preset"));
    if (!str("preset")) (set("host", str("host")), set("port", typeof spec.port === "number" ? String(spec.port) : str("port")));
    if (spec.tls === false) flags["no-tls"] = true;
    set("user", str("user"));
    set("address", str("address"));
  }
  return mailAdd(kind, flags, typeof spec.password === "string" ? spec.password : undefined);
}

// ---------- test / remove ----------

function findMailbox(id: string | undefined, json = false): Mailbox {
  if (!validId(id)) fail(json, USAGE);
  const m = readMailConfig().mailboxes.find((x) => x.id === id);
  if (!m) fail(json, `No login mailbox ${id}. See: agent-nexus mail status`);
  return m;
}

async function mailTest(id: string | undefined, json: boolean): Promise<void> {
  const m = findMailbox(id, json);
  const say = sayer(json);
  if (!sourceFor(m)) fail(json, `${m.id} is not signed in. Add it again in Settings › Login mail.`);
  let detail = "the sign-in works";
  try {
    if (m.kind === "mail-app") detail = `Mail answers; accounts ${addressesOf(await new MailApp().accounts()).join(", ") || "(none)"}`;
    else if (m.kind === "imap") await verifyImapLogin(imapConfig(m, vaultFor(m.id))!);
    else if (m.kind === "microsoft") await accessToken({ clientId: m.clientId, tenant: m.tenant }, vaultFor(m.id), realFetch);
    else await googleAccessToken({ clientId: m.clientId }, vaultFor(m.id), realFetch);
  } catch (e) {
    fail(json, e instanceof MailAuthError ? e.message : `${mailboxName(m)} could not be reached.`);
  }
  say({ event: "done", ok: true, detail }, `${m.id}: ${detail}.`);
}

function mailRemove(id: string | undefined): void {
  const m = findMailbox(id);
  if (m.kind !== "mail-app") vaultFor(m.id).delete();
  const config = readMailConfig();
  writeMailConfig({ v: 3, mailboxes: config.mailboxes.filter((x) => x.id !== m.id) });
  logActivity("settings", null, `login mailbox removed (${m.kind})`, "user removed it");
  console.log(`Removed ${m.id}${m.kind === "mail-app" ? "" : " and its keychain entry"}. Its mail is untouched.`);
}

// ---------- sources ----------

function imapConfig(m: Extract<Mailbox, { kind: "imap" }>, vault: TokenVault): ImapConfig | null {
  const password = (): string | null => {
    try {
      const r = JSON.parse(vault.get() ?? "null") as { password?: unknown } | null;
      return typeof r?.password === "string" && r.password ? r.password : null;
    } catch {
      return null;
    }
  };
  if (!password()) return null;
  return { host: m.host, port: m.port, secure: m.secure, user: m.user, auth: { kind: "password", password } };
}

/** A mailbox's reader, or null when nothing is stored for it — decided without any network call. */
export function sourceFor(m: Mailbox, fetchFn: FetchLike = realFetch): LoginMailSource | null {
  if (m.kind === "mail-app") return new MailAppSource();
  const vault = vaultFor(m.id);
  if (!vault.get()) return null;
  if (m.kind === "microsoft") return validClientId(m.clientId) && validTenant(m.tenant) ? new GraphMailSource({ fetch: fetchFn, token: () => accessToken({ clientId: m.clientId, tenant: m.tenant }, vault, fetchFn) }) : null;
  if (m.kind === "google") return new GmailMailSource({ fetch: fetchFn, token: () => googleAccessToken({ clientId: m.clientId }, vault, fetchFn) });
  const cfg = imapConfig(m, vault);
  return cfg ? new ImapMailSource(cfg) : null;
}

/**
 * `login`'s use of the login mail: every set-up mailbox waits for the mail to
 * the account's address, or null with the reason printed — then the sign-in
 * runs exactly as without it. `quiet`: the automatic use — no word when no
 * mailbox is set up, which is the usual case.
 */
/** `openIn`: "app" = the login mail's link goes to Agent Nexus's sign-in window (the one that asked for it), "seat" = the account's browser. */
export async function prepareMailLink(providerId: ProviderId, name: string, address: string | null, quiet = false, openIn: "app" | "seat" = "seat"): Promise<{ start(): MailLinkRun } | null> {
  const manual = "The sign-in runs as always: open the link from the login mail yourself.";
  const { mailboxes } = readMailConfig();
  if (providerId !== "claude") {
    if (!quiet) console.log(`--mail-link is for Claude accounts. ${manual}`);
    return null;
  }
  if (!mailboxes.length) {
    if (!quiet) console.log(`No login mailbox is set up, so nothing reads mail. ${manual} Add one in Settings › Login mail.`);
    return null;
  }
  if (!address) {
    if (!quiet) console.log(`--mail-link needs the account's e-mail, and ${providerId}/${name} names none yet. ${manual}`);
    return null;
  }
  const sources: NamedSource[] = mailboxes.flatMap((m) => {
    const source = sourceFor(m);
    return source ? [{ name: mailboxName(m), source }] : [];
  });
  if (!sources.length) {
    console.log(`No login mailbox is signed in, so nothing reads mail. ${manual} Sign one in again in Settings › Login mail.`);
    return null;
  }
  const target = `${providerId}/${name}`;
  return {
    start() {
      const since = new Date(Date.now() - 60_000); // the mail server's clock may run a little behind ours
      const where = openIn === "app" ? "Agent Nexus's sign-in window" : "this account's browser";
      console.log(`Watching ${sources.map((s) => s.name).join(", ")} for the login mail to ${address} (up to 3 minutes); its link opens in ${where}. Opening the mail's link yourself works too.`);
      return startMailLink(address, since, {
        sources,
        open: async (url) => {
          if (openIn === "app") return void process.stdout.write(signInEscape("nav", url));
          // Not awaited: Playwright's last-resort window resolves only when it is closed.
          void cmdBrowserOpen(providerId, name, url, {}, "the login mail's sign-in link").catch(() => console.log("Could not open this account's browser; open the mail's link yourself."));
        },
        activity: (action, ok) => logActivity("login", target, action, "user ran `agent-nexus login`", ok),
        say: (s) => console.log(s),
      });
    },
  };
}
