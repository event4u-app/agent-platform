import * as crypto from "node:crypto";
import * as fs from "node:fs";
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
 * Writes `data` to `<c.dir>/<name>` through a new temp file (O_CREAT|O_EXCL,
 * O_NOFOLLOW where the OS has it, 0600) and a rename, which replaces a link
 * planted at the name instead of writing through it. The folder is checked
 * again after the temp file exists and before a byte goes into it, before the
 * rename and after it: when a parent was swapped for a link meanwhile, the
 * bytes are truncated away, the file this call made is removed wherever it
 * ended up (matched by device and inode, so never someone else's), and it
 * throws. After the rename only the folder is checked: a reader may already
 * have taken the file under another name. Returns the written path.
 */
export function writeConfined(
  c: ConfinedDir,
  name: string,
  data: string | Uint8Array,
  opts: { tmpName?: string; rename?: (tmp: string, file: string) => void } = {},
): string {
  for (const n of [name, opts.tmpName]) {
    if (n !== undefined && (!n || n !== path.basename(n) || n === "." || n === "..")) throw new Error(`${JSON.stringify(n)} is not a plain name`);
  }
  const tmp = path.join(c.dir, opts.tmpName ?? `.${name}.${crypto.randomBytes(8).toString("hex")}.tmp`);
  const file = path.join(c.dir, name);
  const fd = fs.openSync(tmp, fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_WRONLY | (fs.constants.O_NOFOLLOW ?? 0), 0o600);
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
  const moved = () => new Error(`${c.message} (the folder changed while it was written; nothing was stored)`);
  let stored = false;
  try {
    if (!stillConfined(c) || !ours(tmp)) throw moved();
    fs.writeFileSync(fd, data);
    if (!stillConfined(c) || !ours(tmp)) throw moved();
    (opts.rename ?? fs.renameSync)(tmp, file);
    // Only the folder: a reader may already have taken the published file (the bridge renames it to `.taken`),
    // and failing then would truncate a message someone is reading.
    if (!stillConfined(c)) throw moved();
    stored = true;
    return file;
  } finally {
    if (!stored) {
      try {
        fs.ftruncateSync(fd, 0);
      } catch {
        /* the bytes go with the file below */
      }
      for (const p of [tmp, file]) if (ours(p)) fs.rmSync(p, { force: true });
    }
    fs.closeSync(fd);
  }
}
