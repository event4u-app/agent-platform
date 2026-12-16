/**
 * An account's agent seat (road-to-a-browser-the-agent-enters-by-its-own-door
 * 1.1, 2.1, 2.3; contract: docs/contracts/browser-seat.md § Agent seat): one
 * browser folder per account that no person browses in and that is never the
 * person's own profile. Recorded as `agent-seat.json` beside `browser.json`.
 *
 * The record names a browser, the fixed folder and the origins an agent may
 * read on. It never holds a cookie, a token or other browser data, and nothing
 * here reads the folder's contents.
 */

import { randomBytes } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";

import { ownFolderPath, readSeatAt, seatFileIn, type Seat } from "./browser-seat.js";
import { defaultBrowserDeps, isIsolatable, locateBrowser, nativeDataDir, ownFolderLaunchPlan, type BrowserDeps, type LaunchPlan } from "./browsers.js";
import { beingReleased } from "./lock-wait.js";
import { listAllProfiles, profileDir } from "./profiles.js";
import type { ProviderId } from "./providers.js";

export const AGENT_SEAT_FILE = "agent-seat.json";
/** The agent's folder: always this one, inside the profile dir. */
export const AGENT_FOLDER = "agent-browser";
/** One driver per agent seat (3.3); the lock itself is written by the session start. */
export const AGENT_LOCK_FILE = "agent-browser.lock";

/**
 * Whether an origin may be recorded with mode "act". Owner decision BQ2 (may an
 * agent act inside signed-in sessions) is open, so it may not: the validator
 * refuses "act" and the reader reads it as "read". The owner's answer flips
 * this one place.
 */
export const ACT_ALLOWED = false;

export type OriginMode = "read" | "act";

export interface AgentOrigin {
  /** `scheme://host[:port]`, lowercased; a leading `*.` covers subdomains. */
  origin: string;
  mode: OriginMode;
}

export interface AgentSeat {
  /** The Chromium brand that opens the folder. */
  browser: string;
  /** Always {@link AGENT_FOLDER}, relative to the profile dir. */
  path: string;
  /** The brand that made the folder (it encrypts its sign-ins with its own key); null until the first open. */
  createdBy: string | null;
  origins: AgentOrigin[];
  /** Page script evaluation: always off. */
  evaluate: false;
  /** When a person last opened the folder to sign in (ISO date); null = never. */
  openedByUser: string | null;
}

export type FolderRelation = "equal" | "inside" | "contains";

export type AgentSeatRefusal =
  | { code: "agent-seat-none" }
  | { code: "record-malformed" }
  | { code: "path-absolute"; path: string }
  | { code: "path-escapes"; path: string }
  | { code: "path-not-fixed"; path: string }
  | { code: "origin-refused"; origin: string; reason: string }
  | { code: "act-refused"; origin: string }
  | { code: "browser-not-isolatable"; browser: string }
  | { code: "browser-missing"; browser: string }
  | { code: "brand-mismatch"; createdBy: string; browser: string }
  | { code: "agent-folder-missing"; path: string }
  | { code: "agent-folder-symlink"; path: string }
  /** `account`: set when the user seat is another account's. */
  | { code: "user-seat-folder"; path: string; other: string; relation: FolderRelation; account?: string }
  | { code: "native-profile"; path: string; other: string; relation: FolderRelation };

// --- Origins (T3) ---------------------------------------------------------------

const LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

/**
 * An origin an agent seat may list: `http(s)://host[:port]`, nothing else.
 * `*` alone, a wildcard anywhere but a leading `*.`, a `*.` over fewer than two
 * labels (`*.com`), a path, query, fragment or user info are refused. Without
 * a public suffix list, `*.co.uk` passes the two-label rule; the editor shows
 * what a wildcard covers (risk register).
 */
