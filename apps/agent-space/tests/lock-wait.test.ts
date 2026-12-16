// A lock folder another process is deleting is refused by Windows with EPERM, EACCES or EBUSY, not EEXIST;
// the entry lock waits that out. The simulated delete runs on every OS.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import * as fs from "node:fs";
import { createRequire, syncBuiltinESMExports } from "node:module";
import * as path from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import { addEntry, takeLock } from "../src/store.js";
import { guardWrite } from "../src/vendor/secret-guard/index.js";
import { tempHome } from "./helpers.js";

const cjsFs = createRequire(import.meta.url)("node:fs") as typeof fs;

function failMkdirs(target: string, codes: string[], platform: NodeJS.Platform, t: { after: (fn: () => void) => void }): { seen: () => number } {
  const orig = cjsFs.mkdirSync;
  const realPlatform = Object.getOwnPropertyDescriptor(process, "platform")!;
  let seen = 0;
  (cjsFs as { mkdirSync: unknown }).mkdirSync = (dir: unknown, ...rest: unknown[]) => {
    if (dir === target && seen < codes.length) {
      const e = new Error(`${codes[seen]}: operation not permitted, mkdir '${target}'`) as NodeJS.ErrnoException;
      e.code = codes[seen++];
      throw e;
    }
    return (orig as (...a: unknown[]) => unknown)(dir, ...rest);
  };
  syncBuiltinESMExports();
  Object.defineProperty(process, "platform", { value: platform, configurable: true });
  t.after(() => {
    (cjsFs as { mkdirSync: unknown }).mkdirSync = orig;
    syncBuiltinESMExports();
    Object.defineProperty(process, "platform", realPlatform);
  });
  return { seen: () => seen };
}

test("takeLock waits out a lock folder being deleted, as Windows reports it, then takes it", (t) => {
  const env = { EVENT4U_SPACE_HOME: tempHome(t) };
  const e = addEntry({ env, vault: "personal", kind: "note", title: "start", guard: guardWrite });
  const f = failMkdirs(`${e.file}.lock`, ["EPERM", "EACCES", "EBUSY"], "win32", t);
  const lock = takeLock(e.vault.root, e.file, e.id, 5_000);
  assert.equal(f.seen(), 3);
  assert.ok(lock.owns());
  lock.release();
  assert.equal(fs.existsSync(`${e.file}.lock`), false);
});

test("takeLock throws EPERM where it is a real error (not Windows)", (t) => {
  const env = { EVENT4U_SPACE_HOME: tempHome(t) };
  const e = addEntry({ env, vault: "personal", kind: "note", title: "start", guard: guardWrite });
  failMkdirs(`${e.file}.lock`, ["EPERM"], "linux", t);
  assert.throws(() => takeLock(e.vault.root, e.file, e.id, 5_000), (x: any) => x.code === "EPERM");
});

test("takeLock ends in its busy error, not a hang, when the delete never finishes", (t) => {
  const env = { EVENT4U_SPACE_HOME: tempHome(t) };
  const e = addEntry({ env, vault: "personal", kind: "note", title: "start", guard: guardWrite });
  failMkdirs(`${e.file}.lock`, Array(100_000).fill("EBUSY"), "win32", t);
  assert.throws(() => takeLock(e.vault.root, e.file, e.id, 150), (x: any) => x.exit === 3);
});

const STORE = pathToFileURL(path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "src", "store.js")).href;

test("six processes taking the entry lock at once, fifteen times each, lose no update of what it guards", async (t) => {
  const env = { EVENT4U_SPACE_HOME: tempHome(t) };
  const e = addEntry({ env, vault: "personal", kind: "note", title: "start", guard: guardWrite });
  const counter = path.join(path.dirname(e.file), "counter.txt");
  fs.writeFileSync(counter, "0");
  const script = `const { takeLock } = await import(${JSON.stringify(STORE)});
const { readFileSync, writeFileSync } = await import("node:fs");
for (let i = 0; i < 15; i++) {
  const lock = takeLock(${JSON.stringify(e.vault.root)}, ${JSON.stringify(e.file)}, ${JSON.stringify(e.id)}, 20000);
  try {
    writeFileSync(${JSON.stringify(counter)}, String(Number(readFileSync(${JSON.stringify(counter)}, "utf8")) + 1));
  } finally {
    lock.release();
  }
}`;
  const run = () =>
    new Promise<void>((resolve, reject) => {
      const c = spawn(process.execPath, ["--input-type=module", "-e", script], { stdio: ["ignore", "ignore", "pipe"] });
      let err = "";
      c.stderr.on("data", (d) => (err += d));
      c.on("close", (code) => (code === 0 ? resolve() : reject(new Error(`exit ${code}: ${err}`))));
    });
  await Promise.all(Array.from({ length: 6 }, run));
  assert.equal(Number(fs.readFileSync(counter, "utf8")), 90);
  assert.equal(fs.existsSync(`${e.file}.lock`), false, "no lock is left behind");
});
