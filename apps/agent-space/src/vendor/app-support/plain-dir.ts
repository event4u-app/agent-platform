// Generated from packages/app-support by its bin/vendor.mjs. Do not edit; change the package and re-run.
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

/**
 * Makes `dir` when missing (mode 0o700; Windows ignores the mode); refuses a symlink,
 * junction or non-folder at `dir` itself. Only `dir` is checked, not its parents:
 * the caller confines those. Its parent must exist.
 * Two processes may make it at once: the one whose mkdir loses looks again and
 * applies the same checks to what the other one made.
 */
export function makePlainDir(dir: string, symlinkMessage: string): void {
  for (let attempt = 0; ; attempt++) {
    let st: fs.Stats | undefined;
    try {
      st = fs.lstatSync(dir);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
    }
    if (st?.isSymbolicLink()) throw new Error(symlinkMessage);
    if (st && !st.isDirectory()) throw new Error(`${dir} is not a folder`);
    if (st) return;
    try {
      fs.mkdirSync(dir, { mode: 0o700 });
      return;
    } catch (e) {
      // Bounded: something keeps appearing and vanishing there, which is not a race to wait out.
      if ((e as NodeJS.ErrnoException).code !== "EEXIST" || attempt >= 2) throw e;
    }
  }
}

/** A folder below a real root, checked to contain no link; `stillConfined` checks it again. */
export interface ConfinedDir {
  /** The real root followed by plain names: what a fresh realpath of it must return. */
  readonly dir: string;
  readonly message: string;
  readonly dev: bigint;
  readonly ino: bigint;
}

/**
 * `<root>/<parts…>`, every part made a plain folder (`makePlainDir`) below the
 * root's real path. The check holds only for the moment it ran: Node has no
 * openat, so a parent renamed away and replaced by a link afterwards redirects
 * any later path-based write. `writeConfined` checks again around its own write.
 */
export function confineDir(root: string, parts: readonly string[], message: (dir: string, realRoot: string) => string): ConfinedDir {
  fs.mkdirSync(root, { recursive: true, mode: 0o700 });
  const real = fs.realpathSync.native(root);
  let dir = real;
  for (const part of parts) {
    if (!part || part !== path.basename(part) || part === "." || part === "..") throw new Error(`${JSON.stringify(part)} is not a plain folder name`);
    dir = path.join(dir, part);
    makePlainDir(dir, message(dir, real));
  }
  const st = fs.lstatSync(dir, { bigint: true });
  return { dir, message: message(dir, real), dev: st.dev, ino: st.ino };
}

/**
 * The folder is still the one checked, reached through no link: its real path
 * is the path it was made under (a link or junction anywhere above it changes
 * that; Windows 8.3 names are expanded by the native realpath, and the names
 * here are the long ones) and it is the same folder (device and inode).
 */
export function stillConfined(c: ConfinedDir): boolean {
  try {
    if (fs.realpathSync.native(c.dir) !== c.dir) return false;
    const st = fs.lstatSync(c.dir, { bigint: true });
    return st.isDirectory() && st.dev === c.dev && st.ino === c.ino;
  } catch {
    return false;
  }
}

/**
 * Runs `fn` with `c` held as the process's working directory, checked to be the folder `c` names (device and inode)
 * after the change; the working directory goes back afterwards, also when `fn` throws. Inside, a plain name
 * (`"x"`, never a path with a separator) acts in the held folder: on macOS and Linux the working directory is held by
 * the kernel, so a call by a plain name is `mkdirat` / `openat` / `renameat` on it, and a folder (or an ancestor)
 * swapped for a link meanwhile redirects nothing; a child process started without a `cwd` inherits the held folder.
 * On Windows Node resolves a plain name against the working directory's path, and the held folder is an open handle
 * that makes Windows refuse to rename it or a folder above it, so the swap cannot happen while `fn` runs
 * (environment-repository 5.5, `tests/confined-held.test.ts` measures both).
 *
 * `fn` must be synchronous and is the only code that may use a relative path while it runs: the working directory is
 * the process's, so anything else reading it then (an asynchronous fs call given a relative path, a worker thread)
 * would act in `c`. Code using this module passes absolute paths everywhere else. A worker thread cannot change the
 * working directory and gets Node's error.
 *
 * The way back (environment-repository 5.5d): the earlier working directory is left as a folder of known identity
 * (device and inode). On Linux it is held open meanwhile and returned to through `/proc/self/fd`, so the process ends in
 * that folder wherever it was moved and whatever was put at its path. Elsewhere Node has no fchdir (macOS refuses a
 * chdir into `/dev/fd/N`, measured), so it goes back by the path and checks the identity: when the path now reaches
 * another folder (the earlier one swapped for a link while `fn` ran), the working directory becomes the file system's
 * root instead, never the folder behind the link.
 */
export function inConfined<T>(c: ConfinedDir, fn: () => T, changed?: () => Error): T {
  const back = leftFolder();
  // A hold inside a hold returns to a folder the outer one still acts in by plain names: failing to get back there must
  // stop the outer one, never let it go on in the file system's root (5.5d review).
  const nested = holdDepth > 0;
  holdDepth++;
  let threw = true;
  try {
    process.chdir(c.dir);
    const here = fs.lstatSync(".", { bigint: true });
    if (!here.isDirectory() || here.dev !== c.dev || here.ino !== c.ino) throw changed ? changed() : new Error(`${c.message} (the folder changed before it was held; nothing was done)`);
    const out = fn();
    threw = false;
    return out;
  } finally {
    holdDepth--;
    const back_ = returnTo(back);
    if (!back_ && nested && !threw) throw new Error(`${back?.path ?? "the held folder"} changed while a folder was held inside it; nothing more is done there`);
  }
}

/** How many holds are open now (`inConfined` inside `inConfined`). */
let holdDepth = 0;

/** The working directory as it is left: its path, its identity, and on Linux an open descriptor of it; null when it was removed. */
interface LeftFolder {
  readonly path: string;
  readonly dev: bigint;
  readonly ino: bigint;
  readonly fd: number | null;
}

function leftFolder(): LeftFolder | null {
  let at: string;
  let st: fs.BigIntStats;
  try {
    at = process.cwd();
    st = fs.statSync(".", { bigint: true });
  } catch {
    // The working directory was removed: there is nothing to go back to, and the home folder is where it ends up.
    return null;
  }
  let fd: number | null = null;
  if (process.platform === "linux") {
    try {
      fd = fs.openSync(".", fs.constants.O_RDONLY | (fs.constants.O_DIRECTORY ?? 0));
      const f = fs.fstatSync(fd, { bigint: true });
      if (f.dev !== st.dev || f.ino !== st.ino) throw new Error("another folder");
    } catch {
      if (fd !== null) {
        try {
          fs.closeSync(fd);
        } catch {
          /* closed already */
        }
      }
      fd = null;
    }
  }
  return { path: at, dev: st.dev, ino: st.ino, fd };
}

/** True when the working directory is now the folder `id` names. */
function hereIs(id: { dev: bigint; ino: bigint }): boolean {
  try {
    const st = fs.statSync(".", { bigint: true });
    return st.dev === id.dev && st.ino === id.ino;
  } catch {
    return false;
  }
}

