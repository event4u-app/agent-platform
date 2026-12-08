// The clip store (docs/contracts/clips.md, "Store" and "Guard"). Every add runs
// the size caps, the pasteboard markers, the ignore list and the shared
// secret-guard before a byte reaches the disk; the row, its search entry and
// its blob are written only after all of them passed.
//
// SQLite (in WAL mode) is the one-writer lock: every write runs inside BEGIN
// IMMEDIATE and writes its blobs before COMMIT. No blob is unlinked inside a
// data transaction: whether its row is gone is known only after COMMIT, so a
// sweep in its own transaction unlinks a blob when no row names it. The OS
// drops the lock with a dead process, so there is no stale lock to take over.
//
// The folder and clips.db live as long as the store: purge empties them in
// place instead of replacing them, so a handle opened before a purge still
// shares the one database (and its lock) with every handle opened after it.
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";

import { guardWrite, requireGuard, type WriteGuard } from "../vendor/secret-guard/index.js";
import type { ClipsDb, OpenClipsDb } from "./db.js";
import { ClipsBusy, ClipsError } from "./errors.js";
import { checkTexts, fileTexts, hasMarker, ignoredApp, type TextCheck } from "./guard.js";
import { cleanForTerminal } from "./terminal-text.js";
import { type ClipSettings, MAX_FILE_BYTES, mergeSettings, readSettings, SETTINGS_TEMP, settingsBody, writeSettings, writeSettingsBody, writeTemp } from "./settings.js";

export { ClipsBusy, ClipsError, type ClipsErrorReason } from "./errors.js";
export { CLIP_MARKERS, CLIPS_STORE } from "./guard.js";
export { type ClipSettings, DEFAULT_SETTINGS, MAX_FILE_BYTES, MAX_TEXT_BYTES } from "./settings.js";
export type { ClipsDb, ClipsSqlValue, OpenClipsDb } from "./db.js";

export type ClipKind = "text" | "file" | "image";

export interface Clip {
  id: number;
  kind: ClipKind;
  text: string | null;
  sha: string | null;
  name: string | null;
  mime: string | null;
  bytes: number;
  sourceApp: string | null;
  createdAt: number;
  starred: boolean;
  lastUsedAt: number | null;
}

export interface AddInput {
  kind: ClipKind;
  text?: string;
  /** A file path, or the bytes themselves. */
  file?: string | Uint8Array;
  name?: string;
  mime?: string;
  sourceApp?: string;
  /** Pasteboard types the capture side saw on the copy. */
  markers?: readonly string[];
  /** false: always a new clip. A caller whose source app is self-reported (an MCP client) passes false. */
  dedupe?: boolean;
}

export type RefusalReason = "secret" | "marker" | "ignored-app" | "too-large" | "busy" | "off" | "bad-input";

export type AddResult = { ok: true; clip: Clip } | { ok: false; reason: RefusalReason; message: string; categories?: string[] };

/** The image editor's marks are kept with an image clip; the store keeps the guarded JSON as parsed (re-serialised), not the raw text. */
export const MAX_MARKS_BYTES = 1_048_576;

export type MarksResult = { ok: true; bytes: number } | { ok: false; reason: "secret" | "too-large" | "bad-input" | "off" | "busy" | "not-image"; message: string; categories?: string[] };

export interface ListOptions {
  limit: number;
  offset?: number;
  starred?: boolean;
  collection?: number;
}

export interface OpenOptions {
  /** The clips folder itself (`<root>/clips`). */
  dir: string;
  open: OpenClipsDb;
  now?: () => number;
  /** Tests only: null is a missing guard; the default is the shared secret-guard. */
  guard?: WriteGuard | null;
  /** false keeps full-text search off, as on a SQLite without FTS5. */
  fts?: boolean;
  /** How long a second writer waits for SQLite's write lock before it is refused (busy_timeout). */
  lockWaitMs?: number;
  /**
   * false: a missing folder or database is refused ("off") instead of created, and settings.json is never written.
   * true: a missing settings.json is written (with the defaults, clips off). Unset: the folder and database are
   * created, settings.json is not; a settings change may write it unless a purge ran since this open.
   */
  create?: boolean;
}

export interface Collection {
  id: number;
  name: string;
  count: number;
}

const DAY = 86_400_000;
const SHA = /^[0-9a-f]{64}$/;
const ALIAS = /^[A-Za-z0-9][A-Za-z0-9._-]{0,31}$/;
const SOURCE_APP = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const MIME = /^[a-z0-9.+-]+\/[a-z0-9.+-]+$/i;
const MAX_NAME = 255;
const MAX_MIME = 100;
const KINDS: readonly ClipKind[] = ["text", "file", "image"];

