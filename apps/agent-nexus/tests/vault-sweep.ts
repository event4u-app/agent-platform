// What the vault's lock sweeps share (environment-repository 5.5k, 5.5n, 5.5o): a seeded session and copy, the check that
// a copy folder and its row agree, and a step sweep that also counts store calls.
import assert from "node:assert/strict";
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";

import { Store, storeFile } from "../src/store/store.js";
import { openDriver, openDriverSync, StoreUnavailable } from "../src/store/driver.js";
import { vaultCopy, vaultEntry } from "../src/library.js";
import { realTmp, stepped } from "./step-sweep.js";

export const skip = await openDriver(":memory:").then(
  (d) => (d.close(), false as const),
  (e) => (e instanceof StoreUnavailable ? e.message : (() => { throw e; })()),
);

export const ID = "5d1e-locked";
export const KEY = `claude/work/${ID}`;
export const account = (root: string) => path.join(root, "vault", "claude", "work");
export const copyDir = (root: string) => path.join(account(root), ID);
export const sha = (p: string) => crypto.createHash("sha256").update(fs.readFileSync(p)).digest("hex");
export type Files = ReturnType<typeof sessionFiles>;

/** A Claude session on disk below `<root>/cfg`, in project folder `project`: its transcript `body`, and a session folder with one file. */
export function sessionFiles(root: string, body: string, project = "-repo") {
  const cfg = path.join(root, "cfg");
  const files = {
    transcript: path.join(cfg, "projects", project, `${ID}.jsonl`),
    sessionDir: path.join(cfg, "projects", project, ID),
    fileHistory: path.join(cfg, "file-history", ID),
  };
  fs.mkdirSync(path.join(files.sessionDir, "subagents"), { recursive: true });
  fs.writeFileSync(path.join(files.sessionDir, "subagents", "a.jsonl"), "sub\n");
  fs.mkdirSync(files.fileHistory, { recursive: true });
  fs.writeFileSync(path.join(files.fileHistory, "edit@v1"), "before\n");
  fs.writeFileSync(files.transcript, body);
  return files;
}

/** One real copy in the vault, its row made old so retention prunes it. */
export function seeded(store: Store, root: string): Files {
  const files = sessionFiles(root, "first\n");
  vaultCopy(store, root, KEY, files);
  store.db.run("UPDATE vault SET copied_at = '2026-01-01T00:00:00.000Z' WHERE key = ?", KEY);
  return files;
}

/** The copy folder and its row agree: a row names a folder holding the bytes it hashed; no row, no folder. */
export function agree(store: Store, root: string, what: string, key = KEY): void {
  const row = vaultEntry(store, key);
  const dir = path.join(root, "vault", ...key.split("/"));
  const transcript = path.join(dir, "transcript.jsonl");
  if (row) assert.ok(fs.existsSync(transcript) && sha(transcript) === row.sha256, `${what}: the row of ${key} stayed but its folder is gone or another one`);
  // The row is the one written for this folder: the byte count its manifest recorded (a same-transcript copy differs in it).
  if (row) assert.equal(JSON.parse(fs.readFileSync(path.join(dir, "manifest.json"), "utf8")).bytes, row.bytes, `${what}: the row of ${key} names another copy's size`);
  else assert.ok(!fs.existsSync(dir), `${what}: the folder of ${key} stayed but its row is gone`);
}

/**
 * Like `stepped`, but a store call (`get`, `all`, `run`) is a step too: the moment between a read of the rows and the
 * next fs call is where another process's copy lands. `after` is never re-entered by what it does itself.
 */
export function steppedWithStore(store: Store, after: (i: number) => void, fn: () => void): number {
  let i = 0;
  let inside = false;
  const step = () => {
    if (inside) return;
    inside = true;
    try {
      after(++i);
    } finally {
      inside = false;
    }
  };
  const db = store.db as unknown as Record<"get" | "all" | "run", (...a: unknown[]) => unknown>;
  const saved = { get: db.get, all: db.all, run: db.run };
  for (const k of ["get", "all", "run"] as const) {
    db[k] = function (this: unknown, ...a: unknown[]) {
      try {
        return saved[k].apply(this, a);
      } finally {
        step();
      }
    };
  }
  try {
    stepped(() => step(), fn, { realpath: true });
  } finally {
    Object.assign(db, saved);
  }
  return i;
}

/** Whether another opener could take `file`'s lock right now (a separate SQLite connection; this process's too). */
export function lockFree(file: string): boolean {
  const d = openDriverSync(file);
  try {
    d.exec("PRAGMA busy_timeout = 0");
    d.exec("BEGIN IMMEDIATE");
    d.exec("ROLLBACK");
    return true;
  } catch {
    return false;
  } finally {
    d.close();
  }
}

export async function withStore(fn: (store: Store) => void): Promise<void> {
  const home = realTmp("nx-vlock-store-");
  const store = await Store.open(storeFile(home));
  try {
    fn(store);
  } finally {
    store.close();
  }
}