/** Back to the folder left; false when it was not reached (the working directory is then the file system's root). */
function returnTo(back: LeftFolder | null): boolean {
  if (back === null) {
    try {
      process.chdir(os.homedir());
    } catch {
      process.chdir(path.parse(os.homedir()).root);
    }
    return true;
  }
  try {
    if (back.fd !== null) {
      try {
        process.chdir(`/proc/self/fd/${back.fd}`);
        if (hereIs(back)) return true;
      } catch {
        /* no /proc here: by the path below */
      }
    }
    try {
      process.chdir(back.path);
      if (hereIs(back)) return true;
    } catch {
      /* gone: the root below */
    }
    // The path reaches another folder now, or none: never that one.
    process.chdir(path.parse(back.path).root);
    return false;
  } finally {
    if (back.fd !== null) {
      try {
        fs.closeSync(back.fd);
      } catch {
        /* closed already */
      }
    }
  }
}

const NOFOLLOW = fs.constants.O_NOFOLLOW ?? 0;

function plainName(n: string, what = "name"): void {
  if (!n || n !== path.basename(n) || n === "." || n === "..") throw new Error(`${JSON.stringify(n)} is not a plain ${what}`);
}

/** What a confined write stores: bytes, or the bytes of a regular file reached through no link at its own name. */
export type ConfinedData = string | Uint8Array | { readonly copyOf: string };

export interface WriteConfinedOptions {
  tmpName?: string;
  /** Called inside the held folder (`inConfined`) with the temp file's and the file's plain names. */
  rename?: (tmp: string, file: string) => void;
  /**
   * Create `<c.dir>/<name>` itself (O_CREAT|O_EXCL): anything already there, a
   * planted link included, fails with EEXIST and is left alone. No temp file and
   * no rename, so `tmpName` and `rename` do not apply.
   */
  exclusive?: boolean;
  /** The file's mode instead of 0600, set on the descriptor before a byte is written (ignored on Windows). */
  mode?: number;
}

/** `src` open for reading: a regular file, the one `lstat` saw at its name (a link there is refused). */
function openSource(src: string): { fd: number; size: bigint } {
  const st = fs.lstatSync(src, { bigint: true });
  if (st.isSymbolicLink()) throw new Error(`${src} is a link; it is not copied`);
  if (!st.isFile()) throw new Error(`${src} is not a file; it is not copied`);
  const fd = fs.openSync(src, fs.constants.O_RDONLY | NOFOLLOW);
  try {
    const f = fs.fstatSync(fd, { bigint: true });
    if (!f.isFile() || f.dev !== st.dev || f.ino !== st.ino) throw new Error(`${src} changed while it was opened; it is not copied`);
    return { fd, size: f.size };
  } catch (e) {
    fs.closeSync(fd);
    throw e;
  }
}

/** Copies the open source into `fd` from offset 0; throws when the source's size moved meanwhile. */
function copyInto(fd: number, src: { fd: number; size: bigint }, name: string): number {
  const buf = Buffer.allocUnsafe(1 << 20);
  let pos = 0;
  for (;;) {
    const n = fs.readSync(src.fd, buf, 0, buf.length, pos);
    if (n === 0) break;
    for (let off = 0; off < n; ) off += fs.writeSync(fd, buf, off, n - off, pos + off);
    pos += n;
  }
  if (BigInt(pos) !== src.size || fs.fstatSync(src.fd, { bigint: true }).size !== src.size) throw new Error(`the source of ${name} changed while it was copied; nothing was stored`);
  return pos;
}

function writeInto(c: ConfinedDir, name: string, data: ConfinedData, opts: WriteConfinedOptions): { file: string; bytes: number } {
  plainName(name);
  if (opts.tmpName !== undefined) plainName(opts.tmpName);
  // Plain names, used inside the held folder (`inConfined`); `file` names the result for the caller.
  const file = name;
  const target = opts.exclusive ? file : opts.tmpName ?? `.${name}.${crypto.randomBytes(8).toString("hex")}.tmp`;
  const moved = () => new Error(`${c.message} (the folder changed while it was written; nothing was stored)`);
  const src = typeof data === "object" && !(data instanceof Uint8Array) ? openSource(data.copyOf) : null;
  try {
    const bytes = inConfined(c, () => writeHeld(c, file, target, data, opts, src, moved), moved);
    return { file: path.join(c.dir, name), bytes };
  } finally {
    if (src) fs.closeSync(src.fd);
  }
}

/** The write itself, in the held folder `c`: `file` and `target` are plain names. Returns the bytes written. */
function writeHeld(c: ConfinedDir, file: string, target: string, data: ConfinedData, opts: WriteConfinedOptions, src: { fd: number; size: bigint } | null, moved: () => Error): number {
  const fd = fs.openSync(target, fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_WRONLY | NOFOLLOW, 0o600);
  let mine: fs.BigIntStats;
  try {
    mine = fs.fstatSync(fd, { bigint: true });
  } catch (e) {
    // Nothing written: the empty file stays, the descriptor does not.
    fs.closeSync(fd);
    throw e;
  }
  const ours = (p: string): boolean => {
    try {
      const st = fs.lstatSync(p, { bigint: true });
      return st.isFile() && st.dev === mine.dev && st.ino === mine.ino;
    } catch {
      return false;
    }
  };
  let stored = false;
  try {
    if (!stillConfined(c) || !ours(target)) throw moved();
    if (opts.mode !== undefined && process.platform !== "win32") fs.fchmodSync(fd, opts.mode);
    let bytes: number;
    if (src) bytes = copyInto(fd, src, file);
    else {
      fs.writeFileSync(fd, data as string | Uint8Array);
      bytes = typeof data === "string" ? Buffer.byteLength(data) : (data as Uint8Array).byteLength;
    }
    if (!stillConfined(c) || !ours(target)) throw moved();
    if (!opts.exclusive) {
      (opts.rename ?? fs.renameSync)(target, file);
      // Only the folder: a reader may already have taken the published file (the bridge renames it to `.taken`),
      // and failing then would truncate a message someone is reading.
      if (!stillConfined(c)) throw moved();
    }
    stored = true;
    return bytes;
  } finally {
    try {
      if (!stored) {
        try {
          fs.ftruncateSync(fd, 0);
        } catch {
          /* the bytes go with the file below */
        }
        for (const p of new Set([target, file])) if (ours(p)) fs.rmSync(p, { force: true });
      }
    } catch {
      /* the cleanup failing must not hide why the write failed, nor keep the descriptor */
    } finally {
      fs.closeSync(fd);
    }
  }
}

/**
 * Writes `data` to `<c.dir>/<name>` through a new temp file (O_CREAT|O_EXCL,
 * O_NOFOLLOW where the OS has it, 0600) and a rename, which replaces a link
 * planted at the name instead of writing through it; `exclusive` creates the
 * name itself instead. The folder is checked again after the file exists and
 * before a byte goes into it, before the rename and after it: when a parent
 * was swapped for a link meanwhile, the bytes are truncated away, the file this
 * call made is removed wherever it ended up (matched by device and inode, so
 * never someone else's), and it throws. After the rename only the folder is
 * checked: a reader may already have taken the file under another name.
 * Every step acts by a plain name inside `c` held as the working directory
 * (`inConfined`), so a folder swapped for a link at any moment gets no temp file
 * and no byte behind it, not even for a moment; the folder checks then find the
 * moved folder and the file is taken back there. `rename` is called inside the
 * hold with the two plain names. `{ copyOf }` copies a regular file (never read
 * through a link at its name), checked to keep its size while it is copied.
 * Returns the written path.
 */
