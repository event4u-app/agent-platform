// The step sweep of environment-repository 5.5, shared by every test that asks a write to run while a folder it
// writes in is swapped for a link (a junction on Windows) before its first step and after every later one.
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { createRequire, syncBuiltinESMExports } from "node:module";

export const nodeFs = createRequire(import.meta.url)("node:fs") as typeof fs;
export const nodeCp = createRequire(import.meta.url)("node:child_process") as typeof import("node:child_process");
export const realTmp = (prefix: string) => fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
export const WIN = process.platform === "win32";

// Node before 24 removes a folder tree in JavaScript and takes the fs functions when that code first loads: loaded
// inside `stepped`, it would keep that run's wrappers, so only the first run of an operation would count the remove's
// own calls and a sweep's step count would not match its later runs. Loaded here, with the real ones, it never counts
// them, as Node 24 and later (a native remove) never do.
{
  const primer = fs.mkdtempSync(path.join(os.tmpdir(), "nx-step-prime-"));
  fs.mkdirSync(path.join(primer, "d"));
  fs.rmSync(primer, { recursive: true });
}

const WATCHED = ["lstatSync", "statSync", "mkdirSync", "rmdirSync", "readdirSync", "readFileSync", "openSync", "fstatSync", "writeSync", "ftruncateSync", "closeSync", "appendFileSync", "rmSync", "renameSync", "unlinkSync", "copyFileSync", "chmodSync", "writeFileSync"] as const;

/** Steps a sweep may also watch (opt-in, so the sweeps written before keep their step counts). */
export interface StepOptions {
  /** Node's JavaScript `realpathSync` (not `.native`) as a step too: a check made with it is then followed by a swap. */
  realpath?: boolean;
}

/**
 * Runs `fn`, calling `after(i)` right after the i-th call to a watched fs function, or to `spawnSync` (each git call
 * is one step), returns or throws. Returns how many there were.
 */
export function stepped(after: (i: number) => void, fn: () => void, opts: StepOptions = {}): number {
  const saved = new Map<string, unknown>(WATCHED.map((k) => [k, nodeFs[k]]));
  const savedRealpath = nodeFs.realpathSync;
  const savedNative = nodeFs.realpathSync.native;
  const savedSpawn = nodeCp.spawnSync;
  let i = 0;
  let inside = false;
  const wrap = <F extends (...a: never[]) => unknown>(real: F): F =>
    function (this: unknown, ...a: Parameters<F>) {
      try {
        return real.apply(this, a);
      } finally {
        if (!inside) {
          inside = true;
          try {
            after(++i);
          } finally {
            inside = false;
          }
        }
      }
    } as F;
  for (const k of WATCHED) (nodeFs as unknown as Record<string, unknown>)[k] = wrap(saved.get(k) as (...a: never[]) => unknown);
  if (opts.realpath) {
    const plain = wrap(savedRealpath);
    nodeFs.realpathSync = Object.assign(plain, { native: wrap(savedNative) }) as typeof fs.realpathSync;
  } else nodeFs.realpathSync.native = wrap(savedNative);
  (nodeCp as unknown as Record<string, unknown>).spawnSync = wrap(savedSpawn as (...a: never[]) => unknown);
  syncBuiltinESMExports();
  try {
    fn();
  } finally {
    for (const k of WATCHED) (nodeFs as unknown as Record<string, unknown>)[k] = saved.get(k);
    nodeFs.realpathSync = savedRealpath;
    nodeFs.realpathSync.native = savedNative;
    (nodeCp as unknown as Record<string, unknown>).spawnSync = savedSpawn;
    syncBuiltinESMExports();
  }
  return i;
}

/** Every file with its bytes and every folder below `dir`: an empty folder made there counts as a change. */
export function snapshot(dir: string): string {
  const out: string[] = [];
  const walk = (d: string) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      const rel = path.relative(dir, p);
      if (e.isDirectory()) {
        out.push(`${rel}/`);
        walk(p);
      } else out.push(`${rel}=${fs.readFileSync(p, "utf8")}`);
    }
  };
  walk(dir);
  return out.sort().join("|");
}

/** On Windows a folder held as a working directory, or a folder above it, cannot be renamed: the protection there. */
export const refusedOnWindows = (e: unknown) => WIN && ["EPERM", "EBUSY", "EACCES"].includes((e as NodeJS.ErrnoException).code ?? "");

