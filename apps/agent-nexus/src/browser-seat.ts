/**
 * An account's browser seat — where its web sign-in lives — recorded as
 * `browser.json` beside `account.json` in the profile's own agent-switch folder
 * (road-to-a-browser-that-opens-as-the-account, contract:
 * docs/contracts/browser-seat.md).
 *
 * A seat is opened, never inspected: the record names a browser and a folder or
 * native profile, and what the seat is signed in as only as a witness the CLI
 * saw itself (a staged sign-in it committed through the seat). No cookie, no
 * token, nothing read from the browser's data but its profile list.
 */

import * as fs from "node:fs";
import * as path from "node:path";

import { firstIsolatable, isIsolatable, linkedLaunchPlan, locateBrowser, nativeDataDir, nativeProfiles, ownFolderLaunchPlan, plainLaunchPlan, type BrowserDeps, type LaunchPlan } from "./browsers.js";
import { profileDir } from "./profiles.js";
import type { ProviderId } from "./providers.js";

export const SEAT_FILE = "browser.json";
export const SEAT_KINDS = ["own-folder", "linked", "agent-browser", "none"] as const;
export type SeatKind = (typeof SEAT_KINDS)[number];

/** The brand of a folder opened by Playwright's Chromium, the last resort (DP-b). */
export const PLAYWRIGHT_BRAND = "playwright-chromium";
/** The own folder's place inside the profile dir; relative, so a rename moves it along. */
export const OWN_FOLDER = "browser";

/** The account a sign-in completed through this seat named, and when. */
export interface Witness {
  account: string;
  at: string;
}

export interface OwnFolderSeat {
  kind: "own-folder";
  /** The brand to open with; null until the first open settles it. */
  browser: string | null;
  /** Relative to the profile dir, or absolute. */
  path: string;
  /** The brand that made the folder (Chromium brands encrypt cookies with their own key); null = unknown. */
  createdBy: string | null;
  witness: Witness | null;
  /** In memory only: read from a `browser/` folder that had no record yet. */
  adopted?: true;
}

export interface LinkedSeat {
  kind: "linked";
  browser: string;
  dataDir: string;
  profileDirectory: string;
  /** As the browser's profile list showed them at link time. */
  profileName: string | null;
  profileEmail: string | null;
  witness: Witness | null;
}

/** Reserved for the contract's v1 Agent Browser kind; nothing opens it yet. */
export interface AgentBrowserSeat {
  kind: "agent-browser";
  browser: "agent-browser";
  profile: string;
  witness: Witness | null;
}

/** The account has no web seat on purpose. */
export interface NoSeat {
  kind: "none";
  browser: null;
  witness: null;
}

export type Seat = OwnFolderSeat | LinkedSeat | AgentBrowserSeat | NoSeat;

const str = (v: unknown): string | null => (typeof v === "string" && v.length > 0 ? v : null);

function witnessOf(v: unknown): Witness | null {
  const w = (v ?? {}) as Record<string, unknown>;
  const account = str(w.account);
  const at = str(w.at);
  return account && at ? { account, at } : null;
}

/** Field by field, so nothing else of a caller's object lands in the file. */
function normalize(r: Record<string, unknown>): Seat | null {
  switch (r.kind) {
    case "own-folder": {
      const p = str(r.path);
      return p ? { kind: "own-folder", browser: str(r.browser), path: p, createdBy: str(r.createdBy), witness: witnessOf(r.witness) } : null;
    }
    case "linked": {
      const browser = str(r.browser);
      const dataDir = str(r.dataDir);
      const profileDirectory = str(r.profileDirectory);
      if (!browser || !dataDir || !profileDirectory) return null;
      return { kind: "linked", browser, dataDir, profileDirectory, profileName: str(r.profileName), profileEmail: str(r.profileEmail), witness: witnessOf(r.witness) };
    }
    case "agent-browser": {
      const profile = str(r.profile);
      return profile ? { kind: "agent-browser", browser: "agent-browser", profile, witness: witnessOf(r.witness) } : null;
    }
    case "none":
      return { kind: "none", browser: null, witness: null };
    default:
      return null;
  }
}