export function writeConfined(c: ConfinedDir, name: string, data: ConfinedData, opts: WriteConfinedOptions = {}): string {
  return writeInto(c, name, data, opts).file;
}

/**
 * The open file `fd` is, right now, a plain file with one name, and that name is
 * an entry of the checked folder (matched by device and inode), and the folder is
 * still the checked one after the listing.
 */
function keptInFolder(c: ConfinedDir, fd: number): boolean {
  try {
    const f = fs.fstatSync(fd, { bigint: true });
    if (!f.isFile() || f.nlink !== 1n) return false;
    // Called inside the held folder: "." and plain names.
    const found = fs.readdirSync(".").some((n) => {
      try {
        const st = fs.lstatSync(n, { bigint: true });
        return st.isFile() && st.dev === f.dev && st.ino === f.ino;
      } catch {
        return false;
      }
    });
    return found && stillConfined(c);
  } catch {
    return false;
  }
}

/**
 * Appends `data` to `<c.dir>/<name>`, made 0600 when missing. A link at the
 * name is refused (O_NOFOLLOW where the OS has it, and the entry at the name
 * must be the opened file), and so is a file with a second hard link, whose
 * other name may be anywhere. The folder is checked before the open and around
 * the write; when it moved meanwhile, the bytes of this call are cut off again
 * (a file this call made is emptied and removed) and it throws. When only the
 * name moved, to another name inside the same checked folder (a reader claimed
 * the file by renaming it), the bytes stay where they are and the append counts
 * as stored; the file renamed out of the folder, or removed, is treated as a moved
 * folder. Remaining window: a taker that renames the file after the check before
 * the write and reads it whole before that one write lands loses this line,
 * which is reported stored; a taker reading exactly the size it saw refuses a
 * file that grows during its read. The folder listing that finds the file can
 * be outdated by the time the append returns: a taker that removes or moves the
 * file out right after the listing gets the same "reported stored" outcome.
 * Every step acts by the plain name inside `c` held as the working directory
 * (`inConfined`): a folder swapped for a link at any moment gets no file behind
 * it, not even for a moment. Returns the path.
 */
export function appendConfined(c: ConfinedDir, name: string, data: string | Uint8Array): string {
  plainName(name);
  const moved = () => new Error(`${c.message} (the folder changed while it was appended to; nothing was stored)`);
  if (!stillConfined(c)) throw moved();
  // Every step by the plain name inside the held folder: a folder swapped for a link meanwhile gets no file behind it.
  inConfined(c, () => appendHeld(c, name, data, moved), moved);
  return path.join(c.dir, name);
}

/** The append itself, in the held folder `c`; `file` is the plain name. */
function appendHeld(c: ConfinedDir, file: string, data: string | Uint8Array, moved: () => Error): void {
  const linked = () => new Error(`${path.join(c.dir, file)} is a link (or a second name of a file elsewhere); nothing is appended through it`);
  let created = true;
  let fd: number;
  // Windows opens an O_APPEND descriptor append-only, and the truncate that takes this call's bytes back then fails:
  // there the bytes are written at the size seen after the open instead (one writer at a time, as below).
  const APPEND = process.platform === "win32" ? 0 : fs.constants.O_APPEND;
  try {
    fd = fs.openSync(file, fs.constants.O_WRONLY | APPEND | fs.constants.O_CREAT | fs.constants.O_EXCL | NOFOLLOW, 0o600);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
    created = false;
    try {
      fd = fs.openSync(file, fs.constants.O_WRONLY | APPEND | NOFOLLOW);
    } catch (e2) {
      const code = (e2 as NodeJS.ErrnoException).code;
      if (code === "ELOOP" || code === "EMLINK") throw linked();
      throw e2;
    }
  }
  let ok = false;
  let mine: fs.BigIntStats | undefined;
  const ours = (): boolean => {
    try {
      const st = fs.lstatSync(file, { bigint: true });
      return !!mine && st.isFile() && st.dev === mine.dev && st.ino === mine.ino;
    } catch {
      return false;
    }
  };
  const buf = typeof data === "string" ? Buffer.from(data) : data;
  let before = -1n;
  try {
    mine = fs.fstatSync(fd, { bigint: true });
    if (!mine.isFile() || mine.nlink !== 1n || !ours()) throw linked();
    if (!stillConfined(c)) throw moved();
    before = mine.size;
    for (let off = 0; off < buf.byteLength; ) off += fs.writeSync(fd, buf, off, buf.byteLength - off, APPEND ? null : Number(before) + off);
    if (!stillConfined(c)) throw moved();
    // The name moved but the file is still the only name of itself inside the checked folder: someone took it there
    // (a re-arm renames the held file before it reads it). The bytes stay in the file the taker holds and the line
    // counts as stored. Cutting them out would lose a line the taker reads later; writing it again under the name
    // would store it twice whenever the taker reads after this write, which is the usual order.
    if (!ours() && !keptInFolder(c, fd)) throw moved();
    ok = true;
  } finally {
    try {
      if (!ok && before >= 0n) {
        // Only this call's bytes: when someone else appended meanwhile, the file is left as it is.
        // (A writer appending between this size check and the truncate loses its bytes too; the
        // stores using this append from one process at a time.)
        if (fs.fstatSync(fd, { bigint: true }).size === before + BigInt(buf.byteLength)) fs.ftruncateSync(fd, Number(before));
      }
      if (!ok && created && ours() && fs.fstatSync(fd).size === 0) fs.rmSync(file, { force: true });
    } catch {
      /* nothing more can be taken back; the original error stands */
    } finally {
      fs.closeSync(fd);
    }
  }
}

/** What the second step of a call does with the entry it moved aside; it names the aside entry's last part. */
export type AsideStep = "aside" | "removing" | "unlinking";

/**
 * Moves the entry `<c.dir>/<name>` to a fresh random name in the same folder and
 * returns that path once it is known to hold the entry that was checked: the
 * entry seen at `name` (device and inode), in the folder still the checked one.
 * Null when the folder stopped being the checked one: whatever was moved through
 * a link is moved back under its name, and nothing else happens. Throws what
 * the rename throws (ENOENT for a missing name), nothing moved then.
 *
 * Every step acts by plain names inside `c` held as the working directory
 * (`inConfined`, environment-repository 5.5): a folder swapped for a link at any
 * moment has nothing moved behind it, not even for a moment (agent-nexus's
 * tests/confined-held.test.ts looks after every step). A descriptor of the folder
 * cannot be handed to a Node call that acts by name; the held working directory is
 * the one folder such calls resolve against. The returned path is for a caller
 * outside the hold; `renameConfined` and `removeConfined` take their second step
 * inside the same hold.
 *
 * The price: a rename or remove is two steps, not one. The random name is
 * `.<name>.<pid>-<tag>.<step>`, so a process that stops between the two steps
 * leaves an entry `recoverAsides` can finish: `step` says what the call was going
 * to do (`aside`: rename it on, `removing`: remove it, `unlinking`: remove it
 * unless it is a folder).
 */
