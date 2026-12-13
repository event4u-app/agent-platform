// environment-repository 5.5k: copy, retention and clear of one account run one at a time. Another process's
// `vaultCopy` (the background round, the CLI) publishes a copy at each step of a prune and of a clear; afterwards the
// copy's folder and its row agree (both there with the same hash, or both gone), and a clear's auto-keep opt-out holds.
//
// The other process is modelled by what it does with the account's lock: at a step where the lock is free it publishes
// right then; where the lock is held it waits, so it publishes after the operation returned.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";

import { Store, storeFile } from "../src/store/store.js";
import { openDriver, StoreUnavailable } from "../src/store/driver.js";
import { keepOptedOut, vaultClear, vaultCopy, vaultDir, vaultEntry, vaultPrune, vaultRestore, VAULT_LOCK } from "../src/library.js";
import { realTmp, stepped } from "./step-sweep.js";

const skip = await openDriver(":memory:").then(
  (d) => (d.close(), false as const),
  (e) => (e instanceof StoreUnavailable ? e.message : (() => { throw e; })()),
);

const ID = "5a5k-serial";
const KEY = `claude/work/${ID}`;
const account = (root: string) => path.join(root, "vault", "claude", "work");
const lockHeld = (root: string) => fs.existsSync(path.join(account(root), `${VAULT_LOCK}.lock`));

function sessionFiles(cfg: string, text: string, id = ID) {
  const files = {
    transcript: path.join(cfg, "projects", "-repo", `${id}.jsonl`),
    sessionDir: path.join(cfg, "projects", "-repo", id),
    fileHistory: path.join(cfg, "file-history", id),
  };
  fs.mkdirSync(files.sessionDir, { recursive: true });
  fs.writeFileSync(files.transcript, text);
  fs.writeFileSync(path.join(files.sessionDir, "tool.txt"), "tool");
  return files;
}

/** Folder and row of the copy agree: both gone, or both there and the row's hash is the folder's transcript's. */
function agree(store: Store, root: string, when: string, key = KEY): void {
  const dir = vaultDir(root, key);
  const row = vaultEntry(store, key);
  const folder = fs.existsSync(dir);
  assert.equal(folder, row !== null, `${when}: folder ${folder ? "there" : "gone"}, row ${row ? "there" : "gone"}`);
  if (row) assert.equal(crypto.createHash("sha256").update(fs.readFileSync(path.join(dir, "transcript.jsonl"))).digest("hex"), row.sha256, `${when}: the row is another copy's`);
}

interface Round {
  store: Store;
  root: string;
  /** The other process's copy: publishes a newer transcript. */
  publish: () => void;
  /** The session's files, as Claude keeps them. */
  files: ReturnType<typeof sessionFiles>;
}

async function round(fn: (r: Round) => void): Promise<void> {
  const root = realTmp("nx-vault-serial-");
  const store = await Store.open(storeFile(root));
  try {
    const files = sessionFiles(path.join(root, "cfg"), "first\n");
    vaultCopy(store, root, KEY, files);
    // Old enough for the retention rule below.
    store.db.run("UPDATE vault SET copied_at = '2026-01-01T00:00:00.000Z' WHERE key = ?", KEY);
    const publish = () => {
      fs.writeFileSync(files.transcript, "second\n");
      vaultCopy(store, root, KEY, files);
    };
    fn({ store, root, publish, files });
  } finally {
    store.close();
  }
}

/** Calls `after(j)` right after the j-th store call `fn` makes (a read or write of the vault's rows is a step too). */
function storeStepped(store: Store, after: (j: number) => void, fn: () => void): number {
  const db = store.db as unknown as Record<"all" | "get" | "run" | "exec", (...a: unknown[]) => unknown>;
  const saved = { all: db.all, get: db.get, run: db.run, exec: db.exec };
  let j = 0;
  let inside = false;
  for (const k of ["all", "get", "run", "exec"] as const) {
    db[k] = function (this: unknown, ...a: unknown[]) {
      try {
        return saved[k].apply(this, a);
      } finally {
        if (!inside) {
          inside = true;
          try {
            after(++j);
          } finally {
            inside = false;
          }
        }
      }
    };
  }
  try {
    fn();
  } finally {
    Object.assign(db, saved);
  }
  return j;
}

/**
 * Runs `op` once per step k (and once before the first, k = 0) with `other` run by another process right after step k:
 * then and there when the account's lock is free, else after `op` returned. The steps are `op`'s fs calls and,
 * separately, its store calls. `check` looks at the outcome.
 */
