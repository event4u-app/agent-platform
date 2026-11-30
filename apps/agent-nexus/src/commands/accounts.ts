/** `accounts check [--json]` and `accounts repair [--yes]`. */

import { die } from "../profiles.js";
import { restoreRebind } from "../rebind.js";
import { applyRepair, checkAccounts, loginCommand, planRepair, type AccountRow, type RepairPlan } from "../accounts.js";
import { logActivity } from "./shared.js";

const USAGE = "usage: agent-switch accounts check [--json]  |  agent-switch accounts repair [--yes]";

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
  for (const p of plan.restores) console.log(`restore: agent-switch rebind --restore --profile ${p}`);
  for (const s of plan.signInAgain) console.log(`sign in again: ${loginCommand(s.provider, s.name)}`);
}

export async function cmdAccounts(sub: string | undefined, flags: Record<string, string | boolean>): Promise<void> {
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
  if (!flags.yes) return void console.log("\nNothing was changed. Run `agent-switch accounts repair --yes` to end the rebinds above.");
  for (const r of await applyRepair(plan, (profile) => restoreRebind({ profile }))) {
    logActivity("rebind", `claude/${r.profile}`, r.ok ? "restored own account" : "restore refused", "user ran `agent-switch accounts repair --yes`", r.ok);
    console.log(r.ok ? `Restored claude/${r.profile} to its own account.` : `claude/${r.profile}: not restored — ${r.error}`);
  }
}