export function asideConfined(c: ConfinedDir, name: string, step: AsideStep = "aside"): string | null {
  plainName(name);
  if (!stillConfined(c)) return null;
  const aside = heldOrNull(c, () => asideHeld(c, name, step)?.name ?? null);
  return aside === null ? null : path.join(c.dir, aside);
}

/**
 * A recursive `removeConfined` that stopped after part of the folder went: the name is free, the rest is under `aside`
 * until `recoverAsides` on the same folder finishes it. A caller that does not run `recoverAsides` there names `aside`
 * in its result (environment-repository 5.5i).
 */
export class RemovedInPart extends Error {
  readonly removed: string;
  readonly aside: string;
  constructor(removed: string, aside: string, why: string) {
    super(`${removed} was removed in part (${why}); the rest is under ${aside} until it is cleaned up`);
    this.removed = removed;
    this.aside = aside;
  }
}

/** True for an aside name a two-step rename or remove uses (`.<name>.<pid>-<tag>.<step>`): never a name of its own. */
export function isAside(entry: string): boolean {
  return parseAside(entry) !== null;
}

/** An entry's identity as a caller checked it (device and inode): the entry a remove may act on, nothing put at the name since. */
export interface EntryIdentity {
  readonly dev: bigint;
  readonly ino: bigint;
}

/** `fn` inside the held folder `c` (`inConfined`); null when `c` changed before it was held. */
function heldOrNull<T>(c: ConfinedDir, fn: () => T | null): T | null {
  const changed = new Error("changed");
  try {
    return inConfined(c, fn, () => changed);
  } catch (e) {
    if (e === changed) return null;
    throw e;
  }
}

/** `asideConfined`'s two checks and one rename, in the held folder `c`: plain names in, the aside's plain name out. */
function asideHeld(c: ConfinedDir, name: string, step: AsideStep, expect?: EntryIdentity): { name: string; id: EntryIdentity } | null {
  const seen = fs.lstatSync(name, { bigint: true });
  if (expect && (seen.dev !== expect.dev || seen.ino !== expect.ino)) throw new Error(`${path.join(c.dir, name)} is not the entry that was checked; nothing was ${step === "aside" ? "renamed" : "removed"}`);
  const aside = `.${name}.${process.pid}-${asideTag(seen)}.${step}`;
  fs.renameSync(name, aside);
  let now: fs.BigIntStats | null = null;
  try {
    now = fs.lstatSync(aside, { bigint: true });
  } catch {
    /* gone from the held folder meanwhile: nothing to put back */
  }
  if (now && now.dev === seen.dev && now.ino === seen.ino && stillConfined(c)) return { name: aside, id: { dev: seen.dev, ino: seen.ino } };
  // Whatever is at the aside name goes back: when the name was swapped right before the rename it is that other entry,
  // which must never stay under a name `recoverAsides` would remove.
  if (now) {
    try {
      fs.renameSync(aside, name);
    } catch {
      /* the name was taken meanwhile; the entry stays under the aside name, for recoverAsides */
    }
  }
  return null;
}

const ASIDE = /^\.(.+)\.(\d+)-([0-9a-f]{16})\.(aside|removing|unlinking)$/;

/**
 * An aside name's tag: 8 random hex digits, then the low 32 bits of the moved entry's inode, so a stopped remove is
 * finished by `recoverAsides` only on the entry it moved (5.5d review): another one at that name since is left.
 */
function asideTag(seen: { ino: bigint }): string {
  return `${crypto.randomBytes(4).toString("hex")}${(seen.ino & 0xffffffffn).toString(16).padStart(8, "0")}`;
}

/**
 * True when `entry` is an aside name (`.<name>.<pid>-<tag>.<step>`) whose tag records the inode of the entry seen as
 * `st`: for a caller finishing a stopped remove of its own (5.5d review). An entry left by an earlier version, whose
 * tag recorded nothing, does not fit and is left.
 */
export function asideFits(entry: string, st: { ino: bigint }): boolean {
  const a = parseAside(entry);
  return !!a && tagFits(a.tag, st);
}

/** True when the entry seen as `st` is the one an aside name's tag recorded. */
function tagFits(tag: string, st: { ino: bigint }): boolean {
  return tag.slice(8) === (st.ino & 0xffffffffn).toString(16).padStart(8, "0");
}

/** An aside entry's parts; null for any other name. */
function parseAside(entry: string): { name: string; pid: number; tag: string; step: AsideStep } | null {
  const m = ASIDE.exec(entry);
  if (!m || m[1] === "." || m[1] === "..") return null;
  return { name: m[1], pid: Number(m[2]), tag: m[3]!, step: m[4] as AsideStep };
}

/**
 * No running call can still be using an aside entry of `pid`: it is this
 * process (every call here is synchronous, so none of its own is between its
 * steps while another runs) or a process that is gone. Liveness is the local
 * pid space: a folder shared with another host or container sees its pids as
 * gone, and a pid reused by an unrelated process keeps its entries until that
 * process ends.
 */
function noCallOf(pid: number): boolean {
  if (pid === process.pid) return true;
  try {
    process.kill(pid, 0);
    return false;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "ESRCH";
  }
}

/**
 * The name a stranded rename's aside entry (`.<name>.<pid>-<tag>.aside`, its
 * process gone or the caller's own) belongs back under, unwrapped through every
 * aside layer a stopped rename of an aside entry added. Null for any other entry,
 * for an aside a live process holds, and for a stopped remove's entry, which
 * `recoverAsides` removes instead.
 */
export function strandedAside(entry: string): string | null {
  const outer = parseAside(entry);
  if (!outer || outer.step !== "aside" || !noCallOf(outer.pid)) return null;
  let name = outer.name;
  for (let inner = parseAside(name); inner?.step === "aside"; inner = parseAside(name)) name = inner.name;
  return name;
}

export interface Recovered {
  /** Names an entry went back under. */
  restored: string[];
  /** Aside entries left as they are: their name is taken by another entry. */
  kept: string[];
  /** Names whose stopped remove was finished. */
  removed: string[];
  /** Aside entries that could not be put back or removed; they stay, the next sweep tries again. */
  failed: string[];
}

/**
 * Finishes what a rename or remove left when its process stopped between its two
 * steps (`asideConfined`), for every aside entry of the folder no running call
 * holds: a stopped remove is done (a `unlinking` entry that is a folder is put back
 * instead), a stopped rename's entry goes back under its name, which turns that
 * stop into one before the call began. A name taken meanwhile is never
 * overwritten: the aside entry stays and is returned in `kept`, for the caller to
 * report or to read under that name. Nothing is put back by a rename that could
 * replace an entry: a file goes back by a hard link (a file made at the name fails
 * it) and the removal of the aside name; where the file system has no hard
 * links it stays aside and is reported in `failed`. A link goes back by a new
 * link made at the name (on Windows by a rename after the name was seen free); a
 * folder by a rename after the name was seen free, which can replace only an
 * empty folder made there in that moment. Both names holding one file is a put-back stopped halfway, or one
 * another sweep is doing right now: the aside name is removed. A file linked
 * back that is not the file seen (the aside name swapped meanwhile) is unlinked
 * again and kept. Up to four passes, so an aside of an aside unwinds too. Each
 * pass runs inside `c` held as the working directory (`inConfined`,
 * environment-repository 5.5l): the listing and every step on an entry are by
 * plain names, so a folder swapped for a link during a pass has nothing renamed,
 * linked or unlinked behind it, and the aside entry is checked to be the entry
 * looked at (device and inode) right before each step that acts on it.
 */
