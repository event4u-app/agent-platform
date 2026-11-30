/**
 * The account a profile belongs to — `account.json` beside the profile's
 * `config/`. The stamp Claude Code writes into `.claude.json` names whatever
 * account last ran under the config dir, which is the borrowed one while the
 * profile is rebound; the pin is what the profile should be, so every judgement
 * of "is this the right account" is made against it.
 *
 * Exactly two writers: a committed staged sign-in ({@link pinSignIn}) and the
 * one-time adoption of a stamp its credential confirms ({@link adoptPin}). The
 * file names an account and never holds token material.
 *
 * This module takes the profile dir as an argument and imports nothing of
 * agent-switch, so `profiles.ts` can read the pin without an import cycle.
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
  return { accountUuid: str(r.accountUuid), email, orgUuid: str(r.orgUuid), pinnedAt: str(r.pinnedAt) ?? "", pinnedBy: r.pinnedBy };
}

function writePin(profileDir: string, account: PinnableAccount, by: AccountPin["pinnedBy"], now: Date): AccountPin {
  if (!account.email) throw new Error("an account without an e-mail cannot be pinned");
  // Fields are copied one by one so nothing else of a stamp (and never a token) lands in the file.
  const pin: AccountPin = { accountUuid: account.uuid ?? null, email: account.email, orgUuid: account.org ?? null, pinnedAt: now.toISOString(), pinnedBy: by };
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
}

/**
 * Writer 2: the one-time adoption of an unpinned profile's stamp. Only where
 * the credential confirms the stamp and no rebind is live — a rebound profile's
 * stamp names the borrowed account. Null when nothing was adopted.
 */
export function adoptPin(profileDir: string, e: AdoptionEvidence, now: Date = new Date()): AccountPin | null {
  if (readPinAt(profileDir) || e.bound || e.credential !== "agrees" || !e.stamp.email) return null;
  return writePin(profileDir, e.stamp, "adopted", now);
}
