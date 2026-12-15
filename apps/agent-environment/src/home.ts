// The home of Agent Environment and its file primitives: atomic writes through
// the secret guard, and the one lock every store uses (an O_EXCL lockfile that
// names its owner's pid, taken over only when that pid is gone).
import { randomBytes } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { busy, refused } from "./errors.js";
import { guardCheck, type GuardInput } from "./guard.js";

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

/** The real path of `target`, or of its nearest existing ancestor joined with the rest; null when nothing resolves. */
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

/** A folder (and its parents), 0700 on POSIX. */
export function ensureDir(dir: string): string {
  if (exists(dir)) {
    const st = fs.lstatSync(dir);
    if (st.isSymbolicLink()) throw refused(`${dir} is a symlink; the home's folders are never links`);
    if (!st.isDirectory()) throw refused(`${dir} is not a folder`);
  } else {
    fs.mkdirSync(dir, { recursive: true, mode: DIR_MODE });
  }
  if (POSIX) fs.chmodSync(dir, DIR_MODE);
  return dir;
}

/** The Git work tree `dir` lies in (a `.git` folder or file in it or an ancestor, through its real path), or null. */
export function gitTreeOf(dir: string): string | null {
  let d = path.resolve(dir);
  // The first existing ancestor's real path: a symlink into a checkout counts as the checkout.
  while (!exists(d) && path.dirname(d) !== d) d = path.dirname(d);
  try {
    d = fs.realpathSync.native(d);
  } catch {
    // keep the path as given
  }
  for (;;) {
    if (exists(path.join(d, ".git"))) return d;
    const up = path.dirname(d);
    if (up === d) return null;
    d = up;
  }
}

/**
 * The home's real path, created when `create`; null when absent and not
 * created. Creating refuses a home inside a Git work tree: it holds rendered
 * secrets (D9), so it never lies in a checkout. Reading stays allowed.
 */
export function openHome(env: Env, create = true): string | null {
  const p = homePath(env);
  if (create) {
    const tree = gitTreeOf(p);
    if (tree !== null) throw refused(`the Environment home ${p} lies inside the Git work tree ${tree}; it holds rendered secrets, so it is never inside a checkout. Set EVENT4U_ENVIRONMENT_HOME to a folder outside every checkout; nothing written`, { home: p, tree });
  }
  if (!exists(p)) {
    if (!create) return null;
    ensureDir(p);
  }
  return fs.realpathSync.native(p);
}

/** Paths below the home, one function so no caller builds them by hand. */
export const layout = (home: string) => ({
  settings: path.join(home, "settings.json"),
  surfaces: path.join(home, "surfaces.json"),
  supervisor: path.join(home, "supervisor.pid"),
  slots: path.join(home, "slots.json"),
  slotsLock: path.join(home, "slots.lock"),
  environments: path.join(home, "environments"),
  env: (id: string) => path.join(home, "environments", id),
  state: (id: string) => path.join(home, "environments", id, "state.json"),
  envLock: (id: string) => path.join(home, "environments", `${id}.lock`),
  overlay: (id: string) => path.join(home, "environments", id, "compose.overlay.json"),
  gatewayConf: (id: string) => path.join(home, "environments", id, "gateway", "default.conf"),
  rendered: (id: string) => path.join(home, "environments", id, "env"),
  ops: path.join(home, "ops"),
  op: (opId: string) => path.join(home, "ops", `${opId}.json`),
  opEvents: (opId: string) => path.join(home, "ops", `${opId}.events.jsonl`),
  /** Two-environments 1.5: one record per docker command while it runs (in-flight.ts). */
  commands: path.join(home, "commands"),
  machines: path.join(home, "machines.json"),
  /** Working folder → manifest (profile.ts): a project's profile kept outside every repository. */
  profiles: path.join(home, "profiles.json"),
  profilesLock: path.join(home, "profiles.lock"),
  /** Capacity in shadow (road-to-an-environment-that-says-what-it-runs 3.5): today's and the counted verdict per start, one JSON line each. */
  capacityShadow: path.join(home, "capacity-shadow.jsonl"),
  /** On a machine: the trees the laptop sent (ship.ts), one folder per project. */
  sources: path.join(home, "sources"),
});