export function recoverAsides(c: ConfinedDir): Recovered {
  const out: Recovered = { restored: [], kept: [], removed: [], failed: [] };
  for (let pass = 0; pass < 4; pass++) {
    // What stays is what the last pass left: an entry kept in one pass may find its name freed by the next.
    out.kept = [];
    out.failed = [];
    if (!stillConfined(c)) break;
    const again = heldOrNull(c, () => recoverPass(c, out));
    // Another pass only when one may help: something went back (it may be an aside itself, or free a kept name).
    if (!again || (out.kept.length === 0 && !out.restored.some((n) => parseAside(n)))) break;
  }
  return out;
}

/** One pass of `recoverAsides`, inside `c` held: plain names only. True when something went back. */
function recoverPass(c: ConfinedDir, out: Recovered): boolean {
  let names: string[];
  try {
    names = fs.readdirSync(".").sort();
  } catch {
    return false;
  }
  let again = false;
  for (const entry of names) {
    const a = parseAside(entry);
    if (!a || !noCallOf(a.pid)) continue;
    try {
      const st = fs.lstatSync(entry, { bigint: true });
      if (a.step === "removing" || (a.step === "unlinking" && !st.isDirectory())) {
        // Only the entry the stopped remove moved there (its tag records its inode); anything else stays.
        if (!tagFits(a.tag, st)) {
          out.failed.push(entry);
          continue;
        }
        // A folder's entries one held folder at a time (5.5d).
        if (a.step === "removing") removeTreeHeldTop(c, entry, { removed: false }, { dev: st.dev, ino: st.ino });
        else if (sameEntry(entry, st)) fs.rmSync(entry, { force: true });
        else {
          out.failed.push(entry);
          continue;
        }
        out.removed.push(a.name);
        continue;
      }
      const put = putBack(entry, a.name, st);
      if (put === "kept") out.kept.push(entry);
      else {
        out.restored.push(a.name);
        again = true;
      }
    } catch {
      out.failed.push(entry);
    }
  }
  return again;
}

const code = (e: unknown) => (e as NodeJS.ErrnoException).code;

/** The entry at plain name `at` is the one seen as `st` (device and inode); false when it is gone or another. */
function sameEntry(at: string, st: { dev: bigint; ino: bigint }): boolean {
  try {
    const now = fs.lstatSync(at, { bigint: true });
    return now.dev === st.dev && now.ino === st.ino;
  } catch {
    return false;
  }
}

/** Removes the aside name `aside` only while it still is the entry seen as `st`; anything put there since stays. */
function unlinkIfSame(aside: string, st: { dev: bigint; ino: bigint }): void {
  if (!sameEntry(aside, st)) return;
  try {
    fs.unlinkSync(aside);
  } catch (e) {
    if (code(e) !== "ENOENT") throw e;
  }
}

/**
 * Puts the aside entry `aside` (seen as `st`) back under `name` without replacing anything there. Both are plain names
 * in the folder held by the caller (`recoverPass`); every step that acts on `aside` first checks it still is `st`.
 */
function putBack(aside: string, name: string, st: fs.BigIntStats): "restored" | "kept" {
  const there = (): fs.BigIntStats | null => {
    try {
      return fs.lstatSync(name, { bigint: true });
    } catch (e) {
      if (code(e) === "ENOENT") return null;
      throw e;
    }
  };
  const same = (s: fs.BigIntStats | null) => !!s && s.dev === st.dev && s.ino === st.ino;
  const now = there();
  if (same(now)) {
    unlinkIfSame(aside, st);
    return "restored";
  }
  if (now) return "kept";
  if (!sameEntry(aside, st)) return "kept";
  if (st.isFile()) {
    try {
      fs.linkSync(aside, name);
    } catch (e) {
      if (code(e) === "EEXIST") {
        if (!same(there())) return "kept";
        unlinkIfSame(aside, st);
        return "restored";
      }
      // No hard links here (exFAT on Windows says EISDIR, others EPERM / ENOTSUP / EXDEV): the entry stays aside
      // and is reported failed. A copy would leave two files with the same content after a stop, a rename could
      // replace what was made at the name meanwhile.
      throw e;
    }
    const linked = there();
    if (!same(linked)) {
      // macOS link() follows a link: the aside name was swapped for one after it was seen. The new name is undone
      // only while it still is the file that link reached; anything else made there meanwhile stays.
      let reached: fs.BigIntStats | null = null;
      try {
        reached = fs.statSync(aside, { bigint: true });
      } catch {
        /* nothing reachable through it any more */
      }
      if (linked && reached && linked.dev === reached.dev && linked.ino === reached.ino) {
        try {
          fs.unlinkSync(name);
        } catch (e) {
          if (code(e) !== "ENOENT") throw e;
        }
      }
      return "kept";
    }
    unlinkIfSame(aside, st);
    return "restored";
  }
  if (st.isSymbolicLink() && process.platform !== "win32") {
    const target = fs.readlinkSync(aside);
    if (!sameEntry(aside, st)) return "kept";
    try {
      fs.symlinkSync(target, name);
    } catch (e) {
      if (code(e) === "EEXIST") return "kept";
      throw e;
    }
    unlinkIfSame(aside, st);
    return "restored";
  }
  // A folder: a rename after the name was seen free. A rename never replaces a folder with content (and on Windows
  // no folder at all), nor, for a folder, a file; only an empty folder made at the name in that moment is replaced,
  // which holds nothing. A link on Windows (Node cannot tell a junction's type from its target here): the same
  // rename, and a file made at the name in that moment is replaced.
  if (there() || !sameEntry(aside, st)) return "kept";
  try {
    fs.renameSync(aside, name);
  } catch (e) {
    if (code(e) === "EEXIST" || code(e) === "EPERM" || code(e) === "ENOTEMPTY") return "kept";
    throw e;
  }
  return "restored";
}

/**
 * Renames `<c.dir>/<from>` to `<c.dir>/<to>` (a link at `to` is replaced, not
 * followed), through the aside rename, both renames by plain names in the held
 * folder (`inConfined`): a folder swapped for a link during the call leaves the
 * link's target as it was at every moment. The folder is checked again after
 * the last rename. Returns the new path. `expect` is the entry's identity as the
 * caller checked it (environment-repository 5.5r): anything else at `from` (put
 * there since) is left where it is and it throws, nothing renamed.
 */
