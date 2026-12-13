// environment-repository 5.5j: the vault's deletes (retention's `vaultDelete` through `vaultPrune`, and `vaultClear`)
// with the account folder, or a folder inside a copy, swapped for a link before the first step and after every later one.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { syncBuiltinESMExports } from "node:module";

import { Store, storeFile } from "../src/store/store.js";
import { openDriver, StoreUnavailable } from "../src/store/driver.js";
import { keepOptedOut, kept, libraryEntry, updateLibrary, vaultClear, vaultEntry, vaultPrune } from "../src/library.js";
import { nodeFs, realTmp, refusedOnWindows, stepped, swapForLink, sweep, WIN } from "./step-sweep.js";

const skip = await openDriver(":memory:").then(
  (d) => (d.close(), false as const),
  (e) => (e instanceof StoreUnavailable ? e.message : (() => { throw e; })()),
);

const ID = "9a1b-sweep";
const KEY = `claude/work/${ID}`;
const account = (root: string) => path.join(root, "vault", "claude", "work");
const copyDir = (root: string) => path.join(account(root), ID);

/** One copy as `vaultCopy` leaves it (a transcript, a manifest naming its key and source, a session folder), its row old. */
function withCopy(store: Store, source: string, interrupted = false): (root: string) => void {
  return (root) => {
    const dir = copyDir(root);
    fs.mkdirSync(path.join(dir, "session", "subagents"), { recursive: true });
    fs.writeFileSync(path.join(dir, "transcript.jsonl"), "ours\n");
    fs.writeFileSync(path.join(dir, "session", "tool.txt"), "ours");
    fs.writeFileSync(path.join(dir, "session", "subagents", "a.jsonl"), "ours");
    fs.writeFileSync(path.join(dir, "manifest.json"), JSON.stringify({ key: KEY, source: { transcript: source } }));
    if (interrupted) {
      fs.mkdirSync(path.join(account(root), `${ID}.tmp-99`, "session"), { recursive: true });
      fs.writeFileSync(path.join(account(root), `${ID}.tmp-99`, "session", "half.jsonl"), "ours");
    }
    store.db.run(
      `INSERT INTO vault (key, path, sha256, bytes, copied_at, source_mtime) VALUES (?, ?, 'x', 10, '2026-01-01T00:00:00.000Z', 0)
       ON CONFLICT (key) DO UPDATE SET path = excluded.path, copied_at = excluded.copied_at`,
      KEY,
      dir,
    );
  };
}

/** What a removal walking by path would reach behind the link: a same-named copy (account swapped) and a session's own shape (inner folder swapped). */
function victimSeed(victim: string): void {
  for (const d of [path.join(victim, ID, "session", "subagents"), path.join(victim, `${ID}.tmp-99`, "session"), path.join(victim, "subagents")]) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(victim, ID, "transcript.jsonl"), "theirs");
  fs.writeFileSync(path.join(victim, ID, "manifest.json"), JSON.stringify({ key: KEY }));
  fs.writeFileSync(path.join(victim, ID, "session", "subagents", "a.jsonl"), "theirs");
  fs.writeFileSync(path.join(victim, `${ID}.tmp-99`, "session", "half.jsonl"), "theirs");
  fs.writeFileSync(path.join(victim, "tool.txt"), "theirs");
  fs.writeFileSync(path.join(victim, "subagents", "a.jsonl"), "theirs");
}

async function withStore(fn: (store: Store, source: string) => void): Promise<void> {
  const home = realTmp("nx-vault-store-");
  const source = path.join(home, "original.jsonl");
  fs.writeFileSync(source, "the provider's own transcript\n");
  const store = await Store.open(storeFile(home));
  try {
    fn(store, source);
  } finally {
    store.close();
  }
}

const prune = (store: Store) => (root: string) => {
  vaultPrune(store, root, { maxAgeDays: 1, maxBytes: null }, Date.UTC(2026, 11, 5));
};
const clear = (store: Store) => (root: string) => {
  vaultClear(store, root, { provider: "claude", account: "work" });
};
const clearAll = (store: Store) => (root: string) => {
  vaultClear(store, root, "all");
};