function writeRaw(file: string, text: string, inHome: boolean): void {
  // Outside the home (a file in a tree) the folder is the repository's: never created, never re-moded.
  if (inHome) ensureDir(path.dirname(file));
  else if (!exists(path.dirname(file))) throw refused(`${path.dirname(file)} does not exist; nothing written`);
  if (exists(file) && fs.lstatSync(file).isSymbolicLink()) throw refused(`${file} is a symlink; nothing is written through one`);
  const tmp = path.join(path.dirname(file), `.${path.basename(file)}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`);
  try {
    fs.writeFileSync(tmp, text, { mode: FILE_MODE, flag: "wx" });
    if (POSIX) fs.chmodSync(tmp, FILE_MODE);
    fs.renameSync(tmp, file);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

/** Writes `text` atomically after the secret guard (store `store`) let it through. */
export function writeGuarded(store: string, file: string, text: string, guard?: GuardInput, inHome = true): void {
  guardCheck(store, text, guard);
  writeRaw(file, text, inHome);
}

/**
 * The rendered env files (D9): the one store that may hold a secret, so the
 * guard is not asked. Every caller is in render.ts.
 */
export function writeRendered(file: string, text: string): void {
  writeRaw(file, text, true);
}

/**
 * On a machine: the `.env` of a sent tree, holding the secret keys the manifest names (ship.ts).
 * It is that machine's copy of the laptop's main-checkout `.env` (D9 there), so the guard is not
 * asked. Every caller is in ship.ts.
 */
export function writeMachineSecrets(file: string, text: string): void {
  writeRaw(file, text, false);
}

export function readJson<T>(file: string): T | null {
  let text: string;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch {
    return null;
  }
  return JSON.parse(text) as T;
}

/** Whether `pid` is a live process on this machine. */
export function alive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

export interface LockOptions {
  /** How long to wait for a lock another live process holds. */
  waitMs?: number;
  what: string;
}

/**
 * Runs `fn` while holding `lockFile` (created with O_EXCL, holding this pid).
 * A lock whose pid is gone is taken over; one held by a live pid is waited for
 * up to `waitMs`, then refused with exit 3.
 */
export async function withLock<T>(lockFile: string, opts: LockOptions, fn: () => Promise<T> | T): Promise<T> {
  ensureDir(path.dirname(lockFile));
  const until = Date.now() + (opts.waitMs ?? 10_000);
  const token = `${process.pid} ${randomBytes(6).toString("hex")}`;
  for (;;) {
    try {
      fs.writeFileSync(lockFile, token, { flag: "wx", mode: FILE_MODE });
      break;
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      // Windows reports a lock file another process is deleting as EPERM, not EEXIST: wait it out like a held lock.
      const deleting = process.platform === "win32" && (code === "EPERM" || code === "EACCES");
      if (code !== "EEXIST" && !deleting) throw e;
      if (deleting) {
        if (Date.now() >= until) throw busy(`${opts.what} is being released by another process; try again`);
        await new Promise((r) => setTimeout(r, 10 + Math.floor(Math.random() * 20)));
        continue;
      }
    }
    let holder = 0;
    let writing = false;
    try {
      holder = Number(fs.readFileSync(lockFile, "utf8").split(" ")[0]);
      // Created but not written yet: its creator is between open and write. Only an old one is a crash.
      writing = !holder && Date.now() - fs.statSync(lockFile).mtimeMs < 5_000;
    } catch {
      continue;
    }
    if (!writing && !alive(holder)) {
      // Moved aside, not removed: two takers race on the rename and only one wins it.
      const aside = `${lockFile}.stale-${randomBytes(4).toString("hex")}`;
      try {
        fs.renameSync(lockFile, aside);
        fs.rmSync(aside, { force: true });
      } catch {
        // another taker won; try again
      }
      continue;
    }
    if (Date.now() >= until) throw busy(`${opts.what} is held by process ${holder}; try again when it is done`);
    await new Promise((r) => setTimeout(r, 25 + Math.floor(Math.random() * 50)));
  }
  try {
    return await fn();
  } finally {
    try {
      if (fs.readFileSync(lockFile, "utf8") === token) fs.rmSync(lockFile, { force: true });
    } catch {
      // gone already
    }
  }
}
