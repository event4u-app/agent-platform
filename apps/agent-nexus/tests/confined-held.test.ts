// environment-repository 5.5: a checked folder held as the process's working directory. The vendored confined
// append and aside rename act by plain names inside the held folder, so a folder swapped for a link at any moment —
// also between two steps of one call — gets nothing behind the link, not even for a moment. These sweeps look at the
// link's target after EVERY step that follows the swap, not only at the end.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { createRequire, syncBuiltinESMExports } from "node:module";

import { appendConfined, asideConfined, confineDir, inConfined, isAside, linksBelow, recoverAsides, RemovedInPart, removeConfined, renameConfined, writeConfined, type ConfinedDir } from "../src/plain-dir.js";
import { spawnSync } from "node:child_process";

const nodeFs = createRequire(import.meta.url)("node:fs") as typeof fs;
const realTmp = (prefix: string) => fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
const msg = (d: string) => `${d} is a link`;
const WIN = process.platform === "win32";

const WATCHED = ["lstatSync", "statSync", "mkdirSync", "rmdirSync", "readdirSync", "readFileSync", "writeFileSync", "openSync", "fstatSync", "writeSync", "ftruncateSync", "closeSync", "rmSync", "renameSync", "unlinkSync", "linkSync", "symlinkSync", "readlinkSync"] as const;

/** Runs `fn`, calling `after(i)` right after the i-th watched fs call returns or throws. Returns how many there were. */
function stepped(after: (i: number) => void, fn: () => void): number {
  const saved = new Map<string, unknown>(WATCHED.map((k) => [k, nodeFs[k]]));
  const savedNative = nodeFs.realpathSync.native;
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
  nodeFs.realpathSync.native = wrap(savedNative);
  syncBuiltinESMExports();
  try {
    fn();
  } finally {
    for (const k of WATCHED) (nodeFs as unknown as Record<string, unknown>)[k] = saved.get(k);
    nodeFs.realpathSync.native = savedNative;
    syncBuiltinESMExports();
  }
  return i;
}

/** Every file with its bytes and every folder below `dir` (an empty folder counts). Read with the saved fs, never stepped. */
function snapshot(dir: string): string {
  const out: string[] = [];
  const walk = (d: string) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      const rel = path.relative(dir, p);
      if (e.isDirectory()) {
        out.push(`${rel}/`);
        walk(p);
      } else if (e.isSymbolicLink()) out.push(`${rel}->${fs.readlinkSync(p)}`);
      else out.push(`${rel}=${fs.readFileSync(p, "utf8")}`);
    }
  };
  walk(dir);
  return out.sort().join("|");
}

/** On Windows a folder held as a working directory (or a folder above it) cannot be renamed: that refusal is the protection there. */
const refusedOnWindows = (e: unknown) => WIN && ["EPERM", "EBUSY", "EACCES"].includes((e as NodeJS.ErrnoException).code ?? "");

/**
 * Swaps `<root>/s` for a link to a victim before `op` (k = 0) and after step k of `op`, for each k, and looks at the
 * victim after the swap and after every later step. Returns every observation that differed from the victim before the call.
 */
function transientSweep(setup: (s: string) => void, op: (c: ConfinedDir) => void, victimSeed: (v: string) => void): { steps: number; seen: string[]; swapped: number } {
  const plainRoot = realTmp("nx-held-root-");
  const plain = confineDir(plainRoot, ["s"], msg);
  setup(plain.dir);
  const steps = stepped(() => {}, () => op(plain));
  const seen: string[] = [];
  let swapped = 0;
  for (let k = 0; k <= steps; k++) {
    const root = realTmp("nx-held-root-");
    const victim = realTmp("nx-held-victim-");
    const c = confineDir(root, ["s"], msg);
    setup(c.dir);
    victimSeed(victim);
    const before = snapshot(victim);
    let did = false;
    const look = (when: string) => {
      const now = snapshot(victim);
      if (now !== before) seen.push(`swap after ${k}, ${when}: ${before} -> ${now}`);
    };
    const swap = () => {
      try {
        fs.renameSync(path.join(root, "s"), path.join(root, "s.moved"));
        fs.symlinkSync(victim, path.join(root, "s"), "junction");
        did = true;
      } catch (e) {
        if (!refusedOnWindows(e)) throw e;
      }
    };
    if (k === 0) swap();
    stepped((i) => {
      if (i === k) swap();
      if (did) look(`step ${i}`);
    }, () => {
      try {
        op(c);
      } catch {
        /* a refusal is a fine outcome */
      }
    });
    if (did) {
      swapped++;
      look("the end");
    }
  }
  return { steps, seen, swapped };
}

test("inConfined: runs in the held folder and puts the working directory back, also after a throw", () => {
  const root = realTmp("nx-held-");
  const c = confineDir(root, ["s"], msg);
  const back = process.cwd();
  assert.equal(inConfined(c, () => fs.realpathSync.native(".")), c.dir);
  assert.equal(process.cwd(), back);
  assert.throws(() => inConfined(c, () => {
    throw new Error("boom");
  }), /boom/);
  assert.equal(process.cwd(), back);
});

