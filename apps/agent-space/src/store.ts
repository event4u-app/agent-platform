// Every read and write of an entry file. One function, writeGuarded, is the only
// way text reaches a file of the Space home (D9): the guard runs over the full
// file text first, and a missing or throwing guard refuses.
import { createHash, randomBytes } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";

import { EntryParseError, newEntryText, parseEntry, type ParsedEntry, serializeEntry, setBody, setField, unsetField, type Value } from "./entry.js";
import { EXIT, notFound, refused, SpaceError } from "./errors.js";
import { guardCheck, type GuardInput } from "./guard.js";
import { assertNotLink, atomicWrite, confine, DIR_MODE, type Env, exists, FILE_MODE, plainPath } from "./home.js";
import { canonicalRepos, checkId, checkSetKey, DEVICE_NAME, KINDS, newId, REQUIRED_KEYS, validate } from "./model.js";
import { readableVault, type Vault, writableVault, ZONES, type Zone } from "./vault.js";
import { beingReleased } from "./vendor/app-support/lock-wait.js";

export { guardCheck, type GuardInput };

const STALE_LOCK_MS = 30_000;
const LOCK_WAIT_MS = 10_000;

export const sha256 = (bytes: Buffer | string): string => createHash("sha256").update(bytes).digest("hex");

/** Header keys a hand's own bookkeeping changes; the content hash leaves them out. */
const BOOKKEEPING = new Set(["handed", "updated"]);

/**
 * The content hash of an entry (space-items.md § Handoff): sha256 over the
 * entry's text with its `handed:` and `updated:` header lines removed, so a
 * hand to a second repository or an undo of one does not change it, and every
 * other edit does. A text that is no entry hashes as it is.
 */
export function contentHash(text: string): string {
  let p: ParsedEntry;
  try {
    p = parseEntry(text);
  } catch {
    return sha256(text);
  }
  return sha256(serializeEntry({ ...p, lines: p.lines.filter((l) => l.key === undefined || !BOOKKEEPING.has(l.key)) }));
}

export interface GuardedWrite {
  readonly store: string;
  readonly file: string;
  readonly text: string;
  readonly guard: GuardInput;
  /** The home's real path; the file must lie inside it. */
  readonly root: string;
  readonly falsePositive?: readonly number[];
  /** Runs right before the rename and may refuse (the edit path re-checks its lock and hash there). */
  readonly beforeRename?: () => void;
  /** A new file: refused when one appeared at its name meanwhile, never replaced. */
  readonly exclusive?: boolean;
}

/** The one write path of every Space file that holds a person's text. */
export function writeGuarded(w: GuardedWrite): void {
  guardCheck(w.store, w.text, w.guard, w.falsePositive);
  atomicWrite(w.root, w.file, w.text, w.beforeRename, w.exclusive);
}

export const storeName = (zone: Zone): string => `space.${zone}`;

export interface EntryRef {
  readonly vault: Vault;
  readonly zone: Zone;
  readonly id: string;
  readonly file: string;
}

export interface LoadedEntry extends EntryRef {
  readonly text: string;
  readonly hash: string;
  readonly parsed: ParsedEntry;
}

/** `<home>/vaults/<vault>/<zone>`; refused when any of its folders is a symlink (doctor reports it). */
function zoneDir(v: Vault, zone: Zone): string {
  return plainPath(v.root, ["vaults", v.name, zone]);
}

/** Finds `id` in the vault's zones; refuses ids that could leave a folder and symlinked files. */
export function findEntry(env: Env, vaultName: string, id: string): EntryRef {
  checkId(id);
  const vault = readableVault(env, vaultName);
  if (vault === null) throw notFound(`no entry ${id}`);
  for (const zone of ZONES) {
    const file = path.join(zoneDir(vault, zone), `${id}.md`);
    if (!exists(file)) continue;
    assertNotLink(file);
    return { vault, zone, id, file };
  }
  throw notFound(`no entry ${id} in vault ${vault.name}`);
}

export function loadEntry(ref: EntryRef): LoadedEntry {
  assertNotLink(ref.file);
  const bytes = fs.readFileSync(ref.file);
  const text = bytes.toString("utf8");
  let parsed: ParsedEntry;
  try {
    parsed = parseEntry(text);
  } catch (e) {
    if (e instanceof EntryParseError) throw refused(`entry ${ref.id}: ${e.message}; fix the file by hand (agent-space doctor lists it)`);
    throw e;
  }
  return { ...ref, text, hash: sha256(bytes), parsed };
}

