/**
 * The file journal (road-to-a-project-tree-that-keeps-its-references R7, step 2.1).
 *
 * Every write the file service makes has an entry here BEFORE it touches the
 * person's files: what each step will do, the identity of every touched path
 * before and after (./hash.ts), and a pre-image copy of any file whose bytes a
 * step replaces. Each step's progress is saved before and after its write, so a
 * process killed at any point leaves an entry that recovery (./ops.ts) brings
 * back to the state before, or names as a conflict. Undo reads the same entry.
 *
 * Store: `<state root>/file-journal/<id>/entry.json` plus `<id>/pre/<n>`
 * (store-manifest row `file-journal`). Entries that ended (applied, undone,
 * rolled back) older than 30 days, or beyond the newest 100, are pruned on each
 * new entry; `files journal drop|clear` removes them by hand; a conflict or an
 * unfinished entry stays until recovered or dropped.
 */

import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";

import { confineBelow, confineDir, copyTreeConfined, recoverAsides, removeConfined, RemovedInPart, renameConfined, stillConfined, writeConfined, type ConfinedDir } from "../plain-dir.js";
import { existingConfined, listConfined, readConfined, readConfinedText } from "../plain-read.js";
import { FileRefused } from "./paths.js";
import type { TreeHash } from "./hash.js";
import type { Ident } from "./paths.js";

export const JOURNAL_DIR_NAME = "file-journal";
export const KEEP_DAYS = 30;
export const KEEP_ENDED = 100;

export type StepOp = "create" | "mkdir" | "rename" | "copy" | "remove" | "trash" | "write";
export type StepState = "pending" | "reserving" | "acting" | "done";

export interface Step {
  op: StepOp;
  /** Which item of the entry this step belongs to (undo and conflicts go per item). */
  item: number;
  /** The path the step acts on (create, mkdir, remove, trash, write) or moves from (rename, copy). Absolute. */
  from: string;
  /** Where a rename or copy lands. Absolute. */
  to?: string;
  /** Identity at `from` before the step. */
  pre: TreeHash;
  /** Identity the step leaves at its destination (`to`, or `from` for create/mkdir/write, the trash path for trash). */
  post: TreeHash;
  /** A remove after a verified copy restores from here. */
  restoreFrom?: string;
  /** Where trash put it (macOS, Linux); null where the system does not say (Windows: a pre-image is kept). */
  trashPath?: string | null;
  /** A pre-image in `<id>/pre/` (write; trash on Windows). */
  preImage?: string;
  /** Identities recorded at planning: `from` itself and the folders `from` and `to` are in (A9: a swap is refused). */
  fromId?: Ident | null;
  fromParentId?: Ident | null;
  toParentId?: Ident | null;
  /** The unique temporary name a create, mkdir or copy builds at first (ours by its name). */
  tmp?: string;
  /** What this step made, by identity, once made: only that is ever removed again (R1). */
  madeId?: Ident | null;
  /** The placeholder a no-replace move reserved at its target, by identity. */
  placeholderId?: Ident | null;
  /** The same three for the reversal's own writes. */
  undoTmp?: string;
  undoMadeId?: Ident | null;
  undoPlaceholderId?: Ident | null;
  /** The real roots the step's paths must stay inside. */
  roots: string[];
  state: StepState;
  /** Set while undo or recovery reverses the step. */
  undo?: StepState;
}

export interface Item {
  op: string;
  root: string;
  path: string;
  toRoot?: string;
  to?: string;
  /** What must hold for an undo: each path's identity now (null = absent). */
  check: { abs: string; hash: TreeHash }[];
  /** A folder's file identities when it was written, to name what changed in a conflict (capped). */
  manifest?: Record<string, string>;
  /** Relative links whose meaning a move changes (they now point elsewhere). */
  relinked?: string[];
  /** Files with more than one hard link: a copy across roots makes them separate files. */
  hardLinks?: number;
}

export type EntryState = "prepared" | "applying" | "applied" | "undoing" | "undone" | "rolled-back" | "conflict";

export interface Conflict {
  item: number;
  root: string;
  path: string;
  reason: string;
  /** Files below a folder that changed since. */
  changed?: string[];
}

export interface JournalEntry {
  schema: 1;
  id: string;
  op: string;
  createdAt: string;
  updatedAt: string;
  state: EntryState;
  items: Item[];
  steps: Step[];
  conflicts?: Conflict[];
  /** Items an undo or recovery put back. */
  restored?: number[];
  /** While undoing: the items undo found changed (blocked), saved before any step is reversed; recovery leaves them as they are. */
  blocked?: number[];
  pid: number;
}

