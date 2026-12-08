/**
 * `agent-nexus browser agent-seat new|show|remove|unlock|open|origins` — an account's
 * agent seat (road-to-a-browser-the-agent-enters-by-its-own-door 2.2, 2.3;
 * contract: docs/contracts/browser-seat.md § Agent seat). The agent's own
 * browser folder, never the person's profile. Nothing here reads a cookie or
 * drives a browser; `open` starts it for a PERSON to sign in.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { spawn } from "node:child_process";

import { HOME, die, profileDir, requireProfile } from "../profiles.js";
import type { ProviderId } from "../providers.js";
import { firstIsolatable, isIsolatable } from "../browsers.js";
import { readSeatAt } from "../browser-seat.js";
import {
  ACT_ALLOWED,
  AGENT_FOLDER,
  AGENT_SEAT_EDIT_SUFFIX,
  accountUserSeats,
  agentFolderLinkClash,
  agentFolderOverlap,
  agentFolderPath,
  agentSeatFileIn,
  agentSeatProblems,
  agentSeatRefusalMessage,
  checkOrigin,
  defaultAgentSeatDeps,
  deletionClash,
  deletionClashMessage,
  editAgentSeatAt,
  inspectAgentSeatAt,
  planAgentSeatOpen,
  readAgentSeatAt,
  recordAgentOpenAt,
  userSeatForGuard,
  writeAgentSeatAt,
  type AccountUserSeat,
  type AgentSeat,
  type AgentSeatDeps,
  type AgentSeatRefusal,
} from "../agent-seat.js";
import {
  acquireAgentSeatLock,
  agentSeatLockFileIn,
  agentSeatLockLeftovers,
  agentSeatLockMessage,
  clearStaleAgentSeatLock,
  defaultAgentSeatLockDeps,
  holdsAgentSeatLock,
  readAgentSeatLock,
  releaseAgentSeatLock,
  type AgentSeatLockDeps,
  type AgentSeatLockHolder,
} from "../agent-seat-lock.js";
import { confirmOrRefuse, logActivity } from "./shared.js";

type Flags = Record<string, string | boolean>;

/** What `open` needs of a started child process. */
export interface SpawnedBrowser {
  once(event: "spawn" | "error", listener: (e?: Error) => void): unknown;
  unref(): void;
}

export interface AgentSeatCmdDeps {
  seat: AgentSeatDeps;
  lock: AgentSeatLockDeps;
  /** Every account's user seat, of every provider (the guards compare the agent folder against all of them). */
  userSeats?: () => AccountUserSeat[];
  /** A detached start of the browser for a person; it reports "spawn" once started or "error". */
  spawn: (command: string, args: string[]) => SpawnedBrowser;
  now: () => Date;
  confirm: (question: string, yes: boolean) => Promise<boolean>;
}

function defaultDeps(): AgentSeatCmdDeps {
  return {
    seat: defaultAgentSeatDeps(HOME),
    lock: defaultAgentSeatLockDeps,
    spawn: (command, args) => spawn(command, args, { detached: true, stdio: "ignore" }),
    now: () => new Date(),
    confirm: confirmOrRefuse,
  };
}

const userSeatsOf = (deps: AgentSeatCmdDeps): AccountUserSeat[] => (deps.userSeats ?? accountUserSeats)();

const flagFor = (p: ProviderId) => (p === "claude" ? "" : ` --provider ${p}`);
const USAGE =
  "usage: agent-nexus browser agent-seat new <account> [--browser B] [--json] | show <account> [--json] | remove <account> [--yes] [--json] | unlock <account> [--yes] [--json] | open <account> [url] [--new-window] | origins add <account> <origin> [--json] | origins rm <account> <origin> [--json]";

interface Ctx {
  provider: ProviderId;
  name: string;
  dir: string;
  account: string;
  target: string;
}

function ctx(providerId: ProviderId, name: string | undefined, cmd: string): Ctx {
  const n = requireProfile(providerId, name, `browser agent-seat ${cmd}`);
  return { provider: providerId, name: n, dir: profileDir(providerId, n), account: `${providerId}/${n}`, target: `${n}${flagFor(providerId)}` };
}

