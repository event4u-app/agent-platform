// The environment repository's root identity (environment-repository roadmap 5.5a). A repository is
// found by walking a path upward; a folder above it swapped for a link before that walk reads the path
// sends the walk, and everything acting on its answer, to the link's target. Path checks cannot see
// that (the target's real path looks like any other folder), so the folder's device and inode are
// pinned where the repository is registered on this machine — setup's first run, or `project pin` —
// and every read compares: the folder at a pinned path (its real path, or the path it was registered
// through) must be the pinned one, and the pinned folder found at another path is a move. Either
// mismatch is refused with the way back named: `project pin` after a real move or replacement (a
// person's act when it replaces a pin), `project unpin` to drop it (a person's act). A repository
// never pinned is read as before: the first registration is trusted.
//
// The pins live in the home, like every store of this product; a process of the same user that can
// write the home (or points EVENT4U_ENVIRONMENT_HOME elsewhere) can change them. The pin closes the
// swap of a folder above the repository between registration and a read, not a writer of the home.
//
// Identity: `fs.statSync(dir, { bigint: true })` — on macOS and Linux the inode and the file system's
// device; on Windows Node gives the volume serial number as `dev` and the 64-bit file index Windows
// reports as `ino` (bigint keeps it exact; ReFS's 128-bit ids reach Node only as that 64-bit value).
// A file system that gives no index (ino 0, as FAT/exFAT may) has no identity to pin; pinning it is
// refused and setup pins nothing there.
import { createHash, randomBytes } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";

import { type Caller, requirePerson } from "./caller.js";
import { refused } from "./errors.js";
import { guardCheck, type GuardInput } from "./guard.js";
import { type Env, ensureDir, homePath, openHome, writeGuarded } from "./home.js";
import { findEnvironmentRepository } from "./project.js";

const STORE = "roots";
const MARKER = "environment.roots";

export interface RootPin {
  /** The repository's real path when it was pinned. */
  readonly dir: string;
  /** The path it was registered through when that differs from `dir` (a link or junction above it), else absent. */
  readonly via?: string;
  readonly dev: string;
  readonly ino: string;
  readonly at: string;
}

export interface Identity {
  readonly dev: string;
  readonly ino: string;
}

export interface PinResult {
  readonly repository: string;
  readonly pin: RootPin;
  /** new: no pin before; same: already pinned as it is; replaced: a pin of this path or this folder was replaced. */
  readonly changed: "new" | "same" | "replaced";
  /** The pins this one replaced. */
  readonly dropped: readonly RootPin[];
}

export interface UnpinResult {
  readonly dir: string;
  readonly removed: readonly RootPin[];
}

const WIN = process.platform === "win32";
/** A path for comparing: resolved, Windows' `\\?\` prefix dropped and case folded there (a false match refuses, never admits). */
function fold(p: string): string {
  let r = path.resolve(p);
  if (WIN) {
    if (r.startsWith("\\\\?\\UNC\\")) r = `\\\\${r.slice(8)}`;
    else if (r.startsWith("\\\\?\\")) r = r.slice(4);
    r = r.toLowerCase();
  }
  return r;
}
const sameDir = (a: string, b: string): boolean => fold(a) === fold(b);
const sameId = (a: Identity, b: Identity): boolean => a.dev === b.dev && a.ino === b.ino;
const pinPaths = (p: RootPin): string[] => (p.via ? [p.dir, p.via] : [p.dir]);

/**
 * The folder at `dir` (links followed): its identity, or null when nothing is there, it is no folder, or its file
 * system gives no index. Any other failure to read it is refused, never taken for absence.
 */
export function identityAt(dir: string): Identity | null {
  let st: fs.BigIntStats;
  try {
    st = fs.statSync(dir, { bigint: true });
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") return null;
    throw refused(`the identity of ${dir} could not be read (${code ?? (e as Error).message}); nothing in it is read`, { dir });
  }
  if (!st.isDirectory() || st.ino === 0n) return null;
  return { dev: String(st.dev), ino: String(st.ino) };
}

/** Like lstat, but only a missing entry is null; anything else (no permission) is refused. */
function look(p: string): fs.Stats | null {
  try {
    return fs.lstatSync(p);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw refused(`${p} could not be read (${(e as NodeJS.ErrnoException).code ?? (e as Error).message}); the pins of the environment repositories are not known, so nothing is read`, { file: p });
  }
}