test("inConfined: a folder swapped for a link before the call runs nothing, behind the link or anywhere", () => {
  const root = realTmp("nx-held-");
  const c = confineDir(root, ["s"], msg);
  const victim = realTmp("nx-held-victim-");
  fs.renameSync(c.dir, `${c.dir}.moved`);
  fs.symlinkSync(victim, c.dir, "junction");
  let ran = false;
  assert.throws(() => inConfined(c, () => {
    ran = true;
  }), /is a link/);
  assert.equal(ran, false);
  assert.deepEqual(fs.readdirSync(victim), []);
});

test("inConfined: plain names act in the held folder; on Windows the held folder and its parent cannot be renamed at all", () => {
  const root = realTmp("nx-held-");
  const c = confineDir(root, ["p", "s"], msg);
  const victim = realTmp("nx-held-victim-");
  inConfined(c, () => {
    let swapErr: unknown = null;
    try {
      fs.renameSync(c.dir, `${c.dir}.moved`);
      fs.symlinkSync(victim, c.dir, "junction");
    } catch (e) {
      swapErr = e;
    }
    let parentErr: unknown = null;
    try {
      fs.renameSync(path.join(root, "p"), path.join(root, "p2"));
      fs.renameSync(path.join(root, "p2"), path.join(root, "p"));
    } catch (e) {
      parentErr = e;
    }
    if (WIN) {
      assert.ok(refusedOnWindows(swapErr), `the held folder was renamed: ${String(swapErr)}`);
      assert.ok(refusedOnWindows(parentErr), `its parent was renamed: ${String(parentErr)}`);
    } else {
      assert.equal(swapErr, null);
      assert.equal(parentErr, null);
    }
    fs.mkdirSync("made");
    fs.writeFileSync("file", "x");
  });
  assert.deepEqual(fs.readdirSync(victim), []);
});

test("appendConfined: a folder swapped for a link at any moment never shows an exclude file behind it, not even for a moment", () => {
  const r = transientSweep(() => {}, (c) => {
    appendConfined(c, "exclude", "/.worktrees/\n");
  }, () => {});
  assert.ok(r.steps >= 4, `${r.steps} steps`);
  assert.ok(WIN || r.swapped === r.steps + 1, `${r.swapped} of ${r.steps + 1} swaps happened`);
  assert.deepEqual(r.seen, []);
});

test("appendConfined: an existing exclude behind the link keeps its bytes at every moment", () => {
  const r = transientSweep((s) => fs.writeFileSync(path.join(s, "exclude"), "# ours\n"), (c) => {
    appendConfined(c, "exclude", "/.worktrees/\n");
  }, (v) => fs.writeFileSync(path.join(v, "exclude"), "# theirs\n"));
  assert.deepEqual(r.seen, []);
});

test("asideConfined via removeConfined: the link target's same-named entry never leaves its name, not even for a moment", () => {
  const r = transientSweep((s) => fs.mkdirSync(path.join(s, "task")), (c) => {
    removeConfined(c, "task", { recursive: true });
  }, (v) => {
    fs.mkdirSync(path.join(v, "task"));
    fs.writeFileSync(path.join(v, "task", "f"), "theirs");
  });
  assert.ok(r.steps >= 3, `${r.steps} steps`);
  assert.deepEqual(r.seen, []);
});

test("renameConfined: the link target's entries stay where they are at every moment", () => {
  const r = transientSweep((s) => fs.writeFileSync(path.join(s, "from"), "ours"), (c) => {
    renameConfined(c, "from", "to");
  }, (v) => {
    fs.writeFileSync(path.join(v, "from"), "theirs");
    fs.writeFileSync(path.join(v, "to"), "theirs too");
  });
  assert.deepEqual(r.seen, []);
});

test("writeConfined: no temp file and no bytes behind a link at any moment, exclusive or not", () => {
  for (const exclusive of [false, true]) {
    const r = transientSweep(() => {}, (c) => {
      writeConfined(c, "file", "ours", { exclusive });
    }, () => {});
    assert.deepEqual(r.seen, [], `exclusive: ${exclusive}`);
  }
});

test("asideConfined: still returns the aside path in a plain folder, and nothing is left under the old name", () => {
  const root = realTmp("nx-held-");
  const c = confineDir(root, ["s"], msg);
  fs.writeFileSync(path.join(c.dir, "x"), "1");
  const aside = asideConfined(c, "x");
  assert.ok(aside && path.dirname(aside) === c.dir);
  assert.deepEqual(fs.readdirSync(c.dir), [path.basename(aside!)]);
});

// environment-repository 5.5d (1): a recursive remove walks the entries below the removed folder one folder at a time,
// each held as the working directory, instead of Node's rmSync walking them by path. A sweep can therefore step inside
// the walk: a descendant folder swapped for a link while the walk is in it, or before it reaches it, gets nothing
// removed behind the link.