const message = (c: Ctx, r: AgentSeatRefusal) => agentSeatRefusalMessage(r, c.account, c.target);

/** The JSON the app reads (`show --json`, also after new/origins). */
export interface AgentSeatView {
  provider: ProviderId;
  account: string;
  seat: AgentSeat | null;
  /** `agent-seat.json` exists, also when it is invalid (then `seat` is null and `problems` says why). */
  recordExists: boolean;
  folder: string;
  folderExists: boolean;
  problems: { code: string; message: string }[];
  /** Who drives the seat; the lock's nonce is not shown. */
  lock: Omit<AgentSeatLockHolder, "nonce"> | null;
  actAllowed: boolean;
}

function view(c: Ctx, deps: AgentSeatCmdDeps): AgentSeatView {
  const { seat, refused } = inspectAgentSeatAt(c.dir);
  const folder = agentFolderPath(c.dir);
  const problems: { code: string; message: string }[] = [];
  if (refused) problems.push({ code: refused.code, message: message(c, refused) });
  if (seat) for (const p of agentSeatProblems(seat, c.dir, readSeatAt(c.dir), deps.seat, userSeatsOf(deps))) problems.push({ code: p.code, message: message(c, p) });
  const lock = readAgentSeatLock(c.dir, deps.lock);
  if (lock.state === "malformed") problems.push({ code: "lock-malformed", message: agentSeatLockMessage({ ok: false, reason: "malformed" }, c.account, c.target) });
  if (lock.state === "stale") problems.push({ code: "lock-stale", message: agentSeatLockMessage({ ok: false, reason: "stale", holder: lock.holder }, c.account, c.target) });
  return {
    provider: c.provider,
    account: c.name,
    seat,
    recordExists: fs.existsSync(agentSeatFileIn(c.dir)),
    folder,
    folderExists: fs.existsSync(folder),
    problems,
    lock: lock.state === "held" || lock.state === "stale" ? { pid: lock.holder.pid, session: lock.holder.session, startedAt: lock.holder.startedAt } : null,
    actAllowed: ACT_ALLOWED,
  };
}

/**
 * Refuse while a live driver holds the seat. A stale or unreadable lock is
 * refused too, unless the command is a person's explicit clear (`remove`).
 */
function refuseWhileDriven(c: Ctx, deps: AgentSeatCmdDeps, personClears = false): void {
  const lock = readAgentSeatLock(c.dir, deps.lock);
  if (lock.state === "held") die(agentSeatLockMessage({ ok: false, reason: "held", holder: lock.holder }, c.account, c.target));
  if (personClears) return;
  if (lock.state === "stale") die(agentSeatLockMessage({ ok: false, reason: "stale", holder: lock.holder }, c.account, c.target));
  if (lock.state === "malformed") die(agentSeatLockMessage({ ok: false, reason: "malformed" }, c.account, c.target));
}

export async function cmdBrowserAgentSeat(providerId: ProviderId, sub: string | undefined, positional: string[], flags: Flags, deps: AgentSeatCmdDeps = defaultDeps()): Promise<void> {
  switch (sub) {
    case "new":
      return cmdNew(ctx(providerId, positional[0], "new"), flags, deps);
    case "show":
      return cmdShow(ctx(providerId, positional[0], "show"), !!flags.json, deps);
    case "remove":
    case "rm":
      return cmdRemoveSeat(ctx(providerId, positional[0], "remove"), flags, deps);
    case "unlock":
      return cmdUnlock(ctx(providerId, positional[0], "unlock"), flags, deps);
    case "open":
      return cmdOpen(ctx(providerId, positional[0], "open"), positional[1], flags, deps);
    case "origins": {
      const op = positional[0];
      if (op !== "add" && op !== "rm") die(USAGE);
      return cmdOrigins(ctx(providerId, positional[1], `origins ${op}`), op, positional[2], flags, deps);
    }
    default:
      die(USAGE);
  }
}