export function renameConfined(c: ConfinedDir, from: string, to: string, opts: { expect?: EntryIdentity } = {}): string {
  plainName(from);
  plainName(to);
  const before = () => new Error(`${c.message} (the folder changed before ${from} was renamed; nothing was renamed)`);
  const done = heldOrNull(c, () => {
    const moved = asideHeld(c, from, "aside", opts.expect);
    if (moved === null) return null;
    const aside = moved.name;
    try {
      fs.renameSync(aside, to);
    } catch (e) {
      // Refused at `to` (a folder with content there, a busy name on Windows): the entry goes back under `from`, only
      // while nothing took `from` meanwhile and the aside name still holds the entry moved there (5.5r review).
      if (!lexistsHere(from) && sameHere(aside, moved.id)) {
        try {
          fs.renameSync(aside, from);
        } catch {
          /* the entry stays under the aside name, for `recoverAsides` */
        }
      }
      throw e;
    }
    return true;
  });
  if (done === null) throw before();
  if (!stillConfined(c)) throw new Error(`${c.message} (the folder changed while ${from} was renamed)`);
  return path.join(c.dir, to);
}

/**
 * Removes `<c.dir>/<name>` (a link there is removed, never followed; `recursive`
 * for a folder; `emptyFolder` for a folder only while it is empty), through the
 * aside rename, every step by a plain name in the held folder (`inConfined`): a
 * folder swapped for a link during the call has nothing removed or moved behind
 * it. A missing name is not an error. When the folder is no longer the one checked
 * nothing is removed and it returns false. A recursive remove walks the entries
 * below one folder at a time, each held as the working directory and checked to
 * be the folder seen (device and inode) before anything in it is removed
 * (`removeTreeHeld`, environment-repository 5.5d): a folder below the removed one
 * swapped for a link at any moment is removed as a link, never followed or entered.
 * `expect` is the entry's identity as the caller checked it: anything else at the
 * name (put there since) is left and it throws. A stop before the remove leaves an
 * entry `recoverAsides` removes (`removing` for a recursive remove; `unlinking`
 * otherwise, which a folder survives, as it survives this call). A remove refused
 * before anything was removed puts the entry back under its name, unless something
 * took the name meanwhile; one that removed part of a folder leaves the rest under
 * its aside name for `recoverAsides` and throws saying so, never a half-removed
 * folder back under its name.
 */
export function removeConfined(c: ConfinedDir, name: string, opts: { recursive?: boolean; emptyFolder?: boolean; expect?: EntryIdentity } = {}): boolean {
  plainName(name);
  if (!stillConfined(c)) return false;
  const done = heldOrNull(c, () => {
    let moved: { name: string; id: EntryIdentity } | null;
    try {
      moved = asideHeld(c, name, opts.recursive ? "removing" : "unlinking", opts.expect);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return stillConfined(c);
      throw e;
    }
    if (moved === null) return false;
    const aside = moved.name;
    const walk: Walk = { removed: false };
    try {
      if (opts.emptyFolder && !opts.recursive) fs.rmdirSync(aside);
      else if (opts.recursive) removeTreeHeldTop(c, aside, walk, moved.id);
      else fs.rmSync(aside, { force: true });
    } catch (e) {
      // After the walk lost its place a plain name acts nowhere known; after part of the folder went, putting it back
      // would show a half-removed folder under its name: in both cases the rest stays aside, for `recoverAsides`.
      if (e instanceof LostHold) throw e;
      if (walk.removed) throw new RemovedInPart(path.join(c.dir, name), path.join(c.dir, aside), (e as Error).message);
      // Refused before anything went (a folder without `recursive`, a folder that is not empty for `emptyFolder`, a busy
      // file on Windows): the entry goes back under its name, unless something took the name meanwhile, and only while
      // the aside name still holds the entry moved there (another folder put at it is never moved).
      if (!lexistsHere(name) && sameHere(aside, moved.id)) {
        try {
          fs.renameSync(aside, name);
        } catch {
          /* the entry stays under the aside name, for `recoverAsides` */
        }
      }
      throw e;
    }
    return true;
  });
  return done ?? false;
}

/**
 * Every link among the entries of the folder `c` and anywhere below its subfolders `below` (plain relative names, `/`
 * between parts), as relative paths; [] when there is none. Each folder is entered by its plain name from the held one
 * above and checked to be the folder `lstat` saw before its entries are read (`enterHeld`), so a folder swapped for a
 * link during the scan is never read through: the scan throws instead. For a folder a program opens by name after it
 * starts (a git directory's `objects` and `refs`, environment-repository 5.5d): a link there would take its writes
 * behind the link. A check of the moment it runs; call it in the same hold that starts the program. Throws when `c`
 * changed before it was held, or a folder changed during the scan.
 */
export function linksBelow(c: ConfinedDir, below: readonly string[]): string[] {
  for (const b of below) for (const part of b.split("/")) plainName(part, "folder name");
  return inConfined(c, () => {
    const found: string[] = [];
    const top = levelOf(c);
    const lstatHere = (n: string | Buffer): fs.BigIntStats | null => {
      try {
        return fs.lstatSync(n, { bigint: true });
      } catch (e) {
        if (gone(e)) return null;
        throw e;
      }
    };
    // Every folder entered, and every head of `below` seen missing: looked at again when the scan ends (5.5d review),
    // so a folder swapped for a link behind the scan refuses too.
    const entered: { rel: string; dev: bigint; ino: bigint }[] = [];
    const missing: string[] = [];
    /** Every entry of the held level `at` (shown as `rel`): links noted, folders entered and scanned the same way. */
    const scanAll = (at: Level, rel: string): void => {
      for (const raw of fs.readdirSync(".", { encoding: "buffer" }).sort(Buffer.compare)) {
        const n = raw.toString("utf8");
        const exact = Buffer.from(n, "utf8").equals(raw);
        const st = exact ? lstatHere(n) : lstatHere(raw);
        if (!st) continue;
        const p = rel ? `${rel}/${n}` : n;
        if (st.isSymbolicLink()) found.push(p);
        else if (st.isDirectory()) {
          if (!exact) throw new Error(`${path.join(at.path, n)} is a folder whose name is not UTF-8; it cannot be scanned held`);
          entered.push({ rel: p, dev: st.dev, ino: st.ino });
          inside(at, n, st, () => scanAll(current, p));
        }
      }
    };
    // The level entered last (set by `inside`), where the next scan starts.
    let current: Level = top;
    const inside = (at: Level, n: string, st: fs.BigIntStats, fn: () => void): void => {
      const sub = enterHeld(at, n, st);
      const was = current;
      current = sub;
      try {
        try {
          fn();
        } finally {
          backTo(at, true);
        }
      } finally {
        current = was;
        closeLevel(sub);
      }
    };
    try {
      for (const raw of fs.readdirSync(".", { encoding: "buffer" }).sort(Buffer.compare)) if (lstatHere(raw)?.isSymbolicLink()) found.push(raw.toString("utf8"));
      for (const b of below) {
        const parts = b.split("/");
        // Down each part, held: a link on the way is noted once and never entered.
        const down = (at: Level, i: number, rel: string): void => {
          const n = parts[i]!;
          const st = lstatHere(n);
          const p = rel ? `${rel}/${n}` : n;
          if (!st) {
            missing.push(p);
            return;
          }
          if (st.isSymbolicLink()) {
            if (!found.includes(p)) found.push(p);
            return;
          }
          if (!st.isDirectory()) return;
          entered.push({ rel: p, dev: st.dev, ino: st.ino });
          inside(at, n, st, () => (i + 1 < parts.length ? down(current, i + 1, p) : scanAll(current, p)));
        };
        down(top, 0, "");
      }
      // Each folder again, parents first, from the held top: still the folder entered, still no link on the way.
      for (const e of entered.sort((a, b) => a.rel.split("/").length - b.rel.split("/").length)) {
        const now = lstatHere(e.rel);
        if (!now || now.isSymbolicLink() || now.dev !== e.dev || now.ino !== e.ino) throw new Error(`${path.join(c.dir, ...e.rel.split("/"))} changed during the scan`);
      }
      for (const m of missing) if (lstatHere(m)) throw new Error(`${path.join(c.dir, ...m.split("/"))} appeared during the scan`);
    } finally {
      closeLevel(top);
    }
    return found;
  });
}