/** The removed folder as it stands right now: `task`, or its aside name while the remove runs; null when gone. */
function removedNow(s: string): string | null {
  const n = fs.readdirSync(s).find((e) => e === "task" || /^\.task\.\d+-[0-9a-f]{16}\.removing$/.test(e));
  return n === undefined ? null : path.join(s, n);
}

function filesBelow(d: string): number {
  let n = 0;
  for (const e of fs.readdirSync(d, { withFileTypes: true })) n += e.isDirectory() ? filesBelow(path.join(d, e.name)) : 1;
  return n;
}

test("removeConfined recursive (5.5d): a descendant swapped for a link after any step of the walk, also inside it, has nothing removed behind it", () => {
  const layout = (t: string) => {
    fs.mkdirSync(path.join(t, "a", "deep"), { recursive: true });
    fs.mkdirSync(path.join(t, "b"));
    fs.writeFileSync(path.join(t, "a", "f1"), "ours");
    fs.writeFileSync(path.join(t, "a", "f2"), "ours");
    fs.writeFileSync(path.join(t, "a", "deep", "g"), "ours");
    fs.writeFileSync(path.join(t, "b", "h"), "ours");
  };
  const plainRoot = realTmp("nx-held-root-");
  const plain = confineDir(plainRoot, ["s"], msg);
  layout(path.join(plain.dir, "task"));
  const steps = stepped(() => {}, () => removeConfined(plain, "task", { recursive: true }));
  assert.deepEqual(fs.readdirSync(plain.dir), [], "without a swap the tree goes whole");
  const seen: string[] = [];
  let inside = 0;
  let swapped = 0;
  for (let k = 0; k <= steps; k++) {
    const root = realTmp("nx-held-root-");
    const victim = realTmp("nx-held-victim-");
    const c = confineDir(root, ["s"], msg);
    fs.mkdirSync(path.join(c.dir, "task"));
    layout(path.join(c.dir, "task"));
    fs.mkdirSync(path.join(victim, "deep"));
    fs.writeFileSync(path.join(victim, "f1"), "theirs");
    fs.writeFileSync(path.join(victim, "f2"), "theirs");
    fs.writeFileSync(path.join(victim, "deep", "g"), "theirs");
    const before = snapshot(victim);
    let did = false;
    const swap = () => {
      const t = removedNow(c.dir);
      if (!t || !fs.existsSync(path.join(t, "a")) || fs.lstatSync(path.join(t, "a")).isSymbolicLink()) return;
      // Inside the walk: the removed folder is there and some of its files are gone already.
      const within = filesBelow(t) < 4;
      try {
        fs.renameSync(path.join(t, "a"), path.join(t, "a.moved"));
        fs.symlinkSync(victim, path.join(t, "a"), "junction");
        did = true;
        if (within) inside++;
      } catch (e) {
        // Windows: `a` or a folder above it is held by the walk at that moment; the refusal is the protection there.
        if (!refusedOnWindows(e)) throw e;
        if (within) inside++;
      }
    };
    stepped((i) => {
      if (i === k && !did) swap();
      if (did) {
        const now = snapshot(victim);
        if (now !== before) seen.push(`swap after ${k}, step ${i}: ${now}`);
      }
    }, () => {
      try {
        removeConfined(c, "task", { recursive: true });
      } catch {
        /* a refusal is a fine outcome */
      }
    });
    if (did) swapped++;
    const now = snapshot(victim);
    if (now !== before) seen.push(`swap after ${k}, the end: ${now}`);
  }
  assert.ok(inside > 0, `no step of the ${steps} falls inside the walk below the removed folder`);
  // Every swap before the walk reaches `a` succeeds on Windows too (nothing holds it then): at least one there as well.
  assert.ok(swapped > 0, "no swap happened");
  assert.deepEqual(seen, []);
});

test("inConfined (5.5d 3): the earlier working directory swapped for a link while the hold ran is never returned to behind the link", () => {
  const root = realTmp("nx-held-");
  const c = confineDir(root, ["s"], msg);
  const victim = realTmp("nx-held-victim-");
  const home = path.join(realTmp("nx-held-home-"), "cwd");
  fs.mkdirSync(home);
  const original = fs.statSync(home, { bigint: true });
  const saved = process.cwd();
  process.chdir(home);
  try {
    inConfined(c, () => {
      fs.renameSync(home, `${home}.moved`);
      fs.symlinkSync(victim, home, "junction");
    });
    const here = fs.statSync(".", { bigint: true });
    const v = fs.statSync(victim, { bigint: true });
    assert.ok(!(here.dev === v.dev && here.ino === v.ino), "the working directory is the link's target");
    // Linux returns by the held folder (/proc/self/fd); elsewhere Node has no way back to a held folder, and the
    // working directory becomes the file system's root instead of whatever the path reaches now.
    if (process.platform === "linux") assert.ok(here.dev === original.dev && here.ino === original.ino, "Linux returns to the folder it left");
    else assert.equal(process.cwd(), path.parse(home).root);
  } finally {
    process.chdir(saved);
  }
});