function cmdNew(c: Ctx, flags: Flags, deps: AgentSeatCmdDeps): void {
  if (fs.existsSync(agentSeatFileIn(c.dir))) die(`${c.account} already has an agent seat. See it: agent-nexus browser agent-seat show ${c.target}; start over: agent-nexus browser agent-seat remove ${c.target}`);
  const browser = typeof flags.browser === "string" ? flags.browser : firstIsolatable(deps.seat);
  if (!browser) die("No Chrome, Brave, Edge, Vivaldi or Chromium is installed; the agent seat needs one of them.");
  if (!isIsolatable(browser)) die(message(c, { code: "browser-not-isolatable", browser }));
  const seat: AgentSeat = { browser, path: AGENT_FOLDER, createdBy: null, origins: [], evaluate: false, openedByUser: null };
  const blocking = agentSeatProblems(seat, c.dir, readSeatAt(c.dir), deps.seat, userSeatsOf(deps)).filter((p) => p.code !== "agent-folder-missing");
  if (blocking.length > 0) die(message(c, blocking[0]!));
  const folder = agentFolderPath(c.dir);
  fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
  if (process.platform !== "win32") fs.chmodSync(folder, 0o700);
  writeAgentSeatAt(c.dir, seat);
  logActivity("settings", c.account, `agent seat made (${browser})`, "user ran `agent-nexus browser agent-seat new`");
  if (flags.json) return void console.log(JSON.stringify(view(c, deps), null, 2));
  console.log(`${c.account} has an agent seat: ${folder} in ${browser}. No origins yet; nobody is signed in there.`);
  console.log(`Sign in there yourself: agent-nexus browser agent-seat open ${c.target}`);
}

function cmdShow(c: Ctx, json: boolean, deps: AgentSeatCmdDeps): void {
  const v = view(c, deps);
  if (json) return void console.log(JSON.stringify(v, null, 2));
  if (!v.seat && v.problems.length === 0) {
    console.log(`${c.account} has no agent seat. Make one: agent-nexus browser agent-seat new ${c.target}`);
    return;
  }
  console.log(`Agent seat of ${c.account}`);
  if (v.seat) {
    console.log(`  browser      ${v.seat.browser}${v.seat.createdBy ? ` (folder made by ${v.seat.createdBy})` : ""}`);
    console.log(`  folder       ${v.folder}${v.folderExists ? "" : " (missing)"}`);
    console.log(`  signed in    ${v.seat.openedByUser ? `last opened by a person ${v.seat.openedByUser}` : "never opened by a person"}`);
    console.log(`  origins      ${v.seat.origins.length === 0 ? "none" : ""}`);
    for (const o of v.seat.origins) console.log(`    ${o.origin} (${o.mode})`);
  }
  console.log(`  driver       ${v.lock ? `pid ${v.lock.pid}, session ${v.lock.session}, since ${v.lock.startedAt}` : "none"}`);
  console.log(`  act          ${v.actAllowed ? "allowed" : "not allowed (owner decision BQ2 is open)"}`);
  for (const p of v.problems) console.log(`  ! ${p.message}`);
}

/**
 * Why the folder must be left (it is, holds or sits in a person's folder: this
 * account's user seat, any other account's of any provider, or a browser's own
 * profile), or null when it is the agent's own. A `browser.json` that exists
 * but cannot be parsed could name any folder, so it counts as overlapping.
 */
function folderClash(c: Ctx, deps: AgentSeatCmdDeps): string | null {
  const u = userSeatForGuard(c.dir);
  if (u.unreadable) return "the user seat's record cannot be read, so the folder may be the person's";
  const others = userSeatsOf(deps);
  const unreadable = others.find((o) => o.unreadable && o.account !== c.account);
  if (unreadable) return `${unreadable.account}'s user seat record cannot be read, so the folder may be that account's`;
  const hit = agentFolderOverlap(c.dir, u.seat, deps.seat, others)[0];
  if (hit) return message(c, hit);
  // A browser's data dir (or a linked seat's) with an entry linked into the folder.
  const folder = agentFolderPath(c.dir);
  const reach = deletionClash(folder, deps.seat, [{ account: c.account, dir: c.dir, seat: u.seat, unreadable: false }, ...others]);
  return reach ? deletionClashMessage(reach, folder) : null;
}

