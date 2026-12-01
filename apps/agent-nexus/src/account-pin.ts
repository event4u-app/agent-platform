/**
 * The account a profile belongs to — `account.json` beside the profile's
 * `config/`. The stamp Claude Code writes into `.claude.json` names whatever
 * account last ran under the config dir, which is the borrowed one while the
 * profile is rebound; the pin is what the profile should be, so every judgement
 * of "is this the right account" is made against it.
 *
 * Three writers: a committed staged sign-in ({@link pinSignIn}), the one-time
 * adoption of a stamp its credential confirms ({@link adoptPin}), and the user
 * naming the profile's original account ({@link pinByUser}). The file names an
 * account and never holds token material.
 *
 * A profile may run under another account for a while (a rebind, a sign-in into
 * the wrong account in the browser): the stamp and the store then name that one,
 * the pin keeps the original, and the next sign-in is judged against the pin.
 *
 * This module takes the profile dir as an argument and imports nothing of
 * agent-nexus, so `profiles.ts` can read the pin without an import cycle.
 */

import * as fs from "node:fs";
import * as path from "node:path";

export const PIN_FILE = "account.json";

/** An account as read from a stamp or a staged sign-in. */
export interface PinnableAccount {
  email: string | null;
  org: string | null;
  uuid?: string | null;
}

export interface AccountPin {
  accountUuid: string | null;
  email: string;
  orgUuid: string | null;
  pinnedAt: string;
  pinnedBy: "sign-in" | "adopted";
  /** "user": named by `accounts pin`. Kept beside `pinnedBy`, whose two values
   *  older readers check strictly — a third one would read as no pin there. */
  origin?: "user";
}

const str = (v: unknown): string | null => (typeof v === "string" && v.length > 0 ? v : null);

export function pinFileIn(profileDir: string): string {
  return path.join(profileDir, PIN_FILE);
}

/** The pin in `profileDir`, or null when absent or malformed. */
export function readPinAt(profileDir: string): AccountPin | null {
  let raw: unknown;
  try {
    raw = JSON.parse(fs.readFileSync(pinFileIn(profileDir), "utf8"));
  } catch {
    return null;
  }
  const r = (raw ?? {}) as Record<string, unknown>;
  const email = str(r.email);
  if (!email || (r.pinnedBy !== "sign-in" && r.pinnedBy !== "adopted")) return null;
  const pin: AccountPin = { accountUuid: str(r.accountUuid), email, orgUuid: str(r.orgUuid), pinnedAt: str(r.pinnedAt) ?? "", pinnedBy: r.pinnedBy };
  if (r.origin === "user") pin.origin = "user";
  return pin;
}

function writePin(profileDir: string, account: PinnableAccount, by: AccountPin["pinnedBy"], now: Date, origin?: "user"): AccountPin {
  if (!account.email) throw new Error("an account without an e-mail cannot be pinned");
  // Fields are copied one by one so nothing else of a stamp (and never a token) lands in the file.
  const pin: AccountPin = { accountUuid: account.uuid ?? null, email: account.email, orgUuid: account.org ?? null, pinnedAt: now.toISOString(), pinnedBy: by };
  if (origin) pin.origin = origin;
  fs.mkdirSync(profileDir, { recursive: true, mode: 0o700 });
  const file = pinFileIn(profileDir);
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(pin, null, 2) + "\n", { mode: 0o600 });
  fs.renameSync(tmp, file);
  return pin;
}

/** Whether `account` is the pinned one: e-mail without case, and uuid / org where both sides name one. */
export function matchesPin(pin: AccountPin, account: PinnableAccount): boolean {
  if (!account.email || account.email.toLowerCase() !== pin.email.toLowerCase()) return false;
  if (pin.accountUuid && account.uuid && pin.accountUuid !== account.uuid) return false;
  if (pin.orgUuid && account.org && pin.orgUuid !== account.org) return false;
  return true;
}

/** The pin as the account a sign-in is judged against. */
export function pinnedAccount(pin: AccountPin): Required<PinnableAccount> {
  return { email: pin.email, org: pin.orgUuid, uuid: pin.accountUuid };
}

/**
 * Writer 1: a staged sign-in was committed. The caller has already judged the
 * sign-in against the pin, so a pin naming another account is a caller bug and
 * is refused rather than overwritten.
 */
export function pinSignIn(profileDir: string, account: PinnableAccount, now: Date = new Date()): AccountPin | null {
  const current = readPinAt(profileDir);
  // A provider that names no e-mail leaves nothing to pin against; the sign-in itself stands.
  if (!account.email) return current;
  if (current && !matchesPin(current, account)) throw new Error(`refusing to re-pin ${profileDir} from ${current.email} to ${account.email}`);
  return writePin(profileDir, account, "sign-in", now);
}

/** What adoption needs to know: whether the profile's credential belongs to the stamp, and whether a rebind involves the profile. */
export interface AdoptionEvidence {
  stamp: PinnableAccount;
  credential: "agrees" | "disagrees" | "unknown";
  bound: boolean;
  /** Another profile already pinned to the stamp's account, or null. */
  claimedBy?: string | null;
}

/**
 * Writer 2: the one-time adoption of an unpinned profile's stamp. Only where
 * the credential confirms the stamp, no rebind is live — a rebound profile's
 * stamp names the borrowed account — and no other profile is pinned to that
 * account: a profile holding another profile's login is running under it, it
 * is not that account. Null when nothing was adopted.
 */
export function adoptPin(profileDir: string, e: AdoptionEvidence, now: Date = new Date()): AccountPin | null {
  if (readPinAt(profileDir) || e.bound || e.claimedBy || e.credential !== "agrees" || !e.stamp.email) return null;
  return writePin(profileDir, e.stamp, "adopted", now);
}

/**
 * Writer 3: the user names the profile's original account. The same account
 * again leaves the pin as it is (a sign-in pin keeps its uuid and org). Without
 * `replace` it refuses a pin naming another account, and an account another
 * profile is already pinned to.
 */
export function pinByUser(profileDir: string, account: PinnableAccount, opts: { replace: boolean }, now: Date = new Date()): AccountPin {
  const current = readPinAt(profileDir);
  if (current && matchesPin(current, account)) return current;
  if (!opts.replace) {
    if (current) throw new Error(`${path.basename(profileDir)} is already pinned to ${current.email}; pass --replace to pin it to ${account.email}`);
    const owner = pinnedElsewhere(profileDir, account);
    if (owner) throw new Error(`${account.email} is already the account of ${owner}; pass --replace to pin ${path.basename(profileDir)} to it as well`);
  }
  return writePin(profileDir, account, "adopted", now, "user");
}

/**
 * The sibling profile (same provider dir) pinned to `account`, or null. The
 * profile at `profileDir` itself is never named.
 */
export function pinnedElsewhere(profileDir: string, account: PinnableAccount): string | null {
  if (!account.email) return null;
  const parent = path.dirname(profileDir);
  const self = path.basename(profileDir);
  let names: string[];
  try {
    names = fs.readdirSync(parent);
  } catch {
    return null;
  }
  for (const name of names.sort()) {
    if (name === self) continue;
    const pin = readPinAt(path.join(parent, name));
    if (pin && matchesPin(pin, account)) return name;
  }
  return null;
}