for (const [what, op, interrupted] of [["retention (vaultDelete)", prune, false], ["vaultClear of the account", clear, true], ["vaultClear of everything", clearAll, true]] as const) {
  test(`${what}: the account folder swapped for a link before or after any step deletes nothing behind it`, { skip }, async () => {
    await withStore((store, source) => {
      const r = sweep(withCopy(store, source, interrupted), account, op(store), victimSeed, { realpath: true });
      assert.ok(r.swaps > 0, `${r.steps} steps`);
      assert.deepEqual(r.changes, []);
    });
  });

  test(`${what}: a folder inside the copy swapped for a link before or after any step, also while the copy is walked under its aside name, deletes nothing behind it`, { skip }, async () => {
    await withStore((store, source) => {
      let walked = 0;
      // The copy's `session` where it is now: under the copy's name, or under the aside name the remove moved it to.
      const live = (root: string) => {
        const acc = account(root);
        const aside = fs.existsSync(acc) ? fs.readdirSync(acc).find((n) => n.startsWith(`.${ID}.`) && n.endsWith(".removing")) : undefined;
        if (aside && fs.existsSync(path.join(acc, aside, "session"))) {
          walked++;
          return path.join(acc, aside, "session");
        }
        return path.join(copyDir(root), "session");
      };
      const r = sweep(withCopy(store, source, interrupted), live, op(store), victimSeed, { realpath: true });
      assert.ok(r.swaps > 0, `${r.steps} steps`);
      // On Windows the held walk's folders refuse a rename, so no swap happens there during the walk.
      if (!WIN) assert.ok(walked > 0, "a swap landed inside the copy while it was walked under its aside name");
      assert.deepEqual(r.changes, []);
    });
  });
}

test("retention and vaultClear still remove the copy when nothing is swapped, and the provider's transcript stays", { skip }, async () => {
  await withStore((store, source) => {
    const root = realTmp("nx-vault-plain-");
    withCopy(store, source)(root);
    assert.deepEqual(vaultPrune(store, root, { maxAgeDays: 1, maxBytes: null }, Date.UTC(2026, 11, 5)).removed, [KEY]);
    assert.ok(!fs.existsSync(copyDir(root)));
    assert.equal(vaultEntry(store, KEY), null);
    withCopy(store, source, true)(root);
    const r = vaultClear(store, root, { provider: "claude", account: "work" });
    assert.deepEqual([r.removed, r.left], [[KEY], undefined]);
    assert.ok(!fs.existsSync(account(root)), "the emptied account folder goes too");
    withCopy(store, source)(root);
    assert.deepEqual(vaultClear(store, root, "all").removed, [KEY]);
    assert.ok(!fs.existsSync(path.join(root, "vault")));
    assert.ok(fs.existsSync(source));
  });
});

/** How the account folder changes after step k: swapped for a link, renamed away, or swapped and put back one step later. */
const CHANGES = {
  link: (root: string, victim: string, i: number, k: number) => i === k && swapForLink(account(root), victim),
  rename: (root: string, _victim: string, i: number, k: number) => {
    if (i !== k) return false;
    try {
      nodeFs.renameSync(account(root), `${account(root)}.moved`);
    } catch (e) {
      if (refusedOnWindows(e)) return false;
      throw e;
    }
    return true;
  },
  "link and back": (root: string, victim: string, i: number, k: number) => {
    if (i === k) return swapForLink(account(root), victim);
    if (i === k + 1 && fs.existsSync(`${account(root)}.moved`)) {
      nodeFs.unlinkSync(account(root));
      nodeFs.renameSync(`${account(root)}.moved`, account(root));
    }
    return false;
  },
} as const;

for (const [mode, change] of Object.entries(CHANGES)) {
  test(`vaultClear, account folder ${mode} after any step: a copy that stayed keeps its row, is not reported removed, and is named in left`, { skip }, async () => {
    await withStore((store, source) => {
      const plain = realTmp("nx-vault-count-");
      withCopy(store, source)(plain);
      // The clear takes the account folder as it stands by a real-path read of it and then its identity (the next step):
      // a change before that is an account the clear never saw, whose copy is simply missing for it.
      const realNative = nodeFs.realpathSync.native;
      let readingAccount = false;
      let holdStep = 0;
      nodeFs.realpathSync.native = ((p: fs.PathLike, o?: unknown) => {
        if (String(p) === account(plain)) readingAccount = true;
        return (realNative as (...a: unknown[]) => unknown)(p, o);
      }) as typeof fs.realpathSync.native;
      let steps: number;
      try {
        steps = stepped((i) => {
          if (readingAccount && !holdStep) holdStep = i;
        }, () => void vaultClear(store, plain, { provider: "claude", account: "work" }), { realpath: true });
      } finally {
        nodeFs.realpathSync.native = realNative;
      }
      assert.ok(holdStep > 0);
      let stayedSeen = 0;
      for (let k = holdStep + 1; k <= steps; k++) {
        const root = realTmp("nx-vault-stay-");
        const victim = realTmp("nx-vault-victim-");
        withCopy(store, source)(root);
        let changed = false;
        let result: ReturnType<typeof vaultClear> | null = null;
        stepped((i) => {
          try {
            if (change(root, victim, i, k)) changed = true;
          } catch (e) {
            if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
          }
        }, () => {
          try {
            result = vaultClear(store, root, { provider: "claude", account: "work" });
          } catch {
            /* refused before anything changed */
          }
        }, { realpath: true });
        const stillThere = [path.join(`${account(root)}.moved`, ID), copyDir(root)].some((d) => fs.existsSync(path.join(d, "transcript.jsonl")) && fs.readFileSync(path.join(d, "transcript.jsonl"), "utf8") === "ours\n");
        if (!changed || !stillThere) continue;
        stayedSeen++;
        const r = result as ReturnType<typeof vaultClear> | null;
        assert.ok(vaultEntry(store, KEY), `after step ${k}: the copy stayed, so its row stays: ${JSON.stringify(r)}`);
        if (r) {
          assert.ok(!r.removed.includes(KEY), `after step ${k}: a copy that stayed is not reported removed`);
          assert.ok(r.left?.some((l) => l.endsWith(path.join("work", ID))), `after step ${k}: left names it: ${JSON.stringify(r.left)}`);
        }
      }
      assert.ok(stayedSeen > 0, `${steps} steps`);
    });
  });
}