const SCHEMA = `
CREATE TABLE IF NOT EXISTS clips (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL,
  text TEXT,
  sha TEXT,
  digest TEXT NOT NULL,
  name TEXT,
  mime TEXT,
  bytes INTEGER NOT NULL,
  source_app TEXT,
  created_at INTEGER NOT NULL,
  starred INTEGER NOT NULL DEFAULT 0,
  last_used_at INTEGER
);
CREATE INDEX IF NOT EXISTS clips_created ON clips(created_at);
CREATE INDEX IF NOT EXISTS clips_digest ON clips(kind, digest);
CREATE INDEX IF NOT EXISTS clips_sha ON clips(sha);
CREATE TABLE IF NOT EXISTS collections (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL UNIQUE);
CREATE TABLE IF NOT EXISTS collection_clips (
  collection_id INTEGER NOT NULL REFERENCES collections(id) ON DELETE CASCADE,
  clip_id INTEGER NOT NULL REFERENCES clips(id) ON DELETE CASCADE,
  PRIMARY KEY (collection_id, clip_id)
);
CREATE TABLE IF NOT EXISTS aliases (name TEXT PRIMARY KEY, clip_id INTEGER NOT NULL REFERENCES clips(id) ON DELETE CASCADE);
CREATE TABLE IF NOT EXISTS stack (pos INTEGER PRIMARY KEY AUTOINCREMENT, clip_id INTEGER NOT NULL REFERENCES clips(id) ON DELETE CASCADE);
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS marks (clip_id INTEGER PRIMARY KEY REFERENCES clips(id) ON DELETE CASCADE, doc TEXT NOT NULL, updated_at INTEGER NOT NULL);
`;

type Row = {
  id: number;
  kind: ClipKind;
  text: string | null;
  sha: string | null;
  name: string | null;
  mime: string | null;
  bytes: number;
  source_app: string | null;
  created_at: number;
  starred: number;
  last_used_at: number | null;
};

const COLS = "c.id, c.kind, c.text, c.sha, c.name, c.mime, c.bytes, c.source_app, c.created_at, c.starred, c.last_used_at";

const toClip = (r: Row): Clip => ({
  id: Number(r.id),
  kind: r.kind,
  text: r.text,
  sha: r.sha,
  name: r.name,
  mime: r.mime,
  bytes: Number(r.bytes),
  sourceApp: r.source_app,
  createdAt: Number(r.created_at),
  starred: Number(r.starred) === 1,
  lastUsedAt: r.last_used_at === null ? null : Number(r.last_used_at),
});

const sha256 = (data: string | Uint8Array) => createHash("sha256").update(data).digest("hex");

function ensureDir(dir: string): void {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  fs.chmodSync(dir, 0o700);
}

/**
 * Brings the store's folder (and `blobs/`) back to 0700 and `clips.db` with its `-wal`/`-shm` to 0600, as the
 * creating open does, for a write through a store opened without creating (a restored folder may carry looser
 * modes). Windows has no POSIX modes: there it changes nothing and says false.
 */
export function tightenModes(dir: string, platform: NodeJS.Platform = process.platform): boolean {
  if (platform === "win32") return false;
  for (const d of [dir, path.join(dir, "blobs")]) if (fs.existsSync(d)) fs.chmodSync(d, 0o700);
  for (const f of ["clips.db", "clips.db-wal", "clips.db-shm"]) {
    const p = path.join(dir, f);
    if (fs.existsSync(p)) fs.chmodSync(p, 0o600);
  }
  return true;
}

function isBusy(e: unknown): boolean {
  const err = e as { errcode?: number; code?: string; message?: string };
  return (err?.errcode !== undefined && (err.errcode & 0xff) === 5) || err?.code === "SQLITE_BUSY" || /database is locked|SQLITE_BUSY/i.test(String(err?.message ?? ""));
}

/** An add refused inside the write: the transaction is rolled back, nothing was written. */
class Refused extends Error {
  constructor(readonly result: AddResult & { ok: false }) {
    super(result.message);
  }
}

/** Marks for a clip that is not an image: rolled back, nothing written. */
class NotImage extends Error {}

const refuse = (reason: RefusalReason, message: string, categories?: string[]): never => {
  throw new Refused({ ok: false, reason, message, ...(categories ? { categories } : {}) });
};

const OFF_MESSAGE = "clips are off (or their folder was removed); nothing was saved";
const off = () => new ClipsError("off", OFF_MESSAGE);

function walNotCleaned(): ClipsBusy {
  const e = new ClipsBusy();
  e.message = "every clip is already deleted from the database, but its file is cleaned only once other Agent Nexus processes close it; run purge again then";
  return e;
}

