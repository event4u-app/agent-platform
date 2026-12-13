// A tree removal Agent Nexus has begun (road-to-a-tree-of-its-own-and-one-step-to-ship 4.7, § Trees Agent Nexus
// removes in docs/contracts/environment.md). Each Nexus removal creates its own claim file in the tree's git admin
// folder (`<git dir>/worktrees/<name>/agent-nexus-removal.<token>.json`) before it reads `status`; a start writes its
// record (`starting`) before it reads the claims. So whichever comes second sees the first: Nexus keeps the tree, or
// the start is refused. The admin folder is found before the record is written (`claimTarget`) and read after it
// (`claimOn`): the claims first, then whether the admin folder is still there — a tree removed meanwhile refuses the
// start too, so no order of the two removals' steps lets a start through into a folder that is going. The claim goes
// with the tree (`git worktree remove` deletes the admin folder), Nexus drops it on every refusal, and it holds for
// CLAIM_STALE_MS after it was written, never longer and never shorter (no process id frees it: the removal may run in a
// child process that outlives Nexus).
import * as fs from "node:fs";
import * as path from "node:path";

import { type ConfinedDir, inConfined, stillConfined } from "./vendor/app-support/plain-dir.js";

/** A claim file's name is this, a token, and `.json`; Agent Nexus's `REMOVAL_CLAIM_PREFIX` is the same (a root test keeps them equal). */
export const REMOVAL_CLAIM_PREFIX = "agent-nexus-removal.";
const CLAIM_NAME = new RegExp(`^${REMOVAL_CLAIM_PREFIX.replace(/\./g, "\\.")}[^/\\\\]+\\.json$`);
/** The capability `status --json` names when this product reads claims; Agent Nexus's `REMOVAL_CLAIM_CAPABILITY` is the same (a root test keeps them equal). */
export const REMOVAL_CLAIM_CAPABILITY = "removal-claim";
/** How long a claim holds: a removal takes seconds, and Nexus begins none later than half of this after its claim. */
export const CLAIM_STALE_MS = 10 * 60_000;

/** Where the claims on one linked tree a folder lies in are, found before the start's record is written. */
export type ClaimTarget = { tree: string; admin: string } | { refused: string };

/** A `.git` file read without following a link or waiting on a pipe; null when it is not a plain file. */
function readGitFile(file: string): string | null {
  const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0));
  try {
    return fs.fstatSync(fd).isFile() ? fs.readFileSync(fd, "utf8") : null;
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * A linked tree the main checkout `main` still registers (`.git/worktrees/<id>/gitdir`) at `dir` or a folder between
 * them, whose `.git` file is gone: a tree being removed (git's removal and Nexus's delete the tree before its entry).
 */
function registeredWithoutGit(main: string, real: string): string | null {
  const admins = path.join(main, ".git", "worktrees");
  let ids: string[];
  try {
    ids = fs.readdirSync(admins);
  } catch {
    return null;
  }
  for (const id of ids) {
    let named: string;
    try {
      named = path.dirname(path.resolve(admins, id, fs.readFileSync(path.join(admins, id, "gitdir"), "utf8").trim()));
    } catch {
      continue;
    }
    const inside = real === named || real.startsWith(named.endsWith(path.sep) ? named : named + path.sep);
    if (inside && named !== main && !lexists(path.join(named, ".git"))) return named;
  }
  return null;
}

/**
 * Every linked tree `dir` lies in, nearest first, with its admin folder from its `.git` file — not only the nearest
 * checkout: a repository inside a tree (a vendored checkout) goes when that tree goes. A main checkout carries no claim.
 * A folder that is gone, a linked tree a main checkout still registers whose `.git` file is gone, or a `.git` file that
 * cannot be read refuses: the tree may be being removed. The folder's `source` says nothing here (a manifest may name a
 * linked tree as a repository's main checkout).
 */
export function claimTargets(dir: string): ClaimTarget[] {
  if (!fs.existsSync(dir)) return [{ refused: `the folder ${dir} is gone or being removed` }];
  const real = fs.realpathSync.native(dir);
  const out: ClaimTarget[] = [];
  for (let d = real; ; ) {
    const dotGit = path.join(d, ".git");
    let st: fs.Stats | null = null;
    try {
      st = fs.lstatSync(dotGit);
    } catch {
      st = null;
    }
    if (st?.isDirectory()) {
      const halfGone = registeredWithoutGit(d, real);
      if (halfGone) out.push({ refused: `the tree ${halfGone} is gone or being removed (its .git file is gone)` });
    } else if (st) {
      let text: string | null;
      try {
        text = readGitFile(dotGit);
      } catch {
        text = null;
      }
      const m = text === null ? null : /^gitdir: (.+?)\s*$/m.exec(text);
      if (text === null) out.push({ refused: `the .git file of ${d} cannot be read, so whether Agent Nexus is removing it is unknown` });
      else if (m && path.basename(path.dirname(path.resolve(d, m[1]!))) === "worktrees") out.push({ tree: d, admin: path.resolve(d, m[1]!) });
    }
    const up = path.dirname(d);
    if (up === d) break;
    d = up;
  }
  return out;
}

function lstatDir(p: string): boolean {
  try {
    return fs.lstatSync(p).isDirectory();
  } catch {
    return false;
  }
}

function lexists(p: string): boolean {
  try {
    fs.lstatSync(p);
    return true;
  } catch {
    return false;
  }
}

/** When the claim file was written: its `at`, else the file's time; read without following a link or waiting on a pipe. */
function writtenAt(file: string): number {
  const mtime = fs.lstatSync(file).mtimeMs;
  try {
    const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0));
    try {
      if (!fs.fstatSync(fd).isFile()) return mtime;
      const c = JSON.parse(fs.readFileSync(fd, "utf8")) as { at?: unknown };
      return typeof c.at === "string" && !Number.isNaN(Date.parse(c.at)) ? Date.parse(c.at) : mtime;
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return mtime;
  }
}

