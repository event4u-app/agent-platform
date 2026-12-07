/**
 * The read half of the file service (road-to-a-project-tree-that-keeps-its-references 1.1):
 * one folder's entries, one entry's facts, one file's bytes. Bounded per call,
 * checked per R4 (./paths.ts). No model, no watcher, no index.
 */

import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";

import { scanText } from "../vendor/secret-guard/index.js";
import { FileRefused, holdsCheckout, isInside, isSecretName, linkTarget, relOf, resolveIn } from "./paths.js";

export type Kind = "file" | "dir" | "link" | "other";
export type GitMark = "modified" | "added" | "deleted" | "renamed" | "untracked" | "conflict";

export interface Entry {
  name: string;
  /** Below the root, `/`-separated. */
  path: string;
  kind: Kind;
  size: number;
  mtimeMs: number;
  /** A dot name. */
  hidden: boolean;
  /** A link: where it leads, and whether that is inside the root (a link out is shown, never followed). */
  link?: { inside: boolean; target: string | null; to: "file" | "dir" | "missing" | "other" };
  /** A folder holding its own `.git`: another checkout, opened as its own root. */
  checkout?: true;
  /** `.env`, a key: read returns no content and search skips it. */
  secret?: true;
  /** With `git`: the file's state, or for a folder that something below it changed. */
  git?: GitMark;
  changes?: true;
  ignored?: true;
}

export interface Listing {
  schema: 1;
  root: string;
  path: string;
  entries: Entry[];
  /** Entries in the folder (all of them, also those past the limit). */
  total: number;
  /** Entries left out by the limit. */
  truncated: number;
  /** Git marks were read (the folder is in a repository and git answered). */
  git: boolean;
}

export const LIST_LIMIT = 2000;
export const LIST_LIMIT_MAX = 50_000;

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

/** Folders first, then natural order ("file2" before "file10"). Pure. */
export function naturalOrder(a: Pick<Entry, "name" | "kind">, b: Pick<Entry, "name" | "kind">): number {
  const da = a.kind === "dir" ? 0 : 1;
  const db = b.kind === "dir" ? 0 : 1;
  return da - db || collator.compare(a.name, b.name) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
}

function kindOf(st: fs.Stats): Kind {
  return st.isSymbolicLink() ? "link" : st.isDirectory() ? "dir" : st.isFile() ? "file" : "other";
}

/** One entry's facts from its lstat. */
export function entryOf(root: string, abs: string, st: fs.Stats): Entry {
  const name = path.basename(abs);
  const e: Entry = { name, path: relOf(root, abs), kind: kindOf(st), size: st.isFile() ? st.size : 0, mtimeMs: Math.round(st.mtimeMs), hidden: name.startsWith(".") };
  if (e.kind === "link") {
    const to = linkTarget(abs);
    const inside = isInside(root, to);
    let toKind: "file" | "dir" | "missing" | "other" = "missing";
    try {
      const t = fs.statSync(abs);
      toKind = t.isDirectory() ? "dir" : t.isFile() ? "file" : "other";
    } catch {
      /* dangling */
    }
    e.link = { inside, target: inside ? relOf(root, to) : null, to: toKind };
  }
  if (e.kind === "dir" && holdsCheckout(abs)) e.checkout = true;
  if (e.kind === "file" && isSecretName(name)) e.secret = true;
  return e;
}

/** The environment for a read-only git call: no inherited GIT_* (GIT_DIR, GIT_INDEX_FILE, GIT_WORK_TREE…) can point it elsewhere. */
export function gitEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(process.env)) if (!/^GIT_/i.test(k)) env[k] = v;
  env.GIT_OPTIONAL_LOCKS = "0";
  return env;
}