export interface AddOptions {
  readonly env: Env;
  readonly vault: string;
  readonly kind: string;
  readonly title: string;
  readonly guard: GuardInput;
  /** A chosen, stable id (a project's, D13); refused when the vault has an entry with it. Else one is generated. */
  readonly id?: string;
  readonly body?: string;
  readonly due?: string;
  readonly project?: string;
  readonly product?: string;
  readonly repos?: readonly string[];
  readonly links?: readonly string[];
  readonly zone?: Zone;
  readonly owner?: boolean;
  readonly by?: string;
  readonly set?: Readonly<Record<string, Value>>;
  readonly falsePositive?: readonly number[];
  readonly now?: Date;
}

export function addEntry(o: AddOptions): LoadedEntry {
  const zone = o.zone ?? "items";
  if (zone === "shared" && !o.owner) throw refused("writing to shared/ needs --owner: only the owner releases entries there");
  if (!(KINDS as readonly string[]).includes(o.kind)) throw refused(`kind must be one of ${KINDS.join(", ")}`);
  // Everything is checked before the first byte lands, the default vault's creation included.
  const existing = readableVault(o.env, o.vault);
  if (o.id !== undefined) {
    checkId(o.id);
    if (DEVICE_NAME.test(o.id)) throw refused(`${o.id} is a device name on Windows and no entry id`);
    if (existing !== null && ZONES.some((z) => exists(path.join(zoneDir(existing, z), `${o.id}.md`)))) throw refused(`vault ${existing.name} has an entry ${o.id} already`);
  }
  const now = (o.now ?? new Date()).toISOString();
  const build = (id: string): string => {
    const fields: [string, Value][] = [
      ["schema", 1],
      ["id", id],
      ["kind", o.kind],
      ["state", "open"],
      ["title", o.title],
      ["created", now],
      ["updated", now],
    ];
    if (o.due !== undefined) fields.push(["due", o.due]);
    if (o.project !== undefined) fields.push(["project", o.project]);
    if (o.product !== undefined) fields.push(["product", o.product]);
    if (o.repos !== undefined && o.repos.length) fields.push(["repos", canonicalRepos([...o.repos])]);
    if (o.links !== undefined && o.links.length) fields.push(["links", [...o.links]]);
    const by = o.owner ? "owner" : o.by;
    if (by !== undefined) fields.push(["by", by]);
    for (const [k, v] of Object.entries(o.set ?? {})) {
      checkSetKey(k);
      const value = k === "repos" ? canonicalRepos(v) : v;
      const at = fields.findIndex(([key]) => key === k);
      if (at >= 0) fields[at] = [k, value];
      else fields.push([k, value]);
    }
    return newEntryText(fields, o.body ?? "");
  };
  const draft = build(o.id ?? newId());
  validate(parseEntry(draft).fields, { zone, vaultTeam: existing?.meta.team ?? false });
  guardCheck(storeName(zone), draft, o.guard, o.falsePositive);
  const vault = existing ?? writableVault(o.env, o.vault);
  const dir = zoneDir(vault, zone);
  let id = o.id ?? newId();
  if (o.id !== undefined && ZONES.some((z) => exists(path.join(zoneDir(vault, z), `${id}.md`)))) throw refused(`vault ${vault.name} has an entry ${id} already`);
  while (o.id === undefined && ZONES.some((z) => exists(path.join(zoneDir(vault, z), `${id}.md`)))) id = newId();
  const text = build(id);
  const parsed = parseEntry(text);
  const file = path.join(dir, `${id}.md`);
  writeGuarded({ store: storeName(zone), file, text, guard: o.guard, root: vault.root, falsePositive: o.falsePositive, exclusive: true });
  return { vault, zone, id, file, text, hash: sha256(text), parsed };
}

export interface EditChange {
  readonly title?: string;
  readonly body?: string;
  readonly state?: string;
  readonly set?: Readonly<Record<string, Value>>;
  readonly unset?: readonly string[];
}

export interface EditOptions {
  readonly env: Env;
  readonly vault: string;
  readonly id: string;
  readonly change: EditChange;
  readonly guard: GuardInput;
  /** Bind the edit to an earlier read: refused when the file's hash differs. */
  readonly ifHash?: string;
  readonly owner?: boolean;
  readonly falsePositive?: readonly number[];
  readonly now?: Date;
  /** Runs between the read and the lock; the same-entry race test uses it. */
  readonly afterRead?: () => void;
  /** Runs while the lock is held, right before the final check and the rename; the lock tests use it. */
  readonly beforeCommit?: () => void;
  /** How long to wait for another writer's lock (default 10 s). */
  readonly lockWaitMs?: number;
}

