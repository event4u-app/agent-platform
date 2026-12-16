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
import { createHash, randomBytes } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";

import { confineDir, stillConfined, writeConfined, type ConfinedDir } from "../plain-dir.js";
import { guardWrite, requireGuard, type WriteGuard } from "../vendor/secret-guard/index.js";
import type { ClipsDb, OpenClipsDb } from "./db.js";
import { ClipsBusy, ClipsError } from "./errors.js";
import { checkTexts, fileTexts, hasMarker, ignoredApp, isPictureBytes, MAX_OCR_LINE, MAX_OCR_LINES, ocrTexts, type TextCheck } from "./guard.js";
import { clipKey, MAX_FUTURE_MS, mergeOps, opDigest, ownMembers, parseOp, preferOp, SYNC_SOURCE_APP, uidForName, validCollectionName, type Op } from "./oplog.js";
import { cleanForTerminal } from "./terminal-text.js";
import { type ClipSettings, MAX_FILE_BYTES, mergeSettings, readSettings, SETTINGS_TEMP, settingsBody, writeSettings } from "./settings.js";

export { ClipsBusy, ClipsError, type ClipsErrorReason } from "./errors.js";
export { CLIP_MARKERS, CLIPS_STORE } from "./guard.js";
export { type ClipSettings, DEFAULT_SETTINGS, MAX_FILE_BYTES, MAX_TEXT_BYTES } from "./settings.js";
export type { ClipsDb, ClipsSqlValue, OpenClipsDb } from "./db.js";
export { clipKey, mergeOps, parseOp, SYNC_SOURCE_APP, uidForName, type MergedCollection, type Op } from "./oplog.js";

/** What applying another device's ops did: ops new here, ops refused (by category only), member clips this store lacks. */
export interface Applied {
  applied: number;
  /** bad-input: not exactly one op · own-device: claims this store's device id · future: stamped more than a day ahead · secret: its name. */
  refused: { reason: "bad-input" | "own-device" | "future" | "secret"; categories?: string[] }[];
  missing: string[];
}

/** An op kept out of an export, by category only. */
export interface Withheld {
  reason: "secret";
  categories?: string[];
}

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

/**
 * A bound on text recognition across several reads (one sync message): a read starts only while the time spent
 * plus one read's worst case (`perCallMs`, the host's timeout) stays within `totalMs`. A picture past it is
 * treated as one nothing could read: kept or sent as not checked.
 */
export class RecognitionBudget {
  private spent = 0;
  constructor(
    readonly totalMs: number,
    readonly perCallMs: number,
    private readonly now: () => number = Date.now,
  ) {}
  /** Runs `read` when the budget allows another read, else returns null without calling it. */
  run<T>(read: () => T): T | null {
    if (this.spent + this.perCallMs > this.totalMs) return null;
    const t0 = this.now();
    try {
      return read();
    } finally {
      this.spent += Math.max(0, this.now() - t0);
    }
  }
  get spentMs(): number {
    return this.spent;
  }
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
  /** Text recognition for a picture runs within this budget (a sync); past it the picture is kept not checked. */
  budget?: RecognitionBudget;
}

export type RefusalReason = "secret" | "marker" | "ignored-app" | "too-large" | "busy" | "off" | "bad-input";

export type AddResult = { ok: true; clip: Clip } | { ok: false; reason: RefusalReason; message: string; categories?: string[] };

/** The image editor's marks are kept with an image clip; the store keeps the guarded JSON as parsed (re-serialised), not the raw text. */
export const MAX_MARKS_BYTES = 1_048_576;

export type MarksResult = { ok: true; bytes: number } | { ok: false; reason: "secret" | "too-large" | "bad-input" | "off" | "busy" | "not-image"; message: string; categories?: string[] };

/**
 * On-device text recognition, given by the host (src/clips/ imports nothing from the rest of Nexus): the lines
 * read in a picture, or null when nothing could be read (no recognizer here, it failed, it timed out). Null is
 * "not checked", never "no text". Runs synchronously and before the write lock is taken.
 */
export type Recognizer = (bytes: Uint8Array, mime: string | null) => readonly string[] | null;

/** What text recognition says about a clip about to leave the machine (`pictureCheck`). */
export type PictureCheck =
  | { picture: false }
  | { picture: true; state: "checked" | "unchecked" }
  | { picture: true; state: "secret"; message: string; categories: string[] };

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
  /** Text recognition for pictures; absent or null: every picture is kept as not checked. */
  recognizeText?: Recognizer | null;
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
CREATE TABLE IF NOT EXISTS collection_ops (device TEXT NOT NULL, seq INTEGER NOT NULL, at INTEGER NOT NULL, op TEXT NOT NULL, coll TEXT NOT NULL, name TEXT, ckey TEXT, PRIMARY KEY (device, seq));
CREATE TABLE IF NOT EXISTS sync_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS text_checks (clip_id INTEGER PRIMARY KEY REFERENCES clips(id) ON DELETE CASCADE, checked_at INTEGER NOT NULL, hit INTEGER NOT NULL DEFAULT 0, categories TEXT);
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