/** Why a link in place of the folder must stay (a user seat names it), or null. */
function linkClash(c: Ctx, deps: AgentSeatCmdDeps): string | null {
  const u = userSeatForGuard(c.dir);
  if (u.unreadable) return "the user seat's record cannot be read, so it may name the link";
  const others = userSeatsOf(deps);
  const unreadable = others.find((o) => o.unreadable && o.account !== c.account);
  if (unreadable) return `${unreadable.account}'s user seat record cannot be read, so it may name the link`;
  const hit = agentFolderLinkClash(c.dir, u.seat, deps.seat, others);
  return hit ? message(c, hit) : null;
}

/** Leftovers of an interrupted record write or edit beside the record. */
function recordLeftovers(dir: string): string[] {
  const prefix = `${path.basename(agentSeatFileIn(dir))}.`;
  let names: string[] = [];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return [];
  }
  return names.filter((n) => n.startsWith(prefix) && (n.endsWith(".tmp") || n.endsWith(AGENT_SEAT_EDIT_SUFFIX))).map((n) => path.join(dir, n));
}

async function cmdRemoveSeat(c: Ctx, flags: Flags, deps: AgentSeatCmdDeps): Promise<void> {
  const folder = agentFolderPath(c.dir);
  const record = agentSeatFileIn(c.dir);
  const lockFile = agentSeatLockFileIn(c.dir);
  const isLink = deps.seat.isSymlink(folder);
  const has = { folder: isLink || fs.existsSync(folder), record: fs.existsSync(record), lock: fs.existsSync(lockFile) };
  if (!has.folder && !has.record && !has.lock) {
    if (flags.json) return void console.log(JSON.stringify({ provider: c.provider, account: c.name, removed: { folder: false, record: false, lock: false } }, null, 2));
    return void console.log(`${c.account} has no agent seat; nothing changed.`);
  }
  refuseWhileDriven(c, deps, true);

  // The folder is deleted only when it is the agent's own: a link is removed as
  // a link, and a folder that is or holds the person's seat or profile is left.
  // Asked of the fixed folder, whatever state the record is in.
  const clashBefore = isLink ? linkClash(c, deps) : folderClash(c, deps);
  const what = clashBefore ? `its agent seat record and lock (the ${isLink ? "link" : "folder"} is left: it is the person's)` : isLink ? `its agent seat (the link ${folder}, not what it points to), record and lock` : `its agent seat: the folder ${folder} with the sign-ins in it, the record and the lock`;
  if (!(await deps.confirm(`Delete ${c.account}'s ${what.replace(/^its /, "")}?`, !!flags.yes))) {
    console.log("Cancelled — nothing changed.");
    return;
  }

  // After the question: a stale or unreadable lock is cleared (this command is
  // a person's explicit clear; a live one never is), then take the seat
  // ourselves, so no driver can start in it while it is deleted, then ask
  // about the folder again.
  const before = readAgentSeatLock(c.dir, deps.lock).state;
  if (before === "stale" || before === "malformed") {
    const cleared = clearStaleAgentSeatLock(c.dir, deps.lock);
    if (!cleared.ok) die(agentSeatLockMessage(cleared, c.account, c.target));
  }
  const held = acquireAgentSeatLock(c.dir, { pid: process.pid, session: "agent-seat-remove" }, deps.lock);
  if (!held.ok) die(agentSeatLockMessage(held, c.account, c.target));
  let removedFolder = false;
  let clash: string | null = null;
  try {
    const linkNow = deps.seat.isSymlink(folder);
    clash = linkNow ? linkClash(c, deps) : folderClash(c, deps);
    // The lock is ours (pid and nonce) right before anything is deleted.
    if (!holdsAgentSeatLock(c.dir, held.lock)) die(`${c.account}'s agent seat lock changed hands during the removal; nothing was deleted. Try again: agent-nexus browser agent-seat remove ${c.target}`);
    if (!clash && (linkNow || fs.existsSync(folder))) {
      fs.rmSync(folder, { recursive: !linkNow, force: true });
      removedFolder = true;
    }
    fs.rmSync(record, { force: true });
    for (const f of recordLeftovers(c.dir)) fs.rmSync(f, { force: true });
    for (const f of agentSeatLockLeftovers(c.dir)) fs.rmSync(f, { force: true });
  } finally {
    releaseAgentSeatLock(c.dir, held.lock);
  }
  const removed = { folder: removedFolder, record: has.record, lock: has.lock };
  logActivity("settings", c.account, "agent seat removed", "user ran `agent-nexus browser agent-seat remove`");
  if (flags.json) return void console.log(JSON.stringify({ provider: c.provider, account: c.name, removed }, null, 2));
  if (clash) console.log(`Removed ${c.account}'s agent seat record and lock. The ${deps.seat.isSymlink(folder) ? "link" : "folder"} ${folder} is left: ${clash}`);
  else console.log(`Removed ${what}. The user seat is left as it was.`);
}