/** Swaps `folder` for a link to `elsewhere`; false when Windows refused (the folder is held) or the operation already removed it. */
export function swapForLink(folder: string, elsewhere: string): boolean {
  try {
    nodeFs.renameSync(folder, `${folder}.moved`);
  } catch (e) {
    if (refusedOnWindows(e) || (e as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw e;
  }
  nodeFs.symlinkSync(elsewhere, folder, "junction");
  return true;
}

/**
 * Runs `op` once plainly to count its steps, then once before step 1 (k = 0) and once per step k with `swapped(root)`
 * replaced by a link to a victim folder right after step k, and looks at the victim right after the swap and after
 * every later step, not only at the end: a file or folder that was there for a moment and taken back counts. Returns
 * every observation in which the victim differed from what it was before.
 */
export function sweep(setup: (root: string) => void, swapped: (root: string) => string, op: (root: string) => void, victimSeed: (victim: string) => void = () => {}, opts: StepOptions = {}): { steps: number; acted: number[]; changes: string[]; swaps: number; missed: string[] } {
  // One run first, not counted: the first run in a process does once what later runs do not (the state folder made, a
  // module loaded), and the count has to match the runs that swap, or the swaps after the last steps never happen.
  const warmRoot = realTmp("nx-tfc-root-");
  setup(warmRoot);
  stepped(() => {}, () => op(warmRoot), opts);
  const plainRoot = realTmp("nx-tfc-root-");
  setup(plainRoot);
  const steps = stepped(() => {}, () => op(plainRoot), opts);
  const acted: number[] = [];
  const changes: string[] = [];
  let swaps = 0;
  const missed: string[] = [];
  for (let k = 0; k <= steps; k++) {
    // A run that ends before step k with nothing swapped never tested k (a git call timed out on a loaded runner, say):
    // it is run again, at most twice, and one that keeps ending early is named in `missed` with its error.
    for (let attempt = 1; ; attempt++) {
      const root = realTmp("nx-tfc-root-");
      const victim = realTmp("nx-tfc-victim-");
      setup(root);
      fs.writeFileSync(path.join(victim, "theirs"), "theirs");
      victimSeed(victim);
      const before = snapshot(victim);
      let did = false;
      let swapFailed: unknown = null;
      let failed: unknown = null;
      const look = (when: string) => {
        const now = snapshot(victim);
        if (now !== before) {
          if (!acted.includes(k)) acted.push(k);
          // Only what differs: `-` an entry gone or changed, `+` an entry new or changed.
          const was = new Set(before.split("|"));
          const is = new Set(now.split("|"));
          const diff = [...[...was].filter((e) => !is.has(e)).map((e) => `-${e.slice(0, 120)}`), ...[...is].filter((e) => !was.has(e)).map((e) => `+${e.slice(0, 120)}`)];
          changes.push(`${k} (${when}): ${diff.join(" ")}`);
        }
      };
      const swap = () => {
        try {
          did = swapForLink(swapped(root), victim);
        } catch (e) {
          // Recorded, not thrown: thrown here it would reach the operation, which may catch it as a refusal.
          swapFailed = e;
        }
      };
      if (k === 0) swap();
      const ran = stepped((i) => {
        if (i === k) swap();
        if (did) look(`step ${i}`);
      }, () => {
        try {
          op(root);
        } catch (e) {
          /* a refusal is a fine outcome; the victim folder decides */
          failed = e;
        }
      }, opts);
      assert.equal(swapFailed, null, `the swap after step ${k} failed: ${String(swapFailed)}`);
      if (did) {
        swaps++;
        look("the end");
        break;
      }
      if (ran >= k) break;
      if (attempt === 3) {
        missed.push(`${k}: ended after ${ran} of ${steps} steps (${failed instanceof Error ? failed.message : String(failed)})`);
        break;
      }
    }
  }
  return { steps, acted, changes, swaps, missed };
}

/** Empty folders named like what the operations make, so a take-back that removes by name would show. */
export function seedEmpty(...names: string[]): (victim: string) => void {
  return (victim) => {
    for (const n of names) fs.mkdirSync(path.join(victim, n), { recursive: true });
  };
}

export const openHandleSkip = { skip: WIN ? "Windows refuses to rename a folder while a file in it is open, so this swap cannot happen there" : false };

/**
 * Arms `repo`'s hooks (through `core.hooksPath`, a folder outside the git directory) so that git's own
 * reference-transaction hook, on its first `prepared` call, swaps `folder` for a link to `victim`: the swap happens
 * DURING git's run, inside its ref transaction (environment-repository 5.5b/5.5e). Returns the flag file the hook
 * writes when it swapped. POSIX only (a shell hook renaming a folder git holds, which Windows refuses).
 */
export function swapDuringGit(repo: string, folder: string, victim: string, hooksDir: string): string {
  fs.mkdirSync(hooksDir, { recursive: true });
  const flag = path.join(hooksDir, "swapped");
  const r = nodeCp.spawnSync("git", ["-C", repo, "config", "core.hooksPath", hooksDir], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  fs.writeFileSync(path.join(hooksDir, "reference-transaction"), `#!/bin/sh\n[ "$1" = prepared ] || exit 0\n[ -e '${flag}' ] && exit 0\n: > '${flag}'\nmv '${folder}' '${folder}.moved' && ln -s '${victim}' '${folder}'\nexit 0\n`, { mode: 0o755 });
  return flag;
}
