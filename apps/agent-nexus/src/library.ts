/**
 * The session library and vault (road-to-agent-switch-v3-central Phase 4).
 *
 * Library: per session key (ADR-007) a name, tags, pinned, archived and
 * auto-kept — in the event store, never in the app's localStorage. Archived is
 * not trash: an archived session stays on disk and can come back. A conversation
 * across clears has one entry, at its root key (road-to-a-window-that-keeps-its-
 * conversation D5): `conversationEntry` reads it — an entry an older version wrote
 * under a later part is read too — and `updateConversation` writes it, moving
 * such an entry to the root on the way. Vault copies stay per part key: a kept
 * conversation is copied with every part (F9).
 *
 * Vault: a verified copy of every kept session (pinned, or auto-kept because it
 * has an open PR) under `<root>/vault/`, so Claude's own cleanup cannot take it:
 * the transcript, the session's folder, and its file history. Copy, hash, never
 * move; a kept session whose transcript is gone shows "transcript gone" and can
 * be restored from the vault. Sessions that are neither pinned nor auto-kept are
 * never copied.
 *
 * Retention: a copy whose session is no longer kept (unpinned, or auto-keep
 * released) is pruned once it is older than the age cap (90 days by default)
 * or, oldest first, while the vault is over the size cap (off by default). A
 * kept session's copy, and any copy whose original transcript is gone, is never
 * pruned by the rule: it may be the only copy left, and `sessions vault clear`
 * is the person's own way to remove it. A cleared session is not auto-kept
 * again until the person keeps it (a pin). Pruning and clearing remove vault
 * folders only, never the provider's transcript, and never through a symlink
 * or outside the vault.
 */

import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";

import { confineBelow, confineDir, copyTreeConfined, inConfined, isAside, recoverAsides, removeConfined, RemovedInPart, renameConfined, stillConfined, writeConfined, type ConfinedDir, type EntryIdentity } from "./plain-dir.js";
import { existingConfined, readConfined } from "./plain-read.js";
import { claudeProjectsRoot } from "./sessions.js";
import { openDriverSync } from "./store/driver.js";
import type { Store } from "./store/store.js";

export interface LibraryEntry {
  key: string;
  name: string | null;
  tags: string[];
  pinned: boolean;
  archived: boolean;
  autoKept: boolean;
  updatedAt: string;
}

const now = () => new Date().toISOString();

function row(r: any): LibraryEntry {
  return { key: r.key, name: r.name ?? null, tags: JSON.parse(r.tags ?? "[]"), pinned: !!r.pinned, archived: !!r.archived, autoKept: !!r.auto_kept, updatedAt: r.updated_at };
}

export function libraryEntry(store: Store, key: string): LibraryEntry | null {
  const r = store.db.get("SELECT * FROM library WHERE key = ?", key);
  return r ? row(r) : null;
}

export function libraryAll(store: Store): LibraryEntry[] {
  return store.db.all("SELECT * FROM library ORDER BY updated_at DESC").map(row);
}

type LibraryChange = Partial<Pick<LibraryEntry, "name" | "pinned" | "archived" | "autoKept">> & { addTag?: string; removeTag?: string };

/**
 * Change one entry. Names are trimmed to 120 characters; tags to 20 of 40 characters each. Read and written in one store
 * transaction (environment-repository 5.5o): a name, tag or archive write never writes back a pin or auto-keep another
 * process changed after it was read.
 */
export function updateLibrary(store: Store, key: string, change: LibraryChange): LibraryEntry {
  return store.write(() => updateLibraryIn(store, key, change));
}

function updateLibraryIn(store: Store, key: string, change: LibraryChange): LibraryEntry {
  if (change.pinned === true) setKeepOptOut(store, key, false);
  const cur = libraryEntry(store, key) ?? { key, name: null, tags: [], pinned: false, archived: false, autoKept: false, updatedAt: now() };
  const tags = new Set(cur.tags);
  if (change.addTag) {
    const t = change.addTag.trim().slice(0, 40);
    if (t) tags.add(t);
  }
  if (change.removeTag) tags.delete(change.removeTag);
  const next: LibraryEntry = {
    ...cur,
    name: change.name === undefined ? cur.name : change.name ? change.name.trim().slice(0, 120) : null,
    tags: [...tags].slice(0, 20),
    pinned: change.pinned ?? cur.pinned,
    archived: change.archived ?? cur.archived,
    autoKept: change.autoKept ?? cur.autoKept,
    updatedAt: now(),
  };
  store.db.run(
    `INSERT INTO library (key, name, tags, pinned, archived, auto_kept, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (key) DO UPDATE SET name = excluded.name, tags = excluded.tags, pinned = excluded.pinned, archived = excluded.archived, auto_kept = excluded.auto_kept, updated_at = excluded.updated_at`,
    key,
    next.name,
    JSON.stringify(next.tags),
    next.pinned ? 1 : 0,
    next.archived ? 1 : 0,
    next.autoKept ? 1 : 0,
    next.updatedAt,
  );
  return next;
}

export const kept = (e: LibraryEntry | null) => !!e && (e.pinned || e.autoKept);

/** A conversation as the library reads it: its root key and its parts, oldest first (the session core's `Conversation`). */
export interface ConversationKeys {
  root: string;
  parts: readonly string[];
}

/** A key that is no part of a longer conversation. */
export const onePart = (key: string): ConversationKeys => ({ root: key, parts: [key] });

/**
 * The conversation's entry (D5), under its root key. An entry stored under a later part (written before
 * entries moved to the root) is read with it: the root's name wins, else the newest part's; tags join;
 * pinned and auto-kept hold when any part has them; archived is the root's, else whether any part is.
 */
export function conversationEntry(store: Store, conv: ConversationKeys): LibraryEntry | null {
  const root = libraryEntry(store, conv.root);
  const later = conv.parts.filter((k) => k !== conv.root).map((k) => libraryEntry(store, k)).filter((e): e is LibraryEntry => e !== null).reverse();
  if (!later.length) return root;
  const all = root ? [root, ...later] : later;
  return {
    key: conv.root,
    name: all.find((e) => e.name)?.name ?? null,
    tags: [...new Set(all.flatMap((e) => e.tags))].slice(0, 20),
    pinned: all.some((e) => e.pinned),
    archived: root ? root.archived : later.some((e) => e.archived),
    autoKept: all.some((e) => e.autoKept),
    updatedAt: all.map((e) => e.updatedAt).sort().pop()!,
  };
}

/** Change the conversation's entry, at its root. Entries under later parts move into it first. One store transaction, as `updateLibrary`. */
export function updateConversation(store: Store, conv: ConversationKeys, change: LibraryChange): LibraryEntry {
  return store.write(() => updateConversationIn(store, conv, change));
}

function updateConversationIn(store: Store, conv: ConversationKeys, change: LibraryChange): LibraryEntry {
  const later = conv.parts.filter((k) => k !== conv.root && libraryEntry(store, k) !== null);
  if (later.length) {
    const merged = conversationEntry(store, conv)!;
    const optedOut = [conv.root, ...later].some((k) => keepOptedOut(store, k));
    store.db.run(
      `INSERT INTO library (key, name, tags, pinned, archived, auto_kept, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (key) DO UPDATE SET name = excluded.name, tags = excluded.tags, pinned = excluded.pinned, archived = excluded.archived, auto_kept = excluded.auto_kept, updated_at = excluded.updated_at`,
      conv.root,
      merged.name,
      JSON.stringify(merged.tags),
      merged.pinned ? 1 : 0,
      merged.archived ? 1 : 0,
      merged.autoKept ? 1 : 0,
      merged.updatedAt,
    );
    for (const k of later) {
      store.db.run("DELETE FROM library WHERE key = ?", k);
      setKeepOptOut(store, k, false);
    }
    if (optedOut) setKeepOptOut(store, conv.root, true);
  }
  return updateLibraryIn(store, conv.root, change);
}

/**
 * A keep write (pin, unpin, auto-keep) of a conversation under its account's vault lock (environment-repository 5.5o):
 * a copy, retention, restore or clear of the account never acts between its own read of the keep state and this write,
 * so a pin never lands after retention decided the copy is unkept, and an auto-keep never lands after a clear released
 * the conversation. `decide` is asked once the lock is held, with the entry as it stands then; null writes nothing and
 * returns null. Waits for the lock as a copy does, then `VaultBusy`; inside a lock this process holds, `VaultBusy` at once.
 */
export function keepConversation(store: Store, root: string, conv: ConversationKeys, decide: (cur: LibraryEntry | null) => LibraryChange | null, opts: VaultLockOptions = {}): LibraryEntry | null {
  vaultDir(root, conv.root); // checks the key's parts
  const [provider, account] = conv.root.split("/") as [string, string];
  return withAccountLock(
    store,
    root,
    provider,
    account,
    () => store.write(() => {
      const change = decide(conversationEntry(store, conv));
      return change ? updateConversationIn(store, conv, change) : null;
    }),
    opts.lockWaitMs ?? LOCK_WAIT_MS,
  );
}

/**
 * `sessions vault <session>`'s pin of the copies it just made (5.5o): written under the account's lock and only while every
 * key in `copied` still has its vault row, so a clear that came between the copy and the pin is not answered with a pin
 * of nothing. Null: a copy was cleared meanwhile, nothing pinned.
 */
export function keepCopied(store: Store, root: string, conv: ConversationKeys, copied: readonly string[], opts: VaultLockOptions = {}): LibraryEntry | null {
  vaultDir(root, conv.root); // checks the key's parts
  const [provider, account] = conv.root.split("/") as [string, string];
  return withAccountLock(
    store,
    root,
    provider,
    account,
    () => {
      // A copy of these keys stopped while it was published (5.5n) is settled first: a row whose folder another copy
      // removed is not taken for the copy just made.
      settlePublications(store, root, provider, account, existingConfined(root, ["vault", provider, account], deletedOnly));
      // A copy settling could not decide is left alone (5.5r): nothing is pinned over it.
      const open = [...new Set([...conv.parts, ...copied])].find((k) => unsettled(store, k));
      if (open) throw new Error(`an earlier copy of ${open} is not settled yet (it is kept as it is); nothing was pinned`);
      return store.write(() => (copied.every((k) => vaultEntry(store, k)) ? updateConversationIn(store, conv, { pinned: true }) : null));
    },
    opts.lockWaitMs ?? LOCK_WAIT_MS,
  );
}

/**
 * The background round's auto-keep (`on`: an open PR) or its release (`on` false: the PR closed), decided under the lock:
 * a conversation a clear opted out of auto-keep is not kept again, and only one still auto-kept is released.
 */
export function keepAuto(store: Store, root: string, conv: ConversationKeys, on: boolean, opts: VaultLockOptions = {}): LibraryEntry | null {
  return keepConversation(store, root, conv, (cur) => (on ? (!cur?.autoKept && !keepOptedOut(store, conv.root) ? { autoKept: true } : null) : cur?.autoKept ? { autoKept: false } : null), opts);
}

// The person cleared this session's copy: auto-keep leaves it alone until they keep it again.
// Created here, not in the store schema, so an older store file gains it on first use.
const OPT_OUT_TABLE = "CREATE TABLE IF NOT EXISTS library_keep_cleared (key TEXT PRIMARY KEY, at TEXT NOT NULL)";

