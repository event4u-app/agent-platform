/**
 * `agent-switch mail status|setup|forget` and the `login --mail-link` wiring
 * (road-to-a-profile-that-stays-its-own-account, Phase 6). The reader itself is
 * `src/login-mail.ts`; this file only composes it with real state. Nothing here
 * runs in the service: every read of the mailbox is a command the owner typed.
 */

import * as readline from "node:readline";

import { die } from "../profiles.js";
import type { ProviderId } from "../providers.js";
import {
  SETUP_HINT,
  MailAuthError,
  deviceCodeSignIn,
  keychainVault,
  loginMailSource,
  mailStatusJson,
  mailStatusLines,
  readMailSettings,
  startMailLink,
  sweepUsed,
  usedStoreAt,
  validClientId,
  validTenant,
  writeMailSettings,
  type FetchLike,
  type MailLinkRun,
  type MailSettings,
} from "../login-mail.js";
import { cmdBrowserOpen } from "./browser.js";
import { logActivity } from "./shared.js";

type Flags = Record<string, string | boolean>;

const USAGE = `usage: agent-switch mail status [--json] | mail setup [--client-id <app id>] [--tenant <tenant>] [--confirm-dedicated] | mail forget`;

const realFetch: FetchLike = (url, init) => fetch(url, init);

export async function cmdMail(sub: string | undefined, flags: Flags): Promise<void> {
  switch (sub) {
    case undefined:
    case "status":
      return mailStatus(!!flags.json);
    case "setup":
      return mailSetup(flags);
    case "forget":
      return mailForget();
    default:
      die(USAGE);
  }
}

function mailStatus(json: boolean): void {
  const settings = readMailSettings();
  const raw = settings ? keychainVault().get() : null;
  if (json) return void console.log(JSON.stringify(mailStatusJson(settings, raw)));
  for (const line of mailStatusLines(settings, raw)) console.log(line);
}

/** The owner's yes that the mailbox receives only login mail: the flag, or an interactive yes. Never assumed. */
async function confirmDedicated(flagged: boolean): Promise<boolean> {
  if (flagged) return true;
  if (!process.stdin.isTTY) return false;
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const answer: string = await new Promise((resolve) =>
    rl.question("Does this mailbox receive ONLY Claude's login mail (a dedicated mailbox, nothing personal)? agent-switch will read and delete login mail in it. [y/N] ", resolve),
  );
  rl.close();
  return /^y(es)?$/i.test(answer.trim());
}

async function mailSetup(flags: Flags): Promise<void> {
  if (process.platform !== "darwin") die("mail setup keeps the mailbox sign-in in the macOS keychain only, so it is macOS-only for now. `login` works as always.");
  const prior = readMailSettings();
  const clientId = typeof flags["client-id"] === "string" ? flags["client-id"] : prior?.clientId;
  const tenant = typeof flags.tenant === "string" ? flags.tenant : prior?.tenant;
  if (!validClientId(clientId) || !validTenant(tenant)) {
    die(
      `mail setup needs the app registration's client id (a GUID) and the tenant (its id or domain): ${SETUP_HINT}\n` +
        "Register an app in Microsoft Entra with 'Allow public client flows' on and the delegated Graph permission Mail.ReadWrite, for a mailbox that receives only login mail.",
    );
  }
  if (!(await confirmDedicated(!!flags["confirm-dedicated"]))) {
    die("Not set up: the mailbox must receive only login mail. Confirm with --confirm-dedicated (or answer yes in a terminal). Nothing was changed.");
  }
  const settings: MailSettings = { clientId, tenant, mailbox: prior?.mailbox ?? null, dedicatedConfirmedAt: new Date().toISOString() };
  const vault = keychainVault();
  let mailbox: string | null;
  try {
    ({ mailbox } = await deviceCodeSignIn(settings, { fetch: realFetch, vault, say: (s) => console.log(s) }));
  } catch (e) {
    die(`mail setup: ${e instanceof MailAuthError ? e.message : "Microsoft could not be reached"}`);
  }
  writeMailSettings({ ...settings, mailbox });
  logActivity("settings", null, "login mail set up", "user ran `agent-switch mail setup`");
  console.log(`Login mail is on for ${mailbox ?? "the mailbox"}. The sign-in is kept in the keychain only. Use it with: agent-switch login <name> --mail-link`);
}

function mailForget(): void {
  const removed = keychainVault().delete();
  logActivity("settings", null, "login mail sign-in forgotten", "user ran `agent-switch mail forget`");
  console.log(
    removed
      ? "Forgot the mailbox sign-in (keychain entry deleted). `login --mail-link` reads no mail until `agent-switch mail setup` runs again."
      : "No mailbox sign-in was stored; nothing to forget.",
  );
}

/**
 * `login --mail-link`: the configured source, or null with the reason printed —
 * then the sign-in runs exactly as without the flag (6.6). Removes what an
 * earlier run recorded as used before it waits.
 */
export async function prepareMailLink(providerId: ProviderId, name: string, address: string | null): Promise<{ start(): MailLinkRun } | null> {
  const manual = "The sign-in runs as always: open the link from the login mail yourself.";
  if (providerId !== "claude") {
    console.log(`--mail-link is for Claude accounts. ${manual}`);
    return null;
  }
  if (!address) {
    console.log(`--mail-link needs the account's e-mail, and ${providerId}/${name} names none yet. ${manual}`);
    return null;
  }
  const settings = readMailSettings();
  const vault = keychainVault();
  const source = loginMailSource({ settings, vault, fetch: realFetch });
  if (!source) {
    console.log(`${settings ? "The login mailbox is not signed in" : "No login mailbox is set up"}, so nothing reads mail. ${manual} To set one up: ${settings ? "agent-switch mail setup" : SETUP_HINT}`);
    return null;
  }
  const used = usedStoreAt();
  await sweepUsed(source, used);
  const target = `${providerId}/${name}`;
  return {
    start() {
      const since = new Date(Date.now() - 60_000); // the mail server's clock may run a little behind ours
      console.log(`Waiting up to 3 minutes for the login mail to ${address}; it opens in this account's browser when it arrives.`);
      return startMailLink(address, since, {
        source,
        used,
        open: async (url) => {
          // Not awaited: Playwright's last-resort window resolves only when it is closed.
          void cmdBrowserOpen(providerId, name, url, {}, "the login mail's sign-in link").catch(() => console.log("Could not open this account's browser; open the mail's link yourself."));
        },
        activity: (action, ok) => logActivity("login", target, action, "user ran `agent-switch login --mail-link`", ok),
        say: (s) => console.log(s),
        setTimer: (fn, ms) => {
          const h = setTimeout(fn, ms);
          h.unref();
          return () => clearTimeout(h);
        },
      });
    },
  };
}