/** The walk of `removeTreeHeld` could not get back to a folder it held: nothing more is done by a plain name. */
class LostHold extends Error {}

/** One folder of a held walk: its path (for messages and the way back), its identity, and on Linux an open descriptor. */
interface Level {
  readonly path: string;
  readonly dev: bigint;
  readonly ino: bigint;
  fd: number | null;
}

/** The held working directory `c` as the top level of a walk. */
function levelOf(c: ConfinedDir): Level {
  return { path: c.dir, dev: c.dev, ino: c.ino, fd: openHere() };
}

/** On Linux a descriptor of the working directory, for the way back through `/proc/self/fd`; null elsewhere. */
function openHere(): number | null {
  if (process.platform !== "linux") return null;
  try {
    return fs.openSync(".", fs.constants.O_RDONLY | (fs.constants.O_DIRECTORY ?? 0));
  } catch {
    return null;
  }
}

function closeLevel(l: Level): void {
  if (l.fd === null) return;
  try {
    fs.closeSync(l.fd);
  } catch {
    /* closed already */
  }
  l.fd = null;
}

/**
 * Makes `to` the working directory again and checks it is: from a child by `..` (the kernel's parent of the held
 * folder), then by its descriptor on Linux, then by its path. LostHold when none reaches it (it was moved, or its path
 * now reaches another folder): the working directory is then somewhere unknown, and the walk stops.
 */
function backTo(to: Level, fromChild: boolean): void {
  if (fromChild) {
    try {
      process.chdir("..");
      if (hereIs(to)) return;
    } catch {
      /* the next way */
    }
  }
  if (to.fd !== null) {
    try {
      process.chdir(`/proc/self/fd/${to.fd}`);
      if (hereIs(to)) return;
    } catch {
      /* the next way */
    }
  }
  try {
    process.chdir(to.path);
    if (hereIs(to)) return;
  } catch {
    /* lost */
  }
  throw new LostHold(`${to.path} moved while a folder below it was removed; the removal stopped there`);
}

const gone = (e: unknown) => code(e) === "ENOENT";

/** What a walk did so far: whether anything was removed, so a failure after that is never undone into its name. */
interface Walk {
  removed: boolean;
}

/** True when the plain name `n` of the working directory is the entry `id` names (device and inode; never followed). */
function sameHere(n: string, id: EntryIdentity): boolean {
  try {
    const st = fs.lstatSync(n, { bigint: true });
    return st.dev === id.dev && st.ino === id.ino;
  } catch {
    return false;
  }
}

/** True when an entry is at the plain name `n` of the working directory (a link counts; never followed). */
function lexistsHere(n: string): boolean {
  try {
    fs.lstatSync(n);
    return true;
  } catch {
    return false;
  }
}

/**
 * Enters the folder `name` of the held level `at` (seen as `st`) by its plain name and checks the working directory is
 * that folder; a link put at the name in between is entered at most, never acted in: the walk goes back to `at` and
 * throws. Returns the entered level (on Linux with an open descriptor, for the way back).
 */
function enterHeld(at: Level, name: string, st: { dev: bigint; ino: bigint }): Level {
  const sub: Level = { path: path.join(at.path, name), dev: st.dev, ino: st.ino, fd: null };
  process.chdir(name);
  if (!hereIs(sub)) {
    backTo(at, false);
    throw new Error(`${sub.path} changed (a link at its name is never entered); nothing more was done there`);
  }
  sub.fd = openHere();
  return sub;
}

/** Removes the non-folder `name` of the held working directory, seen as `st`: a file, or a link (never followed). */
function unlinkHeld(name: string | Buffer, st: fs.BigIntStats, walk: Walk): void {
  try {
    fs.unlinkSync(name);
    walk.removed = true;
  } catch (e) {
    if (gone(e)) return;
    if (process.platform !== "win32") throw e;
    const c = code(e);
    // A junction or a link to a folder: removed itself, never followed.
    if (st.isSymbolicLink() && (c === "EPERM" || c === "EISDIR")) {
      fs.rmdirSync(name);
      walk.removed = true;
      return;
    }
    // A read-only file (git's objects are): writable first, as Node's own remove does on Windows. Only while the name
    // is still the plain file seen: a link put there since would have its target changed.
    if (c === "EPERM" || c === "EACCES") {
      const now = fs.lstatSync(name, { bigint: true });
      if (!st.isFile() || now.isSymbolicLink() || !now.isFile() || now.dev !== st.dev || now.ino !== st.ino) throw e;
      // Made writable through a descriptor checked to be that file, never by the name (environment-repository 5.5g 3):
      // a link or another file put at the name after the check is opened at most, its target never changed.
      const fd = fs.openSync(name, "r");
      try {
        const f = fs.fstatSync(fd, { bigint: true });
        if (!f.isFile() || f.dev !== st.dev || f.ino !== st.ino) throw e;
        fs.fchmodSync(fd, 0o666);
      } finally {
        fs.closeSync(fd);
      }
      fs.unlinkSync(name);
      walk.removed = true;
      return;
    }
    throw e;
  }
}

/**
 * Removes the entry `name` of the held working directory `at` and, for a folder, everything below it: the folder is
 * entered by its plain name and checked to be the folder `lstat` saw (`enterHeld`), its entries removed the same way,
 * the walk goes back to `at` (checked), and the then empty folder is removed by its plain name after it was seen to be
 * the same folder still. `expect` is the identity the entry must have (the one a caller checked); anything else at the
 * name is left and it throws. Every remove is by a plain name in a held folder, so a folder anywhere below swapped for a
 * link has nothing removed behind the link (environment-repository 5.5d). A name gone meanwhile is not an error.
 */
