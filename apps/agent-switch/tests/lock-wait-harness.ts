// Shared by the lock tests that check a lock loop waits out a Windows delete.
// Not a test file itself.
import { spawn } from "node:child_process";
import * as fs from "node:fs";
import { createRequire, syncBuiltinESMExports } from "node:module";
import * as os from "node:os";
import * as path from "node:path";
import { pathToFileURL } from "node:url";
import type { TestContext } from "node:test";

const cjsFs = createRequire(import.meta.url)("node:fs") as Record<string, (...a: unknown[]) => unknown>;

/**
 * The next `codes.length` calls of `fs[method]` on `target` throw those codes, as
 * Windows does while the previous holder's delete of the lock is still pending;
 * later calls go through. Returns the restore function and how many were refused.
 */
export function refuseCreates(method: "openSync" | "mkdirSync", target: string, codes: string[]): { restore: () => void; refused: () => number } {
  const orig = cjsFs[method]!;
  let refused = 0;
  cjsFs[method] = (...a: unknown[]) => {
    if (a[0] === target && refused < codes.length) {
      const code = codes[refused++]!;
      throw Object.assign(new Error(`${code}: operation not permitted, ${method} '${target}'`), { code });
    }
    return orig(...a);
  };
  syncBuiltinESMExports();
  return {
    restore: () => {
      cjsFs[method] = orig;
      syncBuiltinESMExports();
    },
    refused: () => refused,
  };
}

/** Run `fn` while `process.platform` reads `platform`. */
export function onPlatform<T>(platform: NodeJS.Platform, fn: () => T): T {
  const saved = Object.getOwnPropertyDescriptor(process, "platform")!;
  Object.defineProperty(process, "platform", { value: platform, configurable: true });
  try {
    return fn();
  } finally {
    Object.defineProperty(process, "platform", saved);
  }
}

/** Run `fn` with a clock that, after its first reading, is a minute ahead: every deadline has passed. */
export function pastEveryDeadline<T>(fn: () => T): T {
  const real = Date.now;
  let reads = 0;
  Date.now = () => real() + (reads++ > 0 ? 60_000 : 0);
  try {
    return fn();
  } finally {
    Date.now = real;
  }
}

export function tempDir(t: TestContext, prefix: string): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(d, { recursive: true, force: true }));
  return d;
}

export const CHILDREN = 6;
export const ROUNDS = 15;

/**
 * {@link CHILDREN} node processes at once, each {@link ROUNDS} times: take the lock, read the
 * counter file, write counter + 1, release. `take` is a JS expression over `m` (the module at
 * `modulePath`) and `work` (the round's read-and-write) that runs `work` holding the lock.
 * Resolves with the counter's final value; rejects when a child exits non-zero.
 */
export async function countUnderLock(modulePath: string, counter: string, take: string): Promise<number> {
  fs.writeFileSync(counter, "0");
  const script = [
    `const m = await import(${JSON.stringify(pathToFileURL(modulePath).href)});`,
    `const fs = await import("node:fs");`,
    `const counter = ${JSON.stringify(counter)};`,
    `const work = () => { const n = Number(fs.readFileSync(counter, "utf8")); fs.writeFileSync(counter, String(n + 1)); };`,
    `for (let r = 0; r < ${ROUNDS}; r++) await (${take});`,
  ].join("\n");
  const one = () =>
    new Promise<void>((resolve, reject) => {
      const c = spawn(process.execPath, ["--input-type=module", "-e", script], { stdio: ["ignore", "ignore", "pipe"] });
      let err = "";
      c.stderr.on("data", (d) => (err += d));
      c.on("close", (code) => (code === 0 ? resolve() : reject(new Error(`child exited ${code}: ${err}`))));
    });
  await Promise.all(Array.from({ length: CHILDREN }, one));
  return Number(fs.readFileSync(counter, "utf8"));
}
