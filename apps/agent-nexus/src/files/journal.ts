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

  /** A new entry, saved (with its pre-images) before any write happens. */
  begin(op: string, items: Item[], steps: Step[], preImages: { name: string; from: string }[] = []): JournalEntry {
    fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    this.prune();
    let id: string;
    do id = `${Date.now()}-${crypto.randomBytes(4).toString("hex")}`;
    while (fs.existsSync(path.join(this.dir, id)));
    const dir = path.join(this.dir, id);
    fs.mkdirSync(path.join(dir, "pre"), { recursive: true, mode: 0o700 });
    for (const p of preImages) fs.cpSync(p.from, path.join(dir, "pre", p.name), { recursive: true, verbatimSymlinks: true, errorOnExist: true, force: false });
    const now = new Date().toISOString();
    const e: JournalEntry = { schema: 1, id, op, createdAt: now, updatedAt: now, state: "prepared", items, steps, pid: process.pid };
    this.save(e);
    return e;
  }

  /** Atomic: a temp file renamed over entry.json, flushed first. */
  save(e: JournalEntry): void {
    e.updatedAt = new Date().toISOString();
    const file = path.join(this.entryDir(e.id), "entry.json");
    const tmp = `${file}.${process.pid}.tmp`;
    const fd = fs.openSync(tmp, "w", 0o600);
    try {
      fs.writeSync(fd, JSON.stringify(e, null, 1));
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(tmp, file);
  }

  preImagePath(id: string, name: string): string {
    return path.join(this.entryDir(id), "pre", name);
  }

  load(id: string): JournalEntry {
    const file = path.join(this.entryDir(id), "entry.json");
    let text: string;
    try {
      text = fs.readFileSync(file, "utf8");
    } catch {
      throw new FileRefused("no-entry", `no journal entry ${id}`);
    }
    return JSON.parse(text) as JournalEntry;
  }

  ids(): string[] {
    let names: string[] = [];
    try {
      names = fs.readdirSync(this.dir);
    } catch {
      return [];
    }
    return names.filter((n) => /^[0-9]{13}-[0-9a-f]{8}$/.test(n) && fs.existsSync(path.join(this.dir, n, "entry.json"))).sort();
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

  drop(id: string, waitMs = 3000): void {
    const unlock = this.lock(waitMs);
    try {
      this.dropLocked(id);
    } finally {
      unlock();
    }
  }

  private dropLocked(id: string): void {
    const dir = this.entryDir(id);
    if (!fs.existsSync(dir)) throw new FileRefused("no-entry", `no journal entry ${id}`);
    const e = this.load(id);
    if (e.state === "applying" || e.state === "undoing" || e.state === "prepared") throw new FileRefused("busy", `entry ${id} is unfinished; run files recover first`);
    fs.rmSync(dir, { recursive: true, force: true });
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
    let n = 0;
    for (const e of this.list()) {
      if (e.state === "applying" || e.state === "undoing" || e.state === "prepared") continue;
      fs.rmSync(this.entryDir(e.id), { recursive: true, force: true });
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
    let names: string[] = [];
    try {
      names = fs.readdirSync(this.dir);
    } catch {
      return;
    }
    const old = (ms: number) => now - ms > KEEP_DAYS * 86_400_000;
    for (const n of names) {
      if (!/^[0-9]{13}-[0-9a-f]{8}$/.test(n)) continue;
      const created = Number(n.slice(0, 13));
      const file = path.join(this.dir, n, "entry.json");
      if (!fs.existsSync(file)) {
        if (now - created > 60_000) fs.rmSync(path.join(this.dir, n), { recursive: true, force: true });
        continue;
      }
      try {
        JSON.parse(fs.readFileSync(file, "utf8"));
      } catch {
        if (old(created)) fs.rmSync(path.join(this.dir, n), { recursive: true, force: true });
      }
    }
    const all = this.list();
    for (const e of all) if (e.state === "conflict" && old(Date.parse(e.createdAt))) fs.rmSync(this.entryDir(e.id), { recursive: true, force: true });
    const ended = all.filter((e) => e.state === "applied" || e.state === "undone" || e.state === "rolled-back");
    ended.forEach((e, i) => {
      if (old(Date.parse(e.createdAt)) || i >= KEEP_ENDED) fs.rmSync(this.entryDir(e.id), { recursive: true, force: true });
    });
  }

  /**
   * One writer at a time: a lock folder holding the owner's pid. A dead owner's lock is
   * taken over by renaming it aside under a unique name first — only one contender's
   * rename succeeds — and re-reading the pid of what was renamed: a live owner's lock
   * (taken meanwhile) is put back and waited for.
   */
  lock(waitMs = 3000): () => void {
    fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    const lock = path.join(this.dir, ".lock");
    const until = Date.now() + waitMs;
    for (;;) {
      try {
        fs.mkdirSync(lock);
        fs.writeFileSync(path.join(lock, "pid"), String(process.pid));
        return () => fs.rmSync(lock, { recursive: true, force: true });
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
        if (lockIsStale(lock)) {
          const aside = `${lock}.stale-${process.pid}-${crypto.randomBytes(4).toString("hex")}`;
          try {
            fs.renameSync(lock, aside);
          } catch {
            continue; // another contender took it aside first
          }
          if (lockIsStale(aside)) fs.rmSync(aside, { recursive: true, force: true });
          else {
            try {
              fs.renameSync(aside, lock);
            } catch {
              fs.rmSync(aside, { recursive: true, force: true });
            }
          }
          continue;
        }
        if (Date.now() > until) throw new FileRefused("busy", "another file operation is running; try again in a moment");
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
      }
    }
  }
}
function lockIsStale(lock: string): boolean {
  let pid = NaN;
  try {
    pid = Number(fs.readFileSync(path.join(lock, "pid"), "utf8"));
  } catch {
    // No pid yet: stale only when old (a writer between mkdir and its pid write).
    try {
      return Date.now() - fs.statSync(lock).mtimeMs > 10_000;
    } catch {
      return true;
    }
  }
  if (!Number.isInteger(pid) || pid <= 0) return true;
  if (pid === process.pid) return true;
  try {
    process.kill(pid, 0);
    return false;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code !== "EPERM";
  }
}