test("removeConfined recursive (5.5d review 1): another folder put at the aside name after the aside rename is never removed", () => {
  const plainRoot = realTmp("nx-held-root-");
  const plain = confineDir(plainRoot, ["s"], msg);
  fs.mkdirSync(path.join(plain.dir, "task", "a"), { recursive: true });
  const steps = stepped(() => {}, () => removeConfined(plain, "task", { recursive: true }));
  const lost: number[] = [];
  let replaced = 0;
  for (let k = 1; k <= steps; k++) {
    const root = realTmp("nx-held-root-");
    const c = confineDir(root, ["s"], msg);
    fs.mkdirSync(path.join(c.dir, "task", "a"), { recursive: true });
    fs.writeFileSync(path.join(c.dir, "task", "a", "f"), "ours");
    let at: string | null = null;
    stepped((i) => {
      if (i !== k || at !== null) return;
      const t = removedNow(c.dir);
      if (!t || path.basename(t) === "task") return;
      try {
        fs.renameSync(t, path.join(c.dir, "ours-moved"));
      } catch (e) {
        if (refusedOnWindows(e)) return;
        throw e;
      }
      fs.mkdirSync(t);
      fs.writeFileSync(path.join(t, "theirs"), "theirs");
      at = t;
    }, () => {
      try {
        removeConfined(c, "task", { recursive: true });
      } catch {
        /* a refusal is a fine outcome */
      }
    });
    if (at === null) continue;
    replaced++;
    // A later cleanup of stopped removes must leave it too.
    recoverAsides(c);
    // Never removed: it stays at the aside name, or a put-back moved it to the name.
    if (!fs.existsSync(path.join(at, "theirs")) && !fs.existsSync(path.join(c.dir, "task", "theirs"))) lost.push(k);
  }
  assert.ok(replaced > 0, `${steps} steps`);
  assert.deepEqual(lost, [], `the folder put at the aside name was removed after steps ${lost.join(", ")}`);
});

test("linksBelow (5.5d review 5): a folder swapped for a link during the scan is never read through", () => {
  const plainRoot = realTmp("nx-held-root-");
  const plain = confineDir(plainRoot, ["g"], msg);
  fs.mkdirSync(path.join(plain.dir, "refs", "remotes", "origin"), { recursive: true });
  fs.mkdirSync(path.join(plain.dir, "refs", "heads"), { recursive: true });
  const steps = stepped(() => {}, () => linksBelow(plain, ["refs"]));
  const seen: string[] = [];
  let swaps = 0;
  for (let k = 1; k <= steps; k++) {
    const root = realTmp("nx-held-root-");
    const c = confineDir(root, ["g"], msg);
    fs.mkdirSync(path.join(c.dir, "refs", "remotes", "origin"), { recursive: true });
    fs.mkdirSync(path.join(c.dir, "refs", "heads"), { recursive: true });
    const victim = realTmp("nx-held-victim-");
    // A link inside the victim: a scan reading through the swapped folder would report it.
    fs.symlinkSync(realTmp("nx-held-far-"), path.join(victim, "inside-victim"), "junction");
    let did = false;
    let out: string[] | null = null;
    let readVictim = false;
    // Any listing of the victim's folder, whatever the call returns afterwards (entering it and backing out is the
    // refusal itself; reading it is the defect).
    const realList = nodeFs.readdirSync;
    (nodeFs as { readdirSync: unknown }).readdirSync = function (this: unknown, ...a: unknown[]) {
      try {
        if (a[0] === "." && fs.realpathSync.native(".") === victim) readVictim = true;
      } catch {
        /* the working directory is gone */
      }
      return (realList as (...x: unknown[]) => unknown).apply(this, a);
    };
    syncBuiltinESMExports();
    stepped((i) => {
      if (i !== k || did) return;
      const at = path.join(c.dir, "refs", "remotes");
      try {
        fs.renameSync(at, `${at}.moved`);
        fs.symlinkSync(victim, at, "junction");
        did = true;
      } catch (e) {
        if (!refusedOnWindows(e)) throw e;
      }
    }, () => {
      try {
        out = linksBelow(c, ["refs"]);
      } catch {
        /* a folder changed during the scan: a fine outcome */
      }
    });
    nodeFs.readdirSync = realList;
    syncBuiltinESMExports();
    if (did) swaps++;
    const result = out as string[] | null;
    if (readVictim || (result && result.some((p) => p.includes("inside-victim")))) seen.push(`step ${k}: ${result?.join(", ") ?? "threw"}${readVictim ? " (read the victim)" : ""}`);
  }
  assert.ok(WIN || swaps > 0, "no swap happened");
  assert.deepEqual(seen, []);
});

const noChmod = WIN || process.getuid?.() === 0;