export function seatFileIn(dir: string): string {
  return path.join(dir, SEAT_FILE);
}

/**
 * The seat recorded in a profile dir. Without a record, an existing own folder
 * is adopted as an own-folder seat of unknown brand (1.3); reading never writes.
 */
export function readSeatAt(dir: string): Seat | null {
  try {
    const seat = normalize((JSON.parse(fs.readFileSync(seatFileIn(dir), "utf8")) ?? {}) as Record<string, unknown>);
    if (seat) return seat;
  } catch {
    /* no record, or a malformed one */
  }
  return fs.existsSync(path.join(dir, OWN_FOLDER)) ? { kind: "own-folder", browser: null, path: OWN_FOLDER, createdBy: null, witness: null, adopted: true } : null;
}

export function writeSeatAt(dir: string, seat: Seat): Seat {
  const clean = normalize(seat as unknown as Record<string, unknown>);
  if (!clean) throw new Error(`not a browser seat: ${JSON.stringify(seat.kind)}`);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = seatFileIn(dir);
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(clean, null, 2) + "\n", { mode: 0o600 });
  fs.renameSync(tmp, file);
  return clean;
}

/** The one reader of an account's seat (1.2). `--browser` / `--isolated` are one-run overrides on top. */
export function seatOf(providerId: ProviderId, name: string): Seat | null {
  return readSeatAt(profileDir(providerId, name));
}

// The planners are pure and run on fixture paths on every OS (CI includes
// Windows): join in the separator style the given path already uses.
const joinLike = (base: string, ...parts: string[]): string => (base.includes("\\") ? path.win32 : path.posix).join(base, ...parts);
const isAbsoluteAnywhere = (p: string): boolean => path.posix.isAbsolute(p) || path.win32.isAbsolute(p);

export function ownFolderPath(dir: string, seat: OwnFolderSeat): string {
  return isAbsoluteAnywhere(seat.path) ? seat.path : joinLike(dir, seat.path);
}

/**
 * Record the brand an own folder was opened with. The first open settles an
 * unknown brand; a known one is never replaced (constraint 4).
 */
export function settleBrand(dir: string, seat: OwnFolderSeat | null, brand: string): OwnFolderSeat {
  const base: OwnFolderSeat = seat ?? { kind: "own-folder", browser: null, path: OWN_FOLDER, createdBy: null, witness: null };
  if (base.createdBy && base.createdBy !== brand) throw new Error(`the own folder was created by ${base.createdBy}; ${brand} cannot open it`);
  if (!base.adopted && base.createdBy === brand && base.browser === brand && fs.existsSync(seatFileIn(dir))) return base;
  return writeSeatAt(dir, { ...base, browser: brand, createdBy: brand, adopted: undefined }) as OwnFolderSeat;
}

/**
 * The witness rule (constraint 5): written only when a staged sign-in commits
 * through the seat, naming the committed account. Never creates a seat.
 */
export function witnessSeatAt(dir: string, account: string, now: Date = new Date()): Seat | null {
  const seat = readSeatAt(dir);
  if (!seat || seat.kind === "none") return null;
  return writeSeatAt(dir, { ...seat, witness: { account, at: now.toISOString() } });
}

// --- URLs ---------------------------------------------------------------------

const WEB_HOME: Record<ProviderId, string> = {
  claude: "https://claude.ai/",
  codex: "https://chatgpt.com/",
  antigravity: "https://gemini.google.com/",
};

/** Best-known usage pages (not documented by either provider; checked by hand). */
const USAGE_PAGE: Partial<Record<ProviderId, string>> = {
  claude: "https://claude.ai/settings/usage",
  codex: "https://chatgpt.com/codex/settings/usage",
};

