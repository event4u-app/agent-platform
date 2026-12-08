/**
 * The read-only account tools of the MCP server (`accounts_list`,
 * `accounts_pick`). A council verdict allows reads only: nothing here switches
 * a profile, moves a session, records a pick or writes any state — the acting
 * tools stay with the person (`agent-switch use`, the app).
 *
 * Every field that leaves is on an allowlist ({@link ACCOUNT_KEYS},
 * {@link PICK_KEYS}); none can hold a token, a credential, an env value, a
 * config-dir path or a command line. The resolver's free text is cut down to
 * paths a person can read without learning the machine's layout: the state
 * root is withheld, the home folder is shown as `~`, any other absolute path
 * is withheld. The server masks credentials in that text on top.
 */

import { PROVIDER_IDS, type ProviderId } from "../providers.js";
import type { LimitsReport } from "./limits.js";

export interface PickResolution {
  name: string | null;
  why: string[];
  blocked?: string;
  note?: string;
}

export interface AccountsDeps {
  limits: (provider?: ProviderId) => LimitsReport;
  /** The provider's active profile name. */
  active: (provider: ProviderId) => string | null;
  /** The provider's profile names — what `exclude` may name. */
  names: (provider: ProviderId) => string[];
  /** The `dir --json` choice for the server's working folder; must not write. */
  resolve: (provider: ProviderId, exclude: string[]) => PickResolution;
  home: string;
  /** The state root: a path under it is never shown, not even from `~`. */
  root: string;
  now?: () => number;
  /** Decides how paths compare (win32: case-insensitive, either separator); default the host's. */
  platform?: NodeJS.Platform;
}

export const ACCOUNT_KEYS = ["id", "provider", "name", "disabled", "active", "usable", "fullest", "stale", "observedAt", "ageMin"] as const;
export const FULLEST_KEYS = ["window", "fill", "resetsAt"] as const;
export const PICK_KEYS = ["profile", "why", "blocked", "note", "observedAt", "ageMin"] as const;

export interface AccountRow {
  id: string;
  provider: ProviderId;
  name: string;
  disabled: boolean;
  active: boolean;
  usable: boolean;
  /** The fullest window and when it resets; null without a readout. */
  fullest: { window: string; fill: number; resetsAt: string | null } | null;
  stale: boolean;
  observedAt: string | null;
  /** Minutes since the cached numbers were read; null without a readout. */
  ageMin: number | null;
}

export interface PickResult {
  profile: string | null;
  why: string[];
  blocked: string | null;
  note: string | null;
  observedAt: string | null;
  ageMin: number | null;
}

const NAME = /^[A-Za-z0-9_-]{1,64}$/;
const MAX_EXCLUDE = 32;

function providerArg(v: unknown, required: boolean): ProviderId | undefined {
  if (v === undefined && !required) return undefined;
  if (typeof v !== "string" || !(PROVIDER_IDS as readonly string[]).includes(v)) {
    throw new Error(`"provider" must be one of ${PROVIDER_IDS.join(", ")}`);
  }
  return v as ProviderId;
}

const ageMin = (observedAt: string | null, now: number): number | null =>
  observedAt === null || isNaN(Date.parse(observedAt)) ? null : Math.max(0, Math.round((now - Date.parse(observedAt)) / 60_000));

/** Every account (or one provider's), as {@link AccountRow}s. */
export function listAccounts(d: AccountsDeps, args: { provider?: unknown }): { at: string; accounts: AccountRow[] } {
  const provider = providerArg(args.provider, false);
  const now = (d.now ?? Date.now)();
  const report = d.limits(provider);
  const active = new Map<ProviderId, string | null>();
  const activeOf = (p: ProviderId) => (active.has(p) ? active.get(p)! : (active.set(p, d.active(p)), active.get(p)!));
  const accounts = report.accounts
    .filter((a) => !provider || a.provider === provider)
    .map((a): AccountRow => {
      const top = a.windows.filter((w) => w.fill !== null).sort((x, y) => (y.fill as number) - (x.fill as number))[0];
      return {
        id: `${a.provider}/${a.name}`,
        provider: a.provider,
        name: a.name,
        disabled: a.disabled,
        active: activeOf(a.provider) === a.name,
        usable: a.usable,
        fullest: top ? { window: top.key, fill: top.fill as number, resetsAt: top.resetsAt } : null,
        stale: a.stale,
        observedAt: a.observedAt,
        ageMin: ageMin(a.observedAt, now),
      };
    });
  return { at: new Date(now).toISOString(), accounts };
}

/**
 * The account a new session of `provider` would start on in the server's
 * working folder — the choice of `agent-switch dir --json`, without its config
 * dir and without recording a pick. `exclude` names profiles of that provider
 * to leave out for this answer.
 */
