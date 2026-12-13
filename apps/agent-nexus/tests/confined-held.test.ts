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

import { appendConfined, asideConfined, confineDir, inConfined, removeConfined, renameConfined, writeConfined, type ConfinedDir } from "../src/plain-dir.js";

const nodeFs = createRequire(import.meta.url)("node:fs") as typeof fs;
const realTmp = (prefix: string) => fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
const msg = (d: string) => `${d} is a link`;
const WIN = process.platform === "win32";

const WATCHED = ["lstatSync", "statSync", "mkdirSync", "rmdirSync", "readdirSync", "readFileSync", "writeFileSync", "openSync", "fstatSync", "writeSync", "ftruncateSync", "closeSync", "rmSync", "renameSync", "unlinkSync", "linkSync"] as const;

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
      } else out.push(`${rel}=${fs.readFileSync(p, "utf8")}`);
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
      if (filesBelow(t) < 4) inside++;
      try {
        fs.renameSync(path.join(t, "a"), path.join(t, "a.moved"));
        fs.symlinkSync(victim, path.join(t, "a"), "junction");
        did = true;
      } catch (e) {
        if (!refusedOnWindows(e)) throw e;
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
  assert.ok(WIN || swapped > 0, "no swap happened");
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