export function webUrl(providerId: ProviderId, usage: boolean): string {
  return (usage && USAGE_PAGE[providerId]) || WEB_HOME[providerId];
}

// --- Guards and planning ------------------------------------------------------

export type SeatRefusal =
  | { code: "seat-none" }
  | { code: "agent-browser-unbuilt" }
  | { code: "no-chromium" }
  | { code: "browser-missing"; browser: string }
  | { code: "own-folder-missing"; path: string }
  | { code: "linked-profile-missing"; path: string }
  | { code: "brand-mismatch"; createdBy: string; asked: string };

/** What is wrong with a recorded seat as it stands (doctor, `browser list`). Pure over `deps`. */
export function seatProblems(seat: Seat, dir: string, deps: BrowserDeps): SeatRefusal[] {
  const out: SeatRefusal[] = [];
  const installed = (b: string) => b === PLAYWRIGHT_BRAND || locateBrowser(b, deps) !== null;
  if (seat.kind === "own-folder") {
    const brand = seat.browser ?? seat.createdBy;
    if (brand && !installed(brand)) out.push({ code: "browser-missing", browser: brand });
    if (!deps.exists(ownFolderPath(dir, seat))) out.push({ code: "own-folder-missing", path: ownFolderPath(dir, seat) });
    if (seat.browser && seat.createdBy && seat.browser !== seat.createdBy) out.push({ code: "brand-mismatch", createdBy: seat.createdBy, asked: seat.browser });
  } else if (seat.kind === "linked") {
    if (!installed(seat.browser)) out.push({ code: "browser-missing", browser: seat.browser });
    const p = joinLike(seat.dataDir, seat.profileDirectory);
    if (!deps.exists(p)) out.push({ code: "linked-profile-missing", path: p });
  }
  return out;
}

export interface OpenInput {
  seat: Seat | null;
  profileDir: string;
  /** Null for a `$BROWSER` wrapper, which appends the URL itself. */
  url: string | null;
  newWindow: boolean;
  /** `--browser`: a one-run override, never recorded over a known brand. */
  override?: string;
  /** Playwright's Chromium may open the own folder when no supported browser is installed (DP-b). */
  lastResort?: boolean;
  deps: BrowserDeps;
}

export type OpenPlan =
  | {
      ok: true;
      browser: string;
      /** A plan whose command is {@link PLAYWRIGHT_BRAND} (`args`: folder, url) runs in-process through Playwright. */
      plan: LaunchPlan;
      /** Record this brand on the own-folder seat once it opened. */
      settle?: string;
      /** Create this own folder before the start. */
      createFolder?: string;
      note?: string;
    }
  | { ok: false; refusal: SeatRefusal };

const refuse = (refusal: SeatRefusal): OpenPlan => ({ ok: false, refusal });

/**
 * How to open an account's seat, or why it cannot be opened. Pure over `deps`.
 * Never the browser's default profile instead (constraint 7): an unusable seat
 * is a refusal the caller turns into its fix.
 */
