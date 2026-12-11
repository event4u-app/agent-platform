/**
 * Where a file operation may reach (road-to-a-project-tree-that-keeps-its-references R4).
 *
 * A root is a checkout (or plain folder) the caller names; every path below it is
 * relative, written with `/`, and checked resolved: each existing segment is read
 * with lstat, a link is followed with realpathSync.native and must stay inside the
 * root, `.git` is never a segment, a folder holding its own `.git` is another
 * checkout, and the root itself is never a source or target. Textual containment
 * (`path.resolve` + `startsWith`, shelf.ts) is not enough: a link inside a
 * repository can point anywhere (F2).
 */

import * as fs from "node:fs";
import * as path from "node:path";

export type RefusalCode =
  | "bad-root"
  | "bad-path"
  | "bad-name"
  | "outside"
  | "git-dir"
  | "other-checkout"
  | "root"
  | "exists"
  | "missing"
  | "not-dir"
  | "busy"
  | "secret"
  | "too-large"
  | "conflict"
  | "trash-unavailable"
  | "no-entry"
  | "bad-regex"
  | "stale"
  | "stale-plan"
  | "bad-binding"
  | "gate"
  | "bad-select"
  | "bad-command"
  | "locked";

export class FileRefused extends Error {
  constructor(public readonly code: RefusalCode, message: string, public readonly detail: Record<string, unknown> = {}) {
    super(message);
  }
}

/**
 * `p` is `root` or below it. Both are real paths from realpathSync.native, which
 * spells every component as the volume stores it (macOS and Windows canonicalise
 * case), so an exact comparison is right on case-sensitive and case-folding
 * volumes alike; folding case here would let `/vol/Repo` pass for `/vol/repo` on a
 * case-sensitive volume. Pure.
 */
export function isInside(root: string, p: string): boolean {
  if (root === p) return true;
  const withSep = root.endsWith(path.sep) ? root : root + path.sep;
  return p.startsWith(withSep);
}

/** Whether names in `dir` compare without case: the same entry answers under another spelling. */
export function foldsCase(dir: string): boolean {
  const base = path.basename(dir);
  const swapped = base.replace(/[a-zA-Z]/, (c) => (c === c.toLowerCase() ? c.toUpperCase() : c.toLowerCase()));
  if (swapped === base) return dir === path.dirname(dir) ? process.platform !== "linux" : foldsCase(path.dirname(dir));
  try {
    const a = fs.lstatSync(dir);
    const b = fs.lstatSync(path.join(path.dirname(dir), swapped));
    return a.ino === b.ino && a.dev === b.dev;
  } catch {
    return false;
  }
}

/** The real path of an existing folder to use as a root. Not inside a `.git`. */
export function openRoot(dir: string): string {
  if (typeof dir !== "string" || !dir || dir.includes("\0")) throw new FileRefused("bad-root", "a root is an existing folder");
  if (!path.isAbsolute(dir)) throw new FileRefused("bad-root", `a root is an absolute path: ${dir}`);
  let real: string;
  try {
    real = fs.realpathSync.native(dir);
  } catch {
    throw new FileRefused("bad-root", `no such folder: ${dir}`);
  }
  if (!fs.statSync(real).isDirectory()) throw new FileRefused("bad-root", `not a folder: ${dir}`);
  if (real.split(path.sep).some((s) => s.toLowerCase() === ".git")) throw new FileRefused("git-dir", `a root inside .git is refused: ${dir}`);
  return real;
}

/**
 * The segments of a relative path; "" or "." is the root itself. Refuses what is not
 * plainly relative. On Windows also a segment Windows would read as another name:
 * a trailing dot or space (dropped), a `:` (an alternate data stream), an 8.3 short
 * name (`GIT~1`). Pure.
 */
export function segments(rel: string, platform: NodeJS.Platform = process.platform): string[] {
  if (typeof rel !== "string") throw new FileRefused("bad-path", "a path is text");
  if (rel.includes("\0")) throw new FileRefused("bad-path", "a path holds no NUL byte");
  if (rel === "" || rel === ".") return [];
  if (path.posix.isAbsolute(rel) || path.win32.isAbsolute(rel) || /^[A-Za-z]:/.test(rel) || rel.startsWith("\\\\")) {
    throw new FileRefused("bad-path", `a path is relative to its root: ${rel}`);
  }
  const parts = platform === "win32" ? rel.split(/[\\/]/) : rel.split("/");
  for (const s of parts) {
    if (s === "" || s === "." || s === "..") throw new FileRefused("bad-path", `a path has no empty, "." or ".." segment: ${rel}`);
    if (platform === "win32" && (/[. ]$/.test(s) || s.includes(":") || /~[0-9]/.test(s))) {
      throw new FileRefused("bad-path", `${JSON.stringify(s)} reads as another name on Windows (trailing dot or space, ':' stream, or short 8.3 name): ${rel}`);
    }
  }
  return parts;
}

