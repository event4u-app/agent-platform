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

import { gitTreeOf } from "./home.js";
import type { TreeSource } from "./state.js";

/** A claim file's name is this, a token, and `.json`; Agent Nexus's `REMOVAL_CLAIM_PREFIX` is the same (a root test keeps them equal). */
export const REMOVAL_CLAIM_PREFIX = "agent-nexus-removal.";
const CLAIM_NAME = /^agent-nexus-removal\.[^/\\]+\.json$/;
/** How long a claim holds: a removal takes seconds, and Nexus begins none later than half of this after its claim. */
export const CLAIM_STALE_MS = 10 * 60_000;

/** Where the claims on the linked tree a folder lies in are, found before the start's record is written. */
export type ClaimTarget = { tree: string; admin: string } | { refused: string };

/**
 * The linked tree `dir` lies in and its admin folder, from its `.git` file; null for a main checkout or no tree. A
 * folder that is gone, a `.worktrees/<name>` tree (`source` `tree`) whose own `.git` file is gone, or a `.git` file that
 * cannot be read refuses: the tree may be being removed.
 */
export function claimTarget(dir: string, source: TreeSource): ClaimTarget | null {
  if (!fs.existsSync(dir)) return { refused: `the folder ${dir} is gone or being removed` };
  const tree = gitTreeOf(dir);
  const ownGit = path.join(dir, ".git");
  if (source === "tree" && (tree !== fs.realpathSync.native(dir) || !lexists(ownGit))) return { refused: `the tree ${dir} is gone or being removed (its .git file is gone)` };
  if (!tree) return null;
  const dotGit = path.join(tree, ".git");
  let text: string;
  try {
    if (!fs.lstatSync(dotGit).isFile()) return null;
    text = fs.readFileSync(dotGit, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return { refused: `the tree ${tree} is gone or being removed (its .git file is gone)` };
    return { refused: `the .git file of ${tree} cannot be read, so whether Agent Nexus is removing it is unknown` };
  }
  const m = /^gitdir: (.+?)\s*$/m.exec(text);
  if (!m) return null;
  const admin = path.resolve(tree, m[1]!);
  if (path.basename(path.dirname(admin)) !== "worktrees") return null;
  return { tree, admin };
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

/**
 * Why the start must not go on in the tree of `t` at `now`, or null. Read in this order: every claim file in the admin
 * folder (one younger than CLAIM_STALE_MS by its `at`, or by the file's time when it cannot be read, holds), then the
 * admin folder itself (gone: the tree was removed after the start found it). A folder or claim that cannot be looked at
 * for another reason (permissions) holds: a removal is not raced on a guess.
 */
export function claimOn(t: ClaimTarget, now: Date): string | null {
  if ("refused" in t) return t.refused;
  const removing = `Agent Nexus is removing the tree ${t.tree}; start it again once the removal is done or was refused (a mark older than ${CLAIM_STALE_MS / 60_000} minutes no longer holds)`;
  const gone = `the tree ${t.tree} is gone or being removed`;
  let names: string[];
  try {
    names = fs.readdirSync(t.admin).filter((n) => CLAIM_NAME.test(n));
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "ENOENT" ? gone : removing;
  }
  for (const n of names) {
    let at: number;
    try {
      at = writtenAt(path.join(t.admin, n));
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") continue;
      return removing;
    }
    if (!(now.getTime() - at > CLAIM_STALE_MS)) return removing;
  }
  try {
    if (!fs.lstatSync(t.admin).isDirectory()) return gone;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "ENOENT" ? gone : removing;
  }
  return null;
}
