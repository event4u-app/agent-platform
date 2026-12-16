// withConfinedLock waits out a lock folder another process is deleting (Windows: EPERM, EACCES or EBUSY, not EEXIST).
// On the Windows CI rows these are real processes racing a real delete.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import { tempDir } from "./helpers.js";

const VENDOR = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "src", "vendor", "app-support");
const DIR = pathToFileURL(path.join(VENDOR, "plain-dir.js")).href;
const READ = pathToFileURL(path.join(VENDOR, "plain-read.js")).href;

test("six processes taking withConfinedLock at once, fifteen times each, lose no update of what it guards", async (t) => {
  const root = path.join(tempDir(t), "store");
  const counter = path.join(root, "state", "counter");
  fs.mkdirSync(path.dirname(counter), { recursive: true });
  fs.writeFileSync(counter, "0");
  const body = `const { confineDir } = await import(${JSON.stringify(DIR)});
const { withConfinedLock } = await import(${JSON.stringify(READ)});
const { readFileSync, writeFileSync } = await import("node:fs");
const c = confineDir(${JSON.stringify(root)}, ["state"], (d) => d + " is not a plain folder");
const file = ${JSON.stringify(counter)};
for (let i = 0; i < 15; i++) withConfinedLock(c, "counter", () => writeFileSync(file, String(Number(readFileSync(file, "utf8")) + 1)), 60000);`;
  await Promise.all(
    Array.from({ length: 6 }, (_, i) =>
      new Promise<void>((resolve, reject) => {
        const p = spawn(process.execPath, ["--input-type=module", "-e", body], { stdio: ["ignore", "ignore", "pipe"] });
        let err = "";
        p.stderr.on("data", (d) => (err += d));
        p.on("exit", (code) => (code === 0 ? resolve() : reject(new Error(`child ${i} exited ${code}: ${err}`))));
      }),
    ),
  );
  assert.equal(fs.readFileSync(counter, "utf8"), String(6 * 15));
});
