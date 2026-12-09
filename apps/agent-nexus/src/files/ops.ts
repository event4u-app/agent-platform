/**
 * The write half of the file service (road-to-a-project-tree-that-keeps-its-references
 * 2.2, 2.3): new file and folder, duplicate, rename, move, delete to the trash,
 * and undo — each through the journal (./journal.ts), never over an existing
 * name, never touching Git's index (R6: a move is a native rename, no `git mv`).
 *
 * Every write runs under the journal lock, after the running-turn check (R5: a
 * live session in the checkout is named and the write refused unless `anyway`)
 * and after recovery of any entry a killed process left in a checkout that is not
 * busy.
 *
 * Ownership is proven, never inferred from a matching hash: what a step makes it
 * first builds under a unique temporary name (ours by its name) and records by
 * identity (dev + inode) before moving it into place; a placeholder is recorded
 * by identity too. Reversal (undo, recovery, a failed apply) removes only what
 * carries such a proof. Before each destructive step the planned identities are
 * checked again — the item itself and the folders on both sides (a parent swapped
 * for a link is refused, A9) — and a moved source is hashed again before it is
 * removed (an edit made meanwhile is kept, the move refused).
 */

import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";

import { changedBelow, EMPTY_DIR, EMPTY_FILE, manifest, treeHash, type TreeHash } from "./hash.js";
import { type Conflict, type Item, Journal, type JournalEntry, type Step } from "./journal.js";
import { checkName, FileRefused, foldsCase, type Ident, identOf, isInside, isSecretName, parentUnchanged, type Resolved, resolveIn, sameIdent, stillInside } from "./paths.js";
import { moveNoReplace, present, removePlaceholder, tmpBeside } from "./prim.js";
import type { Trash } from "./trash.js";

/** Thrown by a test's kill point: the process "dies" there, nothing is cleaned up. */
export class Killed extends Error {
  constructor(public readonly point: string) {
    super(`killed at ${point}`);
  }
}

export interface OpsDeps {
  journal: Journal;
  trash: Trash;
  /** The live sessions working in the checkout at `root` (R5); none outside git. */
  writers: (root: string) => string[];
  /** The volume a path is on (a test fakes a second one). */
  devOf?: (p: string) => number | null;
  /** Kill points and race seams for tests. */
  at?: (point: string) => void;
  /** Bytes of pre-images one operation may keep (Windows delete); 512 MB. */
  preImageMax?: number;
}

export interface Ref {
  root: string;
  path: string;
}

export interface ResultItem {
  root: string;
  path: string;
  toRoot?: string;
  to?: string;
  crossVolume?: boolean;
  /** Relative links in the item whose target changes with the move (they point elsewhere now). */
  relinked?: string[];
  /** Files with more than one hard link: copied across roots or volumes, they become separate files. */
  hardLinks?: number;
}

export interface OpResult {
  ok: true;
  op: string;
  entry: string;
  items: ResultItem[];
  /** Entries a killed process left, brought back before this one ran. */
  recovered: RecoverResult[];
}

export interface RecoverResult {
  entry: string;
  state: JournalEntry["state"];
  conflicts: Conflict[];
  /** Not recovered now: a live session works in its checkout (R5). */
  deferred?: string[];
}

export interface UndoResult {
  ok: boolean;
  entry: string;
  op: string;
  state: JournalEntry["state"];
  restored: { root: string; path: string }[];
  conflicts: Conflict[];
  recovered: RecoverResult[];
}

const PRE_IMAGE_MAX = 512 * 1024 * 1024;
const MANIFEST_MAX = 5000;

const realDev = (p: string): number | null => {
  try {
    return fs.statSync(p).dev;
  } catch {
    return null;
  }
};

function point(d: OpsDeps, name: string): void {
  d.at?.(name);
}

// ---------------------------------------------------------------------------
// Checks before a destructive step

function changed(what: string): FileRefused {
  return new FileRefused("outside", `${what} changed since it was planned (a folder on the way was moved or swapped for a link); nothing was done to it`);
}

/** The step's source is still the planned entry, in the planned folder. */
function guardFrom(s: Step): void {
  if (!parentUnchanged(s.from, s.fromParentId)) throw changed(path.basename(path.dirname(s.from)));
  if (s.fromId && !sameIdent(identOf(s.from), s.fromId)) throw new FileRefused("conflict", `${path.basename(s.from)} was replaced since it was planned; nothing was done to it`);
}

/** The step's destination folder is still the planned one. */
function guardTo(dest: string, id: Ident | null | undefined): void {
  if (!parentUnchanged(dest, id)) throw changed(path.basename(path.dirname(dest)));
}

const roomFor = (s: Step): string => (s.op === "rename" || s.op === "copy" ? s.to! : s.from);

// ---------------------------------------------------------------------------
// Applying an entry

/** Copy `src` to the temporary `tmp` (links copied as links), and check the copy is the source. */
function copyTo(src: string, tmp: string, expect: TreeHash): void {
  const st = fs.lstatSync(src);
  if (st.isDirectory()) {
    // The temporary name is unique to this step, so it is ours without being made first; cpSync
    // creates it. (Copying into a pre-made folder with errorOnExist fails on Node < 26.)
    if (present(tmp)) throw new FileRefused("exists", `${path.basename(tmp)} exists; nothing is overwritten`);
    fs.cpSync(src, tmp, { recursive: true, verbatimSymlinks: true, errorOnExist: true, force: false, preserveTimestamps: true });
  } else if (st.isSymbolicLink()) fs.symlinkSync(fs.readlinkSync(src), tmp);
  else fs.copyFileSync(src, tmp, fs.constants.COPYFILE_EXCL);
  if (treeHash(tmp) !== expect) {
    fs.rmSync(tmp, { recursive: true, force: true });
    throw new FileRefused("conflict", `${path.basename(src)} changed while it was copied`);
  }
}