export function pickAccount(d: AccountsDeps, args: { provider?: unknown; exclude?: unknown }): PickResult {
  const provider = providerArg(args.provider, true)!;
  const exclude: string[] = [];
  if (args.exclude !== undefined) {
    if (!Array.isArray(args.exclude) || args.exclude.length > MAX_EXCLUDE) throw new Error(`"exclude" must be a list of at most ${MAX_EXCLUDE} ${provider} profile names`);
    const known = new Set(d.names(provider));
    args.exclude.forEach((n: unknown, idx: number) => {
      // The rejected value is never echoed: it is caller text and could be anything.
      if (typeof n !== "string" || !NAME.test(n) || !known.has(n)) throw new Error(`"exclude[${idx}]" names no ${provider} profile`);
      if (!exclude.includes(n)) exclude.push(n);
    });
  }
  const resolved = d.resolve(provider, exclude);
  // An excluded profile is never the answer, whatever the resolver fell back to.
  const r =
    resolved.name !== null && exclude.includes(resolved.name)
      ? { ...resolved, name: null, why: [...resolved.why, `${provider}/${resolved.name} is excluded by the caller — no other account to recommend`] }
      : resolved;
  const now = (d.now ?? Date.now)();
  const profile = r.name ? `${provider}/${r.name}` : null;
  const observedAt = profile ? (d.limits(provider).accounts.find((a) => `${a.provider}/${a.name}` === profile)?.observedAt ?? null) : null;
  const scrub = (s: string) => scrubCommands(scrubPaths(s, d.home, d.root, d.platform));
  return {
    profile,
    why: r.why.map(scrub),
    blocked: r.blocked ? scrub(r.blocked) : null,
    note: r.note ? scrub(r.note) : null,
    observedAt,
    ageMin: ageMin(observedAt, now),
  };
}

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
// Where a path ends: whitespace or punctuation that closes a phrase.
const END = `(?=$|[\\\\/\\s,;)\\]"'\`])`;
const TAIL = `[^\\s,;)\\]"'\`]*`;
// An absolute path (POSIX or a drive letter) that starts a word.
const ABSOLUTE = /(^|[\s(\[="'`])((?:[A-Za-z]:)?[\\/](?![\\/]?(?:\s|$))[^\s,;)\]"'`]*)/g;

/** A path as a pattern: on win32 either separator matches either, on POSIX only `/`. */
function pathPattern(p: string, win: boolean): string {
  const parts = p.replace(win ? /[\\/]+$/ : /\/+$/, "").split(win ? /[\\/]/ : "/");
  return parts.map(esc).join(win ? "[\\\\/]" : "/");
}

/** `p` below `home` (or equal to it), as the rest after `home`; null otherwise. */
function belowHome(p: string, home: string, win: boolean): string | null {
  const norm = (x: string) => (win ? x.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase() : x.replace(/\/+$/, ""));
  const [ph, hh] = [norm(p), norm(home)];
  if (ph === hh) return "";
  return ph.startsWith(hh + "/") ? p.replace(win ? /[\\/]+$/ : /\/+$/, "").slice(home.replace(win ? /[\\/]+$/ : /\/+$/, "").length) : null;
}

/**
 * Text with no absolute path in it: a path under `root` (the state root, where
 * every config dir lives) — written in full or already shortened to `~` — and
 * any absolute path outside `home` become `<path>`; one under `home` is shown
 * from `~`. The state root is withheld FIRST, so `~` never applies to it. On
 * win32 paths compare case-insensitively with either separator.
 */
export function scrubPaths(text: string, home: string, root?: string, platform: NodeJS.Platform = process.platform): string {
  const win = platform === "win32";
  const flags = win ? "gi" : "g";
  let out = text;
  if (root) {
    out = out.replace(new RegExp(pathPattern(root, win) + END + TAIL, flags), "<path>");
    const rest = home ? belowHome(root, home, win) : null;
    if (rest) out = out.replace(new RegExp("~" + pathPattern(rest, win) + END + TAIL, flags), "<path>");
  }
  if (home) out = out.replace(new RegExp(pathPattern(home, win) + END, flags), "~");
  return out.replace(ABSOLUTE, (_m, lead: string) => `${lead}<path>`);
}

const SEE = "Agent Switch";
/**
 * Text with no command line in it: the resolver points at `agent-switch …`
 * commands (`(agent-switch map)`, `` `agent-switch enable a --provider codex` ``,
 * `with agent-switch pool add`). A command line never leaves over MCP — it is
 * replaced by a pointer to the app, and the person acts there.
 */
export function scrubCommands(text: string): string {
  return text
    .replace(/\(\s*`?agent-switch\b[^)]*\)/g, `(see ${SEE})`)
    .replace(/`agent-switch\b[^`]*`/g, SEE)
    .replace(/\bagent-switch\b(?:\s+(?!or\b|and\b|to\b|—|–)[^\s,;:)(—–]+)*/g, SEE);
}