test("removeConfined recursive (5.5d review 7): a removal stopped part-way leaves the rest aside, never back under its name", { skip: noChmod ? "needs a folder the process may not write (POSIX, not root)" : false }, () => {
  const root = realTmp("nx-held-");
  const c = confineDir(root, ["s"], msg);
  fs.mkdirSync(path.join(c.dir, "task", "a"), { recursive: true });
  fs.mkdirSync(path.join(c.dir, "task", "z"), { recursive: true });
  fs.writeFileSync(path.join(c.dir, "task", "a", "f"), "x");
  fs.writeFileSync(path.join(c.dir, "task", "z", "f"), "x");
  // `a` goes first (readdir order is not promised: both are tried), `z` cannot be emptied.
  fs.chmodSync(path.join(c.dir, "task", "z"), 0o500);
  try {
    let thrown: unknown;
    assert.throws(() => {
      try {
        removeConfined(c, "task", { recursive: true });
      } catch (e) {
        thrown = e;
        throw e;
      }
    }, /removed in part/);
    assert.equal(fs.existsSync(path.join(c.dir, "task")), false, "a half-removed folder is back under its name");
    const aside = fs.readdirSync(c.dir).find((n) => n.endsWith(".removing"));
    assert.ok(aside, fs.readdirSync(c.dir).join(", "));
    // 5.5i: the caller is told where the rest is, typed, so it can finish it or name it in its result.
    assert.ok(thrown instanceof RemovedInPart);
    assert.equal(thrown.aside, path.join(c.dir, aside!));
    assert.equal(thrown.removed, path.join(c.dir, "task"));
    assert.equal(isAside(aside!), true);
    assert.equal(isAside("task"), false);
    fs.chmodSync(path.join(c.dir, aside!, "z"), 0o700);
    assert.deepEqual(recoverAsides(c).removed, ["task"]);
    assert.deepEqual(fs.readdirSync(c.dir), []);
  } finally {
    for (const n of fs.readdirSync(c.dir)) {
      try {
        fs.chmodSync(path.join(c.dir, n, "z"), 0o700);
      } catch {
        /* gone */
      }
    }
  }
});

test("removeConfined recursive (5.5d): a refusal before anything went puts the folder back, unless the name was taken", { skip: noChmod ? "needs a folder the process may not write (POSIX, not root)" : false }, () => {
  const root = realTmp("nx-held-");
  const c = confineDir(root, ["s"], msg);
  fs.mkdirSync(path.join(c.dir, "task"));
  fs.writeFileSync(path.join(c.dir, "task", "f"), "x");
  fs.chmodSync(path.join(c.dir, "task"), 0o500);
  try {
    assert.throws(() => removeConfined(c, "task", { recursive: true }));
    assert.equal(fs.readFileSync(path.join(c.dir, "task", "f"), "utf8"), "x");
  } finally {
    fs.chmodSync(path.join(c.dir, "task"), 0o700);
  }
});

test("removeConfined recursive (5.5d): a read-only file below is removed (Windows refuses it until it is writable)", () => {
  const root = realTmp("nx-held-");
  const c = confineDir(root, ["s"], msg);
  fs.mkdirSync(path.join(c.dir, "task", "objects"), { recursive: true });
  fs.writeFileSync(path.join(c.dir, "task", "objects", "ab"), "x");
  fs.chmodSync(path.join(c.dir, "task", "objects", "ab"), 0o444);
  assert.equal(removeConfined(c, "task", { recursive: true }), true);
  assert.deepEqual(fs.readdirSync(c.dir), []);
});

test("removeConfined recursive on Windows (5.5d review 6): a read-only file swapped for a link before the retry keeps the link's target read-only", { skip: WIN ? false : "Windows only: the chmod retry exists there" }, (t) => {
  const root = realTmp("nx-held-");
  // Measured on windows-latest (Node 22.17 and 24, PR #189): libuv's unlink clears the read-only attribute itself, so
  // the refused unlink this retry answers does not happen there. Checked here, not assumed.
  const probe = path.join(root, "probe");
  fs.writeFileSync(probe, "x");
  fs.chmodSync(probe, 0o444);
  try {
    fs.unlinkSync(probe);
    return t.skip("this Windows removes a read-only file with unlink itself (libuv): the chmod retry is never reached");
  } catch {
    fs.chmodSync(probe, 0o666);
    fs.unlinkSync(probe);
  }
  const c = confineDir(root, ["s"], msg);
  fs.mkdirSync(path.join(c.dir, "task"));
  fs.writeFileSync(path.join(c.dir, "task", "ro"), "x");
  fs.chmodSync(path.join(c.dir, "task", "ro"), 0o444);
  const far = path.join(realTmp("nx-held-far-"), "theirs");
  fs.writeFileSync(far, "theirs");
  fs.chmodSync(far, 0o444);
  // The swap at exactly the refused unlink: the file goes (made writable by the test) and a link to `far` takes its name.
  const real = nodeFs.unlinkSync;
  let swapped = "no" as "yes" | "no-symlink" | "no";
  (nodeFs as { unlinkSync: unknown }).unlinkSync = function (this: unknown, p: fs.PathLike) {
    try {
      return real.call(this, p);
    } catch (e) {
      if (swapped === "no" && String(p) === "ro" && (e as NodeJS.ErrnoException).code === "EPERM") {
        real.call(this, (fs.chmodSync("ro", 0o666), "ro"));
        try {
          fs.symlinkSync(far, "ro", "file");
          swapped = "yes";
        } catch {
          swapped = "no-symlink";
        }
      }
      throw e;
    }
  };
  syncBuiltinESMExports();
  try {
    try {
      removeConfined(c, "task", { recursive: true });
    } catch {
      /* a refusal is a fine outcome */
    }
  } finally {
    nodeFs.unlinkSync = real;
    syncBuiltinESMExports();
  }
  if (swapped === "no-symlink") return t.skip("file links need a privilege this runner does not have");
  assert.equal(swapped, "yes", "the refused unlink was never reached");
  assert.equal(fs.statSync(far).mode & 0o200, 0, "the link's target was made writable");
});