export class Journal {
  constructor(public readonly dir: string) {}

  static at(stateRoot: string): Journal {
    return new Journal(path.join(stateRoot, JOURNAL_DIR_NAME));
  }

  entryDir(id: string): string {
    if (!/^[0-9]{13}-[0-9a-f]{8}$/.test(id)) throw new FileRefused("no-entry", `not a journal entry: ${id}`);
    return path.join(this.dir, id);
  }

  /** The journal folder below the state root, a plain folder (made when missing): never followed through a link. */
  private box(): ConfinedDir {
    return confineDir(path.dirname(this.dir), [path.basename(this.dir)], (d, real) => `${d} is a link; the file journal is kept only inside ${real}`);
  }

  /** `<journal>/<parts…>` as it stands, reached through no link; null otherwise. Creates nothing. */
  private found(...parts: string[]): ConfinedDir | null {
    return existingConfined(path.dirname(this.dir), [path.basename(this.dir), ...parts], (d, real) => `${d} is a link; the file journal is kept only inside ${real}`);
  }

  /** A new entry, saved (with its pre-images) before any write happens. */
  begin(op: string, items: Item[], steps: Step[], preImages: { name: string; from: string }[] = []): JournalEntry {
    const jc = this.box();
    this.prune();
    let id: string;
    do id = `${Date.now()}-${crypto.randomBytes(4).toString("hex")}`;
    while (present(path.join(jc.dir, id)));
    try {
      const entry = confineBelow(jc, [id], (d) => `${d} is a link; ${jc.message}`);
      const pre = confineBelow(entry, ["pre"], (d) => `${d} is a link; ${jc.message}`);
      // A link inside a pre-imaged folder is refused, never copied through (the helper cannot recreate a link).
      // A script keeps its execute bit, so an undo through the pre-image puts back a runnable file.
      for (const p of preImages) copyTreeConfined(pre, p.name, p.from, { exclusive: true, keepExecutable: true });
      const now = new Date().toISOString();
      const e: JournalEntry = { schema: 1, id, op, createdAt: now, updatedAt: now, state: "prepared", items, steps, pid: process.pid };
      this.save(e);
      return e;
    } catch (err) {
      this.removeIn(jc, id);
      throw err;
    }
  }

  /** Atomic: a temp file renamed over entry.json, flushed first; only in the entry's own folder. */
  save(e: JournalEntry): void {
    e.updatedAt = new Date().toISOString();
    const dir = this.entryDir(e.id);
    const c = this.found(e.id);
    if (!c) throw new Error(`${dir} is a link or not a plain folder inside ${this.dir}; the journal entry is not saved`);
    writeConfined(c, "entry.json", JSON.stringify(e, null, 1), {
      rename: (tmp, file) => {
        const fd = fs.openSync(tmp, fs.constants.O_RDWR | (fs.constants.O_NOFOLLOW ?? 0));
        try {
          fs.fsyncSync(fd);
        } finally {
          fs.closeSync(fd);
        }
        fs.renameSync(tmp, file);
      },
    });
  }

  preImagePath(id: string, name: string): string {
    return path.join(this.entryDir(id), "pre", name);
  }

  /**
   * The path of a pre-image as it stands in the entry's own `pre/` folder, or null when that
   * folder is a link or not a plain folder of this journal, or the copy at the name is a link.
   * What is read from it is still checked against the recorded hash by the caller.
   */
  preImageFound(id: string, name: string): string | null {
    this.entryDir(id);
    if (!name || name !== path.basename(name) || name === "." || name === "..") return null;
    const c = this.found(id, "pre");
    if (!c) return null;
    const p = path.join(c.dir, name);
    try {
      return fs.lstatSync(p).isSymbolicLink() ? null : p;
    } catch {
      return null;
    }
  }

  /** The bytes of a pre-image or pending write, read only from the entry's own `pre/` folder (never through a link). */
  readPre(id: string, name: string): Buffer {
    this.entryDir(id);
    const c = this.found(id, "pre");
    const b = c && readConfined(c, name, Number.MAX_SAFE_INTEGER);
    if (!b) throw new FileRefused("no-entry", `the journal's copy ${name} of entry ${id} is gone or behind a link`);
    return b;
  }