/** The roots folder of the home, or null when there is no home or no pin yet. */
function storeIfAny(env: Env): string | null {
  if (look(homePath(env)) === null) return null;
  const root = openHome(env, false);
  if (root === null) return null;
  const dir = path.join(root, STORE);
  const st = look(dir);
  if (st === null) return null;
  if (st.isSymbolicLink() || !st.isDirectory()) throw refused(`${dir} is not a plain folder; Agent Environment never follows a link`);
  return dir;
}

/** `<roots>/<16 hex of the real path>.json`. */
const pinName = (dir: string): string => `${createHash("sha256").update(fold(dir)).digest("hex").slice(0, 16)}.json`;

function parsePin(file: string): RootPin {
  const bad = (): never => {
    throw refused(`the pin ${file} is not readable; check it or delete it (the repository is then unpinned)`, { file });
  };
  if (look(file)?.isSymbolicLink()) throw refused(`${file} is a symlink; Agent Environment never follows one`);
  let d: unknown;
  try {
    d = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return bad();
  }
  const p = d as Record<string, unknown> | null;
  if (p === null || typeof p !== "object" || p.schema !== 1) return bad();
  const { dir, via, dev, ino, at } = p;
  if (typeof dir !== "string" || !path.isAbsolute(dir) || typeof dev !== "string" || !/^[0-9]+$/.test(dev) || typeof ino !== "string" || !/^[0-9]+$/.test(ino) || typeof at !== "string") return bad();
  if (via !== undefined && (typeof via !== "string" || !path.isAbsolute(via))) return bad();
  return { dir, ...(via ? { via } : {}), dev, ino, at };
}

/** Every pin of the home; none when there is no home or store yet. An unreadable pin or store is refused (fail closed). */
export function readPins(env: Env): RootPin[] {
  const dir = storeIfAny(env);
  if (dir === null) return [];
  let names: string[];
  try {
    names = fs.readdirSync(dir);
  } catch (e) {
    throw refused(`${dir} could not be read (${(e as NodeJS.ErrnoException).code ?? (e as Error).message}); the pins of the environment repositories are not known, so nothing is read`, { file: dir });
  }
  return names
    .filter((n) => n.endsWith(".json") && !n.startsWith("."))
    .sort()
    .map((n) => parsePin(path.join(dir, n)));
}

