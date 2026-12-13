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

import { confineBelow, confineDir, copyTreeConfined, inConfined, recoverAsides, removeConfined, RemovedInPart, renameConfined, stillConfined, writeConfined, type ConfinedDir, type EntryIdentity } from "./plain-dir.js";
import { existingConfined, listConfined, readConfined, withConfinedLock, type HeldLock } from "./plain-read.js";
import { claudeProjectsRoot } from "./sessions.js";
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

/** Change one entry. Names are trimmed to 120 characters; tags to 20 of 40 characters each. */
export function updateLibrary(store: Store, key: string, change: Partial<Pick<LibraryEntry, "name" | "pinned" | "archived" | "autoKept">> & { addTag?: string; removeTag?: string }): LibraryEntry {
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

/** Change the conversation's entry, at its root. Entries under later parts move into it first. */
export function updateConversation(store: Store, conv: ConversationKeys, change: Parameters<typeof updateLibrary>[2]): LibraryEntry {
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
  return updateLibrary(store, conv.root, change);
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

/**
 * The lock every copy, restore, retention and clear of one account holds in its vault folder (`<name>.lock`, taken
 * through the held folder, environment-repository 5.5k): one at a time per account, across processes (the background
 * round and the CLI), so a decision about a copy is never acted on after another process published a newer one.
 */
export const VAULT_LOCK = ".vault";

/** The vault locks a caller holds: `freshen()` marks them in use between long steps, `ensure()` throws when one was lost. */
interface AccountLocks {
  freshen(): void;
  held(): boolean;
  ensure(): void;
}

/**
 * Runs `fn` holding the vault lock of every account folder in `accs`, taken in one order (by path) so two callers that
 * need several never wait for each other in a circle. A lock not freshened for longer than its staleness window is
 * taken over as left behind by a stopped process, so a long copy, restore or clear freshens between its steps and
 * calls `ensure()` right before each act it must not do without the lock (a publication, a removal, a row change).
 */
function withAccountLocks<T>(accs: readonly ConfinedDir[], fn: (locks: AccountLocks) => T): T {
  const sorted = [...accs].sort((a, b) => (a.dir < b.dir ? -1 : a.dir > b.dir ? 1 : 0));
  const got: HeldLock[] = [];
  const locks: AccountLocks = {
    freshen: () => {
      for (const l of got) l.freshen();
    },
    held: () => got.every((l) => l.held()),
    ensure: () => {
      const lost = got.findIndex((l) => !l.held());
      if (lost >= 0) throw new Error(`${sorted[lost]!.dir} lost its vault lock (another process took it over as stale); stopped before changing anything more`);
    },
  };
  const take = (i: number): T =>
    i < sorted.length
      ? withConfinedLock(sorted[i]!, VAULT_LOCK, (l) => {
          got.push(l);
          locks.freshen(); // the locks taken earlier aged while this one was waited for
          return take(i + 1);
        })
      : fn(locks);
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
export function vaultCopy(store: Store, root: string, key: string, files: SessionFiles): { bytes: number; sha256: string } {
  const dst = vaultDir(root, key);
  const [provider, account, sessionId] = key.split("/") as [string, string, string];
  const anchors = sessionAnchors(files);
  const from = sourceFolder(anchors.transcript, files.transcript, "transcript");
  if (!from) throw new Error(`${files.transcript} is not there; nothing to copy`);
  const sessionFrom = sourceFolder(anchors.sessionDir, files.sessionDir, "session folder");
  const historyFrom = sourceFolder(anchors.fileHistory, files.fileHistory, "file history");
  // Every folder from the vault down to the account is a plain folder below the root, and the copy
  // is built and swapped in only there: nothing lands, and nothing is removed, behind a link.
  const acc = confineDir(root, ["vault", provider, account], (d, real) => `${d} is a link; the vault is kept only inside ${real}`);
  // One account at a time (5.5k): a retention or clear deciding about this account never sees a copy half-published.
  return withAccountLocks([acc], (locks) => copyInto(store, acc, dst, key, sessionId, files, anchors, from, sessionFrom, historyFrom, locks));
}

/** `vaultCopy` from the account folder `acc` on, under the account's lock. */
function copyInto(store: Store, acc: ConfinedDir, dst: string, key: string, sessionId: string, files: SessionFiles, anchors: ReturnType<typeof sessionAnchors>, from: ConfinedDir, sessionFrom: ConfinedDir | null, historyFrom: ConfinedDir | null, locks: AccountLocks): { bytes: number; sha256: string } {
  recoverAsides(acc);
  const tmpName = `${sessionId}.tmp-${process.pid}`;
  removeAside(acc, tmpName);
  const tmp = confineBelow(acc, [tmpName], (d) => `${d} is a link; ${acc.message}`);
  let bytes: number;
  let sha: string;
  let sourceMtime: number;
  try {
    const original = readConfined(from, anchors.transcript.name, Number.MAX_SAFE_INTEGER);
    if (original === null) throw new Error(`${files.transcript} could not be read where it is kept; nothing was kept`);
    sourceMtime = fs.lstatSync(path.join(from.dir, anchors.transcript.name)).mtimeMs;
    // A link in the session's own files is never followed out of them.
    bytes = copyTreeConfined(tmp, "transcript.jsonl", path.join(from.dir, anchors.transcript.name), { links: "skip" });
    locks.freshen();
    if (sessionFrom && anchors.sessionDir) bytes += copyTreeConfined(tmp, "session", path.join(sessionFrom.dir, anchors.sessionDir.name), { links: "skip" });
    locks.freshen();
    if (historyFrom && anchors.fileHistory) bytes += copyTreeConfined(tmp, "file-history", path.join(historyFrom.dir, anchors.fileHistory.name), { links: "skip" });
    locks.freshen();
    for (const c of [from, sessionFrom, historyFrom]) if (c && !stillConfined(c)) throw new Error(`${c.message} (the folder changed while ${key} was copied; nothing was kept)`);
    const copied = readConfined(tmp, "transcript.jsonl", Number.MAX_SAFE_INTEGER);
    if (copied === null) throw new Error(`${tmp.message} (the copy of ${key} could not be read back; nothing was kept)`);
    // The hash of the bytes kept, matched against the bytes read from the source as it stands.
    sha = sha256(copied);
    if (sha !== sha256(original)) throw new Error(`the transcript of ${key} changed while it was copied; try again`);
    writeConfined(tmp, "manifest.json", JSON.stringify({ key, sha256: sha, bytes, copiedAt: now(), source: files }, null, 2));
    locks.ensure();
    removeAside(acc, sessionId);
    renameConfined(acc, tmpName, sessionId);
    locks.ensure();
  } catch (err) {
    removeAside(acc, tmpName);
    throw err;
  }
  store.db.run(
    `INSERT INTO vault (key, path, sha256, bytes, copied_at, source_mtime) VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT (key) DO UPDATE SET path = excluded.path, sha256 = excluded.sha256, bytes = excluded.bytes, copied_at = excluded.copied_at, source_mtime = excluded.source_mtime`,
    key,
    dst,
    sha,
    bytes,
    now(),
    sourceMtime,
  );
  return { bytes, sha256: sha };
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
export function vaultRestore(store: Store, key: string, files: SessionFiles): void {
  const v = vaultEntry(store, key);
  if (!v) throw new Error(`${key} is not in the vault`);
  if (fs.existsSync(files.transcript)) throw new Error(`${key} still has its transcript; nothing to restore`);
  const kept = (d: string, real: string) => `${d} is a link; a session is restored only inside ${real}`;
  // The copy is read only as it stands below the vault (`<root>/vault/<provider>/<account>/<id>`), never through a link.
  const vaultRoot = path.dirname(path.dirname(path.dirname(path.dirname(v.path))));
  const parts = path.relative(vaultRoot, v.path).split(path.sep);
  const acc = existingConfined(vaultRoot, parts.slice(0, -1), kept);
  if (!acc) throw new Error(`the vault copy of ${key} (${v.path}) is missing or reached through a link; not restoring it`);
  // One account at a time (5.5k): a retention or clear of the account never removes the copy while it is read, and a
  // copy published meanwhile is the one restored only when its row says so.
  withAccountLocks([acc], (locks) => {
    const now = vaultEntry(store, key);
    if (!now || now.path !== v.path || now.sha256 !== v.sha256) throw new Error(`the vault copy of ${key} changed or went while it was about to be restored; nothing was restored`);
    restoreFrom(v, key, files, vaultRoot, parts, kept, locks);
  });
}

/** `vaultRestore` from the copy's folder on, under the account's lock. */
function restoreFrom(v: { path: string; sha256: string }, key: string, files: SessionFiles, vaultRoot: string, parts: string[], kept: (d: string, real: string) => string, locks: AccountLocks): void {
  const src = existingConfined(vaultRoot, parts, kept);
  if (!src) throw new Error(`the vault copy of ${key} (${v.path}) is missing or reached through a link; not restoring it`);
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
      locks.freshen();
      // A vault folder swapped while it was copied: what came from it is taken back out.
      if (!stillConfined(from) || !stillConfined(src)) throw new Error(`${from.message} (the vault copy changed while it was restored)`);
    };
    if (sessionSrc && sessionDst) copy(sessionSrc, sessionDst, anchors.sessionDir!.name);
    if (historySrc && historyDst) copy(historySrc, historyDst, anchors.fileHistory!.name);
    // The transcript is what makes the session visible: written only while the copy is still held.
    locks.ensure();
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
  return store.db.all<any>("SELECT key, bytes, copied_at FROM vault").map((r) => ({ key: r.key, bytes: Number(r.bytes), copiedAt: r.copied_at }));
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

/** `<parent>/<name>` when it is an empty plain folder, removed through the held parent; anything else stays. */
function removeIfEmpty(parent: ConfinedDir | null, name: string): void {
  // Tidying only: it never stops the caller from settling what it removed.
  try {
    if (!parent) return;
    const sub = existingConfined(parent.dir, [name], deletedOnly);
    if (!sub || listConfined(sub).length) return;
    removeConfined(parent, name, { emptyFolder: true, expect: sub });
  } catch {
    // filled meanwhile, or already gone
  }
}

/**
 * Remove one copy: its folder (recomputed from the key, never the stored path), only while it is the folder `seen` when
 * it was chosen, and its row, only while it is the row chosen (`copiedAt`). Both are checked and acted on under the
 * account's lock (5.5k), so a copy another process published after the rows were read is never removed on the old
 * row's decision. False: refused (a link on the way, another copy published since, the lock not had, or the folder
 * could not be removed).
 */
function vaultDelete(store: Store, root: string, key: string, seen: EntryIdentity, copiedAt: string, sha: string): boolean {
  const [provider, account, sessionId] = key.split("/") as [string, string, string];
  try {
    vaultDir(root, key); // checks the key's parts
    const dir = vaultTarget(root, key.split("/"));
    const acc = dir ? existingConfined(root, ["vault", provider, account], deletedOnly) : null;
    if (dir && !acc) return false;
    const settle = (locks: AccountLocks | null): boolean => {
      // The row chosen by its time and hash (two copies in one millisecond differ by their bytes): published again, or
      // cleared, since: decided again next round.
      const row = store.db.get<{ copied_at: string; sha256: string }>("SELECT copied_at, sha256 FROM vault WHERE key = ?", key);
      if (!row || row.copied_at !== copiedAt || row.sha256 !== sha) return false;
      if (locks && !locks.held()) return false;
      // A folder that went takes its row along, whatever happened to the lock since.
      if (acc && removeCopy(acc, sessionId, seen).done === "refused") return false;
      store.db.run("DELETE FROM vault WHERE key = ? AND copied_at = ? AND sha256 = ?", key, copiedAt, sha);
      return true;
    };
    // Without an account folder there is nothing to hold: only a stale row goes, and only while it is the one chosen.
    return acc ? withAccountLocks([acc], settle) : settle(null);
  } catch {
    return false;
  }
}

/** Apply the retention rule: prune what `retentionPlan` names, never a kept copy (a part of a kept conversation) or one whose original is gone. */
export function vaultPrune(store: Store, root: string, rule: VaultRetention, nowMs = Date.now(), conversationOf: (key: string) => ConversationKeys = onePart): { removed: string[]; bytes: number } {
  const rows = vaultRows(store);
  const shaOf = new Map(store.db.all<{ key: string; sha256: string }>("SELECT key, sha256 FROM vault").map((r) => [r.key, r.sha256]));
  const keep = new Set(libraryAll(store).filter(kept).map((e) => e.key));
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
    const sha = shaOf.get(key);
    if (sha === undefined || !vaultDelete(store, root, key, seen.get(key)!, row.copiedAt, sha)) continue;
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
function accountCopies(root: string, provider: string, account: string, known: ReadonlySet<string>, held: ConfinedDir | null): { dir: string | null; folders: { name: string; full: string; id: EntryIdentity }[]; keys: string[] } {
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
export function vaultClear(store: Store, root: string, scope: VaultScope, conversationOf: (key: string) => ConversationKeys = onePart): { removed: string[]; released: string[]; bytes: number; left?: string[] } {
  vaultScope(store, scope); // checks the scope's parts before anything is looked at
  const accounts: [string, string][] = [];
  if (scope === "all") {
    const base = vaultTarget(root, []);
    for (const p of base ? fs.readdirSync(base) : []) {
      const pdir = vaultTarget(root, [p]);
      if (pdir && fs.lstatSync(pdir).isDirectory()) for (const a of fs.readdirSync(pdir)) accounts.push([p, a]);
    }
  } else accounts.push([scope.provider, scope.account]);
  const held = new Map<string, ConfinedDir>();
  for (const [p, a] of accounts) {
    const c = existingConfined(root, ["vault", p, a], (d, real) => `${d} is a link; the vault is cleared only inside ${real}`);
    if (c) held.set(`${p}/${a}`, c);
  }
  // Every account cleared is held under its lock from the first look to the last row (5.5k): a copy another process
  // publishes waits until the clear is done, and a second clear of the same accounts (the same conversations) runs
  // before or after this one, never between its opt-out and its set-back. The locks are taken before anything changes.
  const out = withAccountLocks([...held.values()], (locks) => clearHeld(store, root, scope, accounts, held, conversationOf, locks));
  // Tidying, after the locks are gone (a lock is an entry of the account folder): an emptied account, provider or vault
  // folder goes through its held parent, only while it is empty.
  for (const [p, a] of accounts) {
    if (!held.has(`${p}/${a}`)) continue;
    removeIfEmpty(existingConfined(root, ["vault", p], deletedOnly), a);
    removeIfEmpty(existingConfined(root, ["vault"], deletedOnly), p);
  }
  if (scope === "all") removeIfEmpty(existingConfined(root, [], deletedOnly), "vault");
  return out;
}

/** `vaultClear` with every held account folder under its lock. */
function clearHeld(store: Store, root: string, scope: VaultScope, accounts: readonly [string, string][], held: ReadonlyMap<string, ConfinedDir>, conversationOf: (key: string) => ConversationKeys, locks: AccountLocks): ReturnType<typeof vaultClear> {
  // A stopped remove in an account folder is finished first; one that still cannot be is named in the result (5.5i).
  const left: string[] = [];
  for (const c of held.values()) {
    const r = recoverAsides(c);
    for (const n of [...r.failed, ...r.kept]) left.push(path.join(c.dir, n));
  }
  // The rows as they are under the locks: a copy published before is in them, one published after waits.
  const rows = vaultScope(store, scope);
  // A row of an account the clear does not hold whose folder is there now (a first copy into a new account, published
  // after the accounts were listed) is not decided from: nothing has changed yet.
  for (const r of rows) {
    const [p, a] = r.key.split("/") as [string, string];
    if (held.has(`${p}/${a}`)) continue;
    // A link at the account is refused by `vaultTarget` as everywhere else.
    if (vaultTarget(root, [p, a]) !== null) throw new Error(`${path.join(root, "vault", p, a)} appeared while the vault was cleared; nothing was removed, try again`);
  }
  const shaOf = new Map(store.db.all<{ key: string; sha256: string }>("SELECT key, sha256 FROM vault").map((r) => [r.key, r.sha256]));
  const known = new Set(rows.map((r) => r.key));
  const plans = accounts.map(([p, a]) => ({ p, a, ...accountCopies(root, p, a, known, held.get(`${p}/${a}`) ?? null) }));

  const removed = [...new Set([...rows.map((r) => r.key), ...plans.flatMap((x) => x.keys)])];
  // Opted out of auto-keep before anything goes, so a background round does not copy one back meanwhile; a
  // conversation none of whose copies went gets its earlier setting back below.
  const optedOutBefore = new Map<string, boolean>();
  locks.ensure();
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
      // A lock lost meanwhile (taken over as stale, or the folder changed) refuses the rest: they stay, with their rows.
      const r = acc && locks.held() ? removeCopy(acc, f.name, f.id) : ({ done: "refused" } as const);
      locks.freshen();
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
    if (kept(conversationEntry(store, conv))) {
      updateConversation(store, conv, { pinned: false, autoKept: false });
      if (!released.includes(conv.root)) released.push(conv.root);
    }
  }
  // Only the row read under the locks: a row of an account without a folder (nothing to hold) published since stays.
  for (const r of rows) if (gone(r.key)) store.db.run("DELETE FROM vault WHERE key = ? AND copied_at = ? AND sha256 = ?", r.key, r.copiedAt, shaOf.get(r.key) ?? "");
  return { removed: removed.filter(gone), released, bytes: rows.filter((r) => gone(r.key)).reduce((n, r) => n + r.bytes, 0), ...(left.length ? { left } : {}) };
}