  /** A pending write's new content, created in the entry's own `pre/` folder (0600; refused behind a link or over an existing name). */
  writePre(id: string, name: string, content: Buffer): void {
    const dir = path.join(this.entryDir(id), "pre");
    const c = this.found(id, "pre");
    if (!c) throw new Error(`${dir} is a link or not a plain folder inside ${this.dir}; nothing is written there`);
    writeConfined(c, name, content, { exclusive: true });
  }

  load(id: string): JournalEntry {
    this.entryDir(id);
    const c = this.found(id);
    const text = c && readConfinedText(c, "entry.json");
    if (text === null || text === undefined) throw new FileRefused("no-entry", `no journal entry ${id}`);
    return JSON.parse(text) as JournalEntry;
  }

  ids(): string[] {
    const jc = this.found();
    if (!jc) return [];
    return listConfined(jc)
      .filter((n) => {
        if (!/^[0-9]{13}-[0-9a-f]{8}$/.test(n)) return false;
        try {
          return fs.lstatSync(path.join(jc.dir, n, "entry.json")).isFile();
        } catch {
          return false;
        }
      })
      .sort();
  }

  /** Every entry, newest first. A torn entry (no readable entry.json) is skipped. */
  list(): JournalEntry[] {
    const out: JournalEntry[] = [];
    for (const id of this.ids().reverse()) {
      try {
        out.push(this.load(id));
      } catch {
        /* torn: begin() was killed before its first save; prune drops it */
      }
    }
    return out;
  }

  /** Removes one entry folder, only while the journal folder is the plain one below the root. */
  private remove(id: string): void {
    this.entryDir(id);
    const jc = this.found();
    if (jc) this.removeIn(jc, id);
  }

  /** A recursive remove whose stopped rest is left aside: the name is free, and the next prune finishes it. */
  private removeIn(jc: ConfinedDir, name: string): void {
    try {
      removeConfined(jc, name, { recursive: true });
    } catch (e) {
      if (!(e instanceof RemovedInPart)) throw e;
    }
  }

  drop(id: string, waitMs = 3000): void {
    const unlock = this.lock(waitMs);
    try {
      this.dropLocked(id);
    } finally {
      unlock();
    }
  }

  private dropLocked(id: string): void {
    this.entryDir(id);
    if (!this.found(id)) throw new FileRefused("no-entry", `no journal entry ${id}`);
    const e = this.load(id);
    if (e.state === "applying" || e.state === "undoing" || e.state === "prepared") throw new FileRefused("busy", `entry ${id} is unfinished; run files recover first`);
    this.remove(id);
  }

  /** Remove every ended entry (applied, undone, rolled back, conflict). Returns how many. */
  clear(waitMs = 3000): number {
    const unlock = this.lock(waitMs);
    try {
      return this.clearLocked();
    } finally {
      unlock();
    }
  }

  private clearLocked(): number {
    const jc = this.found();
    if (jc) recoverAsides(jc);
    let n = 0;
    for (const e of this.list()) {
      if (e.state === "applying" || e.state === "undoing" || e.state === "prepared") continue;
      this.remove(e.id);
      n++;
    }
    return n;
  }

  /**
   * Retention: ended entries (applied, undone, rolled back) older than KEEP_DAYS or past
   * the newest KEEP_ENDED; a conflict older than KEEP_DAYS (its files stay as they are,
   * only the record goes); a folder whose entry.json is missing (older than a minute) or
   * unreadable (older than KEEP_DAYS). An unfinished entry is never pruned.
   */
  prune(now = Date.now()): void {
    const jc = this.found();
    if (!jc) return;
    recoverAsides(jc);
    const old = (ms: number) => now - ms > KEEP_DAYS * 86_400_000;
    for (const n of listConfined(jc)) {
      if (!/^[0-9]{13}-[0-9a-f]{8}$/.test(n)) continue;
      const created = Number(n.slice(0, 13));
      const entry = this.found(n);
      const text = entry && readConfinedText(entry, "entry.json");
      if (!entry || !present(path.join(entry.dir, "entry.json"))) {
        if (now - created > 60_000) this.removeIn(jc, n);
        continue;
      }
      try {
        JSON.parse(text ?? "");
      } catch {
        if (old(created)) this.removeIn(jc, n);
      }
    }
    const all = this.list();
    for (const e of all) if (e.state === "conflict" && old(Date.parse(e.createdAt))) this.remove(e.id);
    const ended = all.filter((e) => e.state === "applied" || e.state === "undone" || e.state === "rolled-back");
    ended.forEach((e, i) => {
      if (old(Date.parse(e.createdAt)) || i >= KEEP_ENDED) this.remove(e.id);
    });
  }