const changedSinceRead = (id: string): SpaceError => new SpaceError(EXIT.concurrent, `entry ${id} changed since it was read; nothing written`);

const sleep = (ms: number): void => {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
};

const OWNER = "owner";

export interface EntryLock {
  /** True while the lock folder still holds this writer's token. */
  owns(): boolean;
  /** Removes the lock, only when it still holds this writer's token. */
  release(): void;
}

const lockBusy = (id: string): SpaceError => new SpaceError(EXIT.concurrent, `entry ${id} is being edited by another writer; nothing written`);

/** The token in a lock folder; null when there is none yet. Refuses a lock agent-space did not make. */
function lockToken(lock: string, id: string): { token: string | null; age: number } {
  const foreign = (why: string): SpaceError =>
    new SpaceError(EXIT.concurrent, `entry ${id}: ${lock} ${why}, so it is no lock agent-space made; nothing written. Remove it by hand when no agent-space command is running.`);
  const st = fs.lstatSync(lock);
  if (st.isSymbolicLink()) throw foreign("is a symlink");
  if (!st.isDirectory()) throw foreign("is not a folder");
  const names = fs.readdirSync(lock);
  if (names.some((n) => n !== OWNER)) throw foreign("holds more than its owner file");
  let token: string | null = null;
  let newest = st.mtimeMs;
  if (names.includes(OWNER)) {
    const o = fs.lstatSync(path.join(lock, OWNER));
    if (!o.isFile()) throw foreign("has an owner that is not a file");
    token = fs.readFileSync(path.join(lock, OWNER), "utf8");
    newest = Math.max(newest, o.mtimeMs);
  }
  return { token, age: Date.now() - newest };
}

/** Removes a plain lock folder without following anything: its owner file, then the folder. */
function removeLock(lock: string): void {
  fs.rmSync(path.join(lock, OWNER), { force: true });
  fs.rmdirSync(lock);
}

/**
 * The per-entry lock `<file>.lock/`, holding an `owner` file with a random
 * token. A lock whose owner has not touched it for 30 s is taken over; a
 * writer that was paused past that finds its token gone and aborts (see
 * editEntry). A lock path that is a symlink, a file or a folder with anything
 * else in it is refused (exit 3), never followed or removed.
 */
export function takeLock(root: string, file: string, id: string, waitMs = LOCK_WAIT_MS): EntryLock {
  // The folder is confined; the lock's own name is never resolved, so a link there is seen as one.
  const lock = path.join(confine(root, path.dirname(file)), `${path.basename(file)}.lock`);
  const ownerFile = path.join(lock, OWNER);
  const token = randomBytes(16).toString("hex");
  const deadline = Date.now() + waitMs;
  const owns = (): boolean => {
    try {
      return lockToken(lock, id).token === token;
    } catch {
      return false;
    }
  };
  for (let first = true; ; first = false) {
    if (!first) {
      if (Date.now() > deadline) throw lockBusy(id);
      sleep(20);
    }
    try {
      fs.mkdirSync(lock, { mode: DIR_MODE });
    } catch (e) {
      if (beingReleased(e)) continue;
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
      let held: { token: string | null; age: number };
      try {
        held = lockToken(lock, id);
      } catch (e2) {
        if (e2 instanceof SpaceError) throw e2;
        continue; // gone or half-written in between: look again, within the deadline
      }
      if (held.age <= STALE_LOCK_MS) continue;
      // Stale: move it aside under a name of our own (one writer wins the rename), then remove that.
      const aside = `${lock}.stale-${token}`;
      try {
        fs.renameSync(lock, aside);
        removeLock(aside);
      } catch {
        // another writer took it over first, or the folder changed: look again
      }
      continue;
    }
    try {
      fs.writeFileSync(ownerFile, token, { mode: FILE_MODE, flag: "wx" });
    } catch (e) {
      try {
        removeLock(lock);
      } catch {
        // left for the stale rule
      }
      throw e;
    }
    return {
      owns,
      release: () => {
        if (owns()) removeLock(lock);
      },
    };
  }
}

/**
 * The edit path of D3: read → hash → new text → lock → re-read and compare →
 * write, or abort with exit 3 when the entry changed in between.
 */