/**
 * Runs `fn` with `act` done right before the last call that reaches the copy folder by its name (an `lstat` of it, or
 * a recursive `rmSync` of its path), counted in a plain run first: the moment between the check and the removal.
 * `prepare` runs between the two (the store is shared, so the plain run's changes to it are set back there).
 */
function beforeLastReach(plainRun: () => void, prepare: () => void, act: () => void, fn: () => void): void {
  const reaches = (p: unknown) => typeof p === "string" && (p === ID || p.endsWith(`${path.sep}${ID}`));
  const realLstat = nodeFs.lstatSync;
  const realRm = nodeFs.rmSync;
  const patch = (on: (n: number) => void) => {
    let n = 0;
    (nodeFs as { lstatSync: unknown }).lstatSync = function (this: unknown, ...a: Parameters<typeof fs.lstatSync>) {
      if (reaches(a[0])) on(++n);
      return (realLstat as (...x: unknown[]) => unknown).apply(this, a);
    } as typeof fs.lstatSync;
    nodeFs.rmSync = function (this: unknown, ...a: Parameters<typeof fs.rmSync>) {
      if (reaches(a[0])) on(++n);
      return realRm.apply(this, a);
    } as typeof fs.rmSync;
    syncBuiltinESMExports();
    return () => n;
  };
  const restore = () => {
    (nodeFs as { lstatSync: unknown }).lstatSync = realLstat;
    nodeFs.rmSync = realRm;
    syncBuiltinESMExports();
  };
  let last = 0;
  try {
    const count = patch(() => {});
    plainRun();
    last = count();
  } finally {
    restore();
  }
  prepare();
  try {
    patch((n) => n === last && act());
    fn();
  } finally {
    restore();
  }
}

/** Another copy put at the copy's name: the old one moved to `<id>.old`, a new folder with `replacement` in its place. */
function replace(root: string, store: Store): void {
  nodeFs.renameSync(copyDir(root), `${copyDir(root)}.old`);
  nodeFs.mkdirSync(copyDir(root));
  nodeFs.writeFileSync(path.join(copyDir(root), "replacement"), "a newer copy");
  store.db.run("UPDATE vault SET copied_at = ? WHERE key = ?", "2026-12-04T00:00:00.000Z", KEY);
}

for (const [what, op] of [["retention", prune], ["vaultClear", clear]] as const) {
  test(`${what}: another copy put at the copy's name between the check and the removal is not removed`, { skip }, async () => {
    await withStore((store, source) => {
      const plain = realTmp("nx-vault-replace-");
      withCopy(store, source)(plain);
      const root = realTmp("nx-vault-replace-");
      beforeLastReach(() => op(store)(plain), () => withCopy(store, source)(root), () => replace(root, store), () => {
        try {
          op(store)(root);
        } catch {
          /* a refusal is fine */
        }
      });
      assert.equal(fs.readFileSync(path.join(copyDir(root), "replacement"), "utf8"), "a newer copy");
      if (what === "retention") assert.ok(vaultEntry(store, KEY), "the newer copy's row stays");
    });
  });
}

const heldRefuses = WIN ? "Windows refuses to rename the account folder while the removal holds it, so this swap cannot happen there" : false;

