// Windows refuses a lock folder another process is deleting with EPERM, EACCES or EBUSY; both lock functions of
// the accounts layer wait that out. On the Windows CI rows these are real processes racing a real delete.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const LOCKS = pathToFileURL(path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "src", "vendor", "accounts", "locks.js")).href;

async function race(fn: "withProperLock" | "withFileLockSync"): Promise<void> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "asw-acclock-"));
  try {
    const target = JSON.stringify(path.join(dir, "target"));
    const counter = JSON.stringify(path.join(dir, "counter"));
    fs.writeFileSync(JSON.parse(counter), "0");
    const bump = `writeFileSync(${counter}, String(Number(readFileSync(${counter}, "utf8")) + 1))`;
    const take = fn === "withProperLock" ? `await withProperLock(${target}, () => ${bump}, 60000)` : `withFileLockSync(${target}, () => ${bump}, 60000)`;
    const body = `const { ${fn} } = await import(${JSON.stringify(LOCKS)});
const { readFileSync, writeFileSync } = await import("node:fs");
for (let i = 0; i < 15; i++) ${take};`;
    await Promise.all(
      Array.from({ length: 6 }, (_, i) =>
        new Promise<void>((resolve, reject) => {
          const p = spawn(process.execPath, ["--input-type=module", "-e", body], { stdio: ["ignore", "ignore", "pipe"] });
          let err = "";
          p.stderr.on("data", (d) => (err += d));
          p.on("exit", (c) => (c === 0 ? resolve() : reject(new Error(`child ${i} exited ${c}: ${err}`))));
        }),
      ),
    );
    assert.equal(fs.readFileSync(JSON.parse(counter), "utf8"), String(6 * 15));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test("six processes taking withProperLock at once, fifteen times each, lose no update of what it guards", () => race("withProperLock"));

test("six processes taking withFileLockSync at once, fifteen times each, lose no update of what it guards", () => race("withFileLockSync"));