export function planOpen(i: OpenInput): OpenPlan {
  const { seat, deps, url } = i;
  if (seat?.kind === "none") return refuse({ code: "seat-none" });
  if (seat?.kind === "agent-browser") return refuse({ code: "agent-browser-unbuilt" });

  if (seat?.kind === "linked") {
    if (i.override && i.override !== seat.browser) return refuse({ code: "brand-mismatch", createdBy: seat.browser, asked: i.override });
    const located = locateBrowser(seat.browser, deps);
    if (!located) return refuse({ code: "browser-missing", browser: seat.browser });
    const p = joinLike(seat.dataDir, seat.profileDirectory);
    if (!deps.exists(p)) return refuse({ code: "linked-profile-missing", path: p });
    return { ok: true, browser: seat.browser, plan: linkedLaunchPlan(deps.platform, located, seat.dataDir, seat.profileDirectory, url, i.newWindow) };
  }

  // An explicitly asked browser that cannot keep a profile: it opens, plainly (DP-e).
  if (i.override && !isIsolatable(i.override)) {
    const located = locateBrowser(i.override, deps);
    if (!located) return refuse({ code: "browser-missing", browser: i.override });
    return { ok: true, browser: i.override, plan: plainLaunchPlan(deps.platform, located, url ?? ""), note: `${i.override} opens, but cannot choose a profile: this is its own default profile, not the account's seat.` };
  }

  const own = seat?.kind === "own-folder" ? seat : null;
  const folder = own ? ownFolderPath(i.profileDir, own) : joinLike(i.profileDir, OWN_FOLDER);
  const brand = i.override ?? own?.browser ?? own?.createdBy ?? firstIsolatable(deps) ?? (i.lastResort ? PLAYWRIGHT_BRAND : null);
  if (!brand) return refuse({ code: "no-chromium" });
  if (own?.createdBy && own.createdBy !== brand) return refuse({ code: "brand-mismatch", createdBy: own.createdBy, asked: brand });
  const exists = deps.exists(folder);
  if (own && !own.adopted && own.createdBy && !exists) return refuse({ code: "own-folder-missing", path: folder });
  const located = brand === PLAYWRIGHT_BRAND ? PLAYWRIGHT_BRAND : locateBrowser(brand, deps);
  if (!located) return refuse({ code: "browser-missing", browser: brand });
  return {
    ok: true,
    browser: brand,
    plan: brand === PLAYWRIGHT_BRAND ? { command: PLAYWRIGHT_BRAND, args: url ? [folder, url] : [folder] } : ownFolderLaunchPlan(deps.platform, located, folder, url, i.newWindow),
    ...(own?.createdBy === brand && own.browser === brand ? {} : { settle: brand }),
    ...(exists ? {} : { createFolder: folder }),
  };
}

/**
 * The sign-in browser from the seat (3.1), when no `--browser` / `--isolated`
 * flag is given: a URL-less plan for a `$BROWSER` wrapper. Null when the
 * account has no seat, `none`, or the unbuilt Agent Browser kind: its sign-in
 * keeps today's behaviour.
 */
export function planSignIn(seat: Seat | null, dir: string, deps: BrowserDeps): OpenPlan | null {
  if (!seat || seat.kind === "none" || seat.kind === "agent-browser") return null;
  return planOpen({ seat, profileDir: dir, url: null, newWindow: false, lastResort: true, deps });
}

/** One line per refusal, with the fix. */
/** `target`: the account as a command argument, e.g. `work --provider codex`. */
export function refusalMessage(r: SeatRefusal, account: string, target: string): string {
  switch (r.code) {
    case "seat-none":
      return `${account} has no browser seat (set to none). Give it one: agent-switch browser new-folder ${target}, or agent-switch browser link ${target} <browser> <profile-directory>`;
    case "agent-browser-unbuilt":
      return `${account}'s seat is an Agent Browser profile, which agent-switch cannot open yet. Nothing was opened.`;
    case "no-chromium":
      return `No Chrome, Brave, Edge, Vivaldi or Chromium is installed, so ${account} has no browser of its own to open. Install one, or pass --browser <id> (see agent-switch browsers).`;
    case "browser-missing":
      return `${account}'s browser ${r.browser} is not installed. Nothing was opened. Install it, or give the account another seat: agent-switch browser new-folder ${target} --browser <id>`;
    case "own-folder-missing":
      return `${account}'s own browser folder ${r.path} is gone. Nothing was opened. Start a new one: agent-switch browser new-folder ${target}`;
    case "linked-profile-missing":
      return `${account}'s linked browser profile ${r.path} is gone. Nothing was opened. Link another one (agent-switch browser list) or: agent-switch browser unlink ${target}`;
    case "brand-mismatch":
      return `${account}'s browser folder belongs to ${r.createdBy}; ${r.asked} cannot open it (each browser encrypts its sign-ins with its own key). Open it with ${r.createdBy}, or start a folder for ${r.asked}: agent-switch browser new-folder ${target} --browser ${r.asked}`;
  }
}