const RESERVED = /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(\..*)?$/i;

/** A name a new file or folder may get, on every platform (A7). Pure. */
export function checkName(name: string): void {
  const bad = (why: string): never => {
    throw new FileRefused("bad-name", `${JSON.stringify(name)} cannot be a name: ${why}`);
  };
  if (typeof name !== "string" || name === "") bad("it is empty");
  if (name === "." || name === "..") bad("it is a folder reference");
  if (/[\x00-\x1f\x7f]/.test(name)) bad("it holds a control character");
  if (/["<>:|?*]/.test(name)) bad('it holds one of " < > : | ? * (not allowed on Windows)');
  if (/[\\/]/.test(name)) bad("it holds a path separator");
  if (/[. ]$/.test(name)) bad("it ends with a dot or a space (Windows drops them)");
  if (RESERVED.test(name)) bad("it is a reserved name on Windows");
  if (name.toLowerCase() === ".git") bad("it is git's own folder");
  if (Buffer.byteLength(name, "utf8") > 255) bad("it is longer than 255 bytes");
}

export interface Resolved {
  /** The root's real path. */
  root: string;
  /** The path below the root as given, `/`-separated. */
  rel: string;
  /** Where it is on disk: the real parent joined with the last segment. */
  abs: string;
  /** lstat of `abs`, or null when nothing is there. */
  lst: fs.Stats | null;
  /** What `abs` is after following a final link (checked like every other path); `abs` when it is no link. */
  real: string;
}

/** Holds a `.git` entry (folder or file): a checkout of its own. */
export function holdsCheckout(dir: string): boolean {
  try {
    fs.lstatSync(path.join(dir, ".git"));
    return true;
  } catch {
    return false;
  }
}

function lstatOrNull(p: string): fs.Stats | null {
  try {
    return fs.lstatSync(p);
  } catch {
    return null;
  }
}

/** Where a link leads, real when it exists, else as written (a dangling link). */
export function linkTarget(abs: string): string {
  try {
    return fs.realpathSync.native(abs);
  } catch {
    const to = fs.readlinkSync(abs);
    return path.resolve(path.dirname(abs), to);
  }
}

/**
 * A real path a link led to: inside the root, never in `.git`, and no folder from
 * below the root down to it (itself included) is another checkout (A1, A3, A4).
 */
export function checkReal(root: string, real: string, relOut: string): void {
  if (!isInside(root, real)) throw new FileRefused("outside", `${relOut} is a link out of its root`, { path: relOut });
  const below = path.relative(root, real);
  const parts = below ? below.split(path.sep) : [];
  if (parts.some((s) => s.toLowerCase() === ".git")) throw new FileRefused("git-dir", `${relOut} leads into .git`);
  let cur = root;
  for (const seg of parts) {
    cur = path.join(cur, seg);
    const st = lstatOrNull(cur);
    if (st?.isDirectory() && holdsCheckout(cur)) throw new FileRefused("other-checkout", `${relOut} leads into another checkout; open it as its own root`, { path: relOut });
  }
}

export interface ResolveOptions {
  /** The root itself is acceptable (listing, searching). */
  allowRoot?: boolean;
  /** Something must be there. */
  mustExist?: boolean;
  /** Nothing may be there (a new name). */
  mustBeAbsent?: boolean;
}

/**
 * `rel` below `root`, checked resolved (R4). Every parent segment must exist, be a
 * folder (a link to a folder inside the root counts) and not be another checkout;
 * the last segment may be a link only when it points inside the root and not into
 * another checkout. `real` is what a caller reads; it never resolves the link again.
 */
export function resolveIn(root: string, rel: string, opts: ResolveOptions = {}): Resolved {
  const parts = segments(rel);
  const relOut = parts.join("/");
  if (parts.length === 0) {
    if (!opts.allowRoot) throw new FileRefused("root", "the checkout root itself is not a source or target");
    return { root, rel: "", abs: root, lst: fs.lstatSync(root), real: root };
  }
  let cur = root;
  for (let i = 0; i < parts.length; i++) {
    const seg = parts[i];
    if (seg.toLowerCase() === ".git") throw new FileRefused("git-dir", `.git is refused: ${relOut}`);
    const next = path.join(cur, seg);
    const st = lstatOrNull(next);
    const last = i === parts.length - 1;
    if (last) {
      let real = next;
      if (st?.isSymbolicLink()) {
        real = linkTarget(next);
        checkReal(root, real, relOut);
      } else if (st?.isDirectory() && holdsCheckout(next)) {
        throw new FileRefused("other-checkout", `${relOut} is another checkout; open it as its own root`, { path: relOut });
      }
      if (opts.mustExist && !st) throw new FileRefused("missing", `nothing at ${relOut}`, { path: relOut });
      if (opts.mustBeAbsent && st) throw new FileRefused("exists", `${relOut} exists; nothing is overwritten`, { path: relOut });
      if (opts.mustBeAbsent && !st && foldsCase(cur)) {
        const twin = caseTwin(cur, seg);
        if (twin !== null && twin !== seg) throw new FileRefused("exists", `${relOut} exists as ${twin}; nothing is overwritten`, { path: relOut });
      }
      return { root, rel: relOut, abs: next, lst: st, real };
    }
    if (!st) throw new FileRefused("missing", `no folder ${parts.slice(0, i + 1).join("/")}`, { path: relOut });
    let real = next;
    if (st.isSymbolicLink()) {
      real = linkTarget(next);
      checkReal(root, real, parts.slice(0, i + 1).join("/"));
    }
    if (!fs.statSync(real).isDirectory()) throw new FileRefused("not-dir", `${parts.slice(0, i + 1).join("/")} is not a folder`, { path: relOut });
    if (holdsCheckout(real)) throw new FileRefused("other-checkout", `${parts.slice(0, i + 1).join("/")} is another checkout; open it as its own root`, { path: relOut });
    cur = real;
  }
  throw new Error("unreachable");
}

/** The name in `dir` equal to `name` ignoring case and Unicode normalisation, if any. */
function caseTwin(dir: string, name: string): string | null {
  try {
    const low = name.normalize("NFC").toLowerCase();
    return fs.readdirSync(dir).find((n) => n.normalize("NFC").toLowerCase() === low) ?? null;
  } catch {
    return null;
  }
}

/** A file or folder's identity on its volume. */
export interface Ident {
  dev: number;
  ino: number;
}

export function identOf(p: string): Ident | null {
  try {
    const st = fs.lstatSync(p);
    return { dev: st.dev, ino: st.ino };
  } catch {
    return null;
  }
}

export const sameIdent = (a: Ident | null | undefined, b: Ident | null | undefined) => !!a && !!b && a.dev === b.dev && a.ino === b.ino;

/**
 * The folder `abs` is in is still the one planned: its path resolves to itself (no
 * link swapped in anywhere above it) and it is the same folder by identity (A9).
 */
export function parentUnchanged(abs: string, id: Ident | null | undefined): boolean {
  const dir = path.dirname(abs);
  try {
    if (fs.realpathSync.native(dir) !== dir) return false;
  } catch {
    return false;
  }
  return id ? sameIdent(identOf(dir), id) : true;
}

/** `abs` below `root` as a `/`-separated relative path. Pure. */
export function relOf(root: string, abs: string): string {
  return path.relative(root, abs).split(path.sep).join("/");
}

/** After a write: the result must still resolve inside its root (A9, a parent swapped for a link). */
export function stillInside(root: string, abs: string): boolean {
  try {
    const real = fs.realpathSync.native(path.dirname(abs));
    return isInside(root, real) && !real.split(path.sep).some((s) => s.toLowerCase() === ".git");
  } catch {
    return false;
  }
}

/** File names that hold credentials: never read into a reply, never searched (A10). Pure. */
export function isSecretName(name: string): boolean {
  const n = name.toLowerCase();
  if (/^\.env(\..+)?$/.test(n)) return !/\.(example|sample|template|dist)$/.test(n);
  if (/\.(pem|key|p12|pfx|jks|keystore|kdbx|ppk|gpg)$/.test(n)) return true;
  if (/^id_(rsa|dsa|ecdsa|ed25519)$/.test(n)) return true;
  return [".netrc", ".npmrc", ".pypirc", ".git-credentials", "credentials.json", ".htpasswd", "auth.json"].includes(n);
}