/**
 * A person clears a lock no session holds: its pid no longer runs, or it cannot
 * be read. Asks first (off a terminal it needs --yes); a live one is refused.
 */
async function cmdUnlock(c: Ctx, flags: Flags, deps: AgentSeatCmdDeps): Promise<void> {
  const lock = readAgentSeatLock(c.dir, deps.lock);
  const nothing = () => (flags.json ? console.log(JSON.stringify({ provider: c.provider, account: c.name, cleared: false, was: null }, null, 2)) : console.log(`${c.account}'s agent seat has no lock; nothing changed.`));
  if (lock.state === "free") return void nothing();
  if (lock.state === "held") die(agentSeatLockMessage({ ok: false, reason: "held", holder: lock.holder }, c.account, c.target));
  const which = lock.state === "stale" ? `(pid ${lock.holder.pid}, session ${lock.holder.session}, which no longer runs)` : "(it cannot be read)";
  if (!(await deps.confirm(`Clear ${c.account}'s agent seat lock ${which}? Only do this when no session drives that seat.`, !!flags.yes))) {
    console.log("Cancelled — nothing changed.");
    return;
  }
  const r = clearStaleAgentSeatLock(c.dir, deps.lock);
  if (!r.ok) die(agentSeatLockMessage(r, c.account, c.target));
  if (!r.cleared) return void nothing();
  logActivity("settings", c.account, "agent seat lock cleared", "user ran `agent-nexus browser agent-seat unlock`");
  const was = r.was ? { pid: r.was.pid, session: r.was.session, startedAt: r.was.startedAt } : null;
  if (flags.json) return void console.log(JSON.stringify({ provider: c.provider, account: c.name, cleared: true, was }, null, 2));
  console.log(`Cleared ${c.account}'s agent seat lock${was ? ` (pid ${was.pid}, session ${was.session})` : ""}. A session can take the seat again.`);
}