/** The bytes of a regular file, never through a symlink (Windows has no O_NOFOLLOW; there the lstat is the check). */
function readRegularFile(file: string, notAFile: () => Error): Buffer {
  if (!fs.lstatSync(file).isFile()) throw notAFile();
  let fd: number;
  try {
    fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ELOOP") throw notAFile();
    throw e;
  }
  try {
    if (!fs.fstatSync(fd).isFile()) throw notAFile();
    return fs.readFileSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}

/** Opens the store in `opts.dir`, creating the folder, database and settings on first use. */
export function openClipStore(opts: OpenOptions): ClipStore {
  return new ClipStore(opts);
}

export class ClipStore {
  readonly dir: string;
  readonly searchMode: "fts" | "like";
  readonly settings: { get(): ClipSettings; set(patch: Partial<ClipSettings>): ClipSettings };

  private readonly db: ClipsDb;
  private readonly now: () => number;
  private readonly guard: WriteGuard;
  private readonly blobs: string;
  private readonly settingsFile: string;
  private readonly mayWriteSettings: boolean;
  private readonly purgesAtOpen: number;
  private closed = false;
  private depth = 0;
  private madeBlobs: string[] = [];
  private dropCandidates = new Set<string>();

  constructor(opts: OpenOptions) {
    this.dir = opts.dir;
    this.now = opts.now ?? Date.now;
    this.guard = requireGuard("guard" in opts ? opts.guard : guardWrite);
    this.blobs = path.join(this.dir, "blobs");
    this.settingsFile = path.join(this.dir, "settings.json");
    const dbFile = path.join(this.dir, "clips.db");
    this.mayWriteSettings = opts.create !== false;
    if (opts.create === false) {
      if (![this.dir, this.blobs, dbFile].every((p) => fs.existsSync(p))) throw off();
    } else {
      ensureDir(this.dir);
      ensureDir(this.blobs);
      if (opts.create === true) writeSettings(this.settingsFile, readSettings(this.settingsFile), { exclusive: true });
      fs.closeSync(fs.openSync(dbFile, "a", 0o600));
      fs.chmodSync(dbFile, 0o600);
    }
    let db: ClipsDb | undefined;
    try {
      db = opts.open(dbFile);
      // busy_timeout first: switching a new database to WAL waits for the lock like any write.
      // secure_delete: a deleted row's bytes are overwritten, not left in a free page for purge to miss.
      db.exec(`PRAGMA foreign_keys = ON; PRAGMA secure_delete = ON; PRAGMA busy_timeout = ${Math.max(0, Math.trunc(opts.lockWaitMs ?? 2000))}; PRAGMA journal_mode = WAL;`);
    } catch (e) {
      // The folder was removed (uninstall) between the check above and SQLite's open.
      if (opts.create === false && !fs.existsSync(dbFile)) {
        try {
          db?.close();
        } catch {
          // already unusable
        }
        throw off();
      }
      throw e;
    }
    this.db = db;
    this.db.exec(SCHEMA);
    this.purgesAtOpen = this.purges();
    let mode: "fts" | "like" = "like";
    if (opts.fts !== false) {
      try {
        this.db.exec("CREATE VIRTUAL TABLE IF NOT EXISTS clips_fts USING fts5(text, name, tokenize = 'unicode61')");
        mode = "fts";
      } catch (e) {
        if (!/no such module/i.test(String((e as Error)?.message ?? ""))) throw e;
      }
    }
    this.searchMode = mode;
    if (mode === "fts") this.backfillFts();
    this.settings = {
      get: () => readSettings(this.settingsFile),
      // Once renamed into place under the lock the file is the setting, also when COMMIT then fails: its prune is
      // rolled back and the next write prunes by it. Restoring the old file could undo a later change by another process.
      set: (patch) =>
        this.write(
          () => {
            // Absent after a purge since this handle opened: only a handle opened after it (`clip on`) may write it again.
            if (!fs.existsSync(this.settingsFile) && (!this.mayWriteSettings || this.purges() !== this.purgesAtOpen)) throw off();
            const merged = mergeSettings(readSettings(this.settingsFile), patch);
            this.pruneNow(this.now(), merged.retentionDays);
            // Published under the lock: an add that waits for it reads these settings, never the ones before.
            try {
              writeSettingsBody(this.settingsFile, settingsBody(merged));
            } catch (e) {
              if ((e as NodeJS.ErrnoException).code === "ENOENT") throw off();
              throw e;
            }
            return merged;
          },
          { prune: false },
        ),
    };
  }

  private purges(): number {
    return Number(this.db.get<{ v: number }>("SELECT value AS v FROM meta WHERE key = 'purges'")?.v ?? 0);
  }

  /** Rows written while full-text search was off are indexed on the next open. */
  private backfillFts(): void {
    const count = (sql: string) => Number(this.db.get<{ n: number }>(sql)!.n);
    if (count("SELECT count(*) AS n FROM clips_fts") >= count("SELECT count(*) AS n FROM clips")) return;
    try {
      this.write(() => {
        this.db.run("DELETE FROM clips_fts");
        this.db.run("INSERT INTO clips_fts (rowid, text, name) SELECT id, CASE WHEN kind = 'text' THEN coalesce(text, '') ELSE '' END, coalesce(name, '') FROM clips");
      }, { prune: false });
    } catch (e) {
      // Another writer holds the database: the next open rebuilds.
      if (!(e instanceof ClipsBusy)) throw e;
    }
  }

  // ---- adding ----

  add(input: AddInput): AddResult {
    this.open();
    if (!fs.existsSync(this.dir)) return { ok: false, reason: "off", message: OFF_MESSAGE };
    if (!KINDS.includes(input.kind)) throw new ClipsError("bad-input", `unknown clip kind ${JSON.stringify(input.kind)}`);
    if (input.sourceApp !== undefined && (typeof input.sourceApp !== "string" || !SOURCE_APP.test(input.sourceApp)))
      return { ok: false, reason: "bad-input", message: "the source app is 1-128 letters, digits, '.', '_', ':' or '-'; nothing was saved" };
    if (input.name !== undefined && (typeof input.name !== "string" || input.name.length > MAX_NAME))
      return { ok: false, reason: "bad-input", message: `a clip name is at most ${MAX_NAME} characters; nothing was saved` };
    if (input.mime !== undefined && (typeof input.mime !== "string" || input.mime.length > MAX_MIME))
      return { ok: false, reason: "bad-input", message: `a mime type is at most ${MAX_MIME} characters; nothing was saved` };
    const mime = typeof input.mime === "string" && MIME.test(input.mime) ? input.mime : null;
    let bytes: Uint8Array | undefined;
    let name = input.name ?? null;
    if (input.kind === "text") {
      if (typeof input.text !== "string") throw new ClipsError("bad-input", "a text clip needs text");
    } else {
      if (input.file === undefined) throw new ClipsError("bad-input", "a file clip needs a file");
      if (typeof input.file === "string") {
        if (fs.statSync(input.file).size > MAX_FILE_BYTES) return tooLarge(`the file is over the ${MAX_FILE_BYTES}-byte limit`);
        bytes = new Uint8Array(fs.readFileSync(input.file));
        name ??= path.basename(input.file);
        if (name.length > MAX_NAME) return { ok: false, reason: "bad-input", message: `a clip name is at most ${MAX_NAME} characters; nothing was saved` };
      } else bytes = input.file;
    }
    if (hasMarker(input.markers)) return { ok: false, reason: "marker", message: "the copy is marked concealed or transient by the app it came from; nothing was saved" };

    try {
      return {
        ok: true,
        clip: this.write(() => {
          // Read under the write lock: an `off`, a purge or a settings change by another process since this store opened applies.
          if (!fs.existsSync(this.dir) || !fs.existsSync(this.settingsFile)) refuse("off", OFF_MESSAGE);
          const settings = readSettings(this.settingsFile);
          if (!settings.on) refuse("off", OFF_MESSAGE);
          const limits = settings.limits;
          if (input.kind === "text" && Buffer.byteLength(input.text!, "utf8") > limits.textBytes) refuse("too-large", `text is over the ${limits.textBytes}-byte limit; nothing was saved`);
          if (bytes && bytes.length > limits.fileBytes) refuse("too-large", `the file is over the ${limits.fileBytes}-byte limit; nothing was saved`);
          if (ignoredApp(input.sourceApp, settings.ignoreApps)) refuse("ignored-app", "the copy came from an app on the clips ignore list; nothing was saved");
          const texts: string[] = [];
          // Also as a terminal would get it: a control character inside a token hides it from the guard, and paste strips it.
          if (input.kind === "text") texts.push(input.text!, cleanForTerminal(input.text!));
          if (name) texts.push(name);
          if (input.sourceApp) texts.push(input.sourceApp);
          if (input.mime) texts.push(input.mime);
          if (bytes) texts.push(...fileTexts(bytes));
          const checked = checkTexts(this.guard, texts);
          if (!checked.ok) refuse("secret", checked.message, checked.categories);
          return this.insert(input, bytes, name, mime);
        }),
      };
    } catch (e) {
      if (e instanceof Refused) return e.result;
      if (e instanceof ClipsBusy) return { ok: false, reason: "busy", message: e.message };
      // The folder was removed (uninstall) mid-write.
      if (!fs.existsSync(this.dir)) return { ok: false, reason: "off", message: OFF_MESSAGE };
      throw e;
    }
  }

  private insert(input: AddInput, bytes: Uint8Array | undefined, name: string | null, mime: string | null): Clip {
    const now = this.now();
    const sha = bytes ? sha256(bytes) : null;
    const digest = sha ?? sha256(input.text!);
    const sourceApp = input.sourceApp ?? null;
    // Only within one source: a match from another source would tell an MCP client that its text is already kept.
    const same =
      input.dedupe === false
        ? undefined
        : this.db.get<{ id: number }>(
            "SELECT id FROM clips WHERE kind = ? AND digest = ? AND coalesce(name, '') = ? AND source_app IS ?",
            input.kind,
            digest,
            name ?? "",
            sourceApp,
          );
    if (same) {
      // The earlier clip's blob may be gone or damaged; these are the right bytes, so the hit repairs it.
      if (bytes && sha) this.putBlob(sha, bytes);
      this.db.run("UPDATE clips SET created_at = ? WHERE id = ?", now, same.id);
      return this.get(Number(same.id))!;
    }
    if (bytes && sha) this.putBlob(sha, bytes);
    this.db.run(
      "INSERT INTO clips (kind, text, sha, digest, name, mime, bytes, source_app, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
      input.kind,
      input.kind === "text" ? input.text! : null,
      sha,
      digest,
      name,
      mime,
      bytes ? bytes.length : Buffer.byteLength(input.text!, "utf8"),
      sourceApp,
      now,
    );
    const id = Number(this.db.get<{ id: number }>("SELECT last_insert_rowid() AS id")!.id);
    if (this.searchMode === "fts") this.db.run("INSERT INTO clips_fts (rowid, text, name) VALUES (?, ?, ?)", id, input.kind === "text" ? input.text! : "", name ?? "");
    return this.get(id)!;
  }

  private putBlob(sha: string, bytes: Uint8Array): void {
    const target = path.join(this.blobs, sha);
    let st: fs.Stats | undefined;
    try {
      st = fs.lstatSync(target);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
    }
    // Only a regular file whose content hashes to its name is reused; anything else would make the clip unreadable or wrong.
    if (st?.isFile() && st.size === bytes.length && this.blobHolds(target, sha)) return;
    if (st?.isDirectory()) fs.rmSync(target, { recursive: true, force: true });
    const tmp = writeTemp(this.blobs, `.${sha}`, bytes);
    try {
      fs.renameSync(tmp, target);
    } catch (e) {
      fs.rmSync(tmp, { force: true });
      throw e;
    }
    this.madeBlobs.push(sha);
  }

  private blobHolds(file: string, sha: string): boolean {
    try {
      return sha256(readRegularFile(file, () => new Error("not a file"))) === sha;
    } catch {
      return false;
    }
  }

  // ---- reading ----

  get(id: number): Clip | undefined {
    this.open();
    const r = this.db.get<Row>(`SELECT ${COLS} FROM clips c WHERE c.id = ?`, id);
    return r ? toClip(r) : undefined;
  }

  list(opts: ListOptions): Clip[] {
    this.open();
    const where: string[] = [];
    const params: (string | number)[] = [];
    if (opts.starred !== undefined) {
      where.push("c.starred = ?");
      params.push(opts.starred ? 1 : 0);
    }
    if (opts.collection !== undefined) {
      where.push("c.id IN (SELECT clip_id FROM collection_clips WHERE collection_id = ?)");
      params.push(opts.collection);
    }
    const sql = `SELECT ${COLS} FROM clips c ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY c.created_at DESC, c.id DESC LIMIT ? OFFSET ?`;
    return this.db.all<Row>(sql, ...params, clampLimit(opts.limit), Math.max(0, Math.trunc(opts.offset ?? 0))).map(toClip);
  }

  /** The bytes of a blob; `sha` must be 64 lowercase hex characters, and the bytes must hash to it. */
  readBlob(sha: string): Uint8Array {
    if (typeof sha !== "string" || !SHA.test(sha)) throw new ClipsError("bad-blob", "a blob name is a sha256 in lowercase hex");
    const data = readRegularFile(path.join(this.blobs, sha), () => new ClipsError("bad-blob", "the blob is not a regular file"));
    if (sha256(data) !== sha) throw new ClipsError("bad-blob", "the blob's content does not match its name");
    return new Uint8Array(data);
  }

  /**
   * Full-text search over clip text and file names. Every word of `query` is
   * passed as a quoted phrase in a bound parameter, so no FTS syntax from the
   * person takes effect.
   */
  search(query: string, opts: { limit?: number } = {}): { mode: "fts" | "like"; clips: Clip[] } {
    this.open();
    const words = String(query ?? "")
      .split(/\s+/)
      .filter(Boolean);
    const limit = clampLimit(opts.limit ?? 50);
    if (words.length === 0) return { mode: this.searchMode, clips: [] };
    if (this.searchMode === "fts") {
      const match = words.map((w) => `"${w.replace(/"/g, '""')}"`).join(" ");
      try {
        const rows = this.db.all<Row>(`SELECT ${COLS} FROM clips_fts f JOIN clips c ON c.id = f.rowid WHERE clips_fts MATCH ? ORDER BY bm25(clips_fts), c.created_at DESC LIMIT ?`, match, limit);
        return { mode: "fts", clips: rows.map(toClip) };
      } catch {
        return { mode: "fts", clips: [] };
      }
    }
    const like = (w: string) => `%${w.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    const where = words.map(() => "(c.text LIKE ? ESCAPE '\\' OR c.name LIKE ? ESCAPE '\\')").join(" AND ");
    const params = words.flatMap((w) => [like(w), like(w)]);
    const rows = this.db.all<Row>(`SELECT ${COLS} FROM clips c WHERE ${where} ORDER BY c.created_at DESC, c.id DESC LIMIT ?`, ...params, limit);
    return { mode: "like", clips: rows.map(toClip) };
  }

  // ---- changing ----

  remove(id: number): boolean {
    return this.write(() => {
      const r = this.db.get<{ sha: string | null }>("SELECT sha FROM clips WHERE id = ?", id);
      if (!r) return false;
      this.deleteRow(id);
      if (r.sha) this.dropCandidates.add(r.sha);
      return true;
    });
  }

  star(id: number, on: boolean): boolean {
    return this.write(() => this.db.run("UPDATE clips SET starred = ? WHERE id = ?", on ? 1 : 0, id).changes > 0);
  }

  markUsed(id: number): boolean {
    return this.write(() => this.db.run("UPDATE clips SET last_used_at = ? WHERE id = ?", this.now(), id).changes > 0);
  }

  /** Removes clips past the retention (starred, collected, aliased and stacked ones stay) and blobs no clip names. */
  prune(now: number = this.now()): number {
    return this.write(() => this.pruneNow(now), { prune: false });
  }

  /** Deletes expired rows and names the blobs that may now be orphans; the sweep after COMMIT unlinks them. */
  private pruneNow(now: number, retentionDays: number = readSettings(this.settingsFile).retentionDays): number {
    const cutoff = now - retentionDays * DAY;
    const old = this.db.all<{ id: number; sha: string | null }>(
      "SELECT id, sha FROM clips WHERE created_at < ? AND starred = 0 AND id NOT IN (SELECT clip_id FROM collection_clips) AND id NOT IN (SELECT clip_id FROM aliases) AND id NOT IN (SELECT clip_id FROM stack)",
      cutoff,
    );
    for (const r of old) {
      this.deleteRow(Number(r.id));
      if (r.sha) this.dropCandidates.add(r.sha);
    }
    if (fs.existsSync(this.blobs)) {
      for (const f of fs.readdirSync(this.blobs)) if (!SHA.test(f) || !this.referenced(f)) this.dropCandidates.add(f);
    }
    return old.length;
  }

  /**
   * The way out, in place: under the write lock it deletes every row of every
   * table, settings.json and its leftover temp files, then commits; a sweep
   * under a fresh lock unlinks every blob (no row names any now), and a
   * TRUNCATE checkpoint empties the WAL. The folder and an empty clips.db
   * stay, so a handle opened before shares the database with any store opened
   * after: without settings.json every add is refused "off" until `clip on`.
   * The AUTOINCREMENT counters stay, so no id is handed out twice. A
   * checkpoint another connection keeps from finishing is ClipsBusy: the rows
   * are gone, old page images may still be in the -wal. The store is closed
   * afterwards.
   */
  purge(): void {
    this.open();
    try {
      this.write(
        () => {
          this.db.exec("DELETE FROM marks; DELETE FROM stack; DELETE FROM aliases; DELETE FROM collection_clips; DELETE FROM collections; DELETE FROM clips;");
          this.db.run("INSERT INTO meta (key, value) VALUES ('purges', 1) ON CONFLICT(key) DO UPDATE SET value = value + 1");
          this.emptyFts();
          // Before COMMIT: if COMMIT fails, rows and blobs stay together and clips are already off.
          fs.rmSync(this.settingsFile, { force: true });
          for (const f of fs.readdirSync(this.dir)) if (SETTINGS_TEMP.test(f)) fs.rmSync(path.join(this.dir, f), { force: true });
        },
        { prune: false },
      );
      if (fs.existsSync(this.blobs)) this.sweep(fs.readdirSync(this.blobs), { strict: true });
      let cp: { busy: number; log: number; checkpointed: number } | undefined;
      try {
        cp = this.db.get<{ busy: number; log: number; checkpointed: number }>("PRAGMA wal_checkpoint(TRUNCATE)");
      } catch (e) {
        if (!isBusy(e)) throw e;
      }
      if (!cp || Number(cp.busy) !== 0 || Number(cp.checkpointed) < Number(cp.log)) throw walNotCleaned();
    } finally {
      this.close();
    }
  }

  /** Drops and recreates the full-text index, so no old segment keeps a purged word. */
  private emptyFts(): void {
    try {
      this.db.exec("DROP TABLE IF EXISTS clips_fts");
    } catch (e) {
      // A SQLite without fts5 cannot drop an fts5 table; its shadow tables would keep indexed text.
      throw new ClipsError("incomplete", `the full-text index could not be dropped (${String((e as Error)?.message ?? e)}); nothing was purged`);
    }
    if (this.searchMode === "fts") this.db.exec("CREATE VIRTUAL TABLE clips_fts USING fts5(text, name, tokenize = 'unicode61')");
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.db.close();
  }

  // ---- marks: the image editor's objects, kept beside an image clip ----

  /**
   * Keeps `doc` (a JSON object, the editor's marks) with image clip `id`, replacing earlier marks. Every string in
   * it, keys included and escapes decoded, passes the guard first: a hit, a doc over the cap or not an object,
   * clips off, or a clip that is not an image writes nothing. A clip that is not there is ClipsError not-found.
   */
  setMarks(id: number, doc: string): MarksResult {
    this.open();
    if (typeof doc !== "string") return { ok: false, reason: "bad-input", message: "marks are a JSON object; nothing was saved" };
    const bytes = Buffer.byteLength(doc, "utf8");
    if (bytes > MAX_MARKS_BYTES) return { ok: false, reason: "too-large", message: `the marks are over the ${MAX_MARKS_BYTES}-byte limit; nothing was saved` };
    let parsed: unknown;
    try {
      parsed = JSON.parse(doc);
    } catch {
      parsed = undefined;
    }
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return { ok: false, reason: "bad-input", message: "marks are a JSON object; nothing was saved" };
    const texts = stringsOf(parsed);
    const checked = checkTexts(this.guard, [texts.join("\n"), ...texts]);
    if (!checked.ok) return { ok: false, reason: "secret", message: checked.message, categories: checked.categories };
    // What was guarded is what is kept: the parsed value written again, never the raw text, which can carry more
    // (a repeated key keeps only its last value in the parse, while every earlier one is still in the text).
    const kept = JSON.stringify(parsed);
    tightenModes(this.dir);
    try {
      this.write(() => {
        // Under the lock, as an add: an `off` or a purge by another process since this store opened applies.
        if (!fs.existsSync(this.settingsFile) || !readSettings(this.settingsFile).on) refuse("off", "clips are off (or their folder was removed); the marks were not saved");
        // Retention first, so a clip it removes in this write is not-found rather than marks saved and pruned away.
        this.pruneNow(this.now());
        const c = this.db.get<{ kind: ClipKind; mime: string | null; name: string | null }>("SELECT kind, mime, name FROM clips WHERE id = ?", id);
        if (!c) throw new ClipsError("not-found", `no clip ${id}`);
        if (!isImage(c)) throw new NotImage();
        this.db.run("INSERT INTO marks (clip_id, doc, updated_at) VALUES (?, ?, ?) ON CONFLICT(clip_id) DO UPDATE SET doc = excluded.doc, updated_at = excluded.updated_at", id, kept, this.now());
      }, { prune: false });
    } catch (e) {
      if (e instanceof Refused) return { ok: false, reason: "off", message: e.result.message };
      if (e instanceof NotImage) return { ok: false, reason: "not-image", message: `clip ${id} is not an image; only images keep marks` };
      if (e instanceof ClipsBusy) return { ok: false, reason: "busy", message: e.message };
      throw e;
    }
    return { ok: true, bytes: Buffer.byteLength(kept, "utf8") };
  }

  /** The marks kept with clip `id`, as saved; null when it has none (or is not there). */
  getMarks(id: number): string | null {
    this.open();
    return this.db.get<{ doc: string }>("SELECT doc FROM marks WHERE clip_id = ?", id)?.doc ?? null;
  }

  /** Removes the marks of clip `id`; also while clips are off. */
  clearMarks(id: number): boolean {
    return this.write(() => this.db.run("DELETE FROM marks WHERE clip_id = ?", id).changes > 0);
  }

  // ---- collections ----

  createCollection(name: string): number {
    const n = this.guardedName(name);
    return this.write(() => {
      if (this.db.get("SELECT 1 AS x FROM collections WHERE name = ?", n)) throw new ClipsError("exists", `a collection named ${JSON.stringify(n)} exists`);
      this.db.run("INSERT INTO collections (name) VALUES (?)", n);
      return Number(this.db.get<{ id: number }>("SELECT last_insert_rowid() AS id")!.id);
    });
  }

  /** A collection name is kept in the store, so it passes the guard like a clip's own name. */
  private guardedName(name: string): string {
    const n = collectionName(name);
    const checked = checkTexts(this.guard, [n]);
    if (!checked.ok) throw new ClipsError("secret", checked.message);
    return n;
  }

  /**
   * Text about to leave for a host, a model or an agent passes the guard again on the way out: a clip kept
   * before a pattern was added is refused now. The result carries categories only, never the value.
   */
  checkOutgoing(text: string): TextCheck {
    return checkTexts(this.guard, [text]);
  }

  listCollections(): Collection[] {
    this.open();
    return this.db
      .all<Collection>("SELECT c.id AS id, c.name AS name, count(cc.clip_id) AS count FROM collections c LEFT JOIN collection_clips cc ON cc.collection_id = c.id GROUP BY c.id ORDER BY c.name")
      .map((r) => ({ id: Number(r.id), name: r.name, count: Number(r.count) }));
  }

  renameCollection(id: number, name: string): void {
    const n = this.guardedName(name);
    this.write(() => {
      const other = this.db.get<{ id: number }>("SELECT id FROM collections WHERE name = ?", n);
      if (other && Number(other.id) !== id) throw new ClipsError("exists", `a collection named ${JSON.stringify(n)} exists`);
      if (this.db.run("UPDATE collections SET name = ? WHERE id = ?", n, id).changes === 0) throw new ClipsError("not-found", `no collection ${id}`);
    });
  }

  deleteCollection(id: number): boolean {
    return this.write(() => this.db.run("DELETE FROM collections WHERE id = ?", id).changes > 0);
  }

  addToCollection(collection: number, clip: number): void {
    this.write(() => {
      if (!this.db.get("SELECT 1 AS x FROM collections WHERE id = ?", collection)) throw new ClipsError("not-found", `no collection ${collection}`);
      this.mustExist(clip);
      this.db.run("INSERT OR IGNORE INTO collection_clips (collection_id, clip_id) VALUES (?, ?)", collection, clip);
    });
  }

  removeFromCollection(collection: number, clip: number): boolean {
    return this.write(() => this.db.run("DELETE FROM collection_clips WHERE collection_id = ? AND clip_id = ?", collection, clip).changes > 0);
  }

  // ---- aliases ----

  setAlias(name: string, clip: number): void {
    if (typeof name !== "string" || !ALIAS.test(name) || /^\d+$/.test(name))
      throw new ClipsError("bad-name", "an alias is 1-32 letters, digits, '.', '_' or '-', starting with a letter or digit, and not only digits");
    const checked = checkTexts(this.guard, [name]);
    if (!checked.ok) throw new ClipsError("secret", checked.message);
    this.write(() => {
      this.mustExist(clip);
      this.db.run("INSERT INTO aliases (name, clip_id) VALUES (?, ?) ON CONFLICT(name) DO UPDATE SET clip_id = excluded.clip_id", name, clip);
    });
  }

  removeAlias(name: string): boolean {
    return this.write(() => this.db.run("DELETE FROM aliases WHERE name = ?", name).changes > 0);
  }

  resolveAlias(name: string): Clip | undefined {
    this.open();
    const r = this.db.get<{ clip_id: number }>("SELECT clip_id FROM aliases WHERE name = ?", name);
    return r ? this.get(Number(r.clip_id)) : undefined;
  }

  listAliases(): { name: string; clipId: number }[] {
    this.open();
    return this.db.all<{ name: string; clip_id: number }>("SELECT name, clip_id FROM aliases ORDER BY name").map((r) => ({ name: r.name, clipId: Number(r.clip_id) }));
  }

  // ---- paste stack: pasted in the order the clips were pushed ----

  pushStack(ids: readonly number[]): void {
    this.write(() => {
      ids.forEach((id) => this.mustExist(id));
      ids.forEach((id) => this.db.run("INSERT INTO stack (clip_id) VALUES (?)", id));
    });
  }

  /** The oldest clip on the stack, taken off it and marked used. */
  nextStack(): Clip | undefined {
    // Pruned first, while the clip is still on the stack and so exempt: the clip handed out is never one this write deleted.
    return this.write(() => {
      this.pruneNow(this.now());
      const r = this.db.get<{ pos: number; clip_id: number }>("SELECT pos, clip_id FROM stack ORDER BY pos LIMIT 1");
      if (!r) return undefined;
      this.db.run("DELETE FROM stack WHERE pos = ?", r.pos);
      this.db.run("UPDATE clips SET last_used_at = ? WHERE id = ?", this.now(), r.clip_id);
      return this.get(Number(r.clip_id));
    }, { prune: false });
  }

  listStack(): Clip[] {
    this.open();
    return this.db.all<Row>(`SELECT ${COLS} FROM stack s JOIN clips c ON c.id = s.clip_id ORDER BY s.pos`).map(toClip);
  }

  clearStack(): void {
    this.write(() => this.db.run("DELETE FROM stack"));
  }

  /** Tests only: runs `fn` inside this store's write transaction. */
  withWriteLockForTests<T>(fn: () => T): T {
    return this.write(fn);
  }

  // ---- internals ----

  private open(): void {
    if (this.closed) throw new ClipsError("closed", "the clip store is closed");
  }

  /** Runs `fn` inside BEGIN IMMEDIATE … COMMIT and prunes before COMMIT; re-entrant. A held write lock past busy_timeout is ClipsBusy. */
  private write<T>(fn: () => T, opts: { prune?: boolean } = {}): T {
    this.open();
    if (this.depth > 0) {
      this.depth++;
      try {
        return fn();
      } finally {
        this.depth--;
      }
    }
    try {
      this.db.exec("BEGIN IMMEDIATE");
    } catch (e) {
      if (isBusy(e)) throw new ClipsBusy();
      throw e;
    }
    this.depth = 1;
    this.madeBlobs = [];
    this.dropCandidates = new Set();
    let out: T | undefined;
    let failure: { error: unknown } | undefined;
    try {
      out = fn();
      if (opts.prune !== false) this.pruneNow(this.now());
      try {
        this.db.exec("COMMIT");
      } catch (e) {
        if (isBusy(e)) throw new ClipsBusy();
        throw e;
      }
    } catch (e) {
      failure = { error: e };
      try {
        this.db.exec("ROLLBACK");
      } catch {
        // No transaction left to roll back (SQLite already ended it).
      }
    } finally {
      this.depth = 0;
    }
    // Committed: the rows this write deleted are gone. Rolled back: only the blobs it made can be orphans.
    const candidates = failure ? this.madeBlobs : [...this.dropCandidates];
    this.madeBlobs = [];
    this.dropCandidates = new Set();
    if (candidates.length) this.sweep(candidates);
    if (failure) throw failure.error;
    return out as T;
  }

  /**
   * Unlinks each candidate blob that no row names, in a transaction of its own
   * so a writer that took the same bytes meanwhile keeps them. Busy or failing,
   * it leaves the files: a later prune finds them unreferenced. `strict`
   * (purge) throws instead, so a purge that left a blob says so.
   */
  private sweep(names: readonly string[], opts: { strict?: boolean } = {}): void {
    try {
      this.db.exec("BEGIN IMMEDIATE");
    } catch (e) {
      if (!opts.strict) return;
      throw isBusy(e) ? new ClipsBusy() : e;
    }
    let failure: unknown;
    try {
      for (const n of names) if (!SHA.test(n) || !this.referenced(n)) fs.rmSync(path.join(this.blobs, n), { recursive: true, force: true });
    } catch (e) {
      failure = e;
    }
    try {
      this.db.exec("COMMIT");
    } catch {
      try {
        this.db.exec("ROLLBACK");
      } catch {
        // already ended
      }
    }
    if (failure !== undefined && opts.strict) {
      // Windows refuses to unlink a file another process holds open.
      const code = (failure as NodeJS.ErrnoException).code;
      throw code === "EPERM" || code === "EBUSY" || code === "EACCES" ? new ClipsBusy() : failure;
    }
  }

  private referenced(sha: string): boolean {
    return this.db.get("SELECT 1 AS x FROM clips WHERE sha = ?", sha) !== undefined;
  }

  private deleteRow(id: number): void {
    if (this.searchMode === "fts") this.db.run("DELETE FROM clips_fts WHERE rowid = ?", id);
    this.db.run("DELETE FROM marks WHERE clip_id = ?", id);
    this.db.run("DELETE FROM clips WHERE id = ?", id);
  }

  private mustExist(id: number): void {
    if (!this.db.get("SELECT 1 AS x FROM clips WHERE id = ?", id)) throw new ClipsError("not-found", `no clip ${id}`);
  }
}

function tooLarge(message: string): AddResult {
  return { ok: false, reason: "too-large", message: `${message}; nothing was saved` };
}

const IMAGE_NAME = /\.(?:png|jpe?g|gif|webp|heic|tiff?|bmp)$/i;

/** An image clip, a file clip with an image type, or a file clip named like an image (`clip add --file` sets no type). */
const isImage = (c: { kind: ClipKind; mime: string | null; name: string | null }): boolean => c.kind === "image" || (c.kind === "file" && (/^image\//i.test(c.mime ?? "") || IMAGE_NAME.test(c.name ?? "")));

/** Every string in a parsed JSON value, object keys included. */
function stringsOf(v: unknown, out: string[] = []): string[] {
  if (typeof v === "string") out.push(v);
  else if (Array.isArray(v)) for (const x of v) stringsOf(x, out);
  else if (v && typeof v === "object")
    for (const [k, x] of Object.entries(v)) {
      out.push(k);
      stringsOf(x, out);
    }
  return out;
}

function clampLimit(n: number): number {
  return Number.isFinite(n) ? Math.min(Math.max(1, Math.trunc(n)), 10_000) : 50;
}

function collectionName(name: string): string {
  const n = typeof name === "string" ? name.trim() : "";
  if (!n || n.length > 100) throw new ClipsError("bad-name", "a collection name is 1-100 characters");
  return n;
}