test("vaultClear: a pinned copy whose removal is refused stays pinned, is not reported released, and keeps its auto-keep setting", { skip: skip || heldRefuses }, async () => {
  await withStore((store, source) => {
    const plain = realTmp("nx-vault-pin-");
    withCopy(store, source)(plain);
    const root = realTmp("nx-vault-pin-");
    const victim = realTmp("nx-vault-pin-victim-");
    let result: ReturnType<typeof vaultClear> | null = null;
    const prepare = () => {
      withCopy(store, source)(root);
      updateLibrary(store, KEY, { pinned: true });
    };
    let swapped = false;
    beforeLastReach(() => void vaultClear(store, plain, { provider: "claude", account: "work" }), prepare, () => void (swapped = swapForLink(account(root), victim)), () => {
      result = vaultClear(store, root, { provider: "claude", account: "work" });
    });
    const r = result as ReturnType<typeof vaultClear> | null;
    assert.ok(swapped);
    assert.ok(fs.existsSync(path.join(`${account(root)}.moved`, ID, "transcript.jsonl")), "the copy stayed");
    assert.equal(keepOptedOut(store, KEY), false, "a copy that stayed is not opted out of auto-keep");
    assert.ok(vaultEntry(store, KEY), `so did its row: ${JSON.stringify(r)}`);
    assert.equal(kept(libraryEntry(store, KEY)), true, "and it is still kept");
    assert.deepEqual([r?.removed, r?.released], [[], []]);
  });
});

/** Runs `fn` with the rename of the copy folder out of its name refused (`EPERM`), as Windows refuses a busy folder. */
function renameRefused(fn: () => void): void {
  const realRename = nodeFs.renameSync;
  nodeFs.renameSync = function (this: unknown, ...a: Parameters<typeof fs.renameSync>) {
    if (a[0] === ID) throw Object.assign(new Error(`EPERM: operation not permitted, rename '${ID}'`), { code: "EPERM" });
    return realRename.apply(this, a);
  } as typeof fs.renameSync;
  syncBuiltinESMExports();
  try {
    fn();
  } finally {
    nodeFs.renameSync = realRename;
    syncBuiltinESMExports();
  }
}

test("vaultClear: a copy whose removal is refused keeps its row, its pin and the auto-keep setting it had, on every platform", { skip }, async () => {
  await withStore((store, source) => {
    for (const before of ["pinned", "opted out"] as const) {
      const root = realTmp("nx-vault-refused-");
      withCopy(store, source)(root);
      updateLibrary(store, KEY, { pinned: before === "pinned" });
      if (before === "opted out") vaultClear(store, realTmp("nx-vault-empty-"), { provider: "claude", account: "work" }); // opts KEY out, removes nothing here
      withCopy(store, source)(root);
      const optedOut = keepOptedOut(store, KEY);
      let r: ReturnType<typeof vaultClear> | null = null;
      renameRefused(() => {
        r = vaultClear(store, root, { provider: "claude", account: "work" });
      });
      const res = r as ReturnType<typeof vaultClear> | null;
      assert.deepEqual([res?.removed, res?.released], [[], []], before);
      assert.ok(res?.left?.some((l) => l.endsWith(path.join("work", ID))), `${before}: ${JSON.stringify(res)}`);
      assert.ok(fs.existsSync(path.join(copyDir(root), "transcript.jsonl")), before);
      assert.ok(vaultEntry(store, KEY), before);
      assert.equal(kept(libraryEntry(store, KEY)), before === "pinned", before);
      assert.equal(keepOptedOut(store, KEY), optedOut, `${before}: the opt-out is what it was`);
    }
  });
});

test("vaultClear: a conversation one of whose parts went and one stayed is released and opted out", { skip }, async () => {
  await withStore((store, source) => {
    const root = realTmp("nx-vault-parts-");
    const other = "claude/work/7b2c-other";
    withCopy(store, source)(root);
    fs.mkdirSync(path.join(account(root), "7b2c-other"));
    fs.writeFileSync(path.join(account(root), "7b2c-other", "manifest.json"), JSON.stringify({ key: other }));
    store.db.run("INSERT OR REPLACE INTO vault (key, path, sha256, bytes, copied_at, source_mtime) VALUES (?, ?, 'x', 5, '2026-01-01T00:00:00.000Z', 0)", other, path.join(account(root), "7b2c-other"));
    const conv = () => ({ root: KEY, parts: [KEY, other] });
    updateLibrary(store, KEY, { pinned: true });
    let r: ReturnType<typeof vaultClear> | null = null;
    renameRefused(() => {
      r = vaultClear(store, root, { provider: "claude", account: "work" }, conv);
    });
    const res = r as ReturnType<typeof vaultClear> | null;
    assert.deepEqual(res?.removed, [other]);
    assert.deepEqual(res?.released, [KEY], "a part went, so its conversation is released");
    assert.equal(keepOptedOut(store, KEY), true);
    assert.ok(vaultEntry(store, KEY) && !vaultEntry(store, other));
  });
});
