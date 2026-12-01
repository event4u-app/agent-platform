/** `accounts check [--json]`, `accounts repair [--yes]` and `accounts pin <profile> <e-mail>`. */

import { pinByUser } from "../account-pin.js";
import { die, profileDir, profileExists } from "../profiles.js";
import { type ProviderId } from "../providers.js";
import { restoreRebind } from "../rebind.js";
import { applyRepair, checkAccounts, loginCommand, planRepair, type AccountRow, type RepairPlan } from "../accounts.js";
import { logActivity } from "./shared.js";

const USAGE =
  "usage: agent-nexus accounts check [--json]  |  agent-nexus accounts repair [--yes]  |  agent-nexus accounts pin <profile> <e-mail> [--provider <id>] [--replace]";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * Name a profile's own account. Only the pin is written: the stored login and
 * the stamp stay as they are — the account the profile runs under now may be
 * another one for a while; the next sign-in is judged against the pin.
 */
function pinCommand(providerId: ProviderId, positional: string[], flags: Record<string, string | boolean>): void {
  const [name, email] = positional;
  if (!name || !email || !EMAIL_RE.test(email)) die(USAGE);
  if (!profileExists(providerId, name)) die(`no profile ${providerId}/${name}`);
  let pin;
  try {
    pin = pinByUser(profileDir(providerId, name), { email, org: null }, { replace: flags.replace === true });
  } catch (e) {
    die((e as Error).message);
  }
  logActivity("settings", `${providerId}/${name}`, `own account pinned to ${pin.email}`, "user ran `agent-nexus accounts pin`", true);
  console.log(`${providerId}/${name} is pinned to ${pin.email}. Its stored login is unchanged; the next sign-in is judged against this account.`);
}

function printRows(rows: AccountRow[]): void {
  if (rows.length === 0) return void console.log("No profiles.");
  const w = Math.max(...rows.map((r) => `${r.provider}/${r.name}`.length));
  for (const r of rows) {
    const who = r.pinned ?? r.stamped;
    const seen = r.pinned && r.stamped && r.stamped.toLowerCase() !== r.pinned.toLowerCase() ? ` — pinned ${r.pinned}, the store names ${r.stamped}` : who ? ` — ${who}` : "";
    console.log(`${`${r.provider}/${r.name}`.padEnd(w)}  ${r.label}${seen}`);
  }
}

export function printPlan(plan: RepairPlan): void {
  for (const p of plan.restores) console.log(`restore: agent-nexus rebind --restore --profile ${p}`);
  for (const s of plan.signInAgain) console.log(`sign in again: ${loginCommand(s.provider, s.name)}`);
}

export async function cmdAccounts(sub: string | undefined, flags: Record<string, string | boolean>, rest: string[] = [], providerId: ProviderId = "claude"): Promise<void> {
  if (sub === "pin") return pinCommand(providerId, rest, flags);
  if (sub === "check") {
    const rows = checkAccounts();
    if (flags.json) return void console.log(JSON.stringify({ schema: 1, rows }, null, 2));
    return printRows(rows);
  }
  if (sub !== "repair") die(USAGE);
  const plan = planRepair(checkAccounts());
  if (plan.restores.length === 0 && plan.signInAgain.length === 0) return void console.log("Nothing to repair: every profile is its own account.");
  printPlan(plan);
  if (plan.restores.length === 0) return;
  if (!flags.yes) return void console.log("\nNothing was changed. Run `agent-nexus accounts repair --yes` to end the rebinds above.");
  for (const r of await applyRepair(plan, (profile) => restoreRebind({ profile }))) {
    logActivity("rebind", `claude/${r.profile}`, r.ok ? "restored own account" : "restore refused", "user ran `agent-nexus accounts repair --yes`", r.ok);
    console.log(r.ok ? `Restored claude/${r.profile} to its own account.` : `claude/${r.profile}: not restored — ${r.error}`);
  }
}