export function keepOptedOut(store: Store, key: string): boolean {
  store.db.exec(OPT_OUT_TABLE);
  return !!store.db.get("SELECT 1 AS x FROM library_keep_cleared WHERE key = ?", key);
}

function setKeepOptOut(store: Store, key: string, on: boolean): void {
  store.db.exec(OPT_OUT_TABLE);
  if (on) store.db.run("INSERT OR REPLACE INTO library_keep_cleared (key, at) VALUES (?, ?)", key, now());
  else store.db.run("DELETE FROM library_keep_cleared WHERE key = ?", key);
}

export interface Searchable {
  key: string;
  summary: string | null;
  cwd: string | null;
  branch: string | null;
  prs: number[];
}

/** Case-insensitive search over name, tags, summary, folder, branch and PR number. Pure. */
export function searchSessions<T extends Searchable>(rows: readonly T[], entries: ReadonlyMap<string, LibraryEntry>, query: string): T[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return [...rows];
  return rows.filter((r) => {
    const e = entries.get(r.key);
    const hay = [e?.name, ...(e?.tags ?? []), r.summary, r.cwd, r.branch, ...r.prs.map((n) => `#${n}`)].filter(Boolean).join(" ").toLowerCase();
    return words.every((w) => hay.includes(w));
  });
}

// ---------- deadline ----------

export const DEFAULT_CLEANUP_DAYS = 30;

/** `cleanupPeriodDays` from a Claude config dir's settings, else Claude's default. */
export function cleanupPeriodDays(configDir: string): number {
  try {
    const v = JSON.parse(fs.readFileSync(path.join(configDir, "settings.json"), "utf8")).cleanupPeriodDays;
    return typeof v === "number" && v > 0 ? v : DEFAULT_CLEANUP_DAYS;
  } catch {
    return DEFAULT_CLEANUP_DAYS;
  }
}

export type KeptState = { state: "kept"; bytes: number } | { state: "at-risk"; daysLeft: number } | { state: "lost" };

/** What the Library's "Kept?" column says. Pure. */
export function keptState(opts: { vaultBytes: number | null; transcriptExists: boolean; mtimeMs: number | null; periodDays: number; nowMs: number }): KeptState {
  if (opts.vaultBytes !== null) return { state: "kept", bytes: opts.vaultBytes };
  if (!opts.transcriptExists || opts.mtimeMs === null) return { state: "lost" };
  const left = opts.mtimeMs + opts.periodDays * 86_400_000 - opts.nowMs;
  return { state: "at-risk", daysLeft: Math.max(0, Math.ceil(left / 86_400_000)) };
}

// ---------- vault ----------

/** Another copy, restore, prune or clear holds the account's vault folder (environment-repository 5.5k). */
export class VaultBusy extends Error {}

export interface VaultLockOptions {
  /** How long to wait for the account's lock before giving up with `VaultBusy`. */
  lockWaitMs?: number;
}

export interface VaultCopyOptions extends VaultLockOptions {
  /**
   * Asked again once the account's lock is held: false and nothing is copied (`VaultSkipped`). A copy decided before a
   * clear released the session (the background round's "still kept?") is not made after it.
   */
  onlyIf?: () => boolean;
}

/** A restore with nothing to do: no copy in the vault, its transcript still there, or where it came from not known. */
export class VaultNothingToRestore extends Error {}

/** A copy whose `onlyIf` no longer held once the account's lock was taken: nothing was copied. */
export class VaultSkipped extends Error {}

/**
 * The account's lock (environment-repository 5.5k): `BEGIN IMMEDIATE` held on a small SQLite file of its own beside the
 * store (`<store>/vault-locks/<hash of the vault's real path and the account>.db`, which never holds a row). The OS
 * drops it when its holder ends, a crash included, so there is no stale lock to judge and none to take over; and nothing
 * of it is made inside the vault, so nothing lands behind an account folder swapped for a link. Not the vendored
 * `withConfinedLock`, whose lock folder is made by its full path in the folder it guards (an account folder swapped right
 * before that mkdir gets the lock behind the link) and is taken over by age; and not the store's own write lock, which
 * event ingest waits on, held through a clear's removals.
 */
const LOCK_WAIT_MS = 10_000;
/** A retention round does not wait long for one account: a copy it cannot settle now is decided next round. */
const PRUNE_WAIT_MS = 2_000;
/** The accounts (lock file names) whose lock this process is taking or holds right now. */
const lockedHere = new Set<string>();

/**
 * The lock file of one account of the vault at `root`. The key is case-folded: on a case-insensitive volume `work` and
 * `Work` are one account folder and must be one lock (on a case-sensitive one two accounts so named share a lock, which
 * only serialises them). Kept once made: removing it while another opener waits on it would let two in.
 */
export function vaultLockFile(store: Store, root: string, provider: string, account: string): string {
  let real: string;
  try {
    real = fs.realpathSync.native(root);
  } catch {
    real = path.resolve(root);
  }
  const folded = `${real}\0${provider}\0${account}`.normalize("NFC").toLowerCase();
  const name = crypto.createHash("sha256").update(folded).digest("hex").slice(0, 32);
  return path.join(path.dirname(store.file), "vault-locks", `${name}.db`);
}

const isBusy = (e: unknown) => (e as { errcode?: number }).errcode === 5 || /database is locked|SQLITE_BUSY/.test(String((e as Error)?.message));

/**
 * The mark of a lock file (environment-repository 5.5m). SQLite opens the lock by a path it builds from the held folder
 * (`getcwd` and the name), so a folder swapped and put back within that open can leave the lock on another file. Each
 * lock file therefore carries a mark in its SQLite header: `application_id` names it a vault lock, `user_version` is
 * random per file. The mark is written once, through a descriptor of the plain file in the held folder checked against
 * its entry, never through SQLite (a write through the connection would land in the other file in exactly that case).
 * SQLite only reads it; a mark it reads that differs from the one at the entry is a lock on another file.
 */
const LOCK_APP_ID = 0x4e584c4b;
const LOCK_PAGE = 4096;
const SQLITE_MAGIC = Buffer.from("SQLite format 3\0", "latin1");

/** A valid one-page, empty SQLite database whose header carries the mark `mark`. */
function lockImage(mark: number): Buffer {
  const b = Buffer.alloc(LOCK_PAGE);
  SQLITE_MAGIC.copy(b, 0);
  b.writeUInt16BE(LOCK_PAGE, 16);
  b[18] = 1; // write and read format: rollback journal
  b[19] = 1;
  b[21] = 64; // payload fractions, fixed by the format
  b[22] = 32;
  b[23] = 32;
  b.writeUInt32BE(1, 24); // change counter
  b.writeUInt32BE(1, 28); // size in pages
  b.writeUInt32BE(4, 44); // schema format
  b.writeUInt32BE(1, 56); // UTF-8
  b.writeInt32BE(mark, 60); // user_version
  b.writeUInt32BE(LOCK_APP_ID, 68); // application_id
  b.writeUInt32BE(1, 92); // the size above is valid for change 1
  b.writeUInt32BE(3045000, 96);
  b[100] = 0x0d; // page 1: an empty table leaf (sqlite_schema)
  b.writeUInt16BE(LOCK_PAGE, 105);
  return b;
}

/**
 * In the held folder: the plain lock file `name`, made when missing, marked when empty (a lock file made before marks
 * is empty: SQLite writes nothing for a lock), and its identity and mark. Throws when the name is not a plain file, or
 * holds a file that is not a vault lock.
 */