async function sweepOther(op: (r: Round) => void, other: (r: Round) => void, check: (r: Round, when: string) => void): Promise<void> {
  let fsSteps = 0;
  let dbSteps = 0;
  await round((r) => {
    fsSteps = stepped(() => {}, () => op(r));
  });
  await round((r) => {
    dbSteps = storeStepped(r.store, () => {}, () => op(r));
  });
  assert.ok(fsSteps > 0 && dbSteps > 0);
  for (const [kind, steps] of [["fs", fsSteps], ["store", dbSteps]] as const) {
    for (let k = kind === "fs" ? 0 : 1; k <= steps; k++) {
      await round((r) => {
        let waiting = false;
        let done = false;
        const at = () => {
          if (done) return;
          done = true;
          if (lockHeld(r.root)) waiting = true;
          else other(r);
        };
        if (k === 0) at();
        const run = () => {
          try {
            op(r);
          } catch {
            /* a refusal is a fine outcome; folder and row decide */
          }
        };
        if (kind === "fs") stepped((i) => i === k && at(), run);
        else storeStepped(r.store, (j) => j === k && at(), run);
        if (waiting) other(r);
        check(r, `the other process after ${kind} step ${k} of ${steps}${waiting ? " (waited for the lock)" : ""}`);
      });
    }
  }
}

const prune = (r: Round) => {
  vaultPrune(r.store, r.root, { maxAgeDays: 1, maxBytes: null }, Date.parse("2026-12-05T00:00:00.000Z"));
};

for (const [what, op] of [
  ["retention", prune],
  ["vaultClear of the account", (r: Round) => void vaultClear(r.store, r.root, { provider: "claude", account: "work" })],
  ["vaultClear of everything", (r: Round) => void vaultClear(r.store, r.root, "all")],
] as const) {
  test(`5.5k ${what}: a copy published by another process at any step leaves folder and row agreeing`, { skip }, async () => {
    await sweepOther(op, (r) => r.publish(), (r, when) => agree(r.store, r.root, when));
  });
}

test("5.5k vaultClear: another clear of the same conversation, then a new copy, at any step: the opt-out holds and folder and row agree", { skip }, async () => {
  await sweepOther(
    (r) => void vaultClear(r.store, r.root, { provider: "claude", account: "work" }),
    (r) => {
      vaultClear(r.store, r.root, { provider: "claude", account: "work" });
      r.publish();
    },
    (r, when) => {
      agree(r.store, r.root, when);
      assert.equal(keepOptedOut(r.store, KEY), true, `${when}: a clear's auto-keep opt-out was set back`);
    },
  );
});

// The other way round: the copy is the operation, and a retention or a clear runs in the other process at each of its
// steps (waiting while the lock is held). Folder and row agree after: the copy holds the lock from its first look to
// its row.
for (const [what, other] of [
  ["retention", prune],
  ["a clear of the account", (r: Round) => void vaultClear(r.store, r.root, { provider: "claude", account: "work" })],
] as const) {
  test(`5.5k vaultCopy: ${what} in another process at any step of a copy leaves folder and row agreeing`, { skip }, async () => {
    await sweepOther((r) => r.publish(), other, (r, when) => agree(r.store, r.root, when));
  });
}

test("5.5k vaultRestore: retention in another process at any step of a restore: the session comes back whole or not at all, and folder and row agree", { skip }, async () => {
  await sweepOther(
    (r) => {
      fs.rmSync(r.files.transcript);
      fs.rmSync(r.files.sessionDir, { recursive: true });
      vaultRestore(r.store, KEY, r.files);
    },
    prune,
    (r, when) => {
      agree(r.store, r.root, when);
      const back = fs.existsSync(r.files.transcript);
      if (back) assert.equal(fs.readFileSync(r.files.transcript, "utf8"), "first\n", when);
      assert.equal(fs.existsSync(path.join(r.files.sessionDir, "tool.txt")), back, `${when}: a half-restored session`);
    },
  );
});

test("5.5k vaultClear of everything: a first copy into a new account published at any step leaves its folder and row agreeing", { skip }, async () => {
  const OTHER = "6b6l-newacct";
  await sweepOther(
    (r) => void vaultClear(r.store, r.root, "all"),
    (r) => void vaultCopy(r.store, r.root, `claude/home/${OTHER}`, sessionFiles(path.join(r.root, "cfg-home"), "home\n", OTHER)),
    (r, when) => {
      agree(r.store, r.root, when);
      agree(r.store, r.root, when, `claude/home/${OTHER}`);
    },
  );
});
