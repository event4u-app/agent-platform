// Generated from packages/accounts by its bin/vendor.mjs. Do not edit; change the package and re-run.
/**
 * Cooperate with Claude Code's own advisory locks while reading its files.
 *
 * Protocol adopted from claude-swap's claude_locks.py (which documents
 * claude-code's utils/auth.ts, utils/config.ts, utils/lockfile.ts):
 *
 * - Claude Code guards its OAuth token refresh with npm `proper-lockfile` on
 *   the config home dir, and its ~/.claude.json writes on the config file.
 * - The lock artifact is a DIRECTORY at "<target>.lock"; mkdir atomicity is
 *   the mutex. A lock is stale when its mtime is older than 10s; live holders
 *   touch every 5s. Claude Code retries a held credentials lock 5x with 1-2s
 *   jittered sleeps, so briefly holding it is fully cooperative.
 *
 * Why we need it: the product's `import` snapshots the live default credential. A
 * read landing inside Claude Code's refresh window (read → network → save,
 * all under ~/.claude.lock) could capture a pre-rotation refresh token that
 * is dead the moment the refresh saves. Holding the lock during the read
 * closes that race.
 */

import * as fs from "node:fs";
import * as path from "node:path";

export const STALENESS_MS = 10_000;
export const TOUCH_INTERVAL_MS = 3_000; // faster than claude-code's 5s, for margin
const DEFAULT_TIMEOUT_MS = 9_000;
const RETRY_SLEEP_MS = 250;

function lockDirFor(target: string): string {
  return path.join(path.dirname(target), path.basename(target) + ".lock");
}

/** Windows refuses the mkdir of a lock folder another process is deleting with EPERM, EACCES or EBUSY, not EEXIST: wait. */
function beingReleased(e: unknown): boolean {
  const code = typeof e === "object" && e !== null ? (e as NodeJS.ErrnoException).code : undefined;
  return process.platform === "win32" && (code === "EPERM" || code === "EACCES" || code === "EBUSY");
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

/** Acquire a proper-lockfile-compatible directory lock; run fn; release. */
export async function withProperLock<T>(
  target: string,
  fn: () => T | Promise<T>,
  timeoutMs = DEFAULT_TIMEOUT_MS,
): Promise<T> {
  const lockDir = lockDirFor(target);
  const deadline = Date.now() + timeoutMs;

  for (;;) {
    try {
      fs.mkdirSync(lockDir); // atomic acquire
      break;
    } catch (err: any) {
      if (beingReleased(err)) {
        if (Date.now() > deadline) {
          throw new Error(
            `timed out waiting for Claude Code's lock at ${lockDir} — ` +
              `a running session may be mid-refresh; retry in a moment`,
          );
        }
        await sleep(10 + Math.floor(Math.random() * 15));
        continue;
      }
      if (err?.code !== "EEXIST") throw err;
      // Held — take over if stale, else wait.
      let stale = false;
      try {
        stale = Date.now() - fs.statSync(lockDir).mtimeMs > STALENESS_MS;
      } catch {
        continue; // vanished between mkdir and stat — retry immediately
      }
      if (stale) {
        try {
          fs.rmdirSync(lockDir);
        } catch {
          /* raced with another taker — loop */
        }
        continue;
      }
      if (Date.now() > deadline) {
        throw new Error(
          `timed out waiting for Claude Code's lock at ${lockDir} — ` +
            `a running session may be mid-refresh; retry in a moment`,
        );
      }
      await sleep(RETRY_SLEEP_MS);
    }
  }

  const toucher = setInterval(() => {
    try {
      const now = new Date();
      fs.utimesSync(lockDir, now, now);
    } catch {
      /* released early / removed — nothing to do */
    }
  }, TOUCH_INTERVAL_MS);

  try {
    return await fn();
  } finally {
    clearInterval(toucher);
    try {
      fs.rmdirSync(lockDir);
    } catch {
      /* best-effort */
    }
  }
}

/**
 * Synchronous twin of {@link withProperLock} for the product's own small
 * stores (pools, protection): one read-modify-write at a time across every
 * CLI and GUI process, so two writers cannot drop each other's change. Same
 * directory-lock protocol and staleness rule; short waits block the thread
 * (the critical section is a JSON read and write).
 */
export function withFileLockSync<T>(target: string, fn: () => T, timeoutMs = DEFAULT_TIMEOUT_MS): T {
  const lockDir = lockDirFor(target);
  const deadline = Date.now() + timeoutMs;
  const nap = new Int32Array(new SharedArrayBuffer(4));
  fs.mkdirSync(path.dirname(target), { recursive: true });
  for (;;) {
    try {
      fs.mkdirSync(lockDir);
      break;
    } catch (err: any) {
      if (beingReleased(err)) {
        if (Date.now() > deadline) throw new Error(`timed out waiting for the lock at ${lockDir}`);
        Atomics.wait(nap, 0, 0, 10);
        continue;
      }
      if (err?.code !== "EEXIST") throw err;
      let stale = false;
      try {
        stale = Date.now() - fs.statSync(lockDir).mtimeMs > STALENESS_MS;
      } catch {
        continue;
      }
      if (stale) {
        try {
          fs.rmdirSync(lockDir);
        } catch {
          /* raced with another taker — loop */
        }
        continue;
      }
      if (Date.now() > deadline) throw new Error(`timed out waiting for the lock at ${lockDir}`);
      Atomics.wait(nap, 0, 0, 10 + Math.floor(Math.random() * 15));
    }
  }
  try {
    return fn();
  } finally {
    try {
      fs.rmdirSync(lockDir);
    } catch {
      /* already gone */
    }
  }
}
