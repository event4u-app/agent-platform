/**
 * The removal claim (road-to-a-tree-of-its-own-and-one-step-to-ship 4.7; Agent Environment's contract, § Trees Agent
 * Nexus removes). Before `removeTree` reads Agent Environment it creates its own claim file in the tree's git admin
 * folder (`<main>/.git/worktrees/<id>/agent-nexus-removal.<token>.json`); a start of Agent Environment writes its record
 * first and then reads every claim file there. Whichever comes second sees the first, so a start between Nexus's read
 * and the removal is refused instead of losing its folder.
 *
 * The admin folder, not the tree: `git worktree remove` (and the confined removal) deletes it with the tree, so a claim
 * never outlives the tree, and a file there does not make git refuse the removal as an untracked file in the tree would.
 * One file per removal, so no claim is ever replaced or renamed: a removal that finds another removal's live claim
 * drops its own and is refused. Ways out: the removal itself; `dropRemovalClaim` on every refusal (its own file, by its
 * own name); the next removal of that tree deletes stale files; and the stale rule both products read — a claim holds
 * for CLAIM_STALE_MS after its `at` (the file's time when it cannot be read), never longer. No process id frees it
 * earlier: the removal may run in a child process (agent-config's git) that outlives Nexus. Every step runs inside the
 * admin folder held as the working directory (`inConfined`), so a folder swapped for a link meanwhile redirects nothing.
 */

import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { Worker } from "node:worker_threads";

import { inConfined, type ConfinedDir } from "./plain-dir.js";
import { confinedAt, plainFolderIn } from "./start-choice.js";

/** A claim file's name is this, a token, and `.json`; Agent Environment's `REMOVAL_CLAIM_PREFIX` is the same (a root test keeps them equal). */
export const REMOVAL_CLAIM_PREFIX = "agent-nexus-removal.";
const CLAIM_NAME = new RegExp(`^${REMOVAL_CLAIM_PREFIX.replace(/\./g, "\\.")}[^/\\\\]+\\.json$`);
/** How long a claim holds (Agent Environment's `CLAIM_STALE_MS`; the root test keeps them equal). */
export const CLAIM_STALE_MS = 10 * 60_000;
/** A removal not begun within this time of its claim is refused, so the claim still holds while git removes the tree. */
export const CLAIM_USE_MS = CLAIM_STALE_MS / 2;

/** How often a removal renews its claim while it runs (tree 4.8 (2)): well inside CLAIM_STALE_MS. */
export const CLAIM_RENEW_MS = 60_000;

export interface Claim {
  admin: ConfinedDir;
  name: string;
  at: number;
  token: string;
}

/** A claim written; another removal's live claim (`busy`); or why none could be written (`failed`). */
export type ClaimResult = { claim: Claim } | { busy: string } | { failed: string };

/**
 * The admin folder of the linked tree `tree` of the repository whose main checkout is `main`, as git checks it: the
 * tree's `.git` file names `<main>/.git/worktrees/<id>`. Reached folder by folder from the held main checkout
 * (`plainFolderIn`), so a link anywhere on the way (the git directory swapped for one included) is refused.
 */
function adminFolder(tree: string, main: string): ConfinedDir {
  const dotGit = path.join(tree, ".git");
  const fd = fs.openSync(dotGit, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0));
  let text: string;
  try {
    if (!fs.fstatSync(fd).isFile()) throw new Error("its .git is not a file");
    text = fs.readFileSync(fd, "utf8");
  } finally {
    fs.closeSync(fd);
  }
  const m = /^gitdir: (.+?)\s*$/m.exec(text);
  if (!m) throw new Error("its .git file names no git directory");
  const admin = path.resolve(tree, m[1]!);
  const id = path.basename(admin);
  const link = (d: string) => `${d} is a symbolic link`;
  const held = plainFolderIn(
    plainFolderIn(plainFolderIn(confinedAt(main, link(main)), ".git", link(path.join(main, ".git")), { mode: "existing" }), "worktrees", link(path.join(main, ".git", "worktrees")), { mode: "existing" }),
    id,
    link(admin),
    { mode: "existing" },
  );
  if (fs.realpathSync.native(admin) !== held.dir) throw new Error(`its .git file names ${admin}, not ${held.dir}`);
  return held;
}

/**
 * When the claim file `name` in the held folder was written: its `at`, else the file's time; read without following a
 * link and without waiting on a pipe. Infinity (it holds) when it cannot be looked at at all.
 */
