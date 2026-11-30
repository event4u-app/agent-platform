/**
 * A rebind is a lease (road-to-a-profile-that-stays-its-own-account Phase 3):
 * the running profile borrows another profile's account for one session, and
 * the lease ends — by the ordinary `restoreRebind`, with all its guards — when
 * that session is gone or the lease's `endsAt` has passed.
 *
 * Readers learn the lease through {@link effectiveAccount}, so a lent profile
 * reads as lent, not as a login that ended.
 */

import { configDir, listProfiles } from "./profiles.js";
import { type ProviderId } from "./providers.js";
import { borrowerOf, leaseEndsAt, readBinding, restoreRebind, type BindingMarker } from "./rebind.js";

/** Whose account a profile runs on right now. */
export interface EffectiveAccount {
  via: "own" | "lease";
  /** The profile serving this one's account (this profile's store is empty meanwhile). */
  lentTo?: string;
  /** The profile whose account this one serves. */
  borrowedFrom?: string;
}

export interface EffectiveAccountDeps {
  /** The profile whose account a Claude profile serves through a rebind. */
  borrowing: (name: string) => string | null;
  /** The Claude profile serving this one's account through a rebind. */
  lentTo: (name: string) => string | null;
}

const DEFAULT_EFFECTIVE: EffectiveAccountDeps = {
  borrowing: (n) => readBinding(configDir("claude", n))?.boundToProfile ?? null,
  lentTo: (n) => borrowerOf(n),
};

export function effectiveAccount(provider: ProviderId, name: string, d: EffectiveAccountDeps = DEFAULT_EFFECTIVE): EffectiveAccount {
  if (provider !== "claude") return { via: "own" };
  const lentTo = d.lentTo(name);
  const borrowedFrom = d.borrowing(name);
  if (!lentTo && !borrowedFrom) return { via: "own" };
  return { via: "lease", ...(lentTo ? { lentTo } : {}), ...(borrowedFrom ? { borrowedFrom } : {}) };
}

/** The command that ends the lease a borrower holds. */
export function restoreCommand(borrower: string): string {
  return `agent-switch rebind --restore --profile ${borrower}`;
}

/** What a lent profile says instead of "No stored login". */
export function lentDetail(borrower: string): string {
  return `Lent to ${borrower} — \`${restoreCommand(borrower)}\` ends it`;
}

/** Why a session must not start on this profile now, or null. A lent profile's
 *  store is empty on purpose; a session there would sign in over the lease. */
export function runRefusal(name: string, eff: EffectiveAccount): string | null {
  if (!eff.lentTo) return null;
  return `"${name}" is lent to ${eff.lentTo} — its login serves ${eff.lentTo}'s session right now. End the lease first: ${restoreCommand(eff.lentTo)}`;
}

/** A lease bound this recently with no session yet is not "session gone": the
 *  user may be starting it. */
export const LEASE_GRACE_MS = 10 * 60_000;
/** A refused restore is tried again at most this often. */
export const LEASE_RETRY_MS = 60 * 60_000;

export type LeaseAction = { kind: "keep" } | { kind: "end"; why: "ended" | "session-gone" } | { kind: "wait"; until: number };

/** What the service does with one lease on this tick. Pure. */
export function leaseDecision(i: { boundAt: number; endsAt: number; live: boolean; now: number; refusedAt?: number }): LeaseAction {
  if (i.refusedAt !== undefined && i.now < i.refusedAt + LEASE_RETRY_MS) return { kind: "wait", until: i.refusedAt + LEASE_RETRY_MS };
  if (i.now >= i.endsAt) return { kind: "end", why: "ended" };
  if (!i.live && i.now >= i.boundAt + LEASE_GRACE_MS) return { kind: "end", why: "session-gone" };
  return { kind: "keep" };
}

export interface LeaseDeps {
  profiles: () => string[];
  binding: (name: string) => BindingMarker | null;
  /** A Claude session runs on this profile's config dir. */
  live: (name: string) => boolean;
  restore: (name: string) => Promise<unknown>;
  log: (line: string) => void;
  activity: (target: string, action: string, reason: string) => void;
  now: () => number;
}

/** Refused restores the service remembers, per running profile: which marker
 *  (its `boundAt`), when, and why — so a refusal is logged once and retried hourly. */
export type RefusedLeases = Map<string, { boundAt: string; at: number; reason: string }>;

export function defaultLeaseDeps(log: (line: string) => void, live: (name: string) => boolean, activity: LeaseDeps["activity"]): LeaseDeps {
  return {
    profiles: () => listProfiles("claude"),
    binding: (n) => readBinding(configDir("claude", n)),
    live,
    restore: (n) => restoreRebind({ profile: n }),
    log,
    activity,
    now: Date.now,
  };
}

/** One pass over every Claude profile's binding: end the leases that are over. */
export async function endLeasesOnce(d: LeaseDeps, refused: RefusedLeases): Promise<void> {
  for (const name of d.profiles()) {
    const m = d.binding(name);
    const seen = refused.get(name);
    if (!m) {
      refused.delete(name);
      continue;
    }
    const prior = seen && seen.boundAt === m.boundAt ? seen : undefined;
    const bound = Date.parse(m.boundAt);
    const action = leaseDecision({ boundAt: Number.isFinite(bound) ? bound : 0, endsAt: leaseEndsAt(m), live: d.live(name), now: d.now(), ...(prior ? { refusedAt: prior.at } : {}) });
    if (action.kind !== "end") continue;
    const because = action.why === "ended" ? "the lease ran out" : "its session ended";
    try {
      await d.restore(name);
      refused.delete(name);
      d.activity(`claude/${name}`, `back on its own account (was serving ${m.boundToProfile}'s)`, `the service ended the lease: ${because}`);
      d.log(`lease: claude/${name} back on its own account (${because})`);
    } catch (e) {
      const reason = e instanceof Error ? e.message : String(e);
      if (!prior || prior.reason !== reason) d.log(`lease: claude/${name} could not be ended (${because}): ${reason} — retried hourly; \`${restoreCommand(name)}\` ends it by hand`);
      refused.set(name, { boundAt: m.boundAt, at: d.now(), reason });
    }
  }
}