/** A path as one shell word: as it is when plain, else quoted (cmd on Windows, where a path holds no `"`; POSIX elsewhere). */
const word = (p: string): string => (/^[\w./:\\@+-]+$/.test(p) ? p : WIN ? `"${p}"` : `'${p.replace(/'/g, `'\\''`)}'`);
const repinCommand = (dir: string): string => `agent-environment project pin --dir ${word(dir)}`;
const unpinCommand = (dir: string): string => `agent-environment project unpin --dir ${word(dir)}`;

function mismatch(kind: "replaced" | "moved", pin: RootPin, at: string, found: string | null, repinAt: string) {
  const what =
    kind === "replaced"
      ? `the environment repository pinned at ${at} is not the folder there now (its device and inode differ, or it is gone): it was replaced, or a folder above it was swapped for a link`
      : `the environment repository pinned at ${pin.dir} is now at ${found}`;
  const self = kind === "replaced" ? "If you replaced it yourself" : "If you moved it yourself";
  return refused(`${what}; nothing in it is read. ${self}: ${repinCommand(repinAt)}; to drop the pin: ${unpinCommand(pin.dir)}`, {
    code: "root-pin-mismatch",
    kind,
    repository: found ?? at,
    pinned: { ...pin },
    repin: repinCommand(repinAt),
    unpin: unpinCommand(pin.dir),
    repin_dir: repinAt,
    unpin_dir: pin.dir,
  });
}

/** `p` and every folder above it, by name only (no link is resolved). */
function lexicalChain(p: string): string[] {
  const out: string[] = [];
  for (let d = path.resolve(p); ; d = path.dirname(d)) {
    out.push(d);
    if (path.dirname(d) === d) return out;
  }
}

/** The home's pins, read once, and the three checks a read of a repository makes with them. */
export interface PinCheck {
  /** Before anything is read: every pinned path on the way to `start`, as spelled, still holds the pinned folder. */
  spelled(start: string): void;
  /** A folder the walk is about to read (its real path): when it is a pinned path, it is the pinned folder. */
  candidate(dir: string): void;
  /** The repository found (its real path): its pin, null when unpinned; refused when it is the pinned folder of another path. */
  found(dir: string): RootPin | null;
}

export function pinCheck(env: Env): PinCheck {
  const pins = readPins(env);
  const atPath = (at: string): void => {
    for (const pin of pins) {
      if (!pinPaths(pin).some((p) => sameDir(p, at))) continue;
      const id = identityAt(at);
      if (id === null || !sameId(id, pin)) throw mismatch("replaced", pin, at, null, at);
    }
  };
  return {
    spelled(start) {
      if (pins.length) for (const at of lexicalChain(start)) atPath(at);
    },
    candidate(dir) {
      if (pins.length) atPath(dir);
    },
    found(dir) {
      if (!pins.length) return null;
      atPath(dir);
      const here = pins.find((p) => sameDir(p.dir, dir));
      if (here) return here;
      const id = identityAt(dir);
      const moved = id === null ? undefined : pins.find((p) => sameId(p, id));
      if (moved) throw mismatch("moved", moved, moved.dir, dir, dir);
      return null;
    },
  };
}

/**
 * Checks the repository `found` (its real path), reached from `start` as the caller spelled it, against the home's
 * pins; returns its pin, or null when it was never pinned. Refused (exit 2, code root-pin-mismatch) on a mismatch.
 */
export function checkRepositoryPin(env: Env, start: string, found: string): RootPin | null {
  const c = pinCheck(env);
  c.spelled(start);
  return c.found(found);
}

/**
 * The same check for a folder a command reads or writes a file in without the repository walk (a manifest given or
 * found by `findManifest`, an `--into`/`--out` folder): `dir` as spelled, then its real path.
 */
export function checkFolderPin(env: Env, dir: string): RootPin | null {
  const c = pinCheck(env);
  c.spelled(dir);
  let real: string;
  try {
    real = fs.realpathSync.native(dir);
  } catch (e) {
    // Nothing there yet (a folder init or project init will make): nothing to compare. Anything else is refused.
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw refused(`${dir} could not be read (${(e as NodeJS.ErrnoException).code ?? (e as Error).message}); nothing in it is read or written`, { dir });
  }
  return c.found(real);
}

/** The path `start` reaches `real` through when that is spelled differently (a link above it), else undefined. */
function viaOf(start: string, real: string): string | undefined {
  for (const a of lexicalChain(start)) {
    if (sameDir(a, real)) return undefined;
    let r: string;
    try {
      r = fs.realpathSync.native(a);
    } catch {
      continue;
    }
    if (sameDir(r, real)) return a;
  }
  return undefined;
}

const pinText = (pin: RootPin): string => `${JSON.stringify({ schema: 1, ...pin }, null, 2)}\n`;

/** Publishes `pin` only when no pin of its path exists (a hard link of a written temp file: atomic, never replaces). */
function publishNew(env: Env, guard: GuardInput, pin: RootPin): "made" | "exists" {
  const text = pinText(pin);
  guardCheck(MARKER, text, guard);
  const root = openHome(env, true) as string;
  const dir = ensureDir(path.join(root, STORE));
  const file = path.join(dir, pinName(pin.dir));
  const tmp = path.join(dir, `.${pinName(pin.dir)}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`);
  try {
    fs.writeFileSync(tmp, text, { mode: 0o600, flag: "wx" });
    fs.linkSync(tmp, file);
    return "made";
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "EEXIST") return "exists";
    throw e;
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

/** Replaces the pin of `pin.dir` (one rename). */
function publishReplacing(env: Env, guard: GuardInput, pin: RootPin): void {
  const root = openHome(env, true) as string;
  writeGuarded(MARKER, path.join(ensureDir(path.join(root, STORE)), pinName(pin.dir)), pinText(pin), guard);
}

function deletePin(env: Env, pin: RootPin): void {
  const dir = storeIfAny(env);
  if (dir === null) return;
  fs.rmSync(path.join(dir, pinName(pin.dir)), { force: true });
}

/**
 * Pins the environment repository above `start` as it is now. A first pin is open to every caller (the first
 * registration is trusted, as setup's first run makes it) and never replaces a pin made meanwhile; replacing a
 * pin — after a move, or of a folder replaced at its path — is a person's act, since it decides which folder is
 * trusted. The new pin is written before an old one of another path is removed, so a failed write keeps the old.
 */
export function pinRepository(input: { env: Env; start: string; guard: GuardInput; caller: Caller }): PinResult {
  const repo = findEnvironmentRepository(input.start, null);
  if (repo === null) throw refused(`no environment repository above ${path.resolve(input.start)}; nothing to pin`);
  const id = identityAt(repo.dir);
  if (id === null) throw refused(`${repo.dir} has no stable identity on its file system (no inode or file index); it cannot be pinned`);
  const via = viaOf(input.start, repo.dir);
  const pins = readPins(input.env);
  const same = pins.find((p) => sameDir(p.dir, repo.dir) && sameId(p, id) && (p.via ?? "") === (via ?? ""));
  const others = pins.filter((p) => p !== same && (sameDir(p.dir, repo.dir) || sameId(p, id) || (via !== undefined && pinPaths(p).some((x) => sameDir(x, via)))));
  if (same && !others.length) return { repository: repo.dir, pin: same, changed: "same", dropped: [] };
  const pin: RootPin = { dir: repo.dir, ...(via ? { via } : {}), ...id, at: new Date().toISOString() };
  if (!others.length) {
    if (publishNew(input.env, input.guard, pin) === "made") return { repository: repo.dir, pin, changed: "new", dropped: [] };
    // Pinned meanwhile by another run: that pin stands; this one is a replacement and asks again.
    return pinRepository(input);
  }
  requirePerson(input.caller, `re-pinning the environment repository ${repo.dir} (it replaces the pin of ${others.map((p) => p.dir).join(", ")})`);
  publishReplacing(input.env, input.guard, pin);
  for (const p of others) if (!sameDir(p.dir, repo.dir)) deletePin(input.env, p);
  return { repository: repo.dir, pin, changed: "replaced", dropped: others };
}

/**
 * Setup's registration: pins the repository it just read and checked when nothing is pinned for it yet. `seen` is
 * the folder's identity when it was read; a folder that is another one now is refused. A pin another run made
 * meanwhile is never replaced: it is checked like any pin. Null when the folder has no identity to pin.
 */
export function pinOnFirstSetup(env: Env, guard: GuardInput, start: string, dir: string, seen: Identity | null): { pin: RootPin | null; made: boolean } {
  if (seen === null) return { pin: null, made: false };
  const now = identityAt(dir);
  if (now === null || !sameId(now, seen)) throw refused(`${dir} changed while setup read it (another folder is there now); nothing was pinned or cloned`, { dir });
  const via = viaOf(start, dir);
  const pin: RootPin = { dir, ...(via ? { via } : {}), ...now, at: new Date().toISOString() };
  if (publishNew(env, guard, pin) === "made") return { pin, made: true };
  return { pin: checkRepositoryPin(env, start, dir), made: false };
}

/**
 * Removes the pin of `dir` (the path it was pinned at or registered through, or the real path `dir` names now): a
 * person's act, since without it a swapped folder is trusted again. Works when the folder is gone.
 */
export function unpinRepository(input: { env: Env; dir: string; caller: Caller }): UnpinResult {
  requirePerson(input.caller, "removing an environment repository's pin");
  const asked = path.resolve(input.dir);
  let real: string | null = null;
  try {
    real = fs.realpathSync.native(asked);
  } catch {
    real = null;
  }
  const removed = readPins(input.env).filter((p) => pinPaths(p).some((x) => sameDir(x, asked)) || (real !== null && sameDir(p.dir, real)));
  for (const p of removed) deletePin(input.env, p);
  return { dir: asked, removed };
}

export function pinResultText(r: PinResult): string {
  const head = r.changed === "same" ? `already pinned: ${r.repository}` : `pinned: ${r.repository}`;
  const lines = [head, `  device ${r.pin.dev}, inode ${r.pin.ino}, since ${r.pin.at}${r.pin.via ? `, registered through ${r.pin.via}` : ""}`];
  for (const p of r.dropped) lines.push(sameDir(p.dir, r.repository) ? "  replaces the earlier pin of this path" : `  replaces the pin at ${p.dir}`);
  return `${lines.join("\n")}\n`;
}

export function unpinText(r: UnpinResult): string {
  return r.removed.length ? `${r.removed.map((p) => `unpinned: ${p.dir}`).join("\n")}\n` : `nothing pinned at ${r.dir}\n`;
}