  /**
   * One writer at a time: a lock folder holding the owner's pid. A dead owner's lock is
   * taken over by renaming it aside under a unique name first — only one contender's
   * rename succeeds — and re-reading the pid of what was renamed: a live owner's lock
   * (taken meanwhile) is put back and waited for. Everything happens in the journal folder
   * as it was checked: a link at the lock's name is refused (no pid is read through it),
   * and the release removes the lock only while the folder is still that one and the lock
   * is the one this call made (device and inode), never another writer's.
   */
  lock(waitMs = 3000): () => void {
    const jc = this.box();
    const lock = path.join(jc.dir, ".lock");
    const moved = () => new Error(`${jc.message} (the folder changed; nothing was locked)`);
    const until = Date.now() + waitMs;
    for (;;) {
      if (!stillConfined(jc)) throw moved();
      let st: fs.BigIntStats | undefined;
      try {
        st = fs.lstatSync(lock, { bigint: true });
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
      }
      if (st && !st.isDirectory()) throw new Error(`${lock} is a link or not a folder; the file journal is not locked through it`);
      if (!st) {
        try {
          fs.mkdirSync(lock);
        } catch (e) {
          if ((e as NodeJS.ErrnoException).code === "EEXIST") continue;
          throw e;
        }
        const made = fs.lstatSync(lock, { bigint: true });
        const mine: ConfinedDir = { dir: lock, message: jc.message, dev: made.dev, ino: made.ino };
        const release = () => {
          try {
            const now = fs.lstatSync(lock, { bigint: true });
            if (stillConfined(jc) && now.isDirectory() && now.dev === mine.dev && now.ino === mine.ino) fs.rmSync(lock, { recursive: true, force: true });
          } catch {
            /* already gone */
          }
        };
        try {
          if (!made.isDirectory() || !stillConfined(jc)) throw moved();
          writeConfined(mine, "pid", String(process.pid), { exclusive: true });
        } catch (e) {
          release();
          throw e;
        }
        return release;
      }
      if (lockIsStale(jc, ".lock")) {
        const aside = `.lock.stale-${process.pid}-${crypto.randomBytes(4).toString("hex")}`;
        try {
          renameConfined(jc, ".lock", aside);
        } catch {
          if (!stillConfined(jc)) throw moved();
          continue; // another contender took it aside first
        }
        if (lockIsStale(jc, aside)) this.removeIn(jc, aside);
        else {
          try {
            renameConfined(jc, aside, ".lock");
          } catch {
            this.removeIn(jc, aside);
          }
        }
        continue;
      }
      if (Date.now() > until) throw new FileRefused("busy", "another file operation is running; try again in a moment");
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
    }
  }
}
/** Anything at `p`, a link included. */
function present(p: string): boolean {
  try {
    fs.lstatSync(p);
    return true;
  } catch {
    return false;
  }
}

/**
 * The lock `<jc>/<name>` is stale: its owner's pid (read only from a plain file in a plain
 * lock folder of the checked journal folder) is gone, or it has no pid and is old. A link
 * there, or a folder no longer the one checked, is never stale: nothing is taken over through it.
 */
function lockIsStale(jc: ConfinedDir, name: string): boolean {
  if (!stillConfined(jc)) return false;
  const dir = path.join(jc.dir, name);
  let st: fs.BigIntStats;
  try {
    st = fs.lstatSync(dir, { bigint: true });
  } catch {
    return false; // gone: the next round sees that
  }
  if (!st.isDirectory()) return false;
  const lockDir: ConfinedDir = { dir, message: jc.message, dev: st.dev, ino: st.ino };
  const text = readConfinedText(lockDir, "pid", 64);
  if (text === null) {
    // No pid yet (a writer between mkdir and its pid write), or not a plain file: stale only when old.
    return Date.now() - Number(st.mtimeMs) > 10_000;
  }
  const pid = Number(text);
  if (!Number.isInteger(pid) || pid <= 0) return true;
  if (pid === process.pid) return true;
  try {
    process.kill(pid, 0);
    return false;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code !== "EPERM";
  }
}