test("removeConfined recursive (5.5g 2): an emptied folder swapped for a link between its check and its rmdir leaves the link's target", () => {
  const root = realTmp("nx-held-");
  const c = confineDir(root, ["s"], msg);
  fs.mkdirSync(path.join(c.dir, "task", "empty"), { recursive: true });
  fs.writeFileSync(path.join(c.dir, "task", "empty", "f"), "ours");
  // The worst target for an rmdir: an empty folder, which an rmdir through the link would take.
  const victim = path.join(realTmp("nx-held-victim-"), "keep");
  fs.mkdirSync(victim);
  const real = nodeFs.rmdirSync;
  let swapped = "no" as "yes" | "no-link" | "no";
  (nodeFs as { rmdirSync: unknown }).rmdirSync = function (this: unknown, p: fs.PathLike, ...rest: unknown[]) {
    // Right after the walk checked `empty` is the folder it emptied, right before its rmdir by that name.
    if (swapped === "no" && String(p) === "empty") {
      fs.renameSync("empty", "empty.moved");
      try {
        fs.symlinkSync(victim, "empty", "junction");
        swapped = "yes";
      } catch {
        swapped = "no-link";
      }
    }
    return (real as (...a: unknown[]) => unknown).call(this, p, ...rest);
  };
  syncBuiltinESMExports();
  try {
    try {
      removeConfined(c, "task", { recursive: true });
    } catch {
      /* a refusal is a fine outcome */
    }
  } finally {
    nodeFs.rmdirSync = real;
    syncBuiltinESMExports();
  }
  assert.equal(swapped, "yes", "the rmdir of the emptied folder was never reached");
  assert.ok(fs.lstatSync(victim).isDirectory(), "the link's target was removed");
});

test("removeConfined recursive on Windows (5.5g 3): a read-only file swapped for a link after its re-check is never made writable", { skip: WIN ? false : "Windows only: the chmod retry exists there" }, (t) => {
  const root = realTmp("nx-held-");
  const probe = path.join(root, "probe");
  fs.writeFileSync(probe, "x");
  fs.chmodSync(probe, 0o444);
  try {
    fs.unlinkSync(probe);
    return t.skip("this Windows removes a read-only file with unlink itself (libuv): the chmod retry is never reached");
  } catch {
    fs.chmodSync(probe, 0o666);
    fs.unlinkSync(probe);
  }
  const c = confineDir(root, ["s"], msg);
  fs.mkdirSync(path.join(c.dir, "task"));
  fs.writeFileSync(path.join(c.dir, "task", "ro"), "x");
  fs.chmodSync(path.join(c.dir, "task", "ro"), 0o444);
  const far = path.join(realTmp("nx-held-far-"), "theirs");
  fs.writeFileSync(far, "theirs");
  fs.chmodSync(far, 0o444);
  // The swap right after the retry's re-check (the second lstat of `ro`), before the file is made writable.
  const real = nodeFs.lstatSync;
  let looks = 0;
  let swapped = "no" as "yes" | "no-symlink" | "no";
  (nodeFs as { lstatSync: unknown }).lstatSync = function (this: unknown, p: fs.PathLike, ...rest: unknown[]) {
    const out = (real as (...a: unknown[]) => unknown).call(this, p, ...rest);
    if (swapped === "no" && String(p) === "ro" && ++looks === 2) {
      fs.chmodSync("ro", 0o666);
      fs.unlinkSync("ro");
      try {
        fs.symlinkSync(far, "ro", "file");
        swapped = "yes";
      } catch {
        swapped = "no-symlink";
      }
    }
    return out;
  };
  syncBuiltinESMExports();
  try {
    try {
      removeConfined(c, "task", { recursive: true });
    } catch {
      /* a refusal is a fine outcome */
    }
  } finally {
    (nodeFs as { lstatSync: unknown }).lstatSync = real;
    syncBuiltinESMExports();
  }
  if (swapped === "no-symlink") return t.skip("file links need a privilege this runner does not have");
  assert.equal(swapped, "yes", "the retry's re-check was never reached");
  assert.equal(fs.statSync(far).mode & 0o200, 0, "the link's target was made writable");
});

test("recoverAsides (5.5d review 4): a removing entry whose tag records another inode is never removed", () => {
  const root = realTmp("nx-held-");
  const c = confineDir(root, ["s"], msg);
  const gone = spawnSync(process.execPath, ["-e", ""]).pid!;
  const planted = path.join(c.dir, `.d.${gone}-0123456789abcdef.removing`);
  fs.mkdirSync(planted);
  fs.writeFileSync(path.join(planted, "f"), "theirs");
  const r = recoverAsides(c);
  assert.deepEqual(r.removed, []);
  assert.deepEqual(r.failed, [path.basename(planted)]);
  assert.equal(fs.readFileSync(path.join(planted, "f"), "utf8"), "theirs");
});

