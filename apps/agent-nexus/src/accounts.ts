/**
 * `accounts check` / `accounts repair` — which account each profile is, read
 * against its pin (`account.json`) and the rebind records.
 *
 * Check is read-only and names accounts by e-mail only. Repair plans one kind
 * of write, the ordinary `restoreRebind` of a recorded binding (with all of its
 * own guards); every other tangle becomes a "sign in again" line, because only
 * a sign-in judged against the pin can tell whose credential a store should
 * hold — repair never guesses an owner.
 */

import { type AccountPin, readPinAt } from "./account-pin.js";
import { configDir, listAllProfiles, profileDir, stampedIdentity } from "./profiles.js";
import { type ProviderId } from "./providers.js";
import { bindingCredentials, borrowerOf, readBinding } from "./rebind.js";

export type AccountVerdict = "own" | "lent" | "lease" | "stash-ends" | "foreign" | "shared" | "unpinned" | "unknown";

export interface AccountRow {
  provider: ProviderId;
  name: string;
  verdict: AccountVerdict;
  /** The verdict as one line: `own`, `lent to X`, `serves X (lease)`, … */
  label: string;
  pinned: string | null;
  stamped: string | null;
  /** The other profile a `lent`, `lease`, `stash-ends` or `shared` verdict names. */
  other?: string;
  /** ISO date the borrower's stashed own login stops refreshing (`stash-ends`). */
  stashEndsAt?: string;
}

export interface AccountsDeps {
  profiles: () => { provider: ProviderId; name: string }[];
  pin: (p: ProviderId, name: string) => AccountPin | null;
  stamp: (p: ProviderId, name: string) => string | null;
  /** The profile whose account a Claude profile serves through a rebind. */
  borrowing: (name: string) => string | null;
  /** The Claude profile serving this one's account through a rebind. */
  lentTo: (name: string) => string | null;
  /** When the borrower's stashed own credential stops refreshing (epoch ms), null when unknown. */
  stashRefreshEnd: (name: string) => number | null;
  now: () => number;
}

/** A stash this close to its refresh end is reported as ending — restore before it does, or the profile gets back a dead login. */
export const STASH_WARN_MS = 2 * 24 * 60 * 60 * 1000;

function refreshEndOf(cred: string | null): number | null {
  if (!cred) return null;
  try {
    const v = JSON.parse(cred)?.claudeAiOauth?.refreshTokenExpiresAt;
    return typeof v === "number" ? v : null;
  } catch {
    return null;
  }
}

export function defaultAccountsDeps(): AccountsDeps {
  return {
    profiles: listAllProfiles,
    pin: (p, n) => readPinAt(profileDir(p, n)),
    stamp: stampedIdentity,
    borrowing: (n) => readBinding(configDir("claude", n))?.boundToProfile ?? null,
    lentTo: borrowerOf,
    stashRefreshEnd: (n) => {
      const marker = readBinding(configDir("claude", n));
      // Only the date is taken out of the stashed credential; it is never printed or kept.
      return marker ? refreshEndOf(bindingCredentials(marker)?.runningOwn ?? null) : null;
    },
    now: Date.now,
  };
}

const same = (a: string | null, b: string | null) => !!a && !!b && a.toLowerCase() === b.toLowerCase();

/** One row per profile, one verdict each. */
export function checkAccounts(d: AccountsDeps = defaultAccountsDeps()): AccountRow[] {
  const rows: AccountRow[] = d.profiles().map(({ provider, name }) => {
    const pinned = d.pin(provider, name)?.email ?? null;
    const stamped = d.stamp(provider, name);
    const base = { provider, name, pinned, stamped };
    if (provider === "claude") {
      const lentTo = d.lentTo(name);
      if (lentTo) return { ...base, verdict: "lent", label: `lent to ${lentTo}`, other: lentTo };
      const borrowing = d.borrowing(name);
      if (borrowing) {
        const end = d.stashRefreshEnd(name);
        if (end !== null && end - d.now() <= STASH_WARN_MS) {
          const at = new Date(end).toISOString();
          return { ...base, verdict: "stash-ends", label: `stash ends ${at.slice(0, 10)}`, other: borrowing, stashEndsAt: at };
        }
        return { ...base, verdict: "lease", label: `serves ${borrowing} (lease)`, other: borrowing };
      }
    }
    if (pinned && stamped && !same(pinned, stamped)) return { ...base, verdict: "foreign", label: "foreign account, no lease" };
    if (!pinned) return stamped ? { ...base, verdict: "unpinned", label: "unpinned" } : { ...base, verdict: "unknown", label: "unknown" };
    return { ...base, verdict: "own", label: "own" };
  });
  // Sharing is judged on the account each unbound profile is (its pin, else its
  // stamp); a bound profile's stamp is the borrowed account and would always collide.
  for (const r of rows) {
    if (r.verdict !== "own" && r.verdict !== "unpinned") continue;
    const mine = r.pinned ?? r.stamped;
    const twin = rows.find((o) => o !== r && o.provider === r.provider && (o.verdict === "own" || o.verdict === "unpinned" || o.verdict === "shared") && same(mine, o.pinned ?? o.stamped));
    if (twin) Object.assign(r, { verdict: "shared", label: `shares an account with ${twin.name}`, other: twin.name });
  }
  return rows;
}

export interface RepairPlan {
  /** Claude profiles whose recorded binding is ended by `restoreRebind`. */
  restores: string[];
  /** Profiles only a sign-in judged against the pin can untangle. */
  signInAgain: { provider: ProviderId; name: string }[];
}

export function planRepair(rows: AccountRow[]): RepairPlan {
  const restores = new Set<string>();
  const signInAgain: RepairPlan["signInAgain"] = [];
  for (const r of rows) {
    if (r.verdict === "own" || r.verdict === "unpinned") continue;
    if (r.verdict === "lent" && r.other) restores.add(r.other);
    else if (r.verdict === "lease" || r.verdict === "stash-ends") restores.add(r.name);
    else signInAgain.push({ provider: r.provider, name: r.name });
  }
  return { restores: [...restores].sort(), signInAgain };
}

export function loginCommand(provider: ProviderId, name: string): string {
  return `agent-switch login ${provider === "claude" ? "" : `--provider ${provider} `}${name}`;
}

export interface RepairOutcome {
  profile: string;
  ok: boolean;
  error?: string;
}

/** Run the planned restores, one at a time; a refused one is reported and the rest still run. */
export async function applyRepair(plan: RepairPlan, restore: (profile: string) => Promise<unknown>): Promise<RepairOutcome[]> {
  const out: RepairOutcome[] = [];
  for (const profile of plan.restores) {
    try {
      await restore(profile);
      out.push({ profile, ok: true });
    } catch (e) {
      out.push({ profile, ok: false, error: (e as Error).message });
    }
  }
  return out;
}