export function checkOrigin(raw: string): { ok: true; origin: string } | { ok: false; reason: string } {
  const s = raw.trim().toLowerCase();
  if (s === "") return { ok: false, reason: "empty" };
  if (s === "*") return { ok: false, reason: "`*` alone would allow every site" };
  const m = /^(https?):\/\/([^/?#]*)\/?$/.exec(s);
  if (!m) {
    if (/^https?:\/\/[^/?#]*[/?#]/.test(s)) return { ok: false, reason: "an origin has no path, query or fragment: scheme://host[:port]" };
    return { ok: false, reason: "only http:// or https:// origins: scheme://host[:port]" };
  }
  const scheme = m[1]!;
  const authority = m[2]!;
  if (authority.includes("@")) return { ok: false, reason: "no user name or password in an origin" };
  const hp = /^(.+?)(?::(\d{1,5}))?$/.exec(authority);
  if (!hp) return { ok: false, reason: "no host" };
  const host = hp[1]!;
  const port = hp[2];
  if (port !== undefined && (Number(port) < 1 || Number(port) > 65535)) return { ok: false, reason: `port ${port} out of range` };
  let labels = host.split(".");
  if (host.includes("*")) {
    if (labels[0] !== "*" || labels.slice(1).some((l) => l.includes("*"))) return { ok: false, reason: "a wildcard only as a leading `*.`" };
    labels = labels.slice(1);
    if (labels.length < 2) return { ok: false, reason: "`*.` needs at least two labels after it (`*.example.com`, never `*.com`)" };
  }
  if (labels.some((l) => !LABEL.test(l))) return { ok: false, reason: `not a host name: ${host}` };
  return { ok: true, origin: `${scheme}://${host}${port !== undefined ? `:${port}` : ""}` };
}

// --- The record ------------------------------------------------------------------

const str = (v: unknown): string | null => (typeof v === "string" && v.length > 0 ? v : null);
const isAbsoluteAnywhere = (p: string): boolean => path.posix.isAbsolute(p) || path.win32.isAbsolute(p);

function pathRefusal(p: string): AgentSeatRefusal | null {
  if (isAbsoluteAnywhere(p)) return { code: "path-absolute", path: p };
  if (p.split(/[\\/]+/).includes("..")) return { code: "path-escapes", path: p };
  if (p.replace(/[\\/]+$/, "") !== AGENT_FOLDER) return { code: "path-not-fixed", path: p };
  return null;
}

/** What a record holds, read field by field, and the first thing refused in it. */
export interface AgentSeatInspection {
  seat: AgentSeat | null;
  refused: AgentSeatRefusal | null;
}

/**
 * Field by field, so nothing else of a caller's object lands in the file (T2).
 * A refused path refuses the record; a refused origin is dropped and an "act"
 * reads as "read" (BQ2), each reported in `refused`.
 */
function normalize(v: unknown): AgentSeatInspection {
  const r = (v && typeof v === "object" ? v : {}) as Record<string, unknown>;
  const browser = str(r.browser);
  const p = str(r.path);
  if (!browser || !p) return { seat: null, refused: null };
  const bad = pathRefusal(p);
  if (bad) return { seat: null, refused: bad };
  let refused: AgentSeatRefusal | null = null;
  const origins: AgentOrigin[] = [];
  for (const o of Array.isArray(r.origins) ? r.origins : []) {
    const given = str((o as Record<string, unknown> | null)?.origin) ?? "";
    const checked = checkOrigin(given);
    if (!checked.ok) {
      refused ??= { code: "origin-refused", origin: given, reason: checked.reason };
      continue;
    }
    let mode: OriginMode = "read";
    if ((o as Record<string, unknown>).mode === "act") {
      if (ACT_ALLOWED) mode = "act";
      else refused ??= { code: "act-refused", origin: checked.origin };
    }
    if (!origins.some((x) => x.origin === checked.origin)) origins.push({ origin: checked.origin, mode });
  }
  return { seat: { browser, path: AGENT_FOLDER, createdBy: str(r.createdBy), origins, evaluate: false, openedByUser: str(r.openedByUser) }, refused };
}

/** The writer's check: any refusal refuses the whole record. */
export function validateAgentSeat(v: unknown): { ok: true; seat: AgentSeat } | { ok: false; refusal: AgentSeatRefusal } {
  const { seat, refused } = normalize(v);
  if (refused) return { ok: false, refusal: refused };
  if (!seat) return { ok: false, refusal: { code: "record-malformed" } };
  return { ok: true, seat };
}

export function agentSeatFileIn(dir: string): string {
  return path.join(dir, AGENT_SEAT_FILE);
}

/** The recorded agent seat and what was refused in it; no record or malformed JSON reads as nothing. */
export function inspectAgentSeatAt(dir: string): AgentSeatInspection {
  let raw: unknown;
  try {
    raw = JSON.parse(fs.readFileSync(agentSeatFileIn(dir), "utf8"));
  } catch {
    return { seat: null, refused: null };
  }
  return normalize(raw);
}

export function readAgentSeatAt(dir: string): AgentSeat | null {
  return inspectAgentSeatAt(dir).seat;
}

/**
 * Atomic (temp file + rename), file `0600`, dir `0700`. Throws on any refusal.
 * The temp file has a unique name and is created exclusively (`wx`, `0600`), so
 * a file left at a guessable name can never lend the record its mode; it is
 * removed on any failure.
 */
export function writeAgentSeatAt(dir: string, seat: AgentSeat): AgentSeat {
  const v = validateAgentSeat(seat);
  if (!v.ok) throw new Error(agentSeatRefusalMessage(v.refusal, "the account", "<account>"));
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = agentSeatFileIn(dir);
  const tmp = `${file}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
  try {
    const fd = fs.openSync(tmp, "wx", 0o600);
    try {
      fs.writeSync(fd, JSON.stringify(v.seat, null, 2) + "\n");
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(tmp, file);
  } catch (e) {
    fs.rmSync(tmp, { force: true });
    throw e;
  }
  return v.seat;
}

/** Serializes record edits across processes: `agent-seat.json.edit`, created exclusively. */
export const AGENT_SEAT_EDIT_SUFFIX = ".edit";
/** An edit file older than this was left by an edit that died; it is cleared. An edit takes milliseconds. */
export const AGENT_SEAT_EDIT_STALE_MS = 10_000;
/** How long an edit waits for another one to finish before it gives up. */
const EDIT_WAIT_MS = 2_000;

const sleepSync = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

function readRaw(file: string): string | null {
  try {
    return fs.readFileSync(file, "utf8");
  } catch {
    return null;
  }
}

export function withEditLock<T>(dir: string, work: () => T): T {
  const lock = agentSeatFileIn(dir) + AGENT_SEAT_EDIT_SUFFIX;
  const deadline = Date.now() + EDIT_WAIT_MS;
  for (;;) {
    try {
      fs.closeSync(fs.openSync(lock, "wx", 0o600));
      break;
    } catch (e) {
      if (beingReleased(e)) {
        if (Date.now() > deadline) throw new Error(`the agent seat record is being changed by another command (${lock}); try again`);
        sleepSync(25);
        continue;
      }
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
    }
    let mtime: number | null = null;
    try {
      mtime = fs.statSync(lock).mtimeMs;
    } catch {
      continue; // gone meanwhile: try again
    }
    if (Date.now() - mtime > AGENT_SEAT_EDIT_STALE_MS) {
      fs.rmSync(lock, { force: true });
      continue;
    }
    if (Date.now() > deadline) throw new Error(`the agent seat record is being changed by another command (${lock}); try again`);
    sleepSync(25);
  }
  try {
    return work();
  } finally {
    fs.rmSync(lock, { force: true });
  }
}

/**
 * Change the record without losing a concurrent change (read-modify-write).
 * `change` gets the seat as read and returns the new one, or null for "no
 * change". The write happens under the edit lock and only when the file still
 * holds what was read; otherwise `change` runs again on the fresh record.
 */
export function editAgentSeatAt(dir: string, change: (seat: AgentSeat) => AgentSeat | null): AgentSeat | null {
  const file = agentSeatFileIn(dir);
  for (let attempt = 0; attempt < 5; attempt++) {
    const raw = readRaw(file);
    const seat = inspectAgentSeatAt(dir).seat;
    if (!seat) throw new Error(agentSeatRefusalMessage({ code: "agent-seat-none" }, "the account", "<account>"));
    const next = change(seat);
    if (next === null) return seat;
    const done = withEditLock(dir, () => (readRaw(file) === raw ? writeAgentSeatAt(dir, next) : null));
    if (done) return done;
  }
  throw new Error("the agent seat record kept changing under this command; try again");
}

/** The one reader of an account's agent seat. */
export function agentSeatOf(providerId: ProviderId, name: string): AgentSeat | null {
  return readAgentSeatAt(profileDir(providerId, name));
}

/**
 * After a person opened the folder (2.3): the first open settles the brand, a
 * known brand is never replaced, and `openedByUser` records when.
 */
export function recordAgentOpenAt(dir: string, brand: string, now: Date = new Date()): AgentSeat {
  return editAgentSeatAt(dir, (seat) => {
    if (seat.createdBy && seat.createdBy !== brand) throw new Error(`the agent folder was created by ${seat.createdBy}; ${brand} cannot open it`);
    return { ...seat, createdBy: brand, openedByUser: now.toISOString() };
  })!;
}

// --- Guards (2.1) ------------------------------------------------------------------

export interface AgentSeatDeps extends BrowserDeps {
  /** The resolved path (`fs.realpathSync.native`), or null when it does not exist. */
  realpath: (p: string) => string | null;
  /** True when the path itself is a symbolic link or junction (lstat). */
  isSymlink: (p: string) => boolean;
}

export function defaultAgentSeatDeps(home: string): AgentSeatDeps {
  return {
    ...defaultBrowserDeps(home),
    realpath: (p) => {
      try {
        return fs.realpathSync.native(p);
      } catch {
        return null;
      }
    },
    isSymlink: (p) => {
      try {
        return fs.lstatSync(p).isSymbolicLink();
      } catch {
        return false;
      }
    },
  };
}

// The guards are pure and run on fixture paths on every OS (CI includes
// Windows): join and compare in the style the given path already uses.
const flavor = (p: string) => (p.includes("\\") || /^[a-z]:/i.test(p) ? path.win32 : path.posix);
const joinLike = (base: string, ...parts: string[]): string => flavor(base).join(base, ...parts);

/** Where the agent's folder is: always `<profileDir>/agent-browser`. */
export function agentFolderPath(dir: string): string {
  return joinLike(dir, AGENT_FOLDER);
}

/** How `a` sits relative to `b`, compared case-insensitively on macOS and Windows. */
function relation(a: string, b: string, platform: NodeJS.Platform): FolderRelation | null {
  const fold = platform === "win32" || platform === "darwin";
  const norm = (p: string) => {
    const f = flavor(p);
    let s = f.normalize(p);
    while (s.length > 1 && (s.endsWith("/") || s.endsWith("\\")) && !/^[a-z]:\\$/i.test(s)) s = s.slice(0, -1);
    s = s.replace(/\\/g, "/");
    return fold ? s.toLowerCase() : s;
  };
  const x = norm(a);
  const y = norm(b);
  if (x === y) return "equal";
  if (x.startsWith(`${y}/`)) return "inside";
  if (y.startsWith(`${x}/`)) return "contains";
  return null;
}

const NATIVE_BRANDS = ["chrome", "chrome-canary", "chromium", "brave", "edge", "vivaldi"];

/**
 * What is wrong with an agent seat as it stands (doctor, open, the commands).
 * Pure over `deps`. The folder is compared after resolving links, against the
 * user seat's folder or linked profile and every Chromium brand's own data dir.
 */
export function agentSeatProblems(seat: AgentSeat, dir: string, userSeat: Seat | null, deps: AgentSeatDeps, others: AccountUserSeat[] = []): AgentSeatRefusal[] {
  const out: AgentSeatRefusal[] = [];
  if (!isIsolatable(seat.browser)) out.push({ code: "browser-not-isolatable", browser: seat.browser });
  else if (!locateBrowser(seat.browser, deps)) out.push({ code: "browser-missing", browser: seat.browser });
  if (seat.createdBy && seat.createdBy !== seat.browser) out.push({ code: "brand-mismatch", createdBy: seat.createdBy, browser: seat.browser });

  const folder = agentFolderPath(dir);
  if (!deps.exists(folder)) out.push({ code: "agent-folder-missing", path: folder });
  if (deps.isSymlink(folder)) out.push({ code: "agent-folder-symlink", path: folder });

  out.push(...agentFolderOverlap(dir, userSeat, deps, others));
  return out;
}

/**
 * `p` with links resolved: the path itself when it exists, else its nearest
 * existing ancestor resolved and the rest appended, so a folder that does not
 * exist yet is compared by where it would be.
 */
function resolveDeep(p: string, deps: AgentSeatDeps): string {
  const hit = deps.realpath(p);
  if (hit !== null) return hit;
  const f = flavor(p);
  const parent = f.dirname(p);
  if (parent === p) return p;
  return joinLike(resolveDeep(parent, deps), f.basename(p));
}

/** How `a` sits relative to `b`, after resolving links, else as written. */
function folderRelation(a: string, b: string, deps: AgentSeatDeps): FolderRelation | null {
  return relation(resolveDeep(a, deps), resolveDeep(b, deps), deps.platform) ?? relation(a, b, deps.platform);
}

/** An account's user seat as the guards see it. */
export interface AccountUserSeat {
  /** `provider/name`. */
  account: string;
  dir: string;
  seat: Seat | null;
  /** `browser.json` exists but cannot be parsed: it could name any folder. */
  unreadable: boolean;
}

/** The user seat in a profile folder, and whether its record exists but cannot be parsed. */
export function userSeatForGuard(dir: string): { unreadable: boolean; seat: Seat | null } {
  try {
    JSON.parse(fs.readFileSync(seatFileIn(dir), "utf8"));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") return { unreadable: true, seat: null };
  }
  return { unreadable: false, seat: readSeatAt(dir) };
}

/** Every account's user seat, of every provider. */
export function accountUserSeats(): AccountUserSeat[] {
  return listAllProfiles().map(({ provider, name }) => {
    const dir = profileDir(provider, name);
    return { account: `${provider}/${name}`, dir, ...userSeatForGuard(dir) };
  });
}

/** The folders a user seat uses: its own folder, or its linked profile and that browser's data dir. */
function userSeatFolders(dir: string, seat: Seat | null): string[] {
  if (seat?.kind === "own-folder") return [ownFolderPath(dir, seat)];
  if (seat?.kind === "linked") return [joinLike(seat.dataDir, seat.profileDirectory), seat.dataDir];
  return [];
}

const sameDir = (a: string, b: string, deps: AgentSeatDeps) => folderRelation(a, b, deps) === "equal";

/**
 * Whether `<dir>/agent-browser` is, is inside or contains the user seat's own
 * folder, its linked profile, any other account's user seat (`others`, every
 * provider), or any Chromium brand's data dir. Reads no record of the agent
 * seat: removal asks this whatever state that record is in.
 */
export function agentFolderOverlap(dir: string, userSeat: Seat | null, deps: AgentSeatDeps, others: AccountUserSeat[] = []): AgentSeatRefusal[] {
  const out: AgentSeatRefusal[] = [];
  const folder = agentFolderPath(dir);
  const firstHit = (candidates: string[]): { other: string; relation: FolderRelation } | null => {
    for (const other of candidates) {
      const rel = folderRelation(folder, other, deps);
      if (rel) return { other, relation: rel };
    }
    return null;
  };

  if (userSeat?.kind === "own-folder") {
    const hit = firstHit([ownFolderPath(dir, userSeat)]);
    if (hit) out.push({ code: "user-seat-folder", path: folder, ...hit });
  }
  const natives: string[] = [];
  if (userSeat?.kind === "linked") natives.push(joinLike(userSeat.dataDir, userSeat.profileDirectory), userSeat.dataDir);
  for (const b of NATIVE_BRANDS) {
    const d = nativeDataDir(b, deps.platform, deps.home);
    if (d) natives.push(d);
  }
  const native = firstHit(natives);
  if (native) out.push({ code: "native-profile", path: folder, ...native });
  for (const o of others) {
    if (sameDir(o.dir, dir, deps)) continue;
    const hit = firstHit(userSeatFolders(o.dir, o.seat));
    if (hit) out.push({ code: "user-seat-folder", path: folder, ...hit, account: o.account });
  }
  return out;
}

/**
 * Removing a whole profile folder: the first other account whose user seat
 * folder is, is inside or contains it, or whose `browser.json` cannot be read
 * (it could name a folder in there). Null when the folder can go.
 */
export function profileRemovalClash(dir: string, others: AccountUserSeat[], deps: AgentSeatDeps): { account: string; folder: string | null } | null {
  for (const o of others) {
    if (sameDir(o.dir, dir, deps)) continue;
    if (o.unreadable) return { account: o.account, folder: null };
    for (const f of userSeatFolders(o.dir, o.seat)) if (folderRelation(f, dir, deps)) return { account: o.account, folder: f };
  }
  return null;
}

/** A person's browser data a recursive delete of a folder would reach. */
export interface DeletionClash {
  /** The browser's own data dir, or a linked seat's data dir. */
  root: string;
  /** The account whose linked seat names `root`; absent for a browser's own data dir. */
  account?: string;
  /** A top-level entry of `root` that is a link into the folder, and where it points. */
  link?: { path: string; target: string };
  relation: FolderRelation;
}

/**
 * Before a recursive delete of `folder` (an agent folder or a whole profile
 * folder): whether any Chromium brand's own data dir, or any recorded linked
 * seat's data dir (`seats`, every account including the one being removed),
 * is, is inside or contains it, or has a top-level entry that is a link
 * resolving into, onto or around it. Read-only and cheap: one directory
 * listing per data dir and an lstat/realpath per entry, no file contents.
 */
export function deletionClash(folder: string, deps: AgentSeatDeps, seats: AccountUserSeat[]): DeletionClash | null {
  const roots: { root: string; account?: string }[] = [];
  for (const b of NATIVE_BRANDS) {
    const d = nativeDataDir(b, deps.platform, deps.home);
    if (d) roots.push({ root: d });
  }
  for (const s of seats) if (s.seat?.kind === "linked") roots.push({ root: s.seat.dataDir, account: s.account });
  const target = resolveDeep(folder, deps);
  for (const r of roots) {
    const rel = folderRelation(r.root, folder, deps);
    if (rel) return { ...r, relation: rel };
    let entries: string[] = [];
    try {
      entries = fs.readdirSync(r.root);
    } catch {
      continue;
    }
    for (const e of entries) {
      const p = joinLike(r.root, e);
      if (!deps.isSymlink(p)) continue;
      const to = deps.realpath(p);
      if (to === null) continue; // dangling: nothing of the person's behind it
      const linkRel = relation(to, target, deps.platform);
      if (linkRel) return { ...r, link: { path: p, target: to }, relation: linkRel };
    }
  }
  return null;
}

/** One line naming what a delete would reach. */
export function deletionClashMessage(c: DeletionClash, folder: string): string {
  const whose = c.account ? `${c.account}'s linked browser data ${c.root}` : `the browser data ${c.root}`;
  if (c.link) return `${c.link.path} in ${whose} links to ${c.link.target}, which ${RELATION[c.relation]} ${folder}; deleting ${folder} would delete the person's browser data`;
  return `${whose} ${RELATION[c.relation]} ${folder}; deleting ${folder} would delete the person's browser data`;
}

/**
 * Removing `<dir>/agent-browser` when it is a link: the link is kept when any
 * account's user seat (this one's included) names the link path, a path
 * through it, or exactly the folder it points to.
 */
export function agentFolderLinkClash(dir: string, userSeat: Seat | null, deps: AgentSeatDeps, others: AccountUserSeat[]): AgentSeatRefusal | null {
  const folder = agentFolderPath(dir);
  const target = deps.realpath(folder);
  const seats: { account?: string; dir: string; seat: Seat | null }[] = [{ dir, seat: userSeat }, ...others.filter((o) => !sameDir(o.dir, dir, deps))];
  // A `browser.json` that cannot be parsed could name the link: kept.
  const unreadable = others.find((o) => o.unreadable && !sameDir(o.dir, dir, deps));
  if (unreadable) return { code: "user-seat-folder", path: folder, other: "(its browser.json cannot be read)", relation: "equal", account: unreadable.account };
  for (const s of seats) {
    for (const f of userSeatFolders(s.dir, s.seat)) {
      const literal = relation(f, folder, deps.platform);
      const hit = literal ?? (target !== null && relation(resolveDeep(f, deps), target, deps.platform) === "equal" ? "equal" : null);
      if (hit) return { code: "user-seat-folder", path: folder, other: f, relation: hit, ...(s.account ? { account: s.account } : {}) };
    }
  }
  return null;
}

// --- Opening for a person (2.3, T4) ------------------------------------------------

export interface AgentOpenInput {
  seat: AgentSeat | null;
  profileDir: string;
  /** The account's user seat, so the agent folder is never it. */
  userSeat: Seat | null;
  /** Every account's user seat, so the agent folder is never another account's either. */
  others?: AccountUserSeat[];
  url: string | null;
  newWindow: boolean;
  deps: AgentSeatDeps;
}

export type AgentOpenPlan =
  | {
      ok: true;
      browser: string;
      plan: LaunchPlan;
      folder: string;
      /** Record this brand as `createdBy` once it opened. */
      settle?: string;
      /** Create this folder (mode 0700) before the start. */
      createFolder?: string;
    }
  | { ok: false; refusal: AgentSeatRefusal };

/**
 * How to open the agent folder for a person to sign in, or why not. Pure over
 * `deps`. The same own-folder plan as the user seat's: no debugging port or
 * pipe, no automation flag, no headless mode, no extension, no driver — a
 * person's browser, started the way they would start it.
 */
export function planAgentSeatOpen(i: AgentOpenInput): AgentOpenPlan {
  if (!i.seat) return { ok: false, refusal: { code: "agent-seat-none" } };
  const blocking = agentSeatProblems(i.seat, i.profileDir, i.userSeat, i.deps, i.others).filter((p) => p.code !== "agent-folder-missing");
  if (blocking.length > 0) return { ok: false, refusal: blocking[0]! };
  const located = locateBrowser(i.seat.browser, i.deps);
  if (!located) return { ok: false, refusal: { code: "browser-missing", browser: i.seat.browser } };
  const folder = agentFolderPath(i.profileDir);
  return {
    ok: true,
    browser: i.seat.browser,
    plan: ownFolderLaunchPlan(i.deps.platform, located, folder, i.url, i.newWindow),
    folder,
    ...(i.seat.createdBy ? {} : { settle: i.seat.browser }),
    ...(i.deps.exists(folder) ? {} : { createFolder: folder }),
  };
}

/** The line account removal adds (T7): removing the profile folder removes the agent seat in it. */
export function agentSeatRemovalNote(dir: string): string | null {
  const folder = agentFolderPath(dir);
  let link = false;
  try {
    link = fs.lstatSync(folder).isSymbolicLink();
  } catch {
    /* no folder */
  }
  if (!fs.existsSync(agentSeatFileIn(dir)) && !link && !fs.existsSync(folder)) return null;
  return link
    ? `This also removes its agent seat (the link ${folder}, not what it points to).`
    : `This also deletes its agent seat: the agent's browser folder (${folder}) and the sign-ins in it.`;
}

// --- Messages ------------------------------------------------------------------------

const RELATION: Record<FolderRelation, string> = { equal: "is", inside: "is inside", contains: "contains" };

/** One line per refusal, with its fix. `target`: the account as a command argument, e.g. `work --provider codex`. */
export function agentSeatRefusalMessage(r: AgentSeatRefusal, account: string, target: string): string {
  const renew = `agent-nexus browser agent-seat remove ${target}, then agent-nexus browser agent-seat new ${target}`;
  switch (r.code) {
    case "agent-seat-none":
      return `${account} has no agent seat. Make one: agent-nexus browser agent-seat new ${target}`;
    case "record-malformed":
      return `${account}'s agent seat record is not readable. Start over: ${renew}`;
    case "path-absolute":
      return `${account}'s agent seat names an absolute folder (${r.path}); the agent's folder is always <profile>/${AGENT_FOLDER}. Start over: ${renew}`;
    case "path-escapes":
      return `${account}'s agent seat names a folder outside its profile (${r.path}); the agent's folder is always <profile>/${AGENT_FOLDER}. Start over: ${renew}`;
    case "path-not-fixed":
      return `${account}'s agent seat names ${r.path}; the agent's folder is always ${AGENT_FOLDER}. Start over: ${renew}`;
    case "origin-refused":
      return `Origin ${JSON.stringify(r.origin)} refused: ${r.reason}.`;
    case "act-refused":
      return `${r.origin} cannot be recorded with "act": owner decision BQ2 is open (may an agent act inside signed-in sessions). It is recorded as "read".`;
    case "browser-not-isolatable":
      return `${r.browser} cannot keep a folder of its own; the agent seat needs Chrome, Brave, Edge, Vivaldi or Chromium. Start over: ${renew}`;
    case "browser-missing":
      return `${account}'s agent seat browser ${r.browser} is not installed. Nothing was opened. Install it, or start over: ${renew}`;
    case "brand-mismatch":
      return `${account}'s agent folder belongs to ${r.createdBy}; ${r.browser} cannot open it (each browser encrypts its sign-ins with its own key). Start over: ${renew}`;
    case "agent-folder-missing":
      return `${account}'s agent folder ${r.path} is missing. Opening it makes it: agent-nexus browser agent-seat open ${target}`;
    case "agent-folder-symlink":
      return `${account}'s agent folder ${r.path} is a link; it must be a folder of its own. Nothing is opened in it. Remove it: agent-nexus browser agent-seat remove ${target}`;
    case "user-seat-folder": {
      const whose = r.account ? `${r.account}'s user seat folder` : "the user seat's folder";
      const where = r.relation === "contains" ? `${r.other} (${whose})` : `${whose} ${r.other}`;
      return `${account}'s agent folder ${RELATION[r.relation]} ${where}; the agent never uses the person's seat. Remove it: agent-nexus browser agent-seat remove ${target}`;
    }
    case "native-profile":
      return `${account}'s agent folder ${RELATION[r.relation]} ${r.other}, a browser's own profile data; the agent never uses the person's profiles. Remove it: agent-nexus browser agent-seat remove ${target}`;
  }
}