function writeAtomic(abs: string, bytes: Buffer, tmp: string): void {
  const fd = fs.openSync(tmp, "wx", fs.lstatSync(abs).mode & 0o7777);
  try {
    fs.writeSync(fd, bytes);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(tmp, abs);
}

function act(d: OpsDeps, e: JournalEntry, i: number): void {
  const s = e.steps[i];
  const tag = `step${i}`;
  const save = () => d.journal.save(e);
  const reserved = (id: Ident | null) => {
    s.placeholderId = id;
    save();
    point(d, `${tag}:reserved`);
  };
  s.state = "reserving";
  save();
  point(d, `${tag}:saved`);
  switch (s.op) {
    case "create":
    case "mkdir": {
      guardTo(s.from, s.toParentId);
      s.tmp = tmpBeside(s.from, `${e.id}-${i}`);
      save();
      if (s.op === "create") fs.closeSync(fs.openSync(s.tmp, "wx"));
      else fs.mkdirSync(s.tmp);
      s.madeId = identOf(s.tmp);
      save();
      moveNoReplace(s.tmp, s.from, { reserved });
      break;
    }
    case "rename":
      guardFrom(s);
      guardTo(s.to!, s.toParentId);
      moveNoReplace(s.from, s.to!, { reserved });
      break;
    case "copy": {
      guardFrom(s);
      guardTo(s.to!, s.toParentId);
      s.tmp = tmpBeside(s.to!, `${e.id}-${i}`);
      s.state = "acting";
      save();
      point(d, `${tag}:acting`);
      copyTo(s.from, s.tmp, s.pre);
      s.madeId = identOf(s.tmp);
      save();
      guardTo(s.to!, s.toParentId);
      moveNoReplace(s.tmp, s.to!, { reserved });
      break;
    }
    case "remove":
      // R4: the source must still be what was copied; an edit made meanwhile is kept and the move refused.
      if (treeHash(s.restoreFrom!) !== s.pre) throw new FileRefused("conflict", "the copy changed before its source was removed");
      guardFrom(s);
      if (treeHash(s.from) !== s.pre) throw new FileRefused("conflict", `${path.basename(s.from)} changed during the move; it is kept and the move is undone`);
      s.state = "acting";
      save();
      point(d, `${tag}:acting`);
      guardFrom(s);
      fs.rmSync(s.from, { recursive: true });
      break;
    case "trash":
      guardFrom(s);
      s.state = "acting";
      save();
      point(d, `${tag}:acting`);
      guardFrom(s);
      d.trash.put(s.from, s.trashPath ?? null);
      break;
    case "write": {
      guardFrom(s);
      if (treeHash(s.from) !== s.pre) throw new FileRefused("stale", `${path.basename(s.from)} changed since it was shown`);
      s.tmp = tmpBeside(s.from, `${e.id}-${i}`);
      save();
      writeAtomic(s.from, fs.readFileSync(d.journal.preImagePath(e.id, `${s.preImage}.new`)), s.tmp);
      break;
    }
  }
  point(d, `${tag}:acted`);
  // A9: where it landed must still resolve inside a root, through the planned folder.
  if (s.op !== "remove" && s.op !== "trash") {
    const dest = roomFor(s);
    if (!s.roots.some((r) => stillInside(r, dest)) || !parentUnchanged(dest, s.op === "write" ? s.fromParentId : s.toParentId)) {
      throw new FileRefused("outside", `${path.basename(dest)} landed outside its root (a folder on the way was swapped for a link); it is moved back`);
    }
  }
  s.state = "done";
  save();
  point(d, `${tag}:done`);
}

function apply(d: OpsDeps, e: JournalEntry): void {
  e.state = "applying";
  d.journal.save(e);
  point(d, "applying");
  try {
    for (let i = 0; i < e.steps.length; i++) act(d, e, i);
  } catch (err) {
    if (err instanceof Killed) throw err;
    // A refused or failed write: back to the state before, then say why.
    reverse(d, e, "rollback");
    throw err;
  }
  e.state = "applied";
  d.journal.save(e);
  point(d, "applied");
}

// ---------------------------------------------------------------------------
// Reversing an entry (undo, recovery, a failed apply)

/** pre: nothing of the step is there (or it is undone) · post: its result, provably ours · garbage: its own half-done write · foreign: someone else's change. */
type Cls = "pre" | "post" | "garbage" | "foreign";

const isOurs = (p: string, id: Ident | null | undefined) => !!id && sameIdent(identOf(p), id);

/** Clear what a cut-short write of this step left under its own temporary name or placeholder. */
function clearOwnLeftovers(s: Step): void {
  for (const t of [s.tmp, s.undoTmp]) if (t && present(t)) fs.rmSync(t, { recursive: true, force: true });
  if (s.undoPlaceholderId) removePlaceholder(s.from, s.undoPlaceholderId);
  if (s.placeholderId) removePlaceholder(roomFor(s), s.placeholderId);
}

function classify(d: OpsDeps, e: JournalEntry, s: Step): Cls {
  if (s.state === "pending") return "pre";
  clearOwnLeftovers(s);
  switch (s.op) {
    case "create":
    case "mkdir":
      if (!isOurs(s.from, s.madeId)) return "pre";
      return treeHash(s.from) === s.post ? "post" : "foreign";
    case "rename": {
      const fromHere = present(s.from);
      const toOurs = isOurs(s.to!, s.fromId);
      if (fromHere && toOurs && sameIdent(identOf(s.from), s.fromId)) {
        fs.unlinkSync(s.to!); // a hard-link move cut between link and unlink: the same file under both names
        return "pre";
      }
      if (toOurs && !fromHere) return "post";
      if (isOurs(s.from, s.fromId)) return "pre";
      return "foreign";
    }
    case "copy":
      if (!isOurs(s.to!, s.madeId)) return "pre";
      return "post";
    case "remove": {
      if (s.state === "reserving") return "pre"; // never started removing
      const copyOk = treeHash(s.restoreFrom!) === s.pre;
      if (present(s.from)) {
        if (isOurs(s.from, s.undoMadeId) || treeHash(s.from) === s.pre) return "pre";
        return s.state === "acting" && copyOk && !s.undoMadeId ? "garbage" : "foreign";
      }
      return copyOk ? "post" : "foreign";
    }
    case "trash": {
      if (s.state === "reserving") return "pre";
      if (s.trashPath) {
        const binOurs = isOurs(s.trashPath, s.fromId);
        if (present(s.from) && binOurs && sameIdent(identOf(s.from), s.fromId)) {
          fs.unlinkSync(s.trashPath); // cut between link and unlink
          return "pre";
        }
        if (binOurs && !present(s.from)) return "post";
        if (isOurs(s.from, s.fromId)) {
          if (!present(s.trashPath)) d.trash.forget?.(s.trashPath, s.from); // a record written before a cut-short move
          return "pre";
        }
        return "foreign";
      }
      if (present(s.from)) return isOurs(s.from, s.undoMadeId) || treeHash(s.from) === s.pre ? "pre" : "foreign";
      return s.preImage && treeHash(d.journal.preImagePath(e.id, s.preImage)) === s.pre ? "post" : "foreign";
    }
    case "write": {
      const h = treeHash(s.from);
      return h === s.pre ? "pre" : h === s.post ? "post" : "foreign";
    }
  }
}

/** Put a verified copy of `src` back at `dest` (absent), proving ownership the same way a copy does. */
function restoreCopy(d: OpsDeps, e: JournalEntry, s: Step, src: string, tag: string): void {
  s.undoTmp = tmpBeside(s.from, `${e.id}-u${tag}`);
  d.journal.save(e);
  copyTo(src, s.undoTmp, s.pre);
  s.undoMadeId = identOf(s.undoTmp);
  d.journal.save(e);
  guardTo(s.from, s.fromParentId);
  moveNoReplace(s.undoTmp, s.from, {
    reserved: (id) => {
      s.undoPlaceholderId = id;
      d.journal.save(e);
      point(d, `${tag}:undo:reserved`);
    },
  });
}

/** Undo one step found in its `post` (or `garbage`) state. Every removal is of an entry proven ours, through unchanged folders. */
function undoStep(d: OpsDeps, e: JournalEntry, s: Step, cls: Cls, tag: string): void {
  const reserved = (id: Ident | null) => {
    s.undoPlaceholderId = id;
    d.journal.save(e);
    point(d, `${tag}:undo:reserved`);
  };
  if (cls === "garbage") {
    // remove: a source partly removed — put back what is missing from its verified copy, never over what is there.
    guardTo(s.from, s.fromParentId);
    fs.cpSync(s.restoreFrom!, s.from, { recursive: true, verbatimSymlinks: true, errorOnExist: false, force: false, preserveTimestamps: true });
    if (treeHash(s.from) !== s.pre) throw new FileRefused("conflict", `${path.basename(s.from)} could not be made whole from its copy`);
    return;
  }
  switch (s.op) {
    case "create":
    case "mkdir":
      guardTo(s.from, s.toParentId);
      if (!isOurs(s.from, s.madeId)) throw new FileRefused("conflict", `${path.basename(s.from)} is not the one this operation made`);
      if (s.op === "create") fs.unlinkSync(s.from);
      else fs.rmdirSync(s.from);
      break;
    case "rename":
      guardTo(s.to!, s.toParentId);
      guardTo(s.from, s.fromParentId);
      if (!stillIn(s, s.from)) throw changed(path.basename(path.dirname(s.from)));
      moveNoReplace(s.to!, s.from, { reserved });
      break;
    case "copy":
      guardTo(s.to!, s.toParentId);
      if (!isOurs(s.to!, s.madeId)) throw new FileRefused("conflict", `${path.basename(s.to!)} is not the copy this operation made`);
      fs.rmSync(s.to!, { recursive: true });
      break;
    case "remove":
      if (!stillIn(s, s.from)) throw changed(path.basename(path.dirname(s.from)));
      restoreCopy(d, e, s, s.restoreFrom!, tag);
      break;
    case "trash":
      if (!stillIn(s, s.from)) throw changed(path.basename(path.dirname(s.from)));
      guardTo(s.from, s.fromParentId);
      if (s.trashPath) {
        moveNoReplace(s.trashPath, s.from, { reserved });
        d.trash.forget?.(s.trashPath, s.from);
      } else restoreCopy(d, e, s, d.journal.preImagePath(e.id, s.preImage!), tag);
      break;
    case "write":
      guardTo(s.from, s.fromParentId);
      s.undoTmp = tmpBeside(s.from, `${e.id}-u${tag}`);
      d.journal.save(e);
      writeAtomic(s.from, fs.readFileSync(d.journal.preImagePath(e.id, s.preImage!)), s.undoTmp);
      break;
  }
}

const stillIn = (s: Step, abs: string) => s.roots.some((r) => stillInside(r, abs));

/** Redo a rename step forward (an item whose undo could not finish goes back to where it was left, never stays under a temporary name). */
function redo(s: Step): void {
  if (s.op === "rename" && isOurs(s.from, s.fromId) && !present(s.to!)) moveNoReplace(s.from, s.to!);
}

function itemConflict(e: JournalEntry, item: number, reason: string, abs?: string): Conflict {
  const it = e.items[item];
  const c: Conflict = { item, root: it.toRoot ?? it.root, path: it.to ?? it.path, reason };
  if (abs && it.manifest) {
    const changedFiles = changedBelow(abs, new Map(Object.entries(it.manifest)));
    if (changedFiles.length) c.changed = changedFiles.slice(0, 200);
  }
  return c;
}

/**
 * Walk the steps backwards and undo what each left. `undo`: an applied entry, each
 * item first checked whole; a step whose result is gone is a conflict. `rollback` /
 * `recover`: an unfinished entry, step by step; what is not provably ours is left.
 */
function reverse(d: OpsDeps, e: JournalEntry, why: "undo" | "rollback" | "recover"): Conflict[] {
  const conflicts: Conflict[] = [];
  const blocked = new Set<number>();
  if (why === "undo") {
    for (let i = 0; i < e.items.length; i++) {
      if (e.restored?.includes(i)) continue;
      const bad = e.items[i].check.find((c) => treeHash(c.abs) !== c.hash);
      if (bad) {
        blocked.add(i);
        const reason = bad.hash === null ? "something is at its old place again" : treeHash(bad.abs) === null ? "it is no longer where it was left" : "it changed since";
        conflicts.push(itemConflict(e, i, reason, bad.abs));
      }
    }
  }
  const was = e.state;
  const undoing = why === "undo" || was === "undoing";
  if (undoing) e.state = "undoing";
  d.journal.save(e);
  const reversedNow = new Map<number, Step[]>();
  for (let i = e.steps.length - 1; i >= 0; i--) {
    const s = e.steps[i];
    if (blocked.has(s.item) || s.undo === "done") continue;
    const tag = `step${i}`;
    let cls: Cls;
    try {
      cls = classify(d, e, s);
    } catch {
      cls = "foreign";
    }
    if (cls === "pre" && why === "undo" && s.state === "done" && !s.undo) {
      cls = "foreign"; // an applied step whose result is not where it left it
    }
    if (cls === "foreign") {
      blocked.add(s.item);
      conflicts.push(itemConflict(e, s.item, "it changed since; left as it is", s.to ?? s.from));
      continue;
    }
    if (cls !== "pre") {
      s.undo = "acting";
      d.journal.save(e);
      try {
        point(d, `${tag}:undo:saved`);
        undoStep(d, e, s, cls, tag);
      } catch (err) {
        if (err instanceof Killed) throw err;
        blocked.add(s.item);
        s.undo = undefined;
        // F19: steps of this item already reversed in this run go forward again.
        for (const r of (reversedNow.get(s.item) ?? []).reverse()) {
          try {
            redo(r);
            r.undo = undefined;
          } catch {
            /* stays where it is; named below */
          }
        }
        clearOwnLeftovers(s);
        conflicts.push(itemConflict(e, s.item, err instanceof FileRefused ? err.message : `undo failed: ${(err as Error).message}`, s.to ?? s.from));
        d.journal.save(e);
        continue;
      }
      point(d, `${tag}:undo:acted`);
    }
    s.undo = "done";
    reversedNow.set(s.item, [...(reversedNow.get(s.item) ?? []), s]);
    d.journal.save(e);
    point(d, `${tag}:undo:done`);
  }
  e.restored = [...new Set([...(e.restored ?? []), ...e.items.map((_, i) => i).filter((i) => !blocked.has(i))])].sort((a, b) => a - b);
  e.conflicts = conflicts;
  e.state = conflicts.length ? "conflict" : undoing ? "undone" : "rolled-back";
  d.journal.save(e);
  point(d, `reversed:${why}`);
  return conflicts;
}

const entryRoots = (e: JournalEntry) => [...new Set(e.items.flatMap((it) => [it.root, it.toRoot ?? it.root]))];

/**
 * Bring every unfinished entry (a killed process) back to the state before it, or
 * name its conflicts. Under the lock. An entry whose checkout has a live session is
 * left for later unless `anyway` (R5).
 */
function recoverLocked(d: OpsDeps, anyway: boolean): RecoverResult[] {
  const out: RecoverResult[] = [];
  for (const e of d.journal.list().reverse()) {
    if (e.state !== "prepared" && e.state !== "applying" && e.state !== "undoing") continue;
    const sessions = anyway ? [] : [...new Set(entryRoots(e).flatMap((r) => d.writers(r)))];
    if (sessions.length) {
      out.push({ entry: e.id, state: e.state, conflicts: [], deferred: sessions });
      continue;
    }
    // The lock is ours, so whoever wrote this entry is gone (a reused pid is not a writer).
    const conflicts = reverse(d, e, "recover");
    out.push({ entry: e.id, state: e.state, conflicts });
  }
  return out;
}

export function recover(d: OpsDeps, opts: { anyway?: boolean } = {}): RecoverResult[] {
  const unlock = d.journal.lock();
  try {
    return recoverLocked(d, !!opts.anyway);
  } finally {
    unlock();
  }
}

// ---------------------------------------------------------------------------
// Operations

interface Plan {
  op: string;
  items: Item[];
  steps: Step[];
  preImages?: { name: string; from: string }[];
  result: ResultItem[];
  /** After the entry is saved, before any write: more of its own files (a write's new content). */
  afterBegin?: (e: JournalEntry) => void;
}

function busy(d: OpsDeps, roots: readonly string[], anyway: boolean): void {
  if (anyway) return;
  const sessions = [...new Set(roots.flatMap((r) => d.writers(r)))];
  if (sessions.length) {
    throw new FileRefused("busy", `${sessions.join(", ")} ${sessions.length === 1 ? "is" : "are"} working in this checkout; wait for the turn to end, or pass --anyway`, { sessions });
  }
}

function run(d: OpsDeps, roots: readonly string[], anyway: boolean, plan: () => Plan): OpResult {
  const unlock = d.journal.lock();
  let killed = false;
  try {
    busy(d, roots, anyway);
    const recovered = recoverLocked(d, anyway).filter((r) => !r.deferred);
    const p = plan();
    const e = d.journal.begin(p.op, p.items, p.steps, p.preImages);
    p.afterBegin?.(e);
    point(d, "begun");
    apply(d, e);
    return { ok: true, op: p.op, entry: e.id, items: p.result, recovered };
  } catch (err) {
    if (err instanceof Killed) killed = true;
    throw asRefusal(err);
  } finally {
    if (!killed) unlock();
  }
}

/** A file another program holds (Windows), or a folder without write permission: said as a refusal, not a crash. */
export function asRefusal(err: unknown): unknown {
  const code = (err as NodeJS.ErrnoException | undefined)?.code;
  if (code === "EBUSY" || code === "EPERM" || code === "EACCES") {
    const where = (err as NodeJS.ErrnoException).path;
    return new FileRefused("locked", `${where ? path.basename(where) : "a file"} cannot be changed: it is in use by another program or not writable (${code})`);
  }
  return err;
}

function manifestOf(abs: string): Record<string, string> | undefined {
  const st = fs.lstatSync(abs);
  if (!st.isDirectory()) return undefined;
  const m = manifest(abs);
  return m.size <= MANIFEST_MAX ? Object.fromEntries(m) : undefined;
}

/** The first `.git` below a folder (links not followed): a nested checkout a recursive operation would carry along (R6 finding 6). */
export function nestedCheckout(abs: string, rel = ""): string | null {
  let names: fs.Dirent[];
  try {
    names = fs.readdirSync(abs, { withFileTypes: true });
  } catch {
    return null;
  }
  for (const n of names) {
    const r = rel ? `${rel}/${n.name}` : n.name;
    if (n.name.toLowerCase() === ".git") return r;
    if (n.isDirectory()) {
      const found = nestedCheckout(path.join(abs, n.name), r);
      if (found) return found;
    }
  }
  return null;
}

/** A move or rename source (R4), and never a folder that holds another checkout. */
export function source(root: string, rel: string) {
  const r = resolveIn(root, rel, { mustExist: true });
  if (r.lst!.isDirectory()) {
    const nested = nestedCheckout(r.abs);
    if (nested) throw new FileRefused("other-checkout", `${r.rel} holds another checkout (${nested}); move or delete that checkout on its own`, { path: r.rel });
  }
  return r;
}

/** A new name for a move or rename: a valid name, nothing there (R4, R6). */
export function destination(root: string, rel: string) {
  const leaf = rel.slice(rel.lastIndexOf("/") + 1);
  checkName(leaf);
  return resolveIn(root, rel, { mustBeAbsent: true });
}

/** A credentials file keeps a credentials name (finding 13): read and search would otherwise show its bytes. */
function keepSecretName(src: string, toName: string): void {
  if (isSecretName(path.basename(src)) && !isSecretName(toName)) {
    throw new FileRefused("secret", `${path.basename(src)} holds credentials; its new name ${toName} would show them in the tree and in search. Keep a credentials name (e.g. ${path.basename(src)}.copy)`);
  }
}

/** The planned identities of a step's paths. */
function ids(from: string, to?: string): Pick<Step, "fromId" | "fromParentId" | "toParentId"> {
  return { fromId: to === undefined ? null : identOf(from), fromParentId: identOf(path.dirname(from)), toParentId: identOf(path.dirname(to ?? from)) };
}

/** Relative links in `src` whose target changes when `src` lands at `dest`; refused when one would then point out of `destRoot` (finding 18). */
function linksAfterMove(src: string, dest: string, destRoot: string): { relinked: string[]; hardLinks: number } {
  const relinked: string[] = [];
  let hardLinks = 0;
  const visit = (p: string, rel: string) => {
    const st = fs.lstatSync(p);
    if (st.isSymbolicLink()) {
      const t = fs.readlinkSync(p);
      if (path.isAbsolute(t)) return;
      const oldTo = path.resolve(path.dirname(p), t);
      if (isInside(src, oldTo)) return; // points within the item: moves with it
      const newAt = rel ? path.join(dest, ...rel.split("/")) : dest;
      const newTo = path.resolve(path.dirname(newAt), t);
      if (newTo === oldTo) return;
      if (!isInside(destRoot, newTo)) throw new FileRefused("outside", `the link ${rel || path.basename(src)} would point out of its root after the move (${t})`);
      relinked.push(rel || path.basename(src));
    } else if (st.isDirectory()) {
      for (const n of fs.readdirSync(p).sort()) visit(path.join(p, n), rel ? `${rel}/${n}` : n);
    } else if (st.isFile() && st.nlink > 1) hardLinks++;
  };
  visit(src, "");
  return { relinked, hardLinks };
}

export function newFile(d: OpsDeps, root: string, rel: string, opts: { anyway?: boolean } = {}): OpResult {
  return run(d, [root], !!opts.anyway, () => {
    const t = destination(root, rel);
    return {
      op: "new-file",
      items: [{ op: "new-file", root, path: t.rel, check: [{ abs: t.abs, hash: EMPTY_FILE }] }],
      steps: [{ op: "create", item: 0, from: t.abs, pre: null, post: EMPTY_FILE, roots: [root], state: "pending", ...ids(t.abs) }],
      result: [{ root, path: t.rel }],
    };
  });
}

export function newFolder(d: OpsDeps, root: string, rel: string, opts: { anyway?: boolean } = {}): OpResult {
  return run(d, [root], !!opts.anyway, () => {
    const t = destination(root, rel);
    return {
      op: "new-folder",
      items: [{ op: "new-folder", root, path: t.rel, check: [{ abs: t.abs, hash: EMPTY_DIR }] }],
      steps: [{ op: "mkdir", item: 0, from: t.abs, pre: null, post: EMPTY_DIR, roots: [root], state: "pending", ...ids(t.abs) }],
      result: [{ root, path: t.rel }],
    };
  });
}

/** `name copy.ext`, then `name copy 2.ext`… free in `dir`; a credentials file gets `name.copy`, `name.copy2`… so it keeps a credentials name. */
export function copyName(dir: string, name: string): string {
  if (isSecretName(name)) {
    for (let i = 1; ; i++) {
      const n = `${name}.copy${i === 1 ? "" : i}`;
      if (!present(path.join(dir, n))) return n;
    }
  }
  const ext = path.extname(name);
  const stem = ext && ext !== name ? name.slice(0, -ext.length) : name;
  const e = ext && ext !== name ? ext : "";
  for (let i = 1; ; i++) {
    const n = `${stem} copy${i === 1 ? "" : ` ${i}`}${e}`;
    if (!present(path.join(dir, n))) return n;
  }
}

export function duplicate(d: OpsDeps, root: string, rel: string, opts: { to?: string; anyway?: boolean } = {}): OpResult {
  return run(d, [root], !!opts.anyway, () => {
    const s = source(root, rel);
    const parent = s.rel.includes("/") ? s.rel.slice(0, s.rel.lastIndexOf("/")) : "";
    const toRel = opts.to ?? (parent ? `${parent}/` : "") + copyName(path.dirname(s.abs), path.basename(s.abs));
    keepSecretName(s.abs, toRel.slice(toRel.lastIndexOf("/") + 1));
    const t = destination(root, toRel);
    const h = treeHash(s.abs);
    const links = linksAfterMove(s.abs, t.abs, root);
    return {
      op: "duplicate",
      items: [{ op: "duplicate", root, path: s.rel, to: t.rel, check: [{ abs: t.abs, hash: h }], manifest: manifestOf(s.abs), ...(links.relinked.length ? { relinked: links.relinked } : {}) }],
      steps: [{ op: "copy", item: 0, from: s.abs, to: t.abs, pre: h, post: h, roots: [root], state: "pending", ...ids(s.abs, t.abs) }],
      result: [{ root, path: s.rel, to: t.rel, ...(links.relinked.length ? { relinked: links.relinked } : {}), ...(links.hardLinks ? { hardLinks: links.hardLinks } : {}) }],
    };
  });
}

/** Two names that differ only in case (and Unicode normalisation). Pure. */
export const caseOnly = (a: string, b: string) => a !== b && a.normalize("NFC").toLowerCase() === b.normalize("NFC").toLowerCase();

/** The case-only new spelling of `s`: refused when another entry (not `s` itself, as a case-folding volume reports it) holds that name. */
export function caseOnlyTarget(root: string, s: Resolved, toRel: string): Resolved {
  const t = resolveIn(root, toRel);
  if (t.lst && !(t.lst.ino === s.lst!.ino && t.lst.dev === s.lst!.dev)) throw new FileRefused("exists", `${t.rel} exists; nothing is overwritten`);
  return t;
}

export function rename(d: OpsDeps, root: string, rel: string, name: string, opts: { anyway?: boolean } = {}): OpResult {
  return run(d, [root], !!opts.anyway, () => {
    checkName(name);
    const s = source(root, rel);
    const old = path.basename(s.abs);
    keepSecretName(s.abs, name);
    const parent = s.rel.includes("/") ? s.rel.slice(0, s.rel.lastIndexOf("/")) : "";
    const toRel = (parent ? `${parent}/` : "") + name;
    const h = treeHash(s.abs);
    const m = manifestOf(s.abs);
    if (name === old) throw new FileRefused("exists", `${s.rel} already has that name`);
    if (caseOnly(old, name)) {
      // Case only: two steps through a unique temporary name (R6), so a case-insensitive volume renames too.
      const t = caseOnlyTarget(root, s, toRel);
      const tmp = tmpBeside(s.abs, `case-${process.pid}-${Date.now().toString(36)}`);
      const check = [{ abs: t.abs, hash: h }];
      // On a case-sensitive volume the old spelling must be free again for an undo (finding 19).
      if (!foldsCase(path.dirname(s.abs))) check.push({ abs: s.abs, hash: null });
      return {
        op: "rename",
        items: [{ op: "rename", root, path: s.rel, to: toRel, check, manifest: m }],
        steps: [
          { op: "rename", item: 0, from: s.abs, to: tmp, pre: h, post: h, roots: [root], state: "pending", ...ids(s.abs, tmp) },
          { op: "rename", item: 0, from: tmp, to: t.abs, pre: h, post: h, roots: [root], state: "pending", fromId: identOf(s.abs), fromParentId: identOf(path.dirname(s.abs)), toParentId: identOf(path.dirname(s.abs)) },
        ],
        result: [{ root, path: s.rel, to: toRel }],
      };
    }
    const t = destination(root, toRel);
    return {
      op: "rename",
      items: [{ op: "rename", root, path: s.rel, to: t.rel, check: [{ abs: t.abs, hash: h }, { abs: s.abs, hash: null }], manifest: m }],
      steps: [{ op: "rename", item: 0, from: s.abs, to: t.abs, pre: h, post: h, roots: [root], state: "pending", ...ids(s.abs, t.abs) }],
      result: [{ root, path: s.rel, to: t.rel }],
    };
  });
}

/** Move items into the folder `toDir` of `toRoot`. Same root and volume: a rename; across volumes or roots: copy, verify, remove the source (R6). */
export function move(d: OpsDeps, refs: readonly Ref[], toRoot: string, toDir: string, opts: { anyway?: boolean } = {}): OpResult {
  return run(d, [...new Set([...refs.map((r) => r.root), toRoot])], !!opts.anyway, () => {
    if (refs.length === 0) throw new FileRefused("bad-path", "nothing to move");
    const dir = resolveIn(toRoot, toDir, { allowRoot: true, mustExist: true });
    const dirReal = dir.real;
    if (!fs.statSync(dirReal).isDirectory()) throw new FileRefused("not-dir", `${dir.rel || "."} is not a folder`);
    const devOf = d.devOf ?? realDev;
    const fold = foldsCase(dirReal);
    const items: Item[] = [];
    const steps: Step[] = [];
    const result: ResultItem[] = [];
    const taken = new Set<string>();
    refs.forEach((ref, i) => {
      const s = source(ref.root, ref.path);
      if (isInside(s.abs, dirReal)) throw new FileRefused("bad-path", `${s.rel} cannot move into itself`);
      const name = path.basename(s.abs);
      const toRel = (dir.rel ? `${dir.rel}/` : "") + name;
      const t = destination(toRoot, toRel);
      if (path.dirname(s.abs) === path.dirname(t.abs) && ref.root === toRoot) throw new FileRefused("exists", `${s.rel} is already there`);
      const key = fold ? name.normalize("NFC").toLowerCase() : name.normalize("NFC");
      if (taken.has(key)) throw new FileRefused("exists", `two items would land on ${t.rel}`);
      taken.add(key);
      const h = treeHash(s.abs);
      const roots = [...new Set([ref.root, toRoot])];
      const cross = ref.root !== toRoot || devOf(s.abs) !== devOf(dirReal);
      const links = linksAfterMove(s.abs, t.abs, toRoot);
      const extra = { ...(links.relinked.length ? { relinked: links.relinked } : {}), ...(cross && links.hardLinks ? { hardLinks: links.hardLinks } : {}) };
      items.push({ op: "move", root: ref.root, path: s.rel, toRoot, to: t.rel, check: [{ abs: t.abs, hash: h }, { abs: s.abs, hash: null }], manifest: manifestOf(s.abs), ...extra });
      if (cross) {
        steps.push({ op: "copy", item: i, from: s.abs, to: t.abs, pre: h, post: h, roots, state: "pending", ...ids(s.abs, t.abs) });
        steps.push({ op: "remove", item: i, from: s.abs, restoreFrom: t.abs, pre: h, post: null, roots, state: "pending", ...ids(s.abs, t.abs) });
      } else {
        steps.push({ op: "rename", item: i, from: s.abs, to: t.abs, pre: h, post: h, roots, state: "pending", ...ids(s.abs, t.abs) });
      }
      result.push({ root: ref.root, path: s.rel, toRoot, to: t.rel, ...(cross ? { crossVolume: true } : {}), ...extra });
    });
    return { op: "move", items, steps, result };
  });
}

/** Move items to the system trash; never a permanent delete. */
export function trash(d: OpsDeps, refs: readonly Ref[], opts: { anyway?: boolean } = {}): OpResult {
  return run(d, [...new Set(refs.map((r) => r.root))], !!opts.anyway, () => {
    if (refs.length === 0) throw new FileRefused("bad-path", "nothing to delete");
    const items: Item[] = [];
    const steps: Step[] = [];
    const preImages: { name: string; from: string }[] = [];
    const planned = new Set<string>();
    const budget = d.preImageMax ?? PRE_IMAGE_MAX;
    let kept = 0;
    refs.forEach((ref, i) => {
      const s = source(ref.root, ref.path);
      const why = d.trash.unavailable(s.abs);
      if (why) throw new FileRefused("trash-unavailable", why);
      const h = treeHash(s.abs);
      let target = d.trash.target(s.abs);
      // Two items with one name in one delete: the second gets the next free name.
      for (let n = 2; target && (planned.has(target) || present(target)); n++) target = target.replace(/( \d+)?(\.[^./]*)?$/, (_m, _d, ext) => ` ${n}${ext ?? ""}`);
      if (target) planned.add(target);
      const step: Step = { op: "trash", item: i, from: s.abs, trashPath: target, pre: h, post: h, roots: [ref.root], state: "pending", ...ids(s.abs, target ?? s.abs) };
      if (!target) {
        kept += sizeOf(s.abs);
        if (kept > budget) throw new FileRefused("too-large", `the copies kept for undo would pass ${Math.round(budget / 1024 / 1024)} MB; delete fewer items at once`);
        step.preImage = `trash-${i}`;
        preImages.push({ name: step.preImage, from: s.abs });
      }
      items.push({ op: "delete", root: ref.root, path: s.rel, check: [{ abs: s.abs, hash: null }, ...(target ? [{ abs: target, hash: h }] : [])], manifest: manifestOf(s.abs) });
      steps.push(step);
    });
    return { op: "delete", items, steps, preImages, result: refs.map((r, i) => ({ root: r.root, path: items[i].path })) };
  });
}

function sizeOf(abs: string): number {
  const st = fs.lstatSync(abs);
  if (!st.isDirectory()) return st.size;
  let n = 0;
  for (const name of fs.readdirSync(abs)) n += sizeOf(path.join(abs, name));
  return n;
}

/**
 * Replace files' content through the journal, each bound to the identity it was
 * shown with (R12: a changed file refuses the whole write as stale). The base the
 * reference edits of Phase 4 apply through; no CLI command calls it yet.
 */
export function writeFiles(d: OpsDeps, edits: readonly { root: string; path: string; content: Buffer; expect: string }[], opts: { anyway?: boolean } = {}): OpResult {
  return run(d, [...new Set(edits.map((x) => x.root))], !!opts.anyway, () => {
    const items: Item[] = [];
    const steps: Step[] = [];
    const preImages: { name: string; from: string }[] = [];
    edits.forEach((x, i) => {
      const s = source(x.root, x.path);
      if (!s.lst!.isFile()) throw new FileRefused("not-dir", `${s.rel} is not a file`);
      const h = treeHash(s.abs);
      if (h !== x.expect) throw new FileRefused("stale", `${s.rel} changed since it was shown`, { path: s.rel });
      const post = "f:" + createHash("sha256").update(x.content).digest("hex");
      items.push({ op: "write", root: x.root, path: s.rel, check: [{ abs: s.abs, hash: post }] });
      steps.push({ op: "write", item: i, from: s.abs, pre: h, post, preImage: `write-${i}`, roots: [x.root], state: "pending", ...ids(s.abs, s.abs) });
      preImages.push({ name: `write-${i}`, from: s.abs });
    });
    return {
      op: "write",
      items,
      steps,
      preImages,
      result: edits.map((x, i) => ({ root: x.root, path: items[i].path })),
      afterBegin: (e) => edits.forEach((x, i) => fs.writeFileSync(d.journal.preImagePath(e.id, `write-${i}.new`), x.content, { flag: "wx", mode: 0o600 })),
    };
  });
}

/** Undo an entry (the newest applied one by default): each item checked first; a changed one is a conflict and stays as it is, the others are restored. Git's index is never touched. */
export function undo(d: OpsDeps, id?: string, opts: { anyway?: boolean } = {}): UndoResult {
  const unlock = d.journal.lock();
  let killed = false;
  try {
    const e0 = id ? d.journal.load(id) : d.journal.list().find((x) => x.state === "applied");
    if (!e0) throw new FileRefused("no-entry", "nothing to undo");
    busy(d, entryRoots(e0), !!opts.anyway);
    const recovered = recoverLocked(d, !!opts.anyway).filter((r) => !r.deferred);
    const e = d.journal.load(e0.id);
    if (e.state !== "applied" && e.state !== "conflict") throw new FileRefused("no-entry", `entry ${e.id} is ${e.state}; nothing to undo`);
    const before = new Set(e.restored ?? []);
    const conflicts = reverse(d, e, "undo");
    const restored = (e.restored ?? []).filter((i) => !before.has(i)).map((i) => ({ root: e.items[i].root, path: e.items[i].path }));
    return { ok: conflicts.length === 0, entry: e.id, op: e.op, state: e.state, restored, conflicts, recovered };
  } catch (err) {
    if (err instanceof Killed) killed = true;
    throw asRefusal(err);
  } finally {
    if (!killed) unlock();
  }
}