const confineMessage = (dir: string, realRoot: string) => `${dir} is a symlink; clips stay inside ${realRoot}`;
const moved = (c: ConfinedDir) => `${c.message} (the folder changed since the store opened; nothing was done)`;

/** Throws when the folder is no longer the plain one checked at open: a link now leads somewhere else. */
function confined(c: ConfinedDir): void {
  if (!stillConfined(c)) throw new Error(moved(c));
}

/** There and not a link: chmod follows a link, so a planted one would change the mode of what it points at. */
function plainEntry(p: string): boolean {
  try {
    return !fs.lstatSync(p).isSymbolicLink();
  } catch {
    return false;
  }
}

/**
 * Brings the store's folder (and `blobs/`) back to 0700 and `clips.db` with its `-wal`/`-shm` to 0600, as the
 * creating open does, for a write through a store opened without creating (a restored folder may carry looser
 * modes). A link among them is left alone. Windows has no POSIX modes: there it changes nothing and says false.
 */
export function tightenModes(dir: string, platform: NodeJS.Platform = process.platform): boolean {
  if (platform === "win32") return false;
  // Everything below a linked folder is reached through the link.
  if (!plainEntry(dir)) return true;
  for (const d of [dir, path.join(dir, "blobs")]) if (plainEntry(d)) fs.chmodSync(d, 0o700);
  for (const f of ["clips.db", "clips.db-wal", "clips.db-shm"]) {
    const p = path.join(dir, f);
    if (plainEntry(p)) fs.chmodSync(p, 0o600);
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
  private readonly recognize: Recognizer | null;
  private readonly home: ConfinedDir;
  private readonly blobBox: ConfinedDir;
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
    this.recognize = opts.recognizeText ?? null;
    this.settingsFile = path.join(this.dir, "settings.json");
    const dbFile = path.join(this.dir, "clips.db");
    this.mayWriteSettings = opts.create !== false;
    if (opts.create === false && ![this.dir, path.join(this.dir, "blobs"), dbFile].every((p) => fs.existsSync(p))) throw off();
    // The folder and blobs/ are plain folders below the parent's real path, never a link: what is kept stays there.
    // Checked again before every write, read and delete below (`confined`), since Node has no openat.
    this.home = confineDir(path.dirname(this.dir), [path.basename(this.dir)], confineMessage);
    this.blobBox = confineDir(path.dirname(this.dir), [path.basename(this.dir), "blobs"], confineMessage);
    this.blobs = this.blobBox.dir;
    // Removed (uninstall) just after the look above: the checks made empty folders again, never a database.
    if (opts.create === false && !fs.existsSync(dbFile)) throw off();
    if (opts.create !== false) {
      fs.chmodSync(this.home.dir, 0o700);
      fs.chmodSync(this.blobBox.dir, 0o700);
      // Again right before each path-based write: settings.json and clips.db go nowhere but the folder checked.
      confined(this.home);
      if (opts.create === true) writeSettings(this.settingsFile, readSettings(this.settingsFile), { exclusive: true });
      confined(this.home);
      // O_NOFOLLOW: a link planted at clips.db is refused, not followed to make or open a file elsewhere.
      const fd = fs.openSync(dbFile, fs.constants.O_CREAT | fs.constants.O_WRONLY | fs.constants.O_APPEND | (fs.constants.O_NOFOLLOW ?? 0), 0o600);
      try {
        fs.fchmodSync(fd, 0o600);
      } finally {
        fs.closeSync(fd);
      }
    }
    let db: ClipsDb | undefined;
    try {
      confined(this.home);
      db = opts.open(dbFile);
      // busy_timeout first: switching a new database to WAL waits for the lock like any write.
      // secure_delete: a deleted row's bytes are overwritten, not left in a free page for purge to miss.
      db.exec(`PRAGMA foreign_keys = ON; PRAGMA secure_delete = ON; PRAGMA busy_timeout = ${Math.max(0, Math.trunc(opts.lockWaitMs ?? 2000))}; PRAGMA journal_mode = WAL;`);
      // SQLite opened by path: a swap between the check and its open would have sent it elsewhere.
      if (!stillConfined(this.home)) throw new Error(moved(this.home));
    } catch (e) {
      // The folder was removed (uninstall) between the check above and SQLite's open.
      try {
        db?.close();
      } catch {
        // already unusable
      }
      if (opts.create === false && !fs.existsSync(dbFile)) throw off();
      throw e;
    }
    this.db = db;
    this.db.exec(SCHEMA);
    this.addCollectionUid();
    this.addTextCheckHit();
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
              writeConfined(this.home, path.basename(this.settingsFile), settingsBody(merged), {
                tmpName: `${path.basename(this.settingsFile)}.${randomBytes(8).toString("hex")}.tmp`,
              });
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

  /** Collections get a uid shared across devices (the op log names them by it); a store from before it gets the column. */
  private addCollectionUid(): void {
    if (!this.db.all<{ name: string }>("PRAGMA table_info(collections)").some((c) => c.name === "uid")) {
      try {
        this.db.exec("ALTER TABLE collections ADD COLUMN uid TEXT");
      } catch (e) {
        // Another process added it in between.
        if (!/duplicate column/i.test(String((e as Error)?.message ?? ""))) throw e;
      }
    }
    this.db.exec("CREATE UNIQUE INDEX IF NOT EXISTS collections_uid ON collections(uid)");
  }

  /** A text_checks table from before send-time hits were kept gets the columns. */
  private addTextCheckHit(): void {
    const cols = this.db.all<{ name: string }>("PRAGMA table_info(text_checks)").map((c) => c.name);
    for (const [col, def] of [["hit", "INTEGER NOT NULL DEFAULT 0"], ["categories", "TEXT"]] as const) {
      if (cols.includes(col)) continue;
      try {
        this.db.exec(`ALTER TABLE text_checks ADD COLUMN ${col} ${def}`);
      } catch (e) {
        if (!/duplicate column/i.test(String((e as Error)?.message ?? ""))) throw e;
      }
    }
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
    // A picture's text is read before the write lock: recognition can take seconds, the lock is held by nobody meanwhile.
    // The cheap refusals come first (they run again under the lock): no read for a picture that would not be kept.
    const picture = !!bytes && (isImage({ kind: input.kind, mime, name }) || isPictureBytes(bytes));
    const seen = picture && this.mayKeep(bytes!, input.sourceApp) ? this.readText(bytes!, mime, input.budget) : null;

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
          if (seen) {
            const inPicture = checkTexts(this.guard, ocrTexts(seen));
            if (!inPicture.ok) refuse("secret", `The text recognized in the picture: ${inPicture.message}`, inPicture.categories);
          }
          return this.insert(input, bytes, name, mime, picture && seen !== null);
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

  private insert(input: AddInput, bytes: Uint8Array | undefined, name: string | null, mime: string | null, textChecked = false): Clip {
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
      if (textChecked) this.markTextChecked(Number(same.id), now);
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
    if (textChecked) this.markTextChecked(id, now);
    return this.get(id)!;
  }

  private markTextChecked(id: number, at: number): void {
    // A hit recorded for this clip stays: a later clean read never clears it.
    this.db.run("INSERT INTO text_checks (clip_id, checked_at) VALUES (?, ?) ON CONFLICT(clip_id) DO UPDATE SET checked_at = excluded.checked_at", id, at);
  }

  /** Clips on, the picture within the file limit and not from an ignored app: the cheap refusals before a read. */
  private mayKeep(bytes: Uint8Array, sourceApp: string | undefined): boolean {
    try {
      if (!fs.existsSync(this.settingsFile)) return false;
      const settings = readSettings(this.settingsFile);
      return settings.on && bytes.length <= settings.limits.fileBytes && !ignoredApp(sourceApp, settings.ignoreApps);
    } catch {
      return false;
    }
  }

  /**
   * The recognizer's lines, or null: none here, it threw, it gave no list of strings, it gave more lines or a
   * longer line than is checked (never cut to fit: a token past the cut would pass), or `budget` is spent.
   */
  private readText(bytes: Uint8Array, mime: string | null, budget?: RecognitionBudget): string[] | null {
    const recognize = this.recognize;
    if (!recognize) return null;
    const read = (): string[] | null => {
      try {
        const lines = recognize(bytes, mime);
        if (!Array.isArray(lines) || lines.length > MAX_OCR_LINES) return null;
        if (!lines.every((l) => typeof l === "string" && l.length <= MAX_OCR_LINE)) return null;
        return [...lines];
      } catch {
        return null;
      }
    };
    return budget ? budget.run(read) : read();
  }

  /** A credential hit recorded for this clip or another with the same bytes: its categories, else undefined. */
  private recordedHit(clip: Clip): string[] | undefined {
    const r = this.db.get<{ categories: string | null }>(
      "SELECT t.categories AS categories FROM text_checks t JOIN clips c ON c.id = t.clip_id WHERE t.hit = 1 AND (c.id = ? OR (c.sha IS NOT NULL AND c.sha = ?)) LIMIT 1",
      clip.id,
      clip.sha,
    );
    if (!r) return undefined;
    try {
      const cats = JSON.parse(r.categories ?? "[]");
      return Array.isArray(cats) ? cats.filter((x): x is string => typeof x === "string") : [];
    } catch {
      return [];
    }
  }

  /** Keeps a send-time hit with the clip, so a later send without a recognizer never passes on an older check. */
  private recordHit(id: number, categories: string[]): void {
    try {
      this.write(
        () => {
          if (!this.db.get("SELECT 1 AS x FROM clips WHERE id = ?", id)) return;
          this.db.run(
            "INSERT INTO text_checks (clip_id, checked_at, hit, categories) VALUES (?, ?, 1, ?) ON CONFLICT(clip_id) DO UPDATE SET checked_at = excluded.checked_at, hit = 1, categories = excluded.categories",
            id,
            this.now(),
            JSON.stringify(categories),
          );
        },
        { prune: false },
      );
    } catch {
      // Busy or closed: this send is refused anyway; the next one reads again or falls back (stated limit).
    }
  }

  // ---- text in pictures (step 7.5) ----

  /**
   * Whether text recognition checked picture clip `id`: "checked" (it read the picture at add and found no
   * credential), "unchecked" (no recognizer then, or it failed; also every picture kept before text checks),
   * or null for a clip that is not a picture or not there.
   */
  textCheck(id: number): "checked" | "unchecked" | "secret" | null {
    this.open();
    const c = this.get(id);
    if (!c || !this.isPicture(c)) return null;
    if (this.recordedHit(c)) return "secret";
    return this.db.get("SELECT 1 AS x FROM text_checks WHERE clip_id = ?", id) ? "checked" : "unchecked";
  }

  /**
   * Before `bytes` of clip `clip` leave the machine or enter a session: not a picture; or the recognizer read
   * it now and found a credential ("secret", never sent, also with a confirm) or none ("checked"); or, with no
   * recognizer or a failed read now, what the add recorded ("checked" or "unchecked", which asks).
   */
  pictureCheck(clip: Clip, bytes: Uint8Array, opts: { budget?: RecognitionBudget } = {}): PictureCheck {
    this.open();
    if (clip.kind === "text" || !(isImage(clip) || isPictureBytes(bytes))) return { picture: false };
    const secret = (categories: string[], message: string): PictureCheck => ({ picture: true, state: "secret", message: `The text recognized in the picture: ${message}`, categories });
    const known = this.recordedHit(clip);
    if (known) return secret(known, `a credential (${known.join(", ") || "unknown kind"}) was found in it before. Nothing was saved; it never leaves this machine (remove it with \`agent-nexus clip rm ${clip.id}\`).`);
    const seen = this.readText(bytes, clip.mime, opts.budget);
    if (seen) {
      const r = checkTexts(this.guard, ocrTexts(seen));
      if (!r.ok) {
        this.recordHit(clip.id, r.categories);
        return secret(r.categories, r.message);
      }
      return { picture: true, state: "checked" };
    }
    return { picture: true, state: this.db.get("SELECT 1 AS x FROM text_checks WHERE clip_id = ?", clip.id) ? "checked" : "unchecked" };
  }

  private isPicture(c: Clip): boolean {
    if (c.kind === "text") return false;
    if (isImage(c)) return true;
    try {
      return isPictureBytes(this.readBlob(c.sha ?? ""));
    } catch {
      return false;
    }
  }

  private putBlob(sha: string, bytes: Uint8Array): void {
    confined(this.blobBox);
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
    // Temp file and rename, checked around both: a blobs/ swapped for a link meanwhile gets no byte.
    writeConfined(this.blobBox, sha, bytes);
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
    confined(this.blobBox);
    const data = readRegularFile(path.join(this.blobs, sha), () => new ClipsError("bad-blob", "the blob is not a regular file"));
    // Again after the read: bytes read through a folder swapped meanwhile are not handed out.
    confined(this.blobBox);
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
      // Its collections lose it on every device: the removal is an op, so a sync does not bring the clip back.
      for (const m of this.db.all<{ cid: number }>("SELECT collection_id AS cid FROM collection_clips WHERE clip_id = ?", id)) this.logRemoval(Number(m.cid), id);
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
    // A blobs/ that is now a link lists someone else's files: none of them is a candidate.
    if (fs.existsSync(this.blobs) && stillConfined(this.blobBox)) {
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
          this.db.exec("DELETE FROM text_checks; DELETE FROM marks; DELETE FROM stack; DELETE FROM aliases; DELETE FROM collection_clips; DELETE FROM collections; DELETE FROM clips; DELETE FROM collection_ops; DELETE FROM sync_meta;");
          this.db.run("INSERT INTO meta (key, value) VALUES ('purges', 1) ON CONFLICT(key) DO UPDATE SET value = value + 1");
          this.emptyFts();
          // Before COMMIT: if COMMIT fails, rows and blobs stay together and clips are already off.
          fs.rmSync(this.settingsFile, { force: true });
          for (const f of fs.readdirSync(this.dir)) if (SETTINGS_TEMP.test(f)) fs.rmSync(path.join(this.dir, f), { force: true });
        },
        { prune: false },
      );
      if (fs.existsSync(this.blobs)) {
        // Before listing: a link to an empty folder would list nothing and report a purge that left every blob.
        confined(this.blobBox);
        this.sweep(fs.readdirSync(this.blobs), { strict: true });
      }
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
      const uid = this.freeUid(n);
      this.db.run("INSERT INTO collections (name, uid) VALUES (?, ?)", n, uid);
      const id = Number(this.db.get<{ id: number }>("SELECT last_insert_rowid() AS id")!.id);
      this.logOp("create", uid, { n });
      return id;
    });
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
      if (!this.db.get("SELECT 1 AS x FROM collections WHERE id = ?", id)) throw new ClipsError("not-found", `no collection ${id}`);
      const uid = this.ensureUid(id);
      this.db.run("UPDATE collections SET name = ? WHERE id = ?", n, id);
      this.logOp("rename", uid, { n });
    });
  }

  deleteCollection(id: number): boolean {
    return this.write(() => {
      if (!this.db.get("SELECT 1 AS x FROM collections WHERE id = ?", id)) return false;
      const uid = this.ensureUid(id);
      this.db.run("DELETE FROM collections WHERE id = ?", id);
      this.logOp("delete", uid);
      return true;
    });
  }

  addToCollection(collection: number, clip: number): void {
    this.write(() => {
      if (!this.db.get("SELECT 1 AS x FROM collections WHERE id = ?", collection)) throw new ClipsError("not-found", `no collection ${collection}`);
      this.mustExist(clip);
      const uid = this.ensureUid(collection);
      if (this.db.run("INSERT OR IGNORE INTO collection_clips (collection_id, clip_id) VALUES (?, ?)", collection, clip).changes > 0) this.logOp("add", uid, { k: this.keyOf(clip) });
    });
  }

  /** Whether `clip` is a member of `collection`. */
  inCollection(collection: number, clip: number): boolean {
    this.open();
    return !!this.db.get("SELECT 1 AS x FROM collection_clips WHERE collection_id = ? AND clip_id = ?", collection, clip);
  }

  removeFromCollection(collection: number, clip: number): boolean {
    return this.write(() => {
      if (!this.db.get("SELECT 1 AS x FROM collection_clips WHERE collection_id = ? AND clip_id = ?", collection, clip)) return false;
      this.logRemoval(collection, clip);
      this.db.run("DELETE FROM collection_clips WHERE collection_id = ? AND clip_id = ?", collection, clip);
      return true;
    });
  }

  // ---- the collection op log (docs/contracts/clips.md § "Devices and collection merge (C9)") ----

  /** Every op this store holds, in the order it wrote or received them. */
  collectionOps(): Op[] {
    this.open();
    return this.db
      .all<{ device: string; seq: number; at: number; op: Op["o"]; coll: string; name: string | null; ckey: string | null }>("SELECT device, seq, at, op, coll, name, ckey FROM collection_ops ORDER BY rowid")
      .map((r) => ({ d: r.device, s: Number(r.seq), t: Number(r.at), o: r.op, c: r.coll, ...(r.name !== null ? { n: r.name } : {}), ...(r.ckey !== null ? { k: r.ckey } : {}) }));
  }

  /** The ops to send another device (`exportOpsChecked` without the report). */
  exportOps(): Op[] {
    return this.exportOpsChecked().ops;
  }

  /**
   * The ops to send another device: every collection given its uid and log first, then only ops that parse as
   * one and whose name passes the guard now (a rule added since, or a name from before the guard); the rest
   * are withheld and reported by category, never the value.
   */
  exportOpsChecked(): { ops: Op[]; withheld: Withheld[] } {
    this.write(() => this.ensureAllUids(), { prune: false });
    const ops: Op[] = [];
    const withheld: Withheld[] = [];
    for (const o of this.collectionOps()) {
      if (parseOp(o) === undefined) continue;
      if (o.n !== undefined) {
        const checked = checkTexts(this.guard, [o.n]);
        if (!checked.ok) {
          withheld.push({ reason: "secret", categories: checked.categories });
          continue;
        }
      }
      ops.push(o);
    }
    return { ops, withheld };
  }

  /**
   * Applies another device's ops in one write. Each is parsed strictly (`bad-input`); one under this store's
   * own device id is refused (`own-device`: only this store writes its ops), one stamped more than a day past
   * this store's clock too (`future`), and a name passes the guard (`secret`); a refusal names the category,
   * never the value. A new op is kept; one under an id this store holds with other content replaces it when it
   * is the one `preferOp` keeps, so both sides end with the same log. With `maxOps`, a log that would end
   * longer is refused whole (`ClipsError` too-large) and nothing is written. The collections here are then
   * rebuilt from the whole log. Clips are matched by content; a member clip this store lacks is reported in
   * `missing`, never invented. Refused while clips are off (`ClipsError` off), and then nothing is written.
   */
  applyOps(raw: readonly unknown[], opts: { maxOps?: number } = {}): Applied {
    const refused: Applied["refused"] = [];
    const ops: Op[] = [];
    this.open();
    const own = this.knownDeviceId();
    const latest = this.now() + MAX_FUTURE_MS;
    for (const x of raw) {
      const op = parseOp(x);
      if (!op) {
        refused.push({ reason: "bad-input" });
        continue;
      }
      if (own !== undefined && op.d === own) {
        refused.push({ reason: "own-device" });
        continue;
      }
      if (op.t > latest) {
        refused.push({ reason: "future" });
        continue;
      }
      if (op.n !== undefined) {
        const checked = checkTexts(this.guard, [op.n]);
        if (!checked.ok) {
          refused.push({ reason: "secret", categories: checked.categories });
          continue;
        }
      }
      ops.push(op);
    }
    return this.write(() => {
      if (!fs.existsSync(this.settingsFile) || !readSettings(this.settingsFile).on) throw off();
      this.ensureAllUids();
      // The device id may have been made meanwhile (by the uids above, or another writer): check again inside the write.
      const mine = this.knownDeviceId();
      const fresh = ops.filter((o) => o.d !== mine);
      for (let i = fresh.length; i < ops.length; i++) refused.push({ reason: "own-device" });
      if (opts.maxOps !== undefined) {
        const ids = new Set(fresh.filter((o) => !this.db.get("SELECT 1 AS x FROM collection_ops WHERE device = ? AND seq = ?", o.d, o.s)).map((o) => `${o.d}:${o.s}`));
        const total = Number(this.db.get<{ n: number }>("SELECT count(*) AS n FROM collection_ops")!.n) + ids.size;
        if (total > opts.maxOps) throw new ClipsError("too-large", `the collection log would hold more than ${opts.maxOps} ops; nothing was saved`);
      }
      let applied = 0;
      for (const o of fresh) {
        const had = this.db.get<{ at: number; op: Op["o"]; coll: string; name: string | null; ckey: string | null }>("SELECT at, op, coll, name, ckey FROM collection_ops WHERE device = ? AND seq = ?", o.d, o.s);
        if (!had) {
          applied += this.db.run("INSERT INTO collection_ops (device, seq, at, op, coll, name, ckey) VALUES (?, ?, ?, ?, ?, ?, ?)", o.d, o.s, o.t, o.o, o.c, o.n ?? null, o.k ?? null).changes;
          continue;
        }
        const old: Op = { d: o.d, s: o.s, t: Number(had.at), o: had.op, c: had.coll, ...(had.name !== null ? { n: had.name } : {}), ...(had.ckey !== null ? { k: had.ckey } : {}) };
        if (opDigest(old) === opDigest(o) || preferOp(old, o) === old) continue;
        applied += this.db.run("UPDATE collection_ops SET at = ?, op = ?, coll = ?, name = ?, ckey = ? WHERE device = ? AND seq = ?", o.t, o.o, o.c, o.n ?? null, o.k ?? null, o.d, o.s).changes;
      }
      return { applied, refused, missing: this.materialize() };
    });
  }

  /**
   * The member keys this store may send another device: a member clip it holds that its own add put into a
   * live collection (`ownMembers`), or that arrived through a sync (another paired device sent it, so it is
   * collection content, not private history). A peer's ops alone never make a clip here sendable.
   */
  sendableKeys(): string[] {
    this.open();
    const own = ownMembers(this.collectionOps(), this.knownDeviceId());
    return this.memberKeys().have.filter((k) => {
      if (own.has(k)) return true;
      const [kind, digest] = k.split(":");
      return !!this.db.get("SELECT 1 AS x FROM clips WHERE kind = ? AND digest = ? AND source_app = ?", kind, digest, SYNC_SOURCE_APP);
    });
  }

  /** Rebuilds the collections from the log again (after member clips arrived); the member clips still missing. */
  reconcileCollections(): string[] {
    return this.write(() => {
      if (!fs.existsSync(this.settingsFile) || !readSettings(this.settingsFile).on) throw off();
      this.ensureAllUids();
      return this.materialize();
    });
  }

  /** The keys of the clips the log puts into a collection: those this store holds, and those it lacks. */
  memberKeys(): { have: string[]; missing: string[] } {
    this.open();
    const have: string[] = [];
    const missing: string[] = [];
    for (const k of new Set(mergeOps(this.collectionOps()).flatMap((c) => c.members))) (this.clipByKey(k) ? have : missing).push(k);
    return { have: have.sort(), missing: missing.sort() };
  }

  /** The clip with this content (`<kind>:<sha256>`), the oldest when several have it. */
  clipByKey(key: string): Clip | undefined {
    this.open();
    const m = /^(text|file|image):([0-9a-f]{64})$/.exec(key);
    if (!m) return undefined;
    const r = this.db.get<Row>(`SELECT ${COLS} FROM clips c WHERE c.kind = ? AND c.digest = ? ORDER BY c.id LIMIT 1`, m[1], m[2]);
    return r ? toClip(r) : undefined;
  }

  /** A collection name is kept in the store, so it passes the guard like a clip's own name. */
  private guardedName(name: string): string {
    const n = collectionName(name);
    const checked = checkTexts(this.guard, [n]);
    if (!checked.ok) throw new ClipsError("secret", `a collection name ${checked.message.replace(/^[A-Z]/, (c) => c.toLowerCase())}`);
    return n;
  }

  /** This store's device id, or undefined before its first op. */
  private knownDeviceId(): string | undefined {
    return this.db.get<{ value: string }>("SELECT value FROM sync_meta WHERE key = 'device'")?.value ?? undefined;
  }

  /** This store's device id, made on first use (inside a write). */
  private deviceId(): string {
    const had = this.db.get<{ value: string }>("SELECT value FROM sync_meta WHERE key = 'device'")?.value;
    if (had) return had;
    const id = randomBytes(8).toString("hex");
    this.db.run("INSERT INTO sync_meta (key, value) VALUES ('device', ?)", id);
    return id;
  }

  /**
   * Appends one op of this device, inside the caller's write. Its counter is the next of this device's own;
   * its time is this clock, but never at or below the latest op this store holds for that collection: an
   * owner's later local action sorts after every op it has seen, also one a peer stamped ahead of this clock
   * (accepted up to a day ahead, see `applyOps`).
   */
  private logOp(o: Op["o"], uid: string, extra: { n?: string; k?: string } = {}): void {
    const d = this.deviceId();
    const s = Number(this.db.get<{ n: number }>("SELECT coalesce(max(seq), 0) + 1 AS n FROM collection_ops WHERE device = ?", d)!.n);
    const seen = Number(this.db.get<{ t: number }>("SELECT coalesce(max(at), -1) AS t FROM collection_ops WHERE coll = ?", uid)!.t);
    this.db.run("INSERT INTO collection_ops (device, seq, at, op, coll, name, ckey) VALUES (?, ?, ?, ?, ?, ?, ?)", d, s, Math.max(this.now(), seen + 1), o, uid, extra.n ?? null, extra.k ?? null);
  }

  private keyOf(clip: number): string {
    const r = this.db.get<{ kind: string; digest: string }>("SELECT kind, digest FROM clips WHERE id = ?", clip)!;
    return clipKey(r.kind, r.digest);
  }

  /** A remove op for `clip` in `collection`, unless another member there has the same content. */
  private logRemoval(collection: number, clip: number): void {
    const uid = this.ensureUid(collection);
    const r = this.db.get<{ kind: string; digest: string }>("SELECT kind, digest FROM clips WHERE id = ?", clip)!;
    const twin = this.db.get("SELECT 1 AS x FROM collection_clips cc JOIN clips c ON c.id = cc.clip_id WHERE cc.collection_id = ? AND cc.clip_id <> ? AND c.kind = ? AND c.digest = ?", collection, clip, r.kind, r.digest);
    if (!twin) this.logOp("remove", uid, { k: clipKey(r.kind, r.digest) });
  }

  /** The uid for a new collection of this name: the name's own, unless a renamed collection here holds it. */
  private freeUid(name: string): string {
    const uid = uidForName(name);
    return this.db.get("SELECT 1 AS x FROM collections WHERE uid = ?", uid) ? randomBytes(16).toString("hex") : uid;
  }

  /**
   * A collection made before the op log gets its uid, a create and an add per member, once. Its name passes
   * the guard first: a name the guard refuses (kept before the guard covered names) is never written into the
   * log; the collection gets a random uid and the name `Collection <first 6 of the uid>`, here and in the log.
   */
  private ensureUid(id: number): string {
    const r = this.db.get<{ uid: string | null; name: string }>("SELECT uid, name FROM collections WHERE id = ?", id)!;
    if (r.uid) return r.uid;
    const safe = validCollectionName(r.name) && checkTexts(this.guard, [r.name]).ok;
    const uid = safe ? this.freeUid(r.name) : randomBytes(16).toString("hex");
    let name = r.name;
    if (!safe) {
      name = `Collection ${uid.slice(0, 6)}`;
      for (let i = 2; this.db.get("SELECT 1 AS x FROM collections WHERE name = ? AND id <> ?", name, id); i++) name = `Collection ${uid.slice(0, 6)} ${i}`;
    }
    this.db.run("UPDATE collections SET uid = ?, name = ? WHERE id = ?", uid, name, id);
    this.logOp("create", uid, { n: name });
    for (const m of this.db.all<{ kind: string; digest: string }>("SELECT DISTINCT c.kind AS kind, c.digest AS digest FROM collection_clips cc JOIN clips c ON c.id = cc.clip_id WHERE cc.collection_id = ? ORDER BY c.kind, c.digest", id))
      this.logOp("add", uid, { k: clipKey(m.kind, m.digest) });
    return uid;
  }

  private ensureAllUids(): void {
    for (const r of this.db.all<{ id: number }>("SELECT id FROM collections WHERE uid IS NULL ORDER BY id")) this.ensureUid(Number(r.id));
  }

  /**
   * Makes the collections tables what the log says, inside the caller's write; logs nothing. A member is the clip
   * already in the collection with that content, else the oldest clip with it; the keys no clip here has come back.
   */
  private materialize(): string[] {
    const merged = mergeOps(this.collectionOps());
    const want = new Map(merged.map((m) => [m.uid, m]));
    const rows = this.db.all<{ id: number; uid: string }>("SELECT id, uid FROM collections");
    for (const r of rows) if (!want.has(r.uid)) this.db.run("DELETE FROM collections WHERE id = ?", r.id);
    // Names are unique: park every kept one on a name no person types before giving out the merged names.
    for (const r of rows) if (want.has(r.uid)) this.db.run("UPDATE collections SET name = ? WHERE id = ?", `\u0001${r.uid}`, r.id);
    const missing = new Set<string>();
    for (const m of merged) {
      let id = rows.find((r) => r.uid === m.uid)?.id;
      if (id === undefined) {
        this.db.run("INSERT INTO collections (name, uid) VALUES (?, ?)", m.name, m.uid);
        id = Number(this.db.get<{ id: number }>("SELECT last_insert_rowid() AS id")!.id);
      } else this.db.run("UPDATE collections SET name = ? WHERE id = ?", m.name, id);
      const keys = new Set(m.members);
      const present = new Set<string>();
      for (const c of this.db.all<{ clip_id: number; kind: string; digest: string }>("SELECT cc.clip_id AS clip_id, c.kind AS kind, c.digest AS digest FROM collection_clips cc JOIN clips c ON c.id = cc.clip_id WHERE cc.collection_id = ?", id)) {
        const k = clipKey(c.kind, c.digest);
        if (keys.has(k)) present.add(k);
        else this.db.run("DELETE FROM collection_clips WHERE collection_id = ? AND clip_id = ?", id, c.clip_id);
      }
      for (const k of keys) {
        if (present.has(k)) continue;
        const local = this.clipByKey(k);
        if (local) this.db.run("INSERT OR IGNORE INTO collection_clips (collection_id, clip_id) VALUES (?, ?)", id, local.id);
        else missing.add(k);
      }
    }
    return [...missing].sort();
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
    // Every write keeps settings, temp files and blobs in the folder checked at open; a removed folder is "off".
    if (!stillConfined(this.home)) {
      if (!fs.existsSync(this.dir)) throw off();
      throw new Error(moved(this.home));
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
      for (const n of names) {
        if (SHA.test(n) && this.referenced(n)) continue;
        // Per file: a blobs/ swapped for a link stops the sweep before it deletes anything behind the link.
        confined(this.blobBox);
        fs.rmSync(path.join(this.blobs, n), { recursive: true, force: true });
      }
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
    this.db.run("DELETE FROM text_checks WHERE clip_id = ?", id);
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
  if (!validCollectionName(n)) throw new ClipsError("bad-name", "a collection name is 1-100 characters without control characters");
  return n;
}
