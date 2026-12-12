// The Environment home (roadmap § How it works) and the one rule every path obeys: it lies inside the
// home's real path. Folders 0700, files 0600 on POSIX, set explicitly so a
// umask never widens them; on Windows no mode is claimed.
import { randomBytes } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { refused } from "./errors.js";

export type Env = Readonly<Record<string, string | undefined>>;

export const POSIX = process.platform !== "win32";
export const DIR_MODE = 0o700;
export const FILE_MODE = 0o600;

/** `$EVENT4U_ENVIRONMENT_HOME`, else `~/.event4u/environment`. */
export function homePath(env: Env): string {
  const set = env.EVENT4U_ENVIRONMENT_HOME;
  return set ? path.resolve(set) : path.join(os.homedir(), ".event4u", "environment");
}

export function exists(p: string): boolean {
  try {
    fs.lstatSync(p);
    return true;
  } catch {
    return false;
  }
}

/**
 * The real path of `target`: its nearest existing ancestor resolved through
 * symlinks, the rest appended as written. Null when nothing resolves.
 */
export function realOrPlanned(target: string): string | null {
  let probe = path.resolve(target);
  const rest: string[] = [];
  while (!exists(probe)) {
    const up = path.dirname(probe);
    if (up === probe) return null;
    rest.unshift(path.basename(probe));
    probe = up;
  }
  try {
    return path.join(fs.realpathSync.native(probe), ...rest);
  } catch {
    return null;
  }
}

/** The Git work tree `dir` lies in (a folder or file named `.git` in it or any ancestor), or null. */
export function gitTreeOf(dir: string): string | null {
  for (let d = dir; ; d = path.dirname(d)) {
    if (exists(path.join(d, ".git"))) return d;
    if (path.dirname(d) === d) return null;
  }
}

/** Refuses a home that lies inside a Git work tree: a rendered secret must never land in a checkout. */
export function assertHomeOutsideGit(home: string): void {
  const real = realOrPlanned(home);
  if (real === null) throw refused(`${home} cannot be resolved; nothing written`);
  const tree = gitTreeOf(real);
  if (tree !== null) throw refused(`the Environment home ${home} lies inside the Git work tree ${tree}; it holds rendered secrets, so it is never inside a tree. Set EVENT4U_ENVIRONMENT_HOME to a folder outside every checkout; nothing written`, { home, tree });
}

/** The real path of the home; created (0700) when `create`, else null when absent. Creating refuses a home inside a Git work tree. */
export function openHome(env: Env, create: boolean): string | null {
  const p = homePath(env);
  if (create) assertHomeOutsideGit(p);
  if (!exists(p)) {
    if (!create) return null;
    fs.mkdirSync(p, { recursive: true, mode: DIR_MODE });
  }
  const root = fs.realpathSync.native(p);
  if (create) tighten(root);
  return root;
}

/**
 * Sets 0700 on a Environment folder that is wider (POSIX): the folders below the
 * home are the product's own, so a home restored with looser modes is
 * tightened on the next write rather than left listable.
 */
export function tighten(dir: string): void {
  if (!POSIX) return;
  const st = fs.lstatSync(dir);
  if (st.isDirectory() && (st.mode & 0o077) !== 0) fs.chmodSync(dir, DIR_MODE);
}

function inside(root: string, real: string): boolean {
  const rel = path.relative(root, real);
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
}

/**
 * `target` with every existing part resolved through symlinks; refused unless
 * the result lies inside `root` (the home's real path). A dangling link is refused.
 */
export function confine(root: string, target: string): string {
  const abs = path.resolve(target);
  let probe = abs;
  const rest: string[] = [];
  while (!exists(probe)) {
    const up = path.dirname(probe);
    if (up === probe) break;
    rest.unshift(path.basename(probe));
    probe = up;
  }
  let real: string;
  try {
    real = path.join(fs.realpathSync.native(probe), ...rest);
  } catch {
    throw refused(`${abs} cannot be resolved; it is outside the Environment home or a broken link`);
  }
  if (!inside(root, real)) throw refused(`${abs} is outside the Environment home (${root}); nothing written`);
  return real;
}