test("recoverAsides (5.5l): a stopped rename put back while the folder is swapped for a link after any step renames, links or unlinks nothing behind it", () => {
  const gone = spawnSync(process.execPath, ["-e", ""]).pid!;
  // One stopped rename of each kind putBack handles: a file (hard link back), a folder (rename back), a link (a new
  // link back, POSIX), and an aside of an aside (unwound over two passes). The victim carries entries under the same
  // aside names, and nothing under the names they go back to, so a put-back acting by path would show there.
  const file = `.f.${gone}-0123456789abcdef.aside`;
  const dir = `.d.${gone}-0123456789abcdef.aside`;
  const link = `.l.${gone}-0123456789abcdef.aside`;
  const inner = `.n.${gone}-0123456789abcdef.aside`;
  const outer = `.${inner}.${gone}-fedcba9876543210.aside`;
  const r = transientSweep((s) => {
    fs.writeFileSync(path.join(s, file), "ours");
    fs.mkdirSync(path.join(s, dir));
    fs.writeFileSync(path.join(s, dir, "inside"), "ours");
    if (!WIN) fs.symlinkSync("target", path.join(s, link));
    fs.writeFileSync(path.join(s, outer), "ours twice");
  }, (c) => {
    recoverAsides(c);
  }, (v) => {
    fs.writeFileSync(path.join(v, file), "theirs");
    fs.mkdirSync(path.join(v, dir));
    fs.writeFileSync(path.join(v, dir, "inside"), "theirs");
    fs.writeFileSync(path.join(v, link), "theirs");
    fs.writeFileSync(path.join(v, outer), "theirs twice");
    fs.writeFileSync(path.join(v, inner), "theirs inner");
  });
  assert.ok(r.steps >= 10, `${r.steps} steps`);
  // On Windows a swap during a pass is refused (the held folder cannot be renamed); the swaps before a pass and
  // between two passes still happen there and are looked at the same way.
  assert.ok(r.swapped > 0 && (WIN || r.swapped === r.steps + 1), `${r.swapped} of ${r.steps + 1} swaps happened`);
  assert.deepEqual(r.seen, []);
});

test("recoverAsides (5.5l): an aside entry swapped right after it was looked at is never put back in its place", () => {
  const gone = spawnSync(process.execPath, ["-e", ""]).pid!;
  const kinds: Array<[string, (p: string, who: string) => void]> = [
    ["folder", (p, who) => {
      fs.mkdirSync(p);
      fs.writeFileSync(path.join(p, "inside"), who);
    }],
    ["file", (p, who) => fs.writeFileSync(p, who)],
  ];
  if (!WIN) kinds.push(["link", (p, who) => fs.symlinkSync(who, p)]);
  const wrong: string[] = [];
  for (const [kind, make] of kinds) {
    const c = confineDir(realTmp("nx-held-root-"), ["s"], msg);
    const aside = `.e.${gone}-0123456789abcdef.aside`;
    make(path.join(c.dir, aside), "ours");
    // Right after the first look at the aside entry, another entry of the same kind takes its name.
    const real = nodeFs.lstatSync;
    let swapped = false;
    (nodeFs as { lstatSync: unknown }).lstatSync = function (this: unknown, ...a: Parameters<typeof fs.lstatSync>) {
      const out = real.apply(this, a);
      if (!swapped && path.basename(String(a[0])) === aside) {
        swapped = true;
        nodeFs.renameSync(path.join(c.dir, aside), path.join(c.dir, "ours-moved"));
        make(path.join(c.dir, aside), "theirs");
      }
      return out;
    } as typeof fs.lstatSync;
    syncBuiltinESMExports();
    let r: ReturnType<typeof recoverAsides>;
    try {
      r = recoverAsides(c);
    } finally {
      (nodeFs as { lstatSync: unknown }).lstatSync = real;
      syncBuiltinESMExports();
    }
    assert.ok(swapped, `${kind}: the aside entry was never looked at`);
    const at = path.join(c.dir, "e");
    let back: string | null = null;
    try {
      back = kind === "folder" ? fs.readFileSync(path.join(at, "inside"), "utf8") : kind === "file" ? fs.readFileSync(at, "utf8") : fs.readlinkSync(at);
    } catch {
      /* nothing went back under e */
    }
    if (back === "theirs") wrong.push(`${kind}: the entry put at the aside name went back under e`);
    // The other entry stays at the aside name, reported kept; the one moved away is left as it is.
    const p = path.join(c.dir, aside);
    const atAside = kind === "folder" ? fs.readFileSync(path.join(p, "inside"), "utf8") : kind === "file" ? fs.readFileSync(p, "utf8") : fs.readlinkSync(p);
    assert.equal(atAside, "theirs", `${kind}: the entry at the aside name`);
    assert.deepEqual(r.kept, [aside], `${kind}: ${JSON.stringify(r)}`);
    assert.ok(fs.lstatSync(path.join(c.dir, "ours-moved")), `${kind}: the entry moved away`);
  }
  assert.deepEqual(wrong, []);
});