function removeTreeHeld(at: Level, raw: string | Buffer, walk: Walk, expect?: EntryIdentity): void {
  // A name read from the folder keeps its bytes (a Linux name need not be UTF-8): files and links are removed by them;
  // process.chdir takes only a string, so a folder whose name does not survive one is never entered, and the walk stops.
  const name = typeof raw === "string" ? raw : raw.toString("utf8");
  const exact = typeof raw === "string" || Buffer.from(name, "utf8").equals(raw);
  let st: fs.BigIntStats;
  try {
    st = fs.lstatSync(exact ? name : raw, { bigint: true });
  } catch (e) {
    if (gone(e)) return;
    throw e;
  }
  if (expect && (st.dev !== expect.dev || st.ino !== expect.ino)) throw new Error(`${path.join(at.path, name)} is not the entry that was checked; nothing was removed there`);
  if (!st.isDirectory()) return unlinkHeld(exact ? name : raw, st, walk);
  if (!exact) throw new Error(`${path.join(at.path, name)} is a folder whose name is not UTF-8, which a held walk cannot enter; the removal stopped there`);
  const sub = enterHeld(at, name, st);
  try {
    try {
      for (const n of fs.readdirSync(".", { encoding: "buffer" })) removeTreeHeld(sub, n, walk);
    } finally {
      // Back after a failure too; failing to get back (LostHold) wins, as nothing more may be done by a plain name then.
      backTo(at, true);
    }
  } finally {
    closeLevel(sub);
  }
  let now: fs.BigIntStats;
  try {
    now = fs.lstatSync(name, { bigint: true });
  } catch (e) {
    if (gone(e)) return;
    throw e;
  }
  if (!now.isDirectory() || now.dev !== st.dev || now.ino !== st.ino) throw new Error(`${sub.path} changed while it was removed; the removal stopped there`);
  try {
    fs.rmdirSync(name);
    walk.removed = true;
  } catch (e) {
    if (!gone(e)) throw e;
  }
}

/**
 * Removes `<c.dir>/<name>` and, for a folder, everything below it, by the held walk (`removeTreeHeld`), with no aside
 * rename of its own: for a caller that moved the entry to a name of its own already. `expect` is the identity the entry
 * must have. False when `c` changed before it was held; throws what the walk throws (nothing put back).
 */
export function removeHeldTree(c: ConfinedDir, name: string, expect?: EntryIdentity): boolean {
  plainName(name);
  return heldOrNull(c, () => {
    removeTreeHeldTop(c, name, { removed: false }, expect);
    return true;
  }) ?? false;
}

/** `removeTreeHeld` from the held folder `c`, with its level's descriptor closed afterwards. */
function removeTreeHeldTop(c: ConfinedDir, name: string, walk: Walk, expect?: EntryIdentity): void {
  const top = levelOf(c);
  try {
    removeTreeHeld(top, name, walk, expect);
  } finally {
    closeLevel(top);
  }
}

export interface ConfineBelowOptions {
  /** The last part must be made by this call: a folder already at its name is refused (EEXIST), never taken. */
  fresh?: boolean;
}

/**
 * `<c.dir>/<parts…>`, every part made a plain folder, after `c` was checked to
 * be still the folder it was. As `confineDir`, but rooted at a checked folder
 * instead of a real path read fresh, so a swapped parent stops it.
 *
 * Each part is made and looked at by its plain name inside its parent held
 * (`inConfined`, environment-repository 5.5s): a parent swapped meanwhile gets
 * no folder made in it. A part this call made is taken only while it is empty
 * when looked at, so a folder put at the name between the make and the look is
 * refused, never written into (one put there empty is indistinguishable from the
 * one made and holds nothing of anyone's). `fresh`: the last part must be one this
 * call made.
 */
export function confineBelow(c: ConfinedDir, parts: readonly string[], message: (dir: string, realRoot: string) => string, opts: ConfineBelowOptions = {}): ConfinedDir {
  const moved = () => new Error(`${c.message} (the folder changed before a folder was made below it)`);
  for (const part of parts) plainName(part, "folder name");
  if (!stillConfined(c)) throw moved();
  let cur: ConfinedDir = c;
  parts.forEach((part, i) => {
    const dir = path.join(cur.dir, part);
    const msg = message(dir, c.dir);
    const last = i === parts.length - 1;
    const st = inConfined(cur, () => madeHere(part, dir, msg, !!opts.fresh && last), moved);
    const sub: ConfinedDir = { dir, message: msg, dev: st.dev, ino: st.ino };
    if (st.made && !inConfined(sub, () => fs.readdirSync(".").length === 0, moved)) {
      throw new Error(`${dir} was replaced right after it was made (it is not empty); nothing was written into it`);
    }
    cur = sub;
  });
  if (!stillConfined(c) || !stillConfined(cur)) throw moved();
  return cur;
}

/** `name` made a plain folder in the held folder (or the one there taken, unless `fresh`), with its identity and whether this call made it. */
function madeHere(name: string, dir: string, symlinkMessage: string, fresh: boolean): { dev: bigint; ino: bigint; made: boolean } {
  for (let attempt = 0; ; attempt++) {
    let made = false;
    try {
      fs.mkdirSync(name, { mode: 0o700 });
      made = true;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
      if (fresh) throw Object.assign(new Error(`${dir} is taken; a folder of this call's own was expected there`), { code: "EEXIST" });
    }
    let st: fs.BigIntStats;
    try {
      st = fs.lstatSync(name, { bigint: true });
    } catch (e) {
      // Gone between the make and the look: bounded, as something appearing and vanishing there is no race to wait out.
      if ((e as NodeJS.ErrnoException).code === "ENOENT" && attempt < 2) continue;
      throw e;
    }
    if (st.isSymbolicLink()) throw new Error(symlinkMessage);
    if (!st.isDirectory()) throw new Error(`${dir} is not a folder`);
    return { dev: st.dev, ino: st.ino, made };
  }
}

export interface CopyTreeOptions {
  /** A link in the source: refused (the default) or left out. Never followed. */
  links?: "refuse" | "skip";
  /** The refusal for a destination folder that is a link; default names the folder and `c.message`. */
  message?: (dir: string, realRoot: string) => string;
  /** Files are created exclusively (EEXIST when the name is taken) instead of replaced. */
  exclusive?: boolean;
  /** A file with an execute bit is copied 0700 instead of 0600 (scripts stay runnable; ignored on Windows). */
  keepExecutable?: boolean;
}

/**
 * Copies `src` (a file, or a folder with everything below it) to
 * `<c.dir>/<name>`: folders through `confineBelow`, files through
 * `writeConfined` with `{ copyOf }`. Sockets, FIFOs and devices are left out.
 * Returns the bytes copied.
 */
export function copyTreeConfined(c: ConfinedDir, name: string, src: string, opts: CopyTreeOptions = {}): number {
  plainName(name);
  const st = fs.lstatSync(src);
  if (st.isSymbolicLink()) {
    if (opts.links === "skip") return 0;
    throw new Error(`${src} is a link; it is not copied`);
  }
  if (st.isDirectory()) {
    const sub = confineBelow(c, [name], opts.message ?? ((d) => `${d} is a symlink; ${c.message}`));
    let bytes = 0;
    for (const n of fs.readdirSync(src).sort()) bytes += copyTreeConfined(sub, n, path.join(src, n), opts);
    return bytes;
  }
  if (!st.isFile()) return 0;
  const mode = opts.keepExecutable && (st.mode & 0o111) !== 0 ? 0o700 : undefined;
  return writeInto(c, name, { copyOf: src }, { exclusive: opts.exclusive, mode }).bytes;
}