/**
 * `<root>/<parts…>` where no existing part is a symlink and every existing
 * part is a folder (the last one may be a file when `lastIsFile`). The home's
 * own folders are never links, so a link inside the home cannot redirect a
 * store folder to another place, in the home or out of it.
 */
export function plainPath(root: string, parts: readonly string[], lastIsFile = false): string {
  let p = root;
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i] as string;
    if (part === "" || part === "." || part === ".." || /[\\/]/.test(part)) throw refused(`${JSON.stringify(part)} is no name of the Environment home`);
    p = path.join(p, part);
    let st: fs.Stats;
    try {
      st = fs.lstatSync(p);
    } catch {
      return path.join(p, ...parts.slice(i + 1));
    }
    if (st.isSymbolicLink()) throw refused(`${p} is a symlink; the folders and files of the Environment home are never links, so nothing is read or written through one`);
    const file = lastIsFile && i === parts.length - 1;
    if (file ? !st.isFile() : !st.isDirectory()) throw refused(`${p} is not a ${file ? "file" : "folder"}`);
  }
  if (exists(p) && fs.realpathSync.native(p) !== p) throw refused(`${p} does not resolve to itself; nothing is read or written there`);
  return p;
}

/** A folder inside the home, created 0700 when missing. */
export function ensureDir(root: string, dir: string): string {
  const real = confine(root, dir);
  if (!exists(real)) {
    fs.mkdirSync(real, { recursive: true, mode: DIR_MODE });
    if (POSIX) fs.chmodSync(real, DIR_MODE);
  } else if (!fs.statSync(real).isDirectory()) {
    throw refused(`${real} is not a folder`);
  } else {
    tighten(real);
  }
  return real;
}

/** Refuses a file that is a symlink: Agent Environment never follows one. */
export function assertNotLink(file: string): void {
  if (exists(file) && fs.lstatSync(file).isSymbolicLink()) throw refused(`${file} is a symlink; Agent Environment never follows one`);
}

/**
 * Writes `text` to `file` through a temp file in the same folder and a rename
 * (mode 0600). `beforeRename` runs last before the rename and may refuse.
 * `exclusive`: the file must not exist; it is published by a hard link, which
 * fails when another writer put a file there first (a rename would replace it).
 */
export function atomicWrite(root: string, file: string, text: string, beforeRename?: () => void, exclusive = false): void {
  const dir = confine(root, path.dirname(file));
  if (!exists(dir) || !fs.statSync(dir).isDirectory()) throw refused(`${dir} is no folder of the Environment home`);
  const target = path.join(dir, path.basename(file));
  assertNotLink(target);
  for (let d = dir; ; d = path.dirname(d)) {
    tighten(d);
    if (d === root || path.dirname(d) === d || path.relative(root, d).startsWith("..")) break;
  }
  const tmp = path.join(dir, `.${path.basename(file)}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`);
  try {
    fs.writeFileSync(tmp, text, { mode: FILE_MODE, flag: "wx" });
    if (POSIX) fs.chmodSync(tmp, FILE_MODE);
    beforeRename?.();
    if (exclusive) publishNew(tmp, target);
    else fs.renameSync(tmp, target);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

/** Links `tmp` to `target` only when nothing is there; without hard links, a checked rename. */
function publishNew(tmp: string, target: string): void {
  const taken = (): Error => refused(`${target} exists already; nothing written`);
  try {
    fs.linkSync(tmp, target);
    return;
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === "EEXIST") throw taken();
    if (!["EPERM", "ENOTSUP", "ENOSYS", "EXDEV", "EOPNOTSUPP"].includes(code ?? "")) throw e;
  }
  if (exists(target)) throw taken();
  fs.renameSync(tmp, target);
}

/** Sets 0700/0600 on every folder and file below `dir` (POSIX only). */
export function tightenTree(dir: string): void {
  if (!POSIX) return;
  const st = fs.lstatSync(dir);
  if (st.isSymbolicLink()) return;
  if (st.isDirectory()) {
    fs.chmodSync(dir, DIR_MODE);
    for (const e of fs.readdirSync(dir)) tightenTree(path.join(dir, e));
  } else {
    fs.chmodSync(dir, FILE_MODE);
  }
}
