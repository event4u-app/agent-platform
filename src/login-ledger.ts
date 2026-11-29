/**
 * The login ledger (`<ROOT>/login-ledger.jsonl`): one line per observed change
 * of a profile's login state, written by the service's auth pass. It is what
 * tells, days later, when and how a login ended — and whether keeping it alive
 * worked. A line holds scalars only; nothing in it is token material.
 */

import * as fs from "node:fs";
import * as path from "node:path";

import { type AuthState } from "./auth-status.js";
import { type EffectiveAccount } from "./lease.js";
import { ROOT } from "./profiles.js";
import { type ProviderId } from "./providers.js";
import { type FreshenOutcome } from "./token-freshen.js";

export type LeaseState = "own" | "lent" | "borrowing";

export interface LoginLedgerLine {
  at: string;
  provider: ProviderId;
  profile: string;
  state: AuthState;
  liveSessions: number;
  lease: LeaseState;
  /** When the stored login stops being refreshable (ISO), when the store says. */
  refreshEndsAt: string | null;
  /** The last delegated refresh's outcome the service saw for this profile. */
  lastRefreshOutcome: FreshenOutcome | null;
}

export function ledgerFile(root: string = ROOT): string {
  return path.join(root, "login-ledger.jsonl");
}

export function leaseOf(e: EffectiveAccount): LeaseState {
  if (e.lentTo) return "lent";
  return e.borrowedFrom ? "borrowing" : "own";
}

/** The line as JSON, field by field — whatever else the object carries is left out. */
export function serializeLedgerLine(l: LoginLedgerLine): string {
  const out: LoginLedgerLine = {
    at: l.at,
    provider: l.provider,
    profile: l.profile,
    state: l.state,
    liveSessions: l.liveSessions,
    lease: l.lease,
    refreshEndsAt: l.refreshEndsAt,
    lastRefreshOutcome: l.lastRefreshOutcome,
  };
  return JSON.stringify(out);
}

const keyOf = (l: Pick<LoginLedgerLine, "provider" | "profile">) => `${l.provider}/${l.profile}`;
/** What counts as a change: the login state, and whether it is lent or borrowed. */
const same = (a: LoginLedgerLine, b: LoginLedgerLine) => a.state === b.state && a.lease === b.lease;

export class LoginLedger {
  private last: Map<string, LoginLedgerLine> | null = null;

  constructor(private readonly file: string = ledgerFile()) {}

  /** The last line per profile, read once from the file (a new service process
   *  continues where the old one stopped). */
  private lastLines(): Map<string, LoginLedgerLine> {
    if (this.last) return this.last;
    const m = new Map<string, LoginLedgerLine>();
    let raw = "";
    try {
      raw = fs.readFileSync(this.file, "utf8");
    } catch {
      /* no ledger yet */
    }
    for (const row of raw.split("\n")) {
      if (!row.trim()) continue;
      try {
        const l = JSON.parse(row) as LoginLedgerLine;
        if (typeof l.provider === "string" && typeof l.profile === "string") m.set(keyOf(l), l);
      } catch {
        /* a torn line is skipped */
      }
    }
    return (this.last = m);
  }

  /** Append a line for each profile whose state changed since its last line; returns them. */
  observe(lines: LoginLedgerLine[]): LoginLedgerLine[] {
    const last = this.lastLines();
    const changed = lines.filter((l) => {
      const prev = last.get(keyOf(l));
      return !prev || !same(prev, l);
    });
    if (changed.length === 0) return [];
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.appendFileSync(this.file, changed.map((l) => serializeLedgerLine(l) + "\n").join(""), { mode: 0o600 });
    for (const l of changed) last.set(keyOf(l), l);
    return changed;
  }
}