/** A folder on the way to an admin folder that is a link (or no folder): the claim there cannot be read as the tree's. */
class NotPlain extends Error {}

/**
 * The admin folder `<git dir>/worktrees/<id>` reached folder by folder from the real path of the folder holding the git
 * directory, each step a plain folder and no link (tree 4.8 (4)): a git directory or its `worktrees` swapped for a link
 * to a copy without the claim is refused instead of read. `inConfined` then holds it as the working directory, so a
 * swap after this check redirects nothing either.
 */
function heldAdmin(admin: string): ConfinedDir {
  const gitDir = path.dirname(path.dirname(admin));
  let dir = fs.realpathSync.native(path.dirname(gitDir));
  for (const part of [path.basename(gitDir), "worktrees", path.basename(admin)]) {
    dir = path.join(dir, part);
    const st = fs.lstatSync(dir);
    if (st.isSymbolicLink() || !st.isDirectory()) throw new NotPlain(`${dir} is ${st.isSymbolicLink() ? "a link" : "not a folder"}`);
  }
  const st = fs.lstatSync(dir, { bigint: true });
  const held: ConfinedDir = { dir, message: `the admin folder ${admin} changed while it was read`, dev: st.dev, ino: st.ino };
  if (!stillConfined(held)) throw new NotPlain(`${admin} is reached through a link`);
  return held;
}

/**
 * Why the start must not go on in the tree of `t` at `now`, or null. Read in this order: the admin folder, held and
 * reached through no link, and its `gitdir` naming this tree's `.git` (git's own back-pointer: a `.git` file pointed at
 * another tree's admin folder refuses); every claim file in it (one younger than CLAIM_STALE_MS by its `at`, or by the
 * file's time when it cannot be read, holds); then the admin folder itself (gone: the tree was removed after the start
 * found it). A folder or claim that cannot be looked at for another reason (permissions) holds: a removal is not raced
 * on a guess.
 */
export function claimOn(t: ClaimTarget, now: Date): string | null {
  if ("refused" in t) return t.refused;
  const removing = `Agent Nexus is removing the tree ${t.tree}; start it again once the removal is done or was refused (a mark older than ${CLAIM_STALE_MS / 60_000} minutes no longer holds)`;
  const gone = `the tree ${t.tree} is gone or being removed`;
  const unsafe = (why: string) => `the git admin folder of the tree ${t.tree} cannot be read safely (${why}), so whether Agent Nexus is removing it is unknown`;
  let held: ConfinedDir;
  try {
    held = heldAdmin(t.admin);
  } catch (e) {
    if (e instanceof NotPlain) return unsafe(e.message);
    return (e as NodeJS.ErrnoException).code === "ENOENT" ? gone : removing;
  }
  let said: string | null;
  try {
    said = inConfined(held, (): string | null => {
      let back: string;
      try {
        back = fs.readFileSync("gitdir", "utf8").trim();
      } catch (e) {
        return (e as NodeJS.ErrnoException).code === "ENOENT" ? gone : removing;
      }
      let mine: string;
      let named: string;
      try {
        mine = fs.realpathSync.native(path.join(t.tree, ".git"));
        named = fs.realpathSync.native(path.resolve(held.dir, back));
      } catch (e) {
        return (e as NodeJS.ErrnoException).code === "ENOENT" ? gone : removing;
      }
      if (named !== mine) return unsafe(`it names ${back}, not this tree's .git`);
      for (const n of fs.readdirSync(".").filter((x) => CLAIM_NAME.test(x))) {
        let at: number;
        try {
          at = writtenAt(n);
        } catch (e) {
          if ((e as NodeJS.ErrnoException).code === "ENOENT") continue;
          return removing;
        }
        if (!(now.getTime() - at > CLAIM_STALE_MS)) return removing;
      }
      return null;
    });
  } catch {
    return removing;
  }
  if (said !== null) return said;
  // Then the admin folder and the tree's own .git file: git and Nexus delete the tree before its entry, and the entry's
  // files (the claim among them) one by one, so a claim gone with its folder still standing means the tree is gone.
  for (const p of [t.admin, path.join(t.tree, ".git")]) {
    try {
      fs.lstatSync(p);
    } catch (e) {
      return (e as NodeJS.ErrnoException).code === "ENOENT" ? gone : removing;
    }
  }
  return null;
}