async function cmdOpen(c: Ctx, url: string | undefined, flags: Flags, deps: AgentSeatCmdDeps): Promise<void> {
  if (deps.seat.platform === "win32") die("browser agent-seat open is not supported on Windows yet.");
  if (url !== undefined && !/^https?:\/\//i.test(url)) die(`not an http(s) URL: ${url}`);
  refuseWhileDriven(c, deps);
  const seat = readAgentSeatAt(c.dir);
  const plan = planAgentSeatOpen({ seat, profileDir: c.dir, userSeat: readSeatAt(c.dir), others: userSeatsOf(deps), url: url ?? null, newWindow: !!flags["new-window"], deps: deps.seat });
  if (!plan.ok) die(message(c, plan.refusal));
  // Held from the start to the record, so no driver starts in between.
  const held = acquireAgentSeatLock(c.dir, { pid: process.pid, session: "agent-seat-open" }, deps.lock);
  if (!held.ok) die(agentSeatLockMessage(held, c.account, c.target));
  try {
    if (plan.createFolder) {
      fs.mkdirSync(plan.createFolder, { recursive: true, mode: 0o700 });
      if (process.platform !== "win32") fs.chmodSync(plan.createFolder, 0o700);
    }
    const child = deps.spawn(plan.plan.command, plan.plan.args);
    try {
      await new Promise<void>((resolve, reject) => {
        child.once("spawn", () => resolve());
        child.once("error", (e) => reject(e ?? new Error("unknown error")));
      });
    } catch (e) {
      die(`could not start ${plan.plan.command}: ${(e as Error).message}. Nothing was recorded.`);
    }
    child.unref();
    // Only a browser that actually started settles the brand and the open, and
    // only while the seat is still ours (pid and nonce).
    if (!holdsAgentSeatLock(c.dir, held.lock)) die(`${c.account}'s agent seat lock changed hands while the browser started; the open was not recorded.`);
    recordAgentOpenAt(c.dir, plan.browser, deps.now());
  } finally {
    releaseAgentSeatLock(c.dir, held.lock);
  }
  logActivity("settings", c.account, `agent seat opened for sign-in in ${plan.browser}`, "user ran `agent-nexus browser agent-seat open`");
  console.log(`Opened ${c.account}'s agent seat in ${plan.browser} for you to sign in${url ? ` (${url})` : ""}. Close the window when done; an agent never uses it while it is open.`);
}

/**
 * How an origin given on the command line may appear in output and the
 * activity log: the checked origin, or `scheme://host[:port]` of a refused one
 * (no user info, path or query), or a placeholder.
 */
export function originForLog(given: string): string {
  const checked = checkOrigin(given);
  if (checked.ok) return checked.origin;
  try {
    const u = new URL(given.trim());
    if ((u.protocol === "http:" || u.protocol === "https:") && u.host) return `${u.protocol}//${u.host}`;
  } catch {
    /* not a URL */
  }
  return "<refused origin>";
}

function cmdOrigins(c: Ctx, op: "add" | "rm", given: string | undefined, flags: Flags, deps: AgentSeatCmdDeps): void {
  if (!given) die(`usage: agent-nexus browser agent-seat origins ${op} <account> <origin>${flagFor(c.provider)}`);
  const seat = readAgentSeatAt(c.dir);
  if (!seat) die(message(c, { code: "agent-seat-none" }));
  const checked = checkOrigin(given);
  const shown = originForLog(given);
  if (op === "add") {
    if (!checked.ok) die(message(c, { code: "origin-refused", origin: shown, reason: checked.reason }));
    if (flags.act && !ACT_ALLOWED) die(message(c, { code: "act-refused", origin: checked.origin }).replace(/ It is recorded as "read"\.$/, " Nothing was changed."));
    let added = false;
    editAgentSeatAt(c.dir, (s) => {
      added = !s.origins.some((o) => o.origin === checked.origin);
      return added ? { ...s, origins: [...s.origins, { origin: checked.origin, mode: flags.act ? "act" : "read" }] } : null;
    });
    if (!added) {
      if (!flags.json) console.log(`${checked.origin} is already on ${c.account}'s agent seat; nothing changed.`);
    } else {
      logActivity("settings", c.account, `agent seat origin added: ${checked.origin}`, "user ran `agent-nexus browser agent-seat origins add`");
      if (!flags.json) console.log(`${c.account}'s agent seat may now read on ${checked.origin}.`);
    }
  } else {
    // A hand-written origin the reader refused is not in `seat.origins`; it is
    // matched against the raw file and dropped by writing the normalized seat.
    const raw = rawOrigins(c.dir);
    const onList = (checked.ok && seat.origins.some((o) => o.origin === checked.origin)) || raw.includes(given);
    if (!onList) die(`${shown} is not on ${c.account}'s agent seat. See its origins: agent-nexus browser agent-seat show ${c.target}`);
    editAgentSeatAt(c.dir, (s) => ({ ...s, origins: s.origins.filter((o) => !checked.ok || o.origin !== checked.origin) }));
    logActivity("settings", c.account, `agent seat origin removed: ${shown}`, "user ran `agent-nexus browser agent-seat origins rm`");
    if (!flags.json) console.log(`Removed ${shown} from ${c.account}'s agent seat.`);
  }
  if (flags.json) console.log(JSON.stringify(view(c, deps), null, 2));
}

function rawOrigins(dir: string): string[] {
  try {
    const r = JSON.parse(fs.readFileSync(agentSeatFileIn(dir), "utf8")) as { origins?: unknown };
    return Array.isArray(r.origins) ? r.origins.map((o) => (o && typeof o === "object" ? String((o as { origin?: unknown }).origin ?? "") : "")) : [];
  } catch {
    return [];
  }
}