function writtenAt(name: string): number {
  let mtime: number;
  try {
    mtime = fs.lstatSync(name).mtimeMs;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "ENOENT" ? Number.NEGATIVE_INFINITY : Number.POSITIVE_INFINITY;
  }
  try {
    const fd = fs.openSync(name, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0));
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

const holds = (at: number, now: number) => !(now - at > CLAIM_STALE_MS);

/**
 * Creates this removal's claim file for `tree`. Another removal's claim that still holds refuses it (`busy`, its own
 * file dropped again); stale ones are deleted on the way.
 */
export function writeRemovalClaim(tree: string, main: string, now: Date = new Date()): ClaimResult {
  let admin: ConfinedDir;
  try {
    admin = adminFolder(tree, main);
  } catch (e) {
    return { failed: (e as Error).message };
  }
  const token = crypto.randomBytes(12).toString("hex");
  const name = `${REMOVAL_CLAIM_PREFIX}${token}.json`;
  const body = `${JSON.stringify({ schema: 1, by: "agent-nexus", pid: process.pid, host: os.hostname(), at: now.toISOString(), token, tree })}\n`;
  try {
    return inConfined(admin, (): ClaimResult => {
      fs.writeFileSync(name, body, { flag: "wx", mode: 0o600 });
      try {
        for (const other of fs.readdirSync(".").filter((n) => CLAIM_NAME.test(n) && n !== name)) {
          if (holds(writtenAt(other), now.getTime())) {
            fs.rmSync(name, { force: true });
            return { busy: "another removal of this tree is running (Agent Nexus marked it less than 10 minutes ago); ask again once it ended" };
          }
          fs.rmSync(other, { force: true });
        }
      } catch (e) {
        // Written but the others not read: this one goes again, so a failure never leaves a claim behind.
        fs.rmSync(name, { force: true });
        throw e;
      }
      return { claim: { admin, name, at: now.getTime(), token } };
    });
  } catch (e) {
    return { failed: (e as Error).message };
  }
}

/**
 * Null while this removal's claim file is still there and young enough that it holds while the removal runs
 * (CLAIM_USE_MS); otherwise why the removal must not begin.
 */
export function claimStillHeld(c: Claim, now: Date = new Date()): string | null {
  let there = false;
  try {
    there = inConfined(c.admin, () => fs.lstatSync(c.name).isFile());
  } catch {
    there = false;
  }
  if (!there) return "the mark Agent Nexus put on the tree before asking Agent Environment is gone; ask again";
  if (now.getTime() - c.at > CLAIM_USE_MS) return "more than 5 minutes passed since Agent Nexus asked Agent Environment; ask again";
  return null;
}

/** Removes this removal's own claim file. Gone already (with the tree): nothing. */
export function dropRemovalClaim(c: Claim): void {
  try {
    inConfined(c.admin, () => fs.rmSync(c.name, { force: true }));
  } catch {
    /* the admin folder went with the tree, or cannot be reached: the stale rule ends it */
  }
}

/**
 * Runs beside the removal in a worker thread: the removal blocks the main thread (agent-config's `apply` and git run
 * through spawnSync), and a claim that is not renewed stops holding CLAIM_STALE_MS after its `at`. Every `everyMs` the
 * claim's `at` is set to now, in the file itself: opened without O_CREAT and without following a link, so a file that
 * went (with the tree, or dropped) is never made again, and written only while it is still this removal's (its token).
 * The flag stops it at once; the thread is ended too.
 */
const RENEWER = `
const { workerData } = require("node:worker_threads");
const fs = require("node:fs");
const { file, token, everyMs, stop } = workerData;
const flag = new Int32Array(stop);
const renew = () => {
  if (Atomics.load(flag, 0) !== 0) return;
  let fd;
  try {
    fd = fs.openSync(file, fs.constants.O_RDWR | (fs.constants.O_NOFOLLOW || 0) | (fs.constants.O_NONBLOCK || 0));
    if (!fs.fstatSync(fd).isFile()) return;
    const c = JSON.parse(fs.readFileSync(fd, "utf8"));
    if (c.token !== token || Atomics.load(flag, 0) !== 0) return;
    c.at = new Date().toISOString();
    const body = Buffer.from(JSON.stringify(c) + "\\n");
    fs.ftruncateSync(fd, 0);
    fs.writeSync(fd, body, 0, body.length, 0);
  } catch {
    // gone with the tree, dropped, or unreadable: nothing to renew
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
};
setInterval(renew, everyMs);
`;

/** Starts renewing `c` while the removal runs; the returned function stops it (call it before the claim is dropped or kept). */
export function renewWhileRemoving(c: Claim, everyMs: number = CLAIM_RENEW_MS): () => void {
  const stop = new SharedArrayBuffer(4);
  let worker: Worker | null = null;
  try {
    worker = new Worker(RENEWER, { eval: true, workerData: { file: path.join(c.admin.dir, c.name), token: c.token, everyMs, stop } });
    worker.unref();
    // A renewer that fails ends; the claim then holds for CLAIM_STALE_MS from its last `at`, as before 4.8.
    worker.on("error", () => {});
  } catch {
    worker = null;
  }
  return () => {
    Atomics.store(new Int32Array(stop), 0, 1);
    void worker?.terminate();
  };
}