export function editEntry(o: EditOptions): LoadedEntry {
  const ref = findEntry(o.env, o.vault, o.id);
  const read = loadEntry(ref);
  if (o.ifHash !== undefined && o.ifHash !== read.hash) throw changedSinceRead(o.id);
  if (ref.zone === "shared" && !o.owner) throw refused("editing an entry in shared/ needs --owner: only the owner writes there");
  let p = read.parsed;
  const c = o.change;
  if (c.title !== undefined) p = setField(p, "title", c.title);
  if (c.state !== undefined) p = setField(p, "state", c.state);
  for (const [k, v] of Object.entries(c.set ?? {})) p = setField(p, checkSetKey(k), k === "repos" ? canonicalRepos(v) : v);
  for (const k of c.unset ?? []) {
    if ((REQUIRED_KEYS as readonly string[]).includes(k)) throw refused(`${k} cannot be unset`);
    p = unsetField(p, k);
  }
  if (c.body !== undefined) p = setBody(p, c.body);
  p = setField(p, "updated", (o.now ?? new Date()).toISOString());
  validate(p.fields, { zone: ref.zone, vaultTeam: ref.vault.meta.team });
  const text = serializeEntry(p);
  o.afterRead?.();
  const lock = takeLock(ref.vault.root, ref.file, o.id, o.lockWaitMs);
  const unchanged = (): void => {
    if (sha256(fs.readFileSync(ref.file)) !== read.hash) throw changedSinceRead(o.id);
  };
  try {
    unchanged();
    writeGuarded({
      store: storeName(ref.zone),
      file: ref.file,
      text,
      guard: o.guard,
      root: ref.vault.root,
      falsePositive: o.falsePositive,
      // Last thing before the rename: the lock is still ours and the file still the one we read.
      beforeRename: () => {
        o.beforeCommit?.();
        if (!lock.owns()) throw new SpaceError(EXIT.concurrent, `entry ${o.id}: another writer took the lock over while this edit waited; nothing written`);
        unchanged();
      },
    });
  } finally {
    lock.release();
  }
  return { ...ref, text, hash: sha256(text), parsed: p };
}

export interface Summary {
  readonly id: string;
  readonly zone: Zone;
  readonly kind: string;
  readonly state: string;
  readonly title: string;
  readonly updated: string;
  readonly due?: string;
  readonly project?: string;
  readonly product?: string;
  readonly team?: boolean;
  /** Handoff ids from `handed:` (roadmap 2.2); the CLI resolves them against this machine's receipts. */
  readonly handed?: readonly string[];
}

export interface ListFilter {
  readonly kind?: string;
  readonly state?: string;
  readonly zone?: Zone;
  readonly project?: string;
}

/** The entry files of a zone folder: `<id>.md`, never a symlink. */
export function entryFiles(v: Vault, zone: Zone): string[] {
  const dir = zoneDir(v, zone);
  if (!exists(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((f) => f.endsWith(".md") && !f.startsWith("."))
    .sort()
    .map((f) => path.join(dir, f))
    .filter((f) => !fs.lstatSync(f).isSymbolicLink());
}

export function listEntries(env: Env, vaultName: string, filter: ListFilter): { entries: Summary[]; unreadable: string[] } {
  const vault = readableVault(env, vaultName);
  const entries: Summary[] = [];
  const unreadable: string[] = [];
  if (vault === null) return { entries, unreadable };
  for (const zone of ZONES) {
    if (filter.zone && filter.zone !== zone) continue;
    for (const file of entryFiles(vault, zone)) {
      let f: ParsedEntry["fields"];
      try {
        f = parseEntry(fs.readFileSync(file, "utf8")).fields;
      } catch {
        unreadable.push(path.relative(vault.root, file).split(path.sep).join("/"));
        continue;
      }
      const s = (k: string): string | undefined => (typeof f[k] === "string" ? (f[k] as string) : undefined);
      if (filter.kind && f.kind !== filter.kind) continue;
      if (filter.state && f.state !== filter.state) continue;
      if (filter.project && f.project !== filter.project) continue;
      entries.push({
        id: s("id") ?? path.basename(file, ".md"),
        zone,
        kind: s("kind") ?? "",
        state: s("state") ?? "",
        title: s("title") ?? "",
        updated: s("updated") ?? "",
        ...(s("due") ? { due: s("due") } : {}),
        ...(s("project") ? { project: s("project") } : {}),
        ...(s("product") ? { product: s("product") } : {}),
        ...(f.team === true ? { team: true } : {}),
        ...(Array.isArray(f.handed) && f.handed.length ? { handed: f.handed.filter((h): h is string => typeof h === "string") } : {}),
      });
    }
  }
  entries.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return { entries, unreadable };
}