/** Git's marks for the names directly in `dir`: one `git status` scoped to the folder. Null when not a repository. */
export function gitMarks(dir: string): Map<string, { git?: GitMark; changes?: true; ignored?: true }> | null {
  const prefix = spawnSync("git", ["-C", dir, "rev-parse", "--show-prefix"], { encoding: "utf8", timeout: 3000, env: gitEnv() });
  if (prefix.status !== 0) return null;
  const pre = prefix.stdout.trim();
  // --no-optional-locks: browsing never refreshes (writes) the index.
  const r = spawnSync("git", ["--no-optional-locks", "-C", dir, "status", "--porcelain=v1", "-z", "--ignored=matching", "--untracked-files=normal", "--", "."], { encoding: "utf8", timeout: 5000, maxBuffer: 32 * 1024 * 1024, env: gitEnv() });
  if (r.status !== 0) return null;
  return parseMarks(r.stdout, pre);
}

/** `git status -z` output → marks per name directly in the folder at `prefix`. Pure. */
export function parseMarks(out: string, prefix: string): Map<string, { git?: GitMark; changes?: true; ignored?: true }> {
  const marks = new Map<string, { git?: GitMark; changes?: true; ignored?: true }>();
  const fields = out.split("\0");
  for (let i = 0; i < fields.length; i++) {
    const f = fields[i];
    if (f.length < 4) continue;
    const xy = f.slice(0, 2);
    const file = f.slice(3);
    if (xy[0] === "R" || xy[0] === "C") i++; // the old name follows
    if (!file.startsWith(prefix)) continue;
    const below = file.slice(prefix.length).replace(/\/$/, "");
    if (!below) continue;
    const [name, ...deeper] = below.split("/");
    const m = marks.get(name) ?? {};
    if (xy === "!!") {
      if (deeper.length === 0) m.ignored = true;
    } else if (deeper.length > 0 || file.endsWith("/")) {
      m.changes = true;
    } else {
      m.git = xy === "??" ? "untracked" : /U/.test(xy) || xy === "AA" || xy === "DD" ? "conflict" : xy.includes("R") ? "renamed" : xy.includes("A") ? "added" : xy.includes("D") ? "deleted" : "modified";
    }
    marks.set(name, m);
  }
  return marks;
}

/** One folder's entries, folders first in natural order, at most `limit`. */
export function list(root: string, rel: string, opts: { limit?: number; git?: boolean } = {}): Listing {
  const r = resolveIn(root, rel, { allowRoot: true, mustExist: true });
  const dir = r.real;
  if (!fs.statSync(dir).isDirectory()) throw new FileRefused("not-dir", `${r.rel || "."} is not a folder`);
  const limit = Math.max(1, Math.min(opts.limit ?? LIST_LIMIT, LIST_LIMIT_MAX));
  // Ordered by the directory entry's own type, so only the entries returned pay an lstat.
  const dirents = fs.readdirSync(dir, { withFileTypes: true }).filter((d) => d.name !== ".git"); // never listed: A3
  dirents.sort((a, b) => naturalOrder({ name: a.name, kind: a.isDirectory() ? "dir" : "file" }, { name: b.name, kind: b.isDirectory() ? "dir" : "file" }));
  const entries: Entry[] = [];
  for (const d of dirents) {
    if (entries.length >= limit) break;
    let st: fs.Stats;
    try {
      st = fs.lstatSync(path.join(dir, d.name));
    } catch {
      continue; // gone meanwhile
    }
    entries.push(entryOf(root, path.join(r.abs, d.name), st));
  }
  const marks = opts.git ? gitMarks(dir) : null;
  if (marks) for (const e of entries) Object.assign(e, marks.get(e.name) ?? {});
  return { schema: 1, root, path: r.rel, entries, total: dirents.length, truncated: Math.max(0, dirents.length - entries.length), git: marks !== null };
}

export interface Stat extends Entry {
  schema: 1;
  root: string;
  /** A file's first bytes are text (UTF-8, no NUL). */
  text?: boolean;
}

/** One entry's facts. */
export function stat(root: string, rel: string): Stat {
  const r = resolveIn(root, rel, { mustExist: true });
  const e = entryOf(root, r.abs, r.lst!);
  const out: Stat = { schema: 1, root, ...e };
  if (e.kind === "file" && !e.secret) {
    const h = openRead(r.real, 8192);
    out.text = looksText(h.buf, h.size > h.buf.length);
  }
  return out;
}