test("inConfined (5.5d review 7): a hold inside a hold that cannot get back to the outer one stops it", () => {
  const outerRoot = realTmp("nx-held-");
  const outer = confineDir(outerRoot, ["o"], msg);
  const inner = confineDir(realTmp("nx-held-"), ["i"], msg);
  const victim = realTmp("nx-held-victim-");
  let after = false;
  const run = () =>
    inConfined(outer, () => {
      inConfined(inner, () => {
        fs.renameSync(outer.dir, `${outer.dir}.moved`);
        fs.symlinkSync(victim, outer.dir, "junction");
      });
      after = true;
      fs.writeFileSync("x", "y");
    });
  if (process.platform === "linux") {
    // Linux returns to the outer folder by its descriptor wherever it was moved: the outer hold goes on there.
    run();
    assert.equal(fs.readFileSync(path.join(`${outer.dir}.moved`, "x"), "utf8"), "y");
  } else {
    assert.throws(run, /changed while a folder was held inside it/);
    assert.equal(after, false);
  }
  assert.deepEqual(fs.readdirSync(victim), []);
});

test("linksBelow (5.5d review 8): a folder already scanned and swapped for a link before the scan ends is refused", () => {
  const mk = (d: string) => {
    for (const p of ["objects/ab", "refs/heads", "logs/refs"]) fs.mkdirSync(path.join(d, ...p.split("/")), { recursive: true });
  };
  const plainRoot = realTmp("nx-held-root-");
  const plain = confineDir(plainRoot, ["g"], msg);
  mk(plain.dir);
  // The step of the scan's last look at `objects`: a swap after it is the moment before git starts that ADR-012 trusts.
  let lastArg: unknown = null;
  let finalLook = 0;
  const realLstat = nodeFs.lstatSync;
  (nodeFs as { lstatSync: unknown }).lstatSync = function (this: unknown, ...a: unknown[]) {
    lastArg = a[0];
    return (realLstat as (...x: unknown[]) => unknown).apply(this, a);
  };
  syncBuiltinESMExports();
  let steps: number;
  try {
    steps = stepped((i) => {
      if (lastArg === "objects") finalLook = i;
    }, () => linksBelow(plain, ["objects", "refs", "logs"]));
  } finally {
    (nodeFs as { lstatSync: unknown }).lstatSync = realLstat;
    syncBuiltinESMExports();
  }
  assert.ok(finalLook > 0);
  const missed: number[] = [];
  let swaps = 0;
  for (let k = 1; k <= steps; k++) {
    const root = realTmp("nx-held-root-");
    const c = confineDir(root, ["g"], msg);
    mk(c.dir);
    const victim = realTmp("nx-held-victim-");
    let did = false;
    let out: string[] | null = null;
    stepped((i) => {
      if (i !== k || did) return;
      const at = path.join(c.dir, "objects");
      try {
        fs.renameSync(at, `${at}.moved`);
        fs.symlinkSync(victim, at, "junction");
        did = true;
      } catch (e) {
        if (!refusedOnWindows(e)) throw e;
      }
    }, () => {
      try {
        out = linksBelow(c, ["objects", "refs", "logs"]);
      } catch {
        out = null;
      }
    });
    if (!did) continue;
    swaps++;
    const result = out as string[] | null;
    // Returned clean while `objects` is a link: missed.
    if (result && !result.includes("objects") && k < finalLook) missed.push(k);
  }
  assert.ok(WIN || swaps > 0, "no swap happened");
  assert.deepEqual(missed, [], `a clean answer with objects swapped after steps ${missed.join(", ")} (its last look: step ${finalLook} of ${steps})`);
});

test("removeConfined recursive (5.5d review 10): a file whose name is not UTF-8 is removed; a folder so named stops the walk", { skip: process.platform === "linux" ? false : "only Linux file systems take names that are not UTF-8" }, () => {
  const root = realTmp("nx-held-");
  const c = confineDir(root, ["s"], msg);
  const raw = Buffer.from([0x66, 0xff, 0x66]);
  fs.mkdirSync(path.join(c.dir, "task"));
  fs.writeFileSync(Buffer.concat([Buffer.from(path.join(c.dir, "task") + path.sep), raw]), "x");
  // A sibling spelled like the decoded name: never acted on in place of the raw one.
  fs.writeFileSync(path.join(c.dir, "task", raw.toString("utf8")), "sibling");
  assert.equal(removeConfined(c, "task", { recursive: true }), true);
  assert.deepEqual(fs.readdirSync(c.dir), []);
  fs.mkdirSync(path.join(c.dir, "task2"));
  fs.mkdirSync(Buffer.concat([Buffer.from(path.join(c.dir, "task2") + path.sep), raw]));
  assert.throws(() => removeConfined(c, "task2", { recursive: true }), /not UTF-8/);
});