// --- DP-d: one native profile, one account per provider -------------------------

export interface SeatRow {
  provider: ProviderId;
  name: string;
  seat: Seat | null;
}

const nativeKey = (s: LinkedSeat) => `${s.browser}\0${s.dataDir}\0${s.profileDirectory}`;

/** Native profiles linked by two or more accounts of one provider. */
export function sharedNativeProfiles(rows: SeatRow[]): { provider: ProviderId; browser: string; profileDirectory: string; names: string[] }[] {
  const groups = new Map<string, { provider: ProviderId; browser: string; profileDirectory: string; names: string[] }>();
  for (const r of rows) {
    if (r.seat?.kind !== "linked") continue;
    const key = `${r.provider}\0${nativeKey(r.seat)}`;
    const g = groups.get(key) ?? { provider: r.provider, browser: r.seat.browser, profileDirectory: r.seat.profileDirectory, names: [] };
    g.names.push(r.name);
    groups.set(key, g);
  }
  return [...groups.values()].filter((g) => g.names.length > 1);
}

/** Another account of `provider` already linked to that native profile, or null. */
export function linkConflict(rows: SeatRow[], provider: ProviderId, name: string, browser: string, dataDir: string, profileDirectory: string): string | null {
  const key = `${browser}\0${dataDir}\0${profileDirectory}`;
  return rows.find((r) => r.provider === provider && r.name !== name && r.seat?.kind === "linked" && nativeKey(r.seat) === key)?.name ?? null;
}

/**
 * `browser link`: a native profile, looked up in the browser's profile list
 * (its `Local State`, the only browser data read), becomes the account's seat.
 * Refused for a browser that cannot choose a profile (DP-e), one not
 * installed, an unknown profile directory, and a profile another account of
 * the same provider already holds (DP-d). Writes nothing itself.
 */
export function planLink(
  rows: SeatRow[],
  provider: ProviderId,
  name: string,
  browser: string,
  profileDirectory: string,
  deps: BrowserDeps & { read: (p: string) => string | null },
): { ok: true; seat: LinkedSeat } | { ok: false; error: string } {
  if (!isIsolatable(browser)) return { ok: false, error: `${browser} opens, but agent-switch cannot choose a profile in it; link a Chrome, Brave, Edge, Vivaldi or Chromium profile.` };
  if (!locateBrowser(browser, deps)) return { ok: false, error: `${browser} is not installed.` };
  const dataDir = nativeDataDir(browser, deps.platform, deps.home);
  const found = (dataDir && nativeProfiles(browser, deps)?.find((p) => p.directory === profileDirectory)) || null;
  if (!dataDir || !found) return { ok: false, error: `${browser} has no profile "${profileDirectory}". See its profiles: agent-switch browser list` };
  const other = linkConflict(rows, provider, name, browser, dataDir, profileDirectory);
  if (other) return { ok: false, error: `${browser} profile "${found.name}" is already linked to ${provider}/${other}; one browser profile holds one sign-in. Unlink it there first: agent-switch browser unlink ${other}${provider === "claude" ? "" : ` --provider ${provider}`}` };
  return { ok: true, seat: { kind: "linked", browser, dataDir, profileDirectory, profileName: found.name, profileEmail: found.email, witness: null } };
}

/** What `remove` says about the seat (2.4): an own folder goes with the profile; a linked profile is never touched. */
export function removalNote(seat: Seat | null, dir: string): string | null {
  if (seat?.kind === "own-folder") return `This deletes its own browser folder (${ownFolderPath(dir, seat)}) and the web sign-in in it.`;
  if (seat?.kind === "linked") return `Its linked ${seat.browser} profile "${seat.profileName ?? seat.profileDirectory}" is not touched.`;
  return null;
}