/** `O_NOFOLLOW` where the platform has it: the last component is never a link swapped in after the check. */
const NOFOLLOW = (fs.constants as Record<string, number>).O_NOFOLLOW ?? 0;

/**
 * The first `n` bytes of the regular file at `real` (already resolved and checked),
 * opened without following a link and bounded by the size read from the open file,
 * so a file that grows meanwhile is still read only up to `n`.
 */
export function openRead(real: string, n: number): { buf: Buffer; size: number; nlink: number; mtimeMs: number; dev: number; ino: number } {
  let fd: number;
  try {
    fd = fs.openSync(real, fs.constants.O_RDONLY | NOFOLLOW);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ELOOP") throw new FileRefused("outside", `${path.basename(real)} turned into a link`);
    throw e;
  }
  try {
    const st = fs.fstatSync(fd);
    if (!st.isFile()) throw new FileRefused("not-dir", `${path.basename(real)} is not a file`);
    const want = Math.min(n, st.size);
    const buf = Buffer.alloc(want);
    let got = 0;
    while (got < want) {
      const k = fs.readSync(fd, buf, got, want - got, got);
      if (k === 0) break;
      got += k;
    }
    return { buf: buf.subarray(0, got), size: st.size, nlink: st.nlink, mtimeMs: st.mtimeMs, dev: st.dev, ino: st.ino };
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * No NUL byte and valid UTF-8. `partial`: the bytes are a prefix of a longer file, so
 * one multi-byte character cut at the end is fine; a whole file must decode entirely. Pure.
 */
export function looksText(buf: Buffer, partial = false): boolean {
  if (buf.includes(0)) return false;
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(partial ? buf.subarray(0, trimCut(buf)) : buf);
    return true;
  } catch {
    return false;
  }
}

/** Length without one valid UTF-8 lead byte (0xC2–0xF4) and its continuation bytes cut off at the end. Pure. */
export function trimCut(buf: Buffer): number {
  const i = buf.length;
  for (let back = 1; back <= 3 && i - back >= 0; back++) {
    const b = buf[i - back];
    if ((b & 0xc0) === 0x80) continue;
    if (b >= 0xc2 && b <= 0xf4) {
      const need = b >= 0xf0 ? 4 : b >= 0xe0 ? 3 : 2;
      if (back < need) return i - back;
    }
    break;
  }
  return i;
}

export interface Read {
  schema: 1;
  root: string;
  path: string;
  size: number;
  mtimeMs: number;
  /** `utf8` for text, `base64` for anything else; null when no content is given (a secret file). */
  encoding: "utf8" | "base64" | null;
  content: string | null;
  /** Bytes past `maxBytes` were left out. */
  truncated: boolean;
  binary: boolean;
  secret: boolean;
}

export const READ_BYTES = 1024 * 1024;
export const READ_BYTES_MAX = 16 * 1024 * 1024;

/**
 * One file's first `maxBytes` bytes; a secret file's facts without its content (A10).
 * A file with more than one hard link may be a credentials file under an ordinary
 * name: its content is scanned, and a credential in it withholds it like a secret name.
 */
export function read(root: string, rel: string, opts: { maxBytes?: number } = {}): Read {
  const r = resolveIn(root, rel, { mustExist: true });
  const max = Math.max(0, Math.min(opts.maxBytes ?? READ_BYTES, READ_BYTES_MAX));
  const secretName = isSecretName(path.basename(r.abs)) || isSecretName(path.basename(r.real));
  const h = openRead(r.real, secretName ? 0 : max);
  const base = { schema: 1 as const, root, path: r.rel, size: h.size, mtimeMs: Math.round(h.mtimeMs) };
  const withheld = { ...base, encoding: null, content: null, truncated: false, binary: false, secret: true };
  if (secretName) return withheld;
  if (h.nlink > 1 && scanText(h.buf.toString("latin1")).length > 0) return withheld;
  const truncated = h.size > h.buf.length;
  const text = looksText(h.buf, truncated);
  return { ...base, encoding: text ? "utf8" : "base64", content: text ? h.buf.toString("utf8") : h.buf.toString("base64"), truncated, binary: !text, secret: false };
}
