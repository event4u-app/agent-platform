/**
 * One way to write a JSON file that more than one process touches: write a
 * temp file next to it, then rename over it, so a reader sees the old file or
 * the new one and never half of one; and read-modify-write under the file's
 * directory lock, so two writers never lose each other's change.
 */

import * as fs from "node:fs";
import * as path from "node:path";

import { withFileLockSync } from "./locks.js";

let counter = 0;

function nap(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/** Rename over `to`. Windows answers EPERM/EBUSY/EACCES while a reader holds the target: retry briefly. */
function renameOver(from: string, to: string): void {
  for (let attempt = 0; ; attempt++) {
    try {
      fs.renameSync(from, to);
      return;
    } catch (err: any) {
      const transient = process.platform === "win32" && (err?.code === "EPERM" || err?.code === "EBUSY" || err?.code === "EACCES");
      if (!transient || attempt >= 8) throw err;
      nap(5 + attempt * 5);
    }
  }
}

export interface WriteJsonOptions {
  /** File mode, default 0600. */
  mode?: number;
  /** Mode for a directory this call creates, default: the process default. */
  dirMode?: number;
  /** Pretty-print with two spaces (default true). The file ends with a line break either way. */
  pretty?: boolean;
}

/** Write `value` as JSON via a unique temp file and a rename. */
export function writeJsonAtomic(file: string, value: unknown, opts: WriteJsonOptions = {}): void {
  const dir = path.dirname(file);
  fs.mkdirSync(dir, opts.dirMode === undefined ? { recursive: true } : { recursive: true, mode: opts.dirMode });
  const tmp = path.join(dir, `.${path.basename(file)}.${process.pid}.${counter++}.tmp`);
  const text = (opts.pretty === false ? JSON.stringify(value) : JSON.stringify(value, null, 2)) + "\n";
  try {
    fs.writeFileSync(tmp, text, { mode: opts.mode ?? 0o600 });
    renameOver(tmp, file);
  } catch (err) {
    try {
      fs.rmSync(tmp, { force: true });
    } catch {
      // nothing left to clean
    }
    throw err;
  }
}

/** Read the JSON file, or null when it is missing or does not parse. */
export function readJsonOrNull<T>(file: string): T | null {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8")) as T;
  } catch {
    return null;
  }
}

/** Read → change → write under the file's lock. `fn` gets the current value (null when absent or unreadable) and returns the new one, which is also returned. */
export function updateJsonLocked<T>(file: string, fn: (current: T | null) => T, opts: WriteJsonOptions = {}): T {
  return withFileLockSync(file, () => {
    const next = fn(readJsonOrNull<T>(file));
    writeJsonAtomic(file, next, opts);
    return next;
  });
}