function markedLock(name: string): { dev: bigint; ino: bigint; mark: number } {
  const noFollow = fs.constants.O_NOFOLLOW ?? 0;
  let fd: number;
  try {
    fd = fs.openSync(name, fs.constants.O_RDWR | fs.constants.O_CREAT | fs.constants.O_EXCL | noFollow, 0o600);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
    fd = fs.openSync(name, fs.constants.O_RDWR | noFollow);
  }
  try {
    const st = fs.fstatSync(fd, { bigint: true });
    const at = fs.lstatSync(name, { bigint: true });
    if (!st.isFile() || at.isSymbolicLink() || at.dev !== st.dev || at.ino !== st.ino) throw new Error(`the vault lock ${name} is not a plain file; nothing was done`);
    if (st.size === 0n) fs.writeSync(fd, lockImage(crypto.randomBytes(4).readInt32BE(0)), 0, LOCK_PAGE, 0);
    const head = Buffer.alloc(72);
    if (fs.readSync(fd, head, 0, head.length, 0) !== head.length || !head.subarray(0, 16).equals(SQLITE_MAGIC) || head.readUInt32BE(68) !== LOCK_APP_ID) {
      throw new Error(`${name} in the vault's locks is not a vault lock; nothing was done`);
    }
    return { dev: st.dev, ino: st.ino, mark: head.readInt32BE(60) };
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * Runs `fn` holding one account's lock. Copy, restore, retention and clear of one account each act under it, so one
 * never sees another half done. Waits up to `waitMs`, then `VaultBusy`; an account this process is locking or holds (a
 * copy started from inside a clear, say) is `VaultBusy` at once, since this process cannot let go of it while it waits.
 */
function withAccountLock<T>(store: Store, root: string, provider: string, account: string, fn: () => T, waitMs: number): T {
  const file = vaultLockFile(store, root, provider, account);
  const busy = (holder: string) => new VaultBusy(`the vault of ${provider}/${account} is in use by ${holder} (a copy, restore, retention or clear of this account); try again`);
  if (lockedHere.has(file)) throw busy("this process");
  lockedHere.add(file);
  try {
    // A plain folder (never a link) made below the folder the store was opened in, by its identity at the open, so a store
    // folder swapped for a link since gets nothing made behind the link; checked again once the lock is taken: a lock file
    // reached through a folder swapped meanwhile is not a lock of this account. SQLite opens it by a path it builds from
    // the folder held as the working directory; the mark checked once the lock is taken tells whether it opened this
    // file (5.5m).
    const dir = confineBelow(store.folder, ["vault-locks"], (d, real) => `${d} is a link; the vault's locks are kept only inside ${real}`);
    const name = path.basename(file);
    const mine = inConfined(dir, () => markedLock(name));
    const db = inConfined(dir, () => openDriverSync(name));
    try {
      // Our own short waits, as `Store.beginWrite` does: SQLite's busy handler answered early on Windows under load.
      db.exec("PRAGMA busy_timeout = 0");
      const deadline = Date.now() + waitMs;
      const nap = new Int32Array(new SharedArrayBuffer(4));
      for (;;) {
        try {
          db.exec("BEGIN IMMEDIATE");
          break;
        } catch (e) {
          if (!isBusy(e)) throw e;
          if (Date.now() >= deadline) throw busy("another process");
          Atomics.wait(nap, 0, 0, 10 + Math.floor(Math.random() * 15));
        }
      }
      try {
        const st = inConfined(dir, () => fs.lstatSync(name, { bigint: true }));
        if (!st.isFile() || st.dev !== mine.dev || st.ino !== mine.ino || !stillConfined(dir)) throw new Error(`${dir.message} (the lock folder changed while the lock was taken; nothing was done)`);
        const held = db.get<{ user_version: number }>("PRAGMA user_version")?.user_version;
        const kind = db.get<{ application_id: number }>("PRAGMA application_id")?.application_id;
        if (held !== mine.mark || kind !== LOCK_APP_ID) throw new Error(`the lock SQLite took is not on ${path.join(dir.dir, name)} (its folder changed while it was opened); nothing was done`);
        return fn();
      } finally {
        try {
          db.exec("ROLLBACK");
        } catch {
          /* closing lets go of it too */
        }
      }
    } finally {
      db.close();
    }
  } finally {
    lockedHere.delete(file);
  }
}

/**
 * Takes every vault lock in `<storeFolder>/vault-locks` without waiting, for `uninstall --force` before it removes them:
 * a lock is held on the file SQLite opened, so one removed while a vault step holds it lets another opener make a new
 * one and two steps of one account run at once (environment-repository 5.5m). A lock held elsewhere throws `VaultBusy`
 * with every lock taken so far let go; a link or anything else that is not a plain file at a lock's name is not opened.
 * Returns the release.
 */
export function holdEveryVaultLock(storeFolder: string): () => void {
  const dir = path.join(storeFolder, "vault-locks");
  const held: { close(): void; exec(sql: string): void }[] = [];
  const release = () => {
    for (const db of held.splice(0)) {
      try {
        db.exec("ROLLBACK");
      } catch {
        /* closing lets go of it too */
      }
      db.close();
    }
  };
  let names: string[];
  try {
    names = fs.readdirSync(dir).filter((n) => n.endsWith(".db")).sort();
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return release;
    throw e;
  }
  try {
    for (const name of names) {
      const file = path.join(dir, name);
      if (!fs.lstatSync(file).isFile()) continue;
      const db = openDriverSync(file);
      held.push(db);
      db.exec("PRAGMA busy_timeout = 0");
      try {
        db.exec("BEGIN IMMEDIATE");
      } catch (e) {
        if (!isBusy(e)) throw e;
        held.pop();
        db.close();
        throw new VaultBusy(`a vault copy, restore, retention or clear is running (${file} is held); nothing was removed, try again once it is done`);
      }
    }
  } catch (e) {
    release();
    throw e;
  }
  return release;
}

/**
 * `withAccountLock` over several accounts, each lock once (two spellings of one account are one lock), taken in the
 * order of their lock files so two callers never cross.
 */
function withAccountLocks<T>(store: Store, root: string, accounts: readonly (readonly [string, string])[], fn: () => T, waitMs: number): T {
  const byFile = new Map<string, readonly [string, string]>();
  for (const pa of accounts) byFile.set(vaultLockFile(store, root, pa[0], pa[1]), pa);
  const order = [...byFile.keys()].sort().map((f) => byFile.get(f)!);
  const take = (i: number): T => (i === order.length ? fn() : withAccountLock(store, root, order[i]![0], order[i]![1], () => take(i + 1), waitMs));
  return take(0);
}

export function vaultDir(root: string, key: string): string {
  const [provider, account, sessionId] = key.split("/");
  if (!provider || !account || !sessionId || [provider, account, sessionId].some((p) => p === ".." || p.includes(path.sep))) throw new Error(`bad session key ${key}`);
  return path.join(root, "vault", provider, account, sessionId);
}

const sha256 = (b: Uint8Array): string => crypto.createHash("sha256").update(b).digest("hex");

export interface SessionFiles {
  /** `<config>/projects/<dir>/<id>.jsonl` */
  transcript: string;
  /** `<config>/projects/<dir>/<id>/` (subagents, tool results), may not exist */
  sessionDir: string;
  /** `<config>/file-history/<id>/`, may not exist */
  fileHistory: string;
}

/** Where one of a session's files sits: plain folders `parts` below a root, and its name there. */
interface Anchor {
  root: string;
  parts: string[];
  name: string;
}

/**
 * Where a session's files sit, from their paths. Claude: the project folder below the profile's
 * projects root (`claudeProjectsRoot`: the folder, or the history `share` linked, never another
 * link), the session folder beside the transcript, the file history in `<config>/file-history`.
 * Codex: the date folders below the Codex home (`<home>/sessions/YYYY/MM/DD`), and nothing else.
 * A session folder or file history that is not where the layout keeps one is null.
 */
function sessionAnchors(files: SessionFiles): { transcript: Anchor; sessionDir: Anchor | null; fileHistory: Anchor | null } {
  const tDir = path.dirname(files.transcript);
  const name = path.basename(files.transcript);
  if (path.basename(path.dirname(tDir)) === "projects") {
    const cfg = path.dirname(path.dirname(tDir));
    const root = claudeProjectsRoot(cfg);
    const parts = [path.basename(tDir)];
    return {
      transcript: { root, parts, name },
      sessionDir: path.dirname(files.sessionDir) === tDir ? { root, parts, name: path.basename(files.sessionDir) } : null,
      fileHistory:
        path.dirname(path.dirname(files.fileHistory)) === cfg && path.basename(path.dirname(files.fileHistory)) === "file-history"
          ? { root: cfg, parts: ["file-history"], name: path.basename(files.fileHistory) }
          : null,
    };
  }
  const day = tDir;
  const month = path.dirname(day);
  const year = path.dirname(month);
  const sessions = path.dirname(year);
  if (path.basename(sessions) === "sessions") {
    return { transcript: { root: path.dirname(sessions), parts: ["sessions", path.basename(year), path.basename(month), path.basename(day)], name }, sessionDir: null, fileHistory: null };
  }
  throw new Error(`${files.transcript} is not where Claude or Codex keeps a session; it is not taken or put back`);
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

const takenFrom = (d: string, real: string) => `${d} is a link; a session is kept only from inside ${real}`;

/**
 * The folder holding a session file that is there, found as it stands below its root (null when
 * the file is not there at all). A folder on the way that is a link, or a file outside the layout,
 * is refused: nothing is read from behind it.
 */
function sourceFolder(a: Anchor | null, p: string, what: string): ConfinedDir | null {
  if (!present(p)) return null;
  const c = a && existingConfined(a.root, a.parts, takenFrom);
  if (!c) throw new Error(`the ${what} ${p} is reached through a link or lies outside its profile; nothing is copied from behind it`);
  return c;
}

/**
 * Copy one kept session into the vault: into a fresh folder first, checked by
 * hash, then swapped in — an interrupted copy never replaces a good one. The
 * originals are never touched, and read only as they stand below their profile.
 */
export function vaultCopy(store: Store, root: string, key: string, files: SessionFiles, opts: VaultCopyOptions = {}): { bytes: number; sha256: string } {
  vaultDir(root, key); // checks the key's parts
  const [provider, account] = key.split("/") as [string, string, string];
  const anchors = sessionAnchors(files);
  const from = sourceFolder(anchors.transcript, files.transcript, "transcript");
  if (!from) throw new Error(`${files.transcript} is not there; nothing to copy`);
  const sessionFrom = sourceFolder(anchors.sessionDir, files.sessionDir, "session folder");
  const historyFrom = sourceFolder(anchors.fileHistory, files.fileHistory, "file history");
  // The whole copy runs under the account's lock (5.5k): its folder (and the interrupted copy a clear would remove) only
  // exists while no retention or clear of the account acts, so neither decides on one copy's row and removes another
  // copy's folder, and a copy started from inside one of them in this process is refused before it touches anything.
  return withAccountLock(
    store,
    root,
    provider,
    account,
    () => {
      if (opts.onlyIf && !opts.onlyIf()) throw new VaultSkipped(`${key} is no longer kept; not copied`);
      return copyHeld(store, root, key, files, { from, sessionFrom, historyFrom, anchors });
    },
    opts.lockWaitMs ?? LOCK_WAIT_MS,
  );
}

function copyHeld(
  store: Store,
  root: string,
  key: string,
  files: SessionFiles,
  src: { from: ConfinedDir; sessionFrom: ConfinedDir | null; historyFrom: ConfinedDir | null; anchors: ReturnType<typeof sessionAnchors> },
): { bytes: number; sha256: string } {
  const { from, sessionFrom, historyFrom, anchors } = src;
  const dst = vaultDir(root, key);
  const [provider, account, sessionId] = key.split("/") as [string, string, string];
  // Every folder from the vault down to the account is a plain folder below the root, and the copy
  // is built and swapped in only there: nothing lands, and nothing is removed, behind a link.
  const acc = confineDir(root, ["vault", provider, account], (d, real) => `${d} is a link; the vault is kept only inside ${real}`);
  recoverAsides(acc);
  settlePublications(store, root, provider, account, acc);
  // A publication of this conversation settling could not decide yet may hold its only complete copy under its staging
  // name: no copy removes or replaces it before it is settled.
  if (unsettled(store, key)) throw new Error(`an earlier copy of ${key} is not settled yet (it is kept as it is); nothing was copied`);
  const tmpName = `${sessionId}.tmp-${process.pid}`;
  removeAside(acc, tmpName);
  // Made by this copy (5.5s): a folder put at the staging name after the remove above is refused, never written into.
  const tmp = confineBelow(acc, [tmpName], (d) => `${d} is a link; ${acc.message}`, { fresh: true });
  let bytes: number;
  let sha: string;
  // Once its publication is recorded, the staged copy is the settling's to finish or take back (5.5n), never this catch's:
  // after the old copy went it may be the only complete copy.
  let recorded = false;
  try {
    const original = readConfined(from, anchors.transcript.name, Number.MAX_SAFE_INTEGER);
    if (original === null) throw new Error(`${files.transcript} could not be read where it is kept; nothing was kept`);
    const sourceMtime = fs.lstatSync(path.join(from.dir, anchors.transcript.name)).mtimeMs;
    // A link in the session's own files is never followed out of them.
    bytes = copyTreeConfined(tmp, "transcript.jsonl", path.join(from.dir, anchors.transcript.name), { links: "skip" });
    if (sessionFrom && anchors.sessionDir) bytes += copyTreeConfined(tmp, "session", path.join(sessionFrom.dir, anchors.sessionDir.name), { links: "skip" });
    if (historyFrom && anchors.fileHistory) bytes += copyTreeConfined(tmp, "file-history", path.join(historyFrom.dir, anchors.fileHistory.name), { links: "skip" });
    for (const c of [from, sessionFrom, historyFrom]) if (c && !stillConfined(c)) throw new Error(`${c.message} (the folder changed while ${key} was copied; nothing was kept)`);
    const copied = readConfined(tmp, "transcript.jsonl", Number.MAX_SAFE_INTEGER);
    if (copied === null) throw new Error(`${tmp.message} (the copy of ${key} could not be read back; nothing was kept)`);
    // The hash of the bytes kept, matched against the bytes read from the source as it stands.
    sha = sha256(copied);
    if (sha !== sha256(original)) throw new Error(`the transcript of ${key} changed while it was copied; try again`);
    const copiedAt = now();
    // The publication's own name, in its manifest and its record: settling tells this copy from another folder at the name
    // that merely holds the same transcript.
    const token = crypto.randomUUID();
    writeConfined(tmp, "manifest.json", JSON.stringify({ key, sha256: sha, bytes, copiedAt, publication: token, source: files }, null, 2));
    // What stands at the copy's name now (5.5r): the old copy, a plain folder, is moved to a name of its own and kept
    // there, its identity recorded, until the row commits, so a rejected or stopped replacement gets it back; anything
    // else there (a link, a file) is no copy and goes, never followed. Nothing is decided on a look that failed.
    let at = seenAt(acc, sessionId);
    if (at.kind === "unknown") throw new Error(`${acc.message} (what is at the copy's name of ${key} could not be looked at; nothing was copied)`);
    if (at.kind === "other") {
      removeConfined(acc, sessionId, { expect: at.id });
      at = { kind: "none" };
    }
    // A plain folder there is the old copy only when it is the folder the row names (its identity, recorded with the row
    // since 5.5r; a row written before by its contents): one put there in its place, its very contents included, is no
    // copy of this vault and goes, as a link does.
    if (at.kind === "dir" && !isRowFolder(store, root, provider, account, acc, key, at.id)) {
      removeConfined(acc, sessionId, { recursive: true, expect: at.id });
      at = { kind: "none" };
    }
    const old = at.kind === "dir" ? at.id : null;
    const oldName = `${sessionId}.old-${crypto.randomBytes(6).toString("hex")}`;
    if (seenAt(acc, oldName).kind !== "none") throw new Error(`${acc.message} (${oldName} is taken; nothing was copied)`);
    // What is about to be published is recorded before the old copy moves (5.5n): a copy stopped between here and its row
    // (a crash, a failed row write) is finished or taken back by the account's next copy, restore, retention or clear.
    const pub: Publication = { key, token, tmp: tmpName, path: dst, sha256: sha, bytes, copiedAt, sourceMtime, built: { dev: tmp.dev, ino: tmp.ino }, oldName, old, committed: false };
    ensurePublishing(store);
    store.db.run(
      "INSERT OR REPLACE INTO vault_publishing (key, token, tmp, path, sha256, bytes, copied_at, source_mtime, tmp_dev, tmp_ino, old_name, old_dev, old_ino, committed) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)",
      key,
      pub.token,
      pub.tmp,
      pub.path,
      pub.sha256,
      pub.bytes,
      pub.copiedAt,
      pub.sourceMtime,
      tmp.dev.toString(),
      tmp.ino.toString(),
      oldName,
      old ? old.dev.toString() : null,
      old ? old.ino.toString() : null,
    );
    recorded = true;
    const replaced = (): never => {
      throw new Error(`${acc.message} (the staging folder of ${key} was replaced before it was renamed into place; nothing was published)`);
    };
    if (old) renameConfined(acc, sessionId, oldName, { expect: old });
    // Only the staging folder built and hashed above is renamed in: one swapped in at the staging name meanwhile stays
    // there (a swap right after this look is refused by the rename's own check), and the record stays for settling.
    const staged = seenAt(acc, tmpName);
    if (staged.kind !== "dir" || !sameEntry(staged.id, tmp)) replaced();
    renameConfined(acc, tmpName, sessionId, { expect: tmp });
    // Published only if what arrived at the name is that folder (5.5p), asked inside the row's write transaction.
    let arrived = { kind: "unknown" } as Seen;
    if (!published(store, pub, () => (arrived = seenAt(acc, sessionId)).kind === "dir" && sameEntry(arrived.id, tmp))) {
      // Only the entry the check looked at goes back to the staging name, and settling then puts the old copy back under
      // its name by its identity (5.5r). A rename back that cannot be done leaves the publication recorded, unresolved.
      const back = arrived.kind === "dir" || arrived.kind === "other" ? arrived.id : null;
      if (back) {
        try {
          renameConfined(acc, sessionId, tmpName, { expect: back });
        } catch {
          /* left to settling, which decides nothing while a folder it does not know holds the copy's name */
        }
      }
      replaced();
    }
    // The row commits the publication; the old copy moved aside goes now, by its identity (a failure leaves it to the
    // record, which settling finishes).
    retire(store, acc, pub);
  } catch (err) {
    // The interrupted copy is taken back unless its publication is recorded; a failure doing so never hides why it stopped.
    // A recorded one is settled right away (5.5r: a rejected or stopped replacement gets the old copy back under its name);
    // what settling cannot decide stays recorded for the account's next operation.
    if (recorded) {
      try {
        settlePublications(store, root, provider, account, acc);
      } catch {
        /* the record stays */
      }
      throw err;
    }
    // Only the staging folder this copy made, by its identity (5.5r review): another one put at the name stays.
    removeExpected(acc, tmpName, tmp, true);
    throw err;
  }
  return { bytes, sha256: sha };
}

/** A copy being published: its row as it will be, and the staging folder it is renamed in from. */
interface Publication {
  key: string;
  /** A random name for this publication, also in the staged copy's manifest (`publication`). */
  token: string;
  tmp: string;
  path: string;
  sha256: string;
  bytes: number;
  copiedAt: string;
  sourceMtime: number;
  /** The staging folder the copy built and hashed (5.5p); null in a record written before. */
  built: EntryIdentity | null;
  /** Where the old copy waits until the row commits (5.5r); null in a record written before, which kept none. */
  oldName: string | null;
  /** The old copy's identity, when a plain folder stood at the copy's name; null when none did (a first copy). */
  old: EntryIdentity | null;
  /** The row names this publication: only the old copy moved aside is left to remove. */
  committed: boolean;
}

// Created here, not in the store schema, so an older store file gains it on first use.
const PUBLISHING_TABLE =
  "CREATE TABLE IF NOT EXISTS vault_publishing (key TEXT PRIMARY KEY, token TEXT NOT NULL, tmp TEXT NOT NULL, path TEXT NOT NULL, sha256 TEXT NOT NULL, bytes INTEGER NOT NULL, copied_at TEXT NOT NULL, source_mtime REAL NOT NULL, tmp_dev TEXT, tmp_ino TEXT, old_name TEXT, old_dev TEXT, old_ino TEXT, committed INTEGER NOT NULL DEFAULT 0)";

/** The columns added to the publication table after it was first made, with their definitions. */
const PUBLISHING_ADDED: readonly [string, string][] = [
  ["tmp_dev", "TEXT"],
  ["tmp_ino", "TEXT"],
  ["old_name", "TEXT"],
  ["old_dev", "TEXT"],
  ["old_ino", "TEXT"],
  ["committed", "INTEGER NOT NULL DEFAULT 0"],
];

/**
 * The publication table, with the columns added since it was first made (5.5p: `tmp_dev`, `tmp_ino`, the staging
 * folder's device and inode; 5.5r: `old_name`, `old_dev`, `old_ino`, where the old copy waits and its identity, and
 * `committed`), each identity as decimal text. A record without them (written before) is settled by the rules of its
 * time: the staging folder and the old copy recognised by their contents.
 */
function ensurePublishing(store: Store): void {
  // The vault row's own folder identity (5.5r), the folder the copy renamed in (a rename keeps it): the old copy is
  // recognised by it, never by contents. A row written before has none.
  const rowCols = new Set(store.db.all<{ name: string }>("PRAGMA table_info(vault)").map((c) => c.name));
  for (const c of ["folder_dev", "folder_ino"]) {
    if (rowCols.has(c)) continue;
    try {
      store.db.exec(`ALTER TABLE vault ADD COLUMN ${c} TEXT`);
    } catch (e) {
      if (!/duplicate column/i.test(String((e as Error).message))) throw e;
    }
  }
  store.db.exec(PUBLISHING_TABLE);
  const cols = new Set(store.db.all<{ name: string }>("PRAGMA table_info(vault_publishing)").map((c) => c.name));
  for (const [c, def] of PUBLISHING_ADDED) {
    if (cols.has(c)) continue;
    try {
      store.db.exec(`ALTER TABLE vault_publishing ADD COLUMN ${c} ${def}`);
    } catch (e) {
      // Another process added it between this one's look and its write.
      if (!/duplicate column/i.test(String((e as Error).message))) throw e;
    }
  }
}

const identity = (dev: unknown, ino: unknown): EntryIdentity | null => (dev != null && ino != null ? { dev: BigInt(String(dev)), ino: BigInt(String(ino)) } : null);

function publicationOf(r: any): Publication {
  return {
    key: r.key,
    token: r.token,
    tmp: r.tmp,
    path: r.path,
    sha256: r.sha256,
    bytes: Number(r.bytes),
    copiedAt: r.copied_at,
    sourceMtime: Number(r.source_mtime),
    built: identity(r.tmp_dev, r.tmp_ino),
    oldName: r.old_name ?? null,
    old: identity(r.old_dev, r.old_ino),
    committed: Number(r.committed ?? 0) === 1,
  };
}

/** True while a publication of `key` is recorded: settling has not decided it, and no vault operation acts on the key. */
function unsettled(store: Store, key: string): boolean {
  ensurePublishing(store);
  return !!store.db.get("SELECT 1 AS x FROM vault_publishing WHERE key = ?", key);
}

/**
 * What stands at plain name `name` in the held folder `acc` (5.5r): nothing, a plain folder, anything else (a link, a
 * file), each with its identity, or "unknown" when the look failed with anything but "not there" (or the folder changed
 * before it was held). Nothing is decided on "unknown": a passing error never counts as an empty name. `acc` null: the
 * account folder is not there, so nothing is.
 */
type Seen = { kind: "none" } | { kind: "dir" | "other"; id: EntryIdentity } | { kind: "unknown" };

function seenAt(acc: ConfinedDir | null, name: string): Seen {
  if (!acc) return { kind: "none" };
  if (!safePart(name)) return { kind: "unknown" };
  try {
    return inConfined(acc, (): Seen => {
      let st: fs.BigIntStats;
      try {
        st = fs.lstatSync(name, { bigint: true });
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === "ENOENT") return { kind: "none" };
        throw e;
      }
      const id = { dev: st.dev, ino: st.ino };
      return st.isDirectory() && !st.isSymbolicLink() ? { kind: "dir", id } : { kind: "other", id };
    });
  } catch {
    return { kind: "unknown" };
  }
}

const sameEntry = (a: EntryIdentity | null, b: EntryIdentity | null): boolean => !!a && !!b && a.dev === b.dev && a.ino === b.ino;

/**
 * The copy's row written and its publication marked committed, as one. `inPlace`, asked inside the write transaction (no
 * wait for the store's writer lock between it and the row), says whether the publication is the folder at its name; when
 * it says no nothing is written and this returns false. The record goes with `retire`.
 */
function published(store: Store, pub: Publication, inPlace: () => boolean = () => true): boolean {
  return store.write(() => {
    if (!inPlace()) return false;
    store.db.run(
      `INSERT INTO vault (key, path, sha256, bytes, copied_at, source_mtime, folder_dev, folder_ino) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (key) DO UPDATE SET path = excluded.path, sha256 = excluded.sha256, bytes = excluded.bytes, copied_at = excluded.copied_at, source_mtime = excluded.source_mtime, folder_dev = excluded.folder_dev, folder_ino = excluded.folder_ino`,
      pub.key,
      pub.path,
      pub.sha256,
      pub.bytes,
      pub.copiedAt,
      pub.sourceMtime,
      pub.built ? pub.built.dev.toString() : null,
      pub.built ? pub.built.ino.toString() : null,
    );
    store.db.run("UPDATE vault_publishing SET committed = 1 WHERE key = ?", pub.key);
    pub.committed = true;
    return true;
  });
}

/** A folder removed by its plain name in `acc`, only while it is `expect`; a remove stopped part-way counts (its rest is aside). */
function removeExpected(acc: ConfinedDir, name: string, expect: EntryIdentity, recursive: boolean): boolean {
  try {
    removeConfined(acc, name, { recursive, expect });
    return true;
  } catch (e) {
    return e instanceof RemovedInPart;
  }
}

/**
 * A committed publication's end: the old copy moved aside removed (only that folder, by its identity) and the record
 * dropped. False when the old copy is there and could not be removed, or what stands at its name could not be looked
 * at: the record stays, and the account's next operation tries again.
 */
function retire(store: Store, acc: ConfinedDir | null, pub: Publication): boolean {
  // Only while the copy the row now names stands at its name (the folder renamed in, by its identity): with it gone or
  // replaced, the old copy may be the only complete one, and nothing is removed on a guess.
  if (pub.built) {
    const now = seenAt(acc, pub.key.split("/")[2]!);
    if (now.kind !== "dir" || !sameEntry(now.id, pub.built)) return false;
  }
  if (pub.oldName && pub.old) {
    const at = seenAt(acc, pub.oldName);
    if (at.kind === "unknown") return false;
    if (at.kind === "dir" && sameEntry(at.id, pub.old) && !removeExpected(acc!, pub.oldName, pub.old, true)) return false;
  }
  store.db.run("DELETE FROM vault_publishing WHERE key = ?", pub.key);
  return true;
}

/**
 * Every publication of one account a copy left unfinished (5.5n), settled under the account's lock, before what the
 * caller reads. A stopped remove or rename in the account folder is finished or put back first (`recoverAsides`: a
 * rename stopped half-way leaves its entry under an aside name); while one cannot be, nothing is decided. Each record is
 * then settled by `settleOne`; one it cannot decide stays, and the vault leaves that conversation alone until it is.
 * `acc`: the account folder held, or null when it is not there.
 */
function settlePublications(store: Store, root: string, provider: string, account: string, acc: ConfinedDir | null): void {
  ensurePublishing(store);
  const prefix = `${provider}/${account}/`;
  const open = store.db.all<any>("SELECT * FROM vault_publishing WHERE substr(key, 1, ?) = ?", prefix.length, prefix);
  if (!open.length) return;
  // No account folder held: decided only when it is not there at all (5.5r); one that is a link, or that could not be
  // looked at, decides nothing.
  if (!acc && !accountGone(root, provider, account)) return;
  if (acc) {
    const r = recoverAsides(acc);
    if (r.failed.length || r.kept.length) return; // decided once the account folder holds no stopped entry
    // Nor while any aside entry is left (a live process's rename, a listing that failed): a copy may wait under one.
    let left: boolean;
    try {
      left = inConfined(acc, () => fs.readdirSync(".").some((n) => isAside(n)));
    } catch {
      return;
    }
    if (left) return;
  }
  for (const r of open) settleOne(store, root, provider, account, acc, publicationOf(r));
}

type Matched = { is: "yes"; id: EntryIdentity } | { is: "no" } | { is: "unknown" };

/**
 * Whether the plain folder at `name` is the copy `matches` recognises by its manifest and transcript, read through
 * the held account folder: "yes" with its identity (the same folder before and after it was read), "no" (not a plain
 * folder, a file of it missing, another copy), or "unknown" (a look or read failed, or the folder changed meanwhile).
 */
function folderMatches(root: string, provider: string, account: string, acc: ConfinedDir | null, name: string, matches: (manifest: any, transcript: Buffer) => boolean): Matched {
  const before = seenAt(acc, name);
  if (before.kind === "unknown") return { is: "unknown" };
  if (before.kind !== "dir") return { is: "no" };
  let c: ConfinedDir | null;
  try {
    c = existingConfined(root, ["vault", provider, account, name], (d, real) => `${d} is a link; the vault is kept only inside ${real}`);
  } catch {
    return { is: "unknown" };
  }
  if (!c) return { is: "unknown" };
  const read = (f: string): Buffer | "missing" | "unknown" => {
    try {
      const st = inConfined(c!, () => fs.lstatSync(f));
      if (!st.isFile()) return "missing";
    } catch (e) {
      return ["ENOENT", "ENOTDIR"].includes((e as NodeJS.ErrnoException).code ?? "") ? "missing" : "unknown";
    }
    return readConfined(c!, f, Number.MAX_SAFE_INTEGER) ?? "unknown";
  };
  const m = read("manifest.json");
  const t = m === "unknown" || m === "missing" ? m : read("transcript.jsonl");
  const after = seenAt(acc, name);
  if (after.kind !== "dir" || !sameEntry(before.id, after.id)) return { is: "unknown" };
  if (m === "unknown" || t === "unknown") return { is: "unknown" };
  if (m === "missing" || t === "missing") return { is: "no" };
  let manifest: unknown;
  try {
    manifest = JSON.parse(m.toString("utf8"));
  } catch {
    return { is: "no" };
  }
  return matches(manifest, t) ? { is: "yes", id: before.id } : { is: "no" };
}

/**
 * Whether the plain folder `id` at the copy's name of `key` is the folder the vault's row names: by the identity the row
 * recorded (5.5r), else (a row written before) by its contents, its transcript's hash and its size. No row: no.
 */
function isRowFolder(store: Store, root: string, provider: string, account: string, acc: ConfinedDir, key: string, id: EntryIdentity): boolean {
  const row = store.db.get<any>("SELECT sha256, bytes, folder_dev, folder_ino FROM vault WHERE key = ?", key);
  if (!row) return false;
  const rid = identity(row.folder_dev, row.folder_ino);
  if (rid) return sameEntry(rid, id);
  const r = folderMatches(root, provider, account, acc, key.split("/")[2]!, (m, t) => sha256(t) === row.sha256 && Number(m?.bytes) === Number(row.bytes));
  if (r.is === "unknown") throw new Error(`${acc.message} (the copy of ${key} at its name could not be read; nothing was copied)`);
  return r.is === "yes" && sameEntry(r.id, id);
}

/**
 * True only when the account folder is not there: walking down from the vault folder, a folder on the way (or the
 * account folder) says ENOENT before anything that is not a plain folder. A link on the way is never followed.
 */
function accountGone(root: string, provider: string, account: string): boolean {
  let cur = root;
  for (const part of ["vault", provider, account]) {
    cur = path.join(cur, part);
    try {
      const st = fs.lstatSync(cur);
      if (!st.isDirectory() || st.isSymbolicLink()) return false;
    } catch (e) {
      return (e as NodeJS.ErrnoException).code === "ENOENT";
    }
  }
  return false;
}

/**
 * One publication settled, a step at a time, each step decided from a fresh look at the three names it concerns: the
 * copy's name, the staging name and, since 5.5r, the old copy's name. Every look is by plain name in the held account
 * folder; a look that fails ("unknown") ends the settling with nothing more done (5.5r). The staged copy is the folder
 * the copy built (its identity in the record) holding the publication (its manifest's publication name and its
 * transcript's hash); the old copy is the folder whose identity the record names. In order:
 * - committed (the row names the publication): the old copy, moved aside, is removed; the record goes.
 * - an incomplete staged copy (a file of it missing or changed): removed, by its identity.
 * - the old copy at the copy's name: it stays with its row; a staged copy beside it is removed; the record goes.
 * - the old copy moved aside: it goes back under the copy's name (a staged copy already there is removed first, by its
 *   identity; a link or a file there too, never followed; a folder there that is neither copy leaves everything as it
 *   is, recorded). Until its row commits, a stopped or rejected replacement thus keeps the old copy and its row.
 * - no old copy (a first copy, or a row whose folder was already gone): a complete staged copy is renamed in (the same
 *   rule for what is at the name) and its row written, only if that folder is still at the name inside the write
 *   (otherwise only the entry looked at goes back to the staging name); without one the row goes, and the record.
 * A record written before 5.5r names no old copy: the folder at the copy's name counts as the old copy when it is the
 * row's copy by its contents (its transcript's hash and its size, as 5.5p decided); one written before 5.5p names no
 * staging folder either, which then counts by its contents alone.
 */
function settleOne(store: Store, root: string, provider: string, account: string, acc: ConfinedDir | null, pub: Publication): void {
  const id = pub.key.slice(`${provider}/${account}/`.length);
  const legacyOld = pub.oldName === null;
  const drop = () => store.db.run("DELETE FROM vault_publishing WHERE key = ?", pub.key);
  const folderIs = (name: string, matches: (manifest: any, transcript: Buffer) => boolean) => folderMatches(root, provider, account, acc, name, matches);
  /** This publication, complete: its manifest's publication name and its transcript's hash. */
  const complete = (name: string) => folderIs(name, (m, t) => m?.publication === pub.token && sha256(t) === pub.sha256);
  /** The copy the row names, by its contents (a record written before 5.5r only). */
  const rowCopy = (name: string) => {
    const row = vaultEntry(store, pub.key);
    return folderIs(name, (m, t) => !!row && m?.publication !== pub.token && sha256(t) === row.sha256 && Number(m?.bytes) === row.bytes);
  };
  const act = (fn: () => unknown): boolean => {
    try {
      fn();
      return true;
    } catch {
      return false; // refused (a busy name, an entry other than the one looked at): the record stays
    }
  };
  for (let pass = 0; pass < 8; pass++) {
    const atId = seenAt(acc, id);
    const atTmp = seenAt(acc, pub.tmp);
    const atOld: Seen = pub.oldName ? seenAt(acc, pub.oldName) : { kind: "none" };
    if (atId.kind === "unknown" || atTmp.kind === "unknown" || atOld.kind === "unknown") return;
    if (pub.committed) {
      retire(store, acc, pub);
      return;
    }
    // Where the staged copy is, and whether it is complete.
    let stagedName: string | null = null;
    let stagedId: EntryIdentity | null = null;
    let stagedComplete = false;
    if (pub.built) {
      if (atTmp.kind === "dir" && sameEntry(atTmp.id, pub.built)) stagedName = pub.tmp;
      else if (atId.kind === "dir" && sameEntry(atId.id, pub.built)) stagedName = id;
      if (stagedName) {
        const c = complete(stagedName);
        if (c.is === "unknown") return;
        stagedId = pub.built;
        stagedComplete = c.is === "yes" && sameEntry(c.id, pub.built);
      }
    } else {
      // Written before 5.5p: the staged copy only by its contents, under the staging name or already at the copy's name.
      if (atTmp.kind === "dir") {
        const c = complete(pub.tmp);
        if (c.is === "unknown") return;
        stagedName = pub.tmp;
        stagedId = atTmp.id;
        stagedComplete = c.is === "yes";
      } else if (atId.kind === "dir") {
        const c = complete(id);
        if (c.is === "unknown") return;
        if (c.is === "yes") (stagedName = id), (stagedId = c.id), (stagedComplete = true);
      }
    }
    // Where the old copy is: by its identity, or (a record written before 5.5r) by the row's contents at the copy's name.
    let oldWhere: "id" | "aside" | null = null;
    if (!legacyOld) {
      if (pub.old && atId.kind === "dir" && sameEntry(atId.id, pub.old)) oldWhere = "id";
      else if (pub.old && atOld.kind === "dir" && sameEntry(atOld.id, pub.old)) oldWhere = "aside";
    } else if (atId.kind === "dir" && stagedName !== id) {
      const r = rowCopy(id);
      if (r.is === "unknown") return;
      if (r.is === "yes") oldWhere = "id";
    }
    if (stagedName && !stagedComplete) {
      // Never complete (or changed since): it is no copy, and goes by its identity.
      if (!act(() => removeConfined(acc!, stagedName!, { recursive: true, expect: stagedId! }))) return;
      continue;
    }
    // What stands at the copy's name before something is renamed there: a link or a file is removed (never followed);
    // a folder recognised as neither copy leaves everything as it is.
    const clearName = (): boolean => {
      if (atId.kind === "none") return true;
      if (atId.kind === "other") return act(() => removeConfined(acc!, id, { expect: atId.id }));
      return false;
    };
    if (oldWhere === "id") {
      // Stopped (or rejected) before the old copy moved, or it is back: it stays with its row, a staged copy beside it goes.
      if (stagedName) {
        if (!removeExpected(acc!, stagedName, stagedId!, true)) return;
        continue;
      }
      drop();
      return;
    }
    if (oldWhere === "aside") {
      // The row never named the publication: the old copy goes back under its name (a staged copy already renamed in
      // makes way first, by its identity).
      if (stagedName === id) {
        if (!removeExpected(acc!, id, stagedId!, true)) return;
        continue;
      }
      if (atId.kind !== "none") {
        if (!clearName()) return;
        continue;
      }
      if (!act(() => renameConfined(acc!, pub.oldName!, id, { expect: pub.old! }))) return;
      continue;
    }
    if (stagedName === id) {
      // No old copy, the staged copy at the copy's name: the row is written while that folder is still there.
      let seen = { kind: "unknown" } as Seen;
      if (!published(store, pub, () => (seen = seenAt(acc, id)).kind === "dir" && sameEntry(seen.id, stagedId))) {
        const back = seen.kind === "dir" || seen.kind === "other" ? seen.id : null;
        if (back) act(() => renameConfined(acc!, id, pub.tmp, { expect: back }));
        return;
      }
      continue;
    }
    if (stagedName === pub.tmp) {
      // No old copy: the staged copy is renamed in, and its row written on the next look.
      if (atId.kind !== "none") {
        if (!clearName()) return;
        continue;
      }
      if (!act(() => renameConfined(acc!, pub.tmp, id, { expect: stagedId! }))) return;
      continue;
    }
    // Neither copy is there: the row named a folder that is gone (whatever stands at the name now stays, unnamed).
    store.write(() => {
      store.db.run("DELETE FROM vault WHERE key = ?", pub.key);
      drop();
    });
    return;
  }
}

/** The account's unfinished publications settled under its lock (5.5n), as the next copy, restore or clear would. */
export function vaultSettle(store: Store, root: string, key: string, opts: VaultLockOptions = {}): void {
  vaultDir(root, key); // checks the key's parts
  const [provider, account] = key.split("/") as [string, string];
  withAccountLock(store, root, provider, account, () => settlePublications(store, root, provider, account, existingConfined(root, ["vault", provider, account], deletedOnly)), opts.lockWaitMs ?? LOCK_WAIT_MS);
}

/** A recursive remove whose stopped rest is left aside: the name is free, and the next copy in the folder finishes it. */
function removeAside(c: ConfinedDir, name: string): void {
  try {
    removeConfined(c, name, { recursive: true });
  } catch (e) {
    if (!(e instanceof RemovedInPart)) throw e;
  }
}

export function vaultEntry(store: Store, key: string): { path: string; sha256: string; bytes: number; copiedAt: string; sourceMtime: number } | null {
  const r = store.db.get<any>("SELECT * FROM vault WHERE key = ?", key);
  return r ? { path: r.path, sha256: r.sha256, bytes: r.bytes, copiedAt: r.copied_at, sourceMtime: r.source_mtime } : null;
}

export function vaultBytes(store: Store): number {
  return Number(store.db.get<{ n: number | null }>("SELECT sum(bytes) AS n FROM vault")?.n ?? 0);
}

/**
 * Put a vaulted session back where Claude (or Codex) looks for it. Refuses to overwrite a transcript
 * that is still there. The session folder and file history go back first and the transcript last
 * (it is what makes the session visible); when anything fails, what this call wrote is taken back,
 * so a retry is never blocked by a half-restored session.
 */
export function vaultRestore(store: Store, key: string, where: SessionFiles | (() => SessionFiles | null), opts: VaultLockOptions = {}): void {
  // A first copy stopped before its row has only its publication record (5.5n): settled under the lock below.
  ensurePublishing(store);
  const first = vaultEntry(store, key) ?? store.db.get<{ path: string }>("SELECT path FROM vault_publishing WHERE key = ?", key) ?? null;
  if (!first) throw new VaultNothingToRestore(`${key} is not in the vault`);
  const given = typeof where === "function" ? null : where;
  const stillThere = (files: SessionFiles) => {
    if (fs.existsSync(files.transcript)) throw new VaultNothingToRestore(`${key} still has its transcript; nothing to restore`);
  };
  if (given) stillThere(given);
  const kept = (d: string, real: string) => `${d} is a link; a session is restored only inside ${real}`;
  // The copy is read only as it stands below the vault (`<root>/vault/<provider>/<account>/<id>`), never through a link.
  const vaultRoot = path.dirname(path.dirname(path.dirname(path.dirname(first.path))));
  const parts = path.relative(vaultRoot, first.path).split(path.sep);
  if (parts.length !== 4 || parts[0] !== "vault") throw new Error(`the vault copy of ${key} (${first.path}) is not where the vault keeps one; not restoring it`);
  // Read under the account's lock (5.5k): a retention or clear of the account does not remove the copy while it is read.
  withAccountLock(
    store,
    vaultRoot,
    parts[1]!,
    parts[2]!,
    () => {
      // A copy stopped while it was published is settled first (5.5n): what is restored is the copy the row names.
      settlePublications(store, vaultRoot, parts[1]!, parts[2]!, existingConfined(vaultRoot, parts.slice(0, 3), kept));
      // A publication settling could not decide leaves a folder at the copy's name it does not recognise (5.5p review):
      // nothing is restored from it under the row.
      if (unsettled(store, key)) throw new Error(`an earlier copy of ${key} is not settled yet (it is kept as it is); nothing was restored`);
      // Where the copy goes is asked now that the account is locked (5.5o): a copy republished from another project
      // folder before the lock goes back where that copy came from, never where the one before it did.
      const files = given ?? (where as () => SessionFiles | null)();
      if (!files) throw new VaultNothingToRestore(`where the vault copy of ${key} came from is not known; not restoring it`);
      if (!given) stillThere(files);
      restoreHeld(store, key, files, vaultRoot, parts, kept);
    },
    opts.lockWaitMs ?? LOCK_WAIT_MS,
  );
}

function restoreHeld(store: Store, key: string, files: SessionFiles, vaultRoot: string, parts: string[], kept: (d: string, real: string) => string): void {
  const v = vaultEntry(store, key);
  if (!v || path.relative(vaultRoot, v.path).split(path.sep).join("/") !== parts.join("/")) throw new Error(`${key} left the vault while it was being restored; nothing was restored`);
  const src = existingConfined(vaultRoot, parts, kept);
  if (!src) throw new Error(`the vault copy of ${key} (${v.path}) is missing or reached through a link; not restoring it`);
  // The folder the row names, by the identity it recorded (5.5r review); a row written before has none.
  const rid = store.db.get<any>("SELECT folder_dev, folder_ino FROM vault WHERE key = ?", key);
  const named = rid ? identity(rid.folder_dev, rid.folder_ino) : null;
  if (named && !sameEntry(named, src)) throw new Error(`the vault copy of ${key} (${v.path}) is not the folder its row names; not restoring it`);
  const transcript = readConfined(src, "transcript.jsonl", Number.MAX_SAFE_INTEGER);
  if (transcript === null || sha256(transcript) !== v.sha256) throw new Error(`the vault copy of ${key} does not match its hash; not restoring it`);
  const anchors = sessionAnchors(files);
  const sessionSrc = fs.existsSync(files.sessionDir) || !anchors.sessionDir ? null : existingConfined(vaultRoot, [...parts, "session"], kept);
  const historySrc = fs.existsSync(files.fileHistory) || !anchors.fileHistory ? null : existingConfined(vaultRoot, [...parts, "file-history"], kept);
  // Every destination folder is a plain folder below the profile's projects root (or the Codex home)
  // and config folder, checked before a byte is written.
  const into = (a: Anchor) => confineDir(a.root, a.parts, kept);
  const project = into(anchors.transcript);
  const sessionDst = sessionSrc && anchors.sessionDir ? into(anchors.sessionDir) : null;
  const historyDst = historySrc && anchors.fileHistory ? into(anchors.fileHistory) : null;
  const written: [ConfinedDir, string][] = [];
  try {
    const copy = (from: ConfinedDir, to: ConfinedDir, name: string) => {
      written.push([to, name]);
      copyTreeConfined(to, name, from.dir, { links: "skip", exclusive: true });
      // A vault folder swapped while it was copied: what came from it is taken back out.
      if (!stillConfined(from) || !stillConfined(src)) throw new Error(`${from.message} (the vault copy changed while it was restored)`);
    };
    if (sessionSrc && sessionDst) copy(sessionSrc, sessionDst, anchors.sessionDir!.name);
    if (historySrc && historyDst) copy(historySrc, historyDst, anchors.fileHistory!.name);
    written.push([project, anchors.transcript.name]);
    writeConfined(project, anchors.transcript.name, transcript, { exclusive: true });
  } catch (err) {
    // Only what this call made: the step that hit an existing name (EEXIST) made nothing there.
    const exists = (err as NodeJS.ErrnoException).code === "EEXIST";
    const left: string[] = [];
    written.forEach(([to, name], i) => {
      if (exists && i === written.length - 1) return;
      try {
        removeConfined(to, name, { recursive: true });
      } catch (e) {
        left.push(`; ${path.join(to.dir, name)} could not be taken back: ${(e as Error).message}`);
      }
    });
    // Nexus does not sweep the provider's folders: naming what stayed is the outcome.
    if (left.length && err instanceof Error) err.message += left.join("");
    throw err;
  }
}

// ---------- retention and deletion ----------

export interface VaultRetention {
  /** Prune an unkept copy older than this many days; null: no age cap. */
  maxAgeDays: number | null;
  /** Prune unkept copies, oldest first, while the vault is larger; null: no size cap. */
  maxBytes: number | null;
}

export const DEFAULT_VAULT_RETENTION: VaultRetention = { maxAgeDays: 90, maxBytes: null };

/** The retention rule from library.json's `vaultMaxAgeDays` / `vaultMaxBytes`: a positive number, null for off, else the default. Pure. */
export function vaultRetention(settings: Record<string, unknown>): VaultRetention {
  const pick = (v: unknown, d: number | null) => (v === null ? null : typeof v === "number" && Number.isFinite(v) && v > 0 ? v : d);
  return { maxAgeDays: pick(settings.vaultMaxAgeDays, DEFAULT_VAULT_RETENTION.maxAgeDays), maxBytes: pick(settings.vaultMaxBytes, DEFAULT_VAULT_RETENTION.maxBytes) };
}

export interface VaultRow {
  key: string;
  bytes: number;
  copiedAt: string;
  /** The copy's hash as its row names it: with `copiedAt`, which copy a decision was made about. */
  sha256?: string;
}

/** The keys the retention rule prunes: unkept copies past the age cap, then the oldest unkept ones while over the size cap. Pure. */
export function retentionPlan(rows: readonly VaultRow[], keptKeys: ReadonlySet<string>, rule: VaultRetention, nowMs: number): string[] {
  const oldest = [...rows].sort((a, b) => Date.parse(a.copiedAt) - Date.parse(b.copiedAt));
  const out: string[] = [];
  let total = rows.reduce((n, r) => n + r.bytes, 0);
  for (const r of oldest) {
    if (keptKeys.has(r.key)) continue;
    const tooOld = rule.maxAgeDays !== null && nowMs - Date.parse(r.copiedAt) > rule.maxAgeDays * 86_400_000;
    const tooBig = rule.maxBytes !== null && total > rule.maxBytes;
    if (!tooOld && !tooBig) continue;
    out.push(r.key);
    total -= r.bytes;
  }
  return out;
}

function vaultRows(store: Store): VaultRow[] {
  return store.db.all<any>("SELECT key, bytes, copied_at, sha256 FROM vault").map((r) => ({ key: r.key, bytes: Number(r.bytes), copiedAt: r.copied_at, sha256: r.sha256 }));
}

/**
 * `<root>/vault/<parts…>` for deleting: neither the vault folder nor any folder
 * on the way may be a symlink (or junction), and it must resolve inside the
 * vault. null when it is not there. Throws otherwise.
 */
function vaultTarget(root: string, parts: readonly string[]): string | null {
  const base = path.join(root, "vault");
  let cur = base;
  for (const p of ["", ...parts]) {
    if (p) cur = path.join(cur, p);
    let st: fs.Stats;
    try {
      st = fs.lstatSync(cur);
    } catch (err: any) {
      if (err?.code === "ENOENT") return null;
      throw err;
    }
    if (st.isSymbolicLink()) throw new Error(`${cur} is a symlink; the vault never deletes through one`);
  }
  const realBase = fs.realpathSync(base);
  const real = fs.realpathSync(cur);
  if (real !== realBase && !real.startsWith(realBase + path.sep)) throw new Error(`${cur} is outside the vault; not deleting it`);
  return cur;
}

/** A plain folder's device and inode; null when it is missing or not a folder. */
function folderIdentity(dir: string): EntryIdentity | null {
  try {
    const st = fs.lstatSync(dir, { bigint: true });
    return st.isDirectory() ? { dev: st.dev, ino: st.ino } : null;
  } catch {
    return null;
  }
}

/** Where a copy's transcript came from, per its manifest; null when the manifest does not say. */
function copySource(dir: string): { key: string | null; transcript: string | null } {
  try {
    const m = JSON.parse(fs.readFileSync(path.join(dir, "manifest.json"), "utf8"));
    return { key: typeof m?.key === "string" ? m.key : null, transcript: typeof m?.source?.transcript === "string" ? m.source.transcript : null };
  } catch {
    return { key: null, transcript: null };
  }
}

const deletedOnly = (d: string, real: string) => `${d} is a link; the vault deletes only inside ${real}`;

/**
 * Removes the folder `name` of the account folder `acc` through the held account folder: entered by its plain name,
 * walked one held folder at a time (`removeConfined`, environment-repository 5.5j), so a folder of the vault or of
 * the copy swapped for a link meanwhile has nothing deleted behind it. "gone": removed, or not there. "refused": the
 * account folder changed since it was checked, or the remove failed before anything went; the folder stays. A remove
 * stopped part-way frees the name and leaves the rest under its aside name, which the next copy into the account
 * folder (`vaultCopy`'s `recoverAsides`) or the next `vaultClear` finishes: "aside", with that path.
 */
function removeCopy(acc: ConfinedDir, name: string, expect: EntryIdentity): { done: "gone" | "refused" } | { done: "aside"; aside: string } {
  try {
    // Only the folder that was checked: another one put at the name since (a newer copy) is refused, never removed.
    return { done: removeConfined(acc, name, { recursive: true, expect }) ? "gone" : "refused" };
  } catch (e) {
    return e instanceof RemovedInPart ? { done: "aside", aside: e.aside } : { done: "refused" };
  }
}

/**
 * `<parent>/<name>` when it is an empty folder, removed by its plain name inside the held parent; anything else stays.
 * One `rmdir` of a plain folder (a link at the name is left), which the file system refuses for a folder that is not
 * empty: never moved aside first, so a
 * copy another account published into it meanwhile is never carried off with it (5.5k).
 */
function removeIfEmpty(parent: ConfinedDir | null, name: string): void {
  // Tidying only: it never stops the caller from settling what it removed.
  try {
    if (!parent) return;
    inConfined(parent, () => {
      // A plain folder only: Windows' rmdir would remove a junction put at the name (its target stays, the entry goes).
      const st = fs.lstatSync(name);
      if (st.isDirectory() && !st.isSymbolicLink()) fs.rmdirSync(name);
    });
  } catch {
    // filled meanwhile, a link, or already gone
  }
}

/**
 * Remove one copy: its folder (recomputed from the key, never the stored path), only while it is the folder `seen` when
 * it was chosen, and its row, only while it is the row chosen (`copiedAt`). False: refused (a link on the way, another
 * copy put there since, or the folder could not be removed).
 */
function vaultDelete(store: Store, root: string, key: string, seen: EntryIdentity, chosen: VaultRow, waitMs: number, keptNow: () => boolean): boolean {
  try {
    vaultDir(root, key); // checks the key's parts
  } catch {
    return false;
  }
  const [provider, account, sessionId] = key.split("/") as [string, string, string];
  const settle = (): boolean => {
    // A copy stopped while it was published is settled first (5.5n); a row that changed by it is decided next round.
    settlePublications(store, root, provider, account, existingConfined(root, ["vault", provider, account], deletedOnly));
    // A copy settling could not decide is left alone (5.5r).
    if (unsettled(store, key)) return false;
    // The row as it was chosen: a copy published since (a newer row, or none) is decided again next round (5.5k).
    const now = store.db.get<{ copied_at: string; sha256: string; bytes: number }>("SELECT copied_at, sha256, bytes FROM vault WHERE key = ?", key);
    // Kept since it was chosen (pinned meanwhile): not pruned.
    if (keptNow()) return false;
    if (!now || now.copied_at !== chosen.copiedAt || Number(now.bytes) !== chosen.bytes || (chosen.sha256 !== undefined && now.sha256 !== chosen.sha256)) return false;
    let dir: string | null;
    try {
      dir = vaultTarget(root, key.split("/"));
    } catch {
      return false;
    }
    // The original still there now that the account is locked: one gone while retention waited may be the last copy.
    const src = dir ? copySource(dir).transcript : null;
    if (dir && (!src || !fs.existsSync(src))) return false;
    if (dir) {
      const acc = existingConfined(root, ["vault", provider, account], deletedOnly);
      if (!acc || removeCopy(acc, sessionId, seen).done === "refused") return false;
    }
    store.db.run("DELETE FROM vault WHERE key = ? AND copied_at = ? AND sha256 = ?", key, now.copied_at, now.sha256);
    return true;
  };
  try {
    return withAccountLock(store, root, provider, account, settle, waitMs);
  } catch (e) {
    if (e instanceof VaultBusy) return false; // decided next round
    throw e;
  }
}

/** Apply the retention rule: prune what `retentionPlan` names, never a kept copy (a part of a kept conversation) or one whose original is gone. */
export function vaultPrune(store: Store, root: string, rule: VaultRetention, nowMs = Date.now(), conversationOf: (key: string) => ConversationKeys = onePart, opts: VaultLockOptions = {}): { removed: string[]; bytes: number } {
  // Copies stopped while they were published are settled before the plan (5.5n): one invisible to the rows, or whose
  // folder is missing until it is, is otherwise never reached. An account another process holds is left to the next round.
  ensurePublishing(store);
  for (const pa of new Set(store.db.all<{ key: string }>("SELECT key FROM vault_publishing").map((r) => r.key))) {
    try {
      vaultSettle(store, root, pa, { lockWaitMs: opts.lockWaitMs ?? PRUNE_WAIT_MS });
    } catch (e) {
      if (!(e instanceof VaultBusy)) throw e;
    }
  }
  const rows = vaultRows(store);
  const keep = new Set(libraryAll(store).filter(kept).map((e) => e.key));
  // A copy whose publication stays recorded is not planned for (5.5r): settling has not decided which folder it is.
  for (const r of store.db.all<{ key: string }>("SELECT key FROM vault_publishing")) keep.add(r.key);
  for (const r of rows) if (kept(conversationEntry(store, conversationOf(r.key)))) keep.add(r.key); // every part of a kept conversation
  // The folder each decision is about (device and inode around its manifest read): the removal is bound to it (5.5j).
  const seen = new Map<string, EntryIdentity>();
  for (const r of rows) {
    const dir = vaultDir(root, r.key);
    const before = folderIdentity(dir);
    const src = copySource(dir).transcript;
    const after = folderIdentity(dir);
    if (!src || !fs.existsSync(src)) keep.add(r.key); // may be the last copy left
    else if (before && after && before.dev === after.dev && before.ino === after.ino) seen.set(r.key, after);
    else keep.add(r.key); // changed while it was read: decided again next round
  }
  const removed: string[] = [];
  let bytes = 0;
  for (const key of retentionPlan(rows, keep, rule, nowMs)) {
    const row = rows.find((r) => r.key === key)!;
    const keptNow = () => kept(libraryEntry(store, key)) || kept(conversationEntry(store, conversationOf(key)));
    if (!vaultDelete(store, root, key, seen.get(key)!, row, opts.lockWaitMs ?? PRUNE_WAIT_MS, keptNow)) continue;
    removed.push(key);
    bytes += rows.find((r) => r.key === key)?.bytes ?? 0;
  }
  return { removed, bytes };
}

export type VaultScope = "all" | { provider: string; account: string };

const safePart = (p: string) => !!p && p !== "." && p !== ".." && !p.includes("/") && !p.includes(path.sep);

/** The copies `vaultClear` would remove, with their size. */
export function vaultScope(store: Store, scope: VaultScope): VaultRow[] {
  if (scope !== "all" && (!safePart(scope.provider) || !safePart(scope.account))) throw new Error(`bad account ${scope.provider}/${scope.account}`);
  const prefix = scope === "all" ? null : `${scope.provider}/${scope.account}/`;
  return vaultRows(store).filter((r) => !prefix || r.key.startsWith(prefix));
}

/**
 * The folders under one account's vault folder that are verifiably vault
 * copies: a copy the store knows, one whose manifest names its own key, or an
 * interrupted copy (`<id>.tmp-<pid>`). Anything else, and any link, stays.
 */
function accountCopies(
  root: string,
  provider: string,
  account: string,
  known: ReadonlySet<string>,
  held: ConfinedDir | null,
  open: ReadonlyMap<string, Publication> = new Map(),
): { dir: string | null; folders: { name: string; full: string; id: EntryIdentity }[]; keys: string[] } {
  const dir = vaultTarget(root, [provider, account]);
  const out = { dir, folders: [] as { name: string; full: string; id: EntryIdentity }[], keys: [] as string[] };
  // The account folder as the clear took it (5.5j): one gone, renamed, swapped or appearing since is not decided from,
  // and nothing has changed yet.
  const changed = () => new Error(`${path.join(root, "vault", provider, account)} changed while the vault was cleared; nothing was removed`);
  if (!dir) {
    if (held) throw changed();
    return out;
  }
  if (!held) throw changed();
  // Listed, looked at and read by plain names inside the held folder: a path swapped meanwhile is never read through.
  inConfined(held, () => {
    for (const name of fs.readdirSync(".")) {
      const st = fs.lstatSync(name, { bigint: true });
      const full = path.join(dir, name);
      const tmp = /^([A-Za-z0-9-]{4,64})\.tmp-\d+$/.exec(name);
      const key = `${provider}/${account}/${tmp ? tmp[1] : name}`;
      // A conversation whose publication stays recorded keeps every folder of its own (5.5r).
      if (open.has(key)) continue;
      if (st.isSymbolicLink() && !tmp && known.has(key)) throw new Error(`${full} is a symlink; the vault never deletes through one`);
      if (!st.isDirectory()) continue;
      const id = { dev: st.dev, ino: st.ino };
      if (tmp) out.folders.push({ name, full, id });
      else if (known.has(key) || copySource(name).key === key) (out.folders.push({ name, full, id }), out.keys.push(key));
    }
  }, changed);
  if (!stillConfined(held)) throw changed();
  return out;
}

/**
 * Remove one account's vault copies, or all of them: each verified copy folder
 * (with any interrupted copy) and the rows; anything else in the vault stays,
 * and nothing is deleted through a symlink. Every folder is checked before
 * anything changes. A cleared session that was kept is released (unpinned,
 * auto-keep off; a part releases its conversation), and every cleared session is opted out of auto-keep until
 * the person keeps it again, so the background round does not copy it back.
 * The provider's transcripts are not touched.
 */
export function vaultClear(store: Store, root: string, scope: VaultScope, conversationOf: (key: string) => ConversationKeys = onePart, opts: VaultLockOptions = {}): VaultCleared {
  vaultScope(store, scope); // checks the account's parts before anything is looked at
  // Every account the clear acts in (a folder in its scope, or a row) is locked first (5.5k), in one order so two clears
  // never cross: no copy is published into any of them while the clear runs. For the whole vault, an account that
  // appeared before the locks were all taken is taken too, on the next pass.
  for (let pass = 0; pass < 4; pass++) {
    const names = clearLockNames(store, root, scope);
    const locked = new Set([...names].map((k) => vaultLockFile(store, root, ...(k.split("/") as [string, string]))));
    const out = withAccountLocks(
      store,
      root,
      [...names].map((k) => k.split("/") as [string, string]),
      () => {
        // What the clear acts on is read once, now that the accounts are locked, and only what it locked: an account that
        // appeared meanwhile (a folder or a row) is taken on the next pass.
        const accounts = clearAccounts(root, scope);
        const rows = vaultScope(store, scope);
        const mine = (p: string, a: string) => locked.has(vaultLockFile(store, root, p, a));
        if (!accounts.every(([p, a]) => mine(p, a)) || !rows.every((r) => mine(...(r.key.split("/") as [string, string])))) return null;
        const held = new Map<string, ConfinedDir>();
        for (const [p, a] of accounts) {
          const c = existingConfined(root, ["vault", p, a], (d, real) => `${d} is a link; the vault is cleared only inside ${real}`);
          if (c) held.set(`${p}/${a}`, c);
        }
        // Copies stopped while they were published are settled first (5.5n), so the rows read next are the copies there.
        for (const k of names) {
          const [p, a] = k.split("/") as [string, string];
          settlePublications(store, root, p, a, held.get(k) ?? null);
        }
        // Read again after settling, and only rows of the accounts locked: a first copy another process published meanwhile
        // in an account the clear does not hold is not its to drop.
        // A conversation whose publication stays recorded after settling is left as it is, row, folders and record (5.5r),
        // and named in what stayed.
        const open = new Map<string, Publication>();
        for (const row of store.db.all<any>("SELECT * FROM vault_publishing")) if (mine(...(row.key.split("/") as [string, string]))) open.set(row.key, publicationOf(row));
        const settled = vaultScope(store, scope).filter((row) => mine(...(row.key.split("/") as [string, string])) && !open.has(row.key));
        const r = clearHeld(store, root, conversationOf, accounts, held, settled, open);
        for (const k of held.keys()) {
          const [p, a] = k.split("/") as [string, string];
          removeIfEmpty(existingConfined(root, ["vault", p], deletedOnly), a);
          removeIfEmpty(existingConfined(root, ["vault"], deletedOnly), p);
        }
        if (scope === "all") removeIfEmpty(existingConfined(root, [], deletedOnly), "vault");
        return r;
      },
      opts.lockWaitMs ?? LOCK_WAIT_MS,
    );
    if (out) return out;
  }
  throw new Error(`${path.join(root, "vault")} kept gaining accounts while it was cleared; nothing was removed`);
}

export interface VaultCleared {
  removed: string[];
  released: string[];
  bytes: number;
  left?: string[];
}

/** `<provider>/<account>` of every account a clear locks: each folder in its scope, and each account a row in it names. */
function clearLockNames(store: Store, root: string, scope: VaultScope): Set<string> {
  const out = new Set(clearAccounts(root, scope).map(([p, a]) => `${p}/${a}`));
  for (const r of vaultScope(store, scope)) out.add(r.key.split("/").slice(0, 2).join("/"));
  // An account with an unfinished publication (5.5n) is settled by the clear too.
  ensurePublishing(store);
  const prefix = scope === "all" ? null : `${scope.provider}/${scope.account}/`;
  for (const r of store.db.all<{ key: string }>("SELECT key FROM vault_publishing")) if (!prefix || r.key.startsWith(prefix)) out.add(r.key.split("/").slice(0, 2).join("/"));
  return out;
}

/** The account folders a clear looks at: the one named, or every one in the vault (one gone while it is listed is skipped). */
function clearAccounts(root: string, scope: VaultScope): [string, string][] {
  if (scope !== "all") return [[scope.provider, scope.account]];
  const accounts: [string, string][] = [];
  const list = (d: string): string[] => {
    try {
      return fs.readdirSync(d);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw e;
    }
  };
  const target = (parts: string[]): string | null => {
    try {
      return vaultTarget(root, parts);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw e;
    }
  };
  const base = target([]);
  for (const p of base ? list(base) : []) {
    const pdir = target([p]);
    if (pdir && folderIdentity(pdir)) for (const a of list(pdir)) accounts.push([p, a]);
  }
  return accounts;
}

/** The clear itself, every account in its scope locked: no copy is published in them meanwhile. */
function clearHeld(
  store: Store,
  root: string,
  conversationOf: (key: string) => ConversationKeys,
  accounts: readonly [string, string][],
  held: ReadonlyMap<string, ConfinedDir>,
  rows: readonly VaultRow[],
  open: ReadonlyMap<string, Publication>,
): VaultCleared {
  const known = new Set(rows.map((r) => r.key));
  // A stopped remove in an account folder is finished first; one that still cannot be is named in the result (5.5i).
  const left: string[] = [];
  for (const [p, a] of accounts) {
    const c = held.get(`${p}/${a}`);
    if (!c) continue;
    const r = recoverAsides(c);
    for (const n of [...r.failed, ...r.kept]) left.push(path.join(c.dir, n));
  }
  const plans = accounts.map(([p, a]) => ({ p, a, ...accountCopies(root, p, a, known, held.get(`${p}/${a}`) ?? null, open) }));
  for (const pub of open.values()) {
    const [p, a, id] = pub.key.split("/") as [string, string, string];
    const c = held.get(`${p}/${a}`) ?? null;
    for (const n of [id, pub.tmp, pub.oldName]) if (n && seenAt(c, n).kind !== "none") left.push(path.join(c!.dir, n));
  }

  const removed = [...new Set([...rows.map((r) => r.key), ...plans.flatMap((x) => x.keys)])];
  // Opted out of auto-keep before anything goes, so a background round does not copy one back meanwhile; a
  // conversation none of whose copies went gets its earlier setting back below.
  const optedOutBefore = new Map<string, boolean>();
  for (const key of removed) {
    const root = conversationOf(key).root;
    if (!optedOutBefore.has(root)) optedOutBefore.set(root, keepOptedOut(store, root));
    setKeepOptOut(store, root, true);
  }
  // Every folder goes through its account folder held as it was checked above (5.5j): one swapped for a link since,
  // or a folder of a copy swapped during the walk, has nothing deleted behind it; what stays is named in `left`, and a
  // copy that stayed keeps its row.
  const stayed = new Set<string>();
  for (const plan of plans) {
    const acc = held.get(`${plan.p}/${plan.a}`) ?? null;
    for (const f of plan.folders) {
      const r = acc ? removeCopy(acc, f.name, f.id) : ({ done: "refused" } as const);
      if (r.done === "aside") left.push(r.aside);
      else if (r.done === "refused") (left.push(f.full), stayed.add(`${plan.p}/${plan.a}/${f.name}`));
    }
  }
  const gone = (key: string) => !stayed.has(key);
  // Released only for a copy that went: one that stayed keeps its pin (a part's copy releases its conversation, D5).
  const wentFrom = new Set(removed.filter(gone).map((key) => conversationOf(key).root));
  for (const [root, before] of optedOutBefore) if (!wentFrom.has(root) && !before) setKeepOptOut(store, root, false);
  const released: string[] = [];
  for (const key of removed.filter(gone)) {
    const conv = conversationOf(key);
    // A part whose publication stays recorded keeps its conversation's keep (5.5r): nothing of it is decided yet.
    if (conv.parts.some((k) => unsettled(store, k))) continue;
    if (kept(conversationEntry(store, conv))) {
      updateConversation(store, conv, { pinned: false, autoKept: false }); // already under the account's lock
      if (!released.includes(conv.root)) released.push(conv.root);
    }
  }
  for (const r of rows) if (gone(r.key)) store.db.run("DELETE FROM vault WHERE key = ?", r.key);
  return { removed: removed.filter(gone), released, bytes: rows.filter((r) => gone(r.key)).reduce((n, r) => n + r.bytes, 0), ...(left.length ? { left } : {}) };
}
