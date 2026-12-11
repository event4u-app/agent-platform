/**
 * Speech models, downloaded on first use into <root>/voice/models/<id>.
 *
 * A stored file is exactly the bytes whose size and sha256 the catalogue
 * names; nothing is extracted here. No audio is ever written to this folder.
 */
import { createHash, randomBytes } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";

import { fetched } from "../provenance.js";
import { makePlainDir } from "../plain-dir.js";

export const FETCHED = fetched("https: a speech model file named by the voice catalogue (checked against its sha256, never read as text)");

export interface ModelEntry {
  id: string;
  url: string;
  sha256: string;
  bytes: number;
}

export interface StoredModel {
  id: string;
  bytes: number;
  verified: boolean;
}

export type ModelFetch = (url: string, init: { redirect: "manual"; signal?: AbortSignal }) => Promise<Response>;

export type ModelErrorCode = "bad_entry" | "bad_url" | "redirect" | "http" | "oversize" | "short" | "checksum" | "path";

export class ModelError extends Error {
  constructor(readonly code: ModelErrorCode, message: string) {
    super(message);
    this.name = "ModelError";
  }
}

/** Empty until benchmark 0.5 (D2) names the engine and its model. */
export const CATALOGUE: readonly ModelEntry[] = Object.freeze([]);

const ID = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const SHA256 = /^[0-9a-f]{64}$/;
const PARTIAL = ".partial";
const MAX_REDIRECTS = 5;
const MODELS_REL = "voice/models";
/** A partial older than this is a crashed download, not one still running. */
const STALE_PARTIAL_MS = 60 * 60_000;


// Windows drops a trailing dot from a file name, so "tiny." would name the file "tiny".
const validId = (id: string): boolean => ID.test(id) && !id.endsWith(".") && !id.includes("..");

function checkId(id: unknown): string {
  if (typeof id !== "string" || !validId(id) || id.endsWith(PARTIAL)) throw new ModelError("bad_entry", `not a model id: ${JSON.stringify(id)}`);
  return id;
}

function checkUrl(raw: string): URL {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new ModelError("bad_url", "not a URL");
  }
  if (u.protocol !== "https:") throw new ModelError("bad_url", `only https is fetched, not ${u.protocol}`);
  if (u.username || u.password) throw new ModelError("bad_url", "a model URL carries no credentials");
  return u;
}

function checkEntry(e: ModelEntry): void {
  checkId(e.id);
  checkUrl(e.url);
  if (typeof e.sha256 !== "string" || !SHA256.test(e.sha256)) throw new ModelError("bad_entry", `${e.id}: sha256 must be 64 lowercase hex digits`);
  if (!Number.isSafeInteger(e.bytes) || e.bytes <= 0) throw new ModelError("bad_entry", `${e.id}: bytes must be a positive integer`);
}

const isInside = (parent: string, child: string): boolean => {
  const rel = path.relative(parent, child);
  return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
};

/**
 * The models folder, resolved and confined: <root> exists (created when
 * `create`), and neither voice/ nor voice/models/ may be a symlink, so every
 * path below stays under the real root. Null when it does not exist and
 * `create` is false.
 */
function confinedDir(root: string, create: boolean): string | null {
  if (create) fs.mkdirSync(root, { recursive: true, mode: 0o700 });
  else if (!fs.existsSync(root)) return null;
  const realRoot = fs.realpathSync.native(root);
  let dir = realRoot;
  for (const part of MODELS_REL.split("/")) {
    dir = path.join(dir, part);
    const symlink = `${dir} is a symlink; models stay inside ${realRoot}`;
    if (create) {
      try {
        makePlainDir(dir, symlink);
      } catch (e) {
        throw (e as NodeJS.ErrnoException).code ? e : new ModelError("path", (e as Error).message);
      }
      continue;
    }
    let st: fs.Stats;
    try {
      st = fs.lstatSync(dir);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
      return null;
    }
    if (st.isSymbolicLink()) throw new ModelError("path", symlink);
    if (!st.isDirectory()) throw new ModelError("path", `${dir} is not a folder`);
  }
  if (fs.realpathSync.native(dir) !== dir || !isInside(realRoot, dir)) throw new ModelError("path", `${dir} leaves ${realRoot}`);
  return dir;
}

function fileIn(dir: string, name: string): string {
  const p = path.resolve(dir, name);
  if (path.dirname(p) !== dir) throw new ModelError("path", `${name} leaves ${dir}`);
  return p;
}

/** Partials of `id`: this build's `<id>.<pid>.<random>.partial` and an older build's `<id>.partial`. */
function partialsOf(dir: string, id: string): string[] {
  return fs.readdirSync(dir).filter((n) => n === id + PARTIAL || (n.startsWith(`${id}.`) && /^\.\d{1,10}\.[0-9a-f]{16}\.partial$/.test(n.slice(id.length))));
}

function removeStalePartials(dir: string, id: string, now: number): void {
  for (const name of partialsOf(dir, id)) {
    const file = fileIn(dir, name);
    try {
      if (now - fs.lstatSync(file).mtimeMs > STALE_PARTIAL_MS) fs.rmSync(file, { force: true });
    } catch {
      // gone already
    }
  }
}

async function hashFile(file: string): Promise<string> {
  const h = createHash("sha256");
  for await (const chunk of fs.createReadStream(file)) h.update(chunk as Buffer);
  return h.digest("hex");
}

/** True when `file` is a regular file (not a symlink) with the entry's size and checksum. */
async function matches(file: string, entry: ModelEntry): Promise<boolean> {
  let st: fs.Stats;
  try {
    st = fs.lstatSync(file);
  } catch {
    return false;
  }
  return st.isFile() && st.size === entry.bytes && (await hashFile(file)) === entry.sha256;
}

async function open(entry: ModelEntry, fetch: ModelFetch, signal?: AbortSignal): Promise<Response> {
  let url = checkUrl(entry.url);
  for (let hop = 0; ; hop++) {
    const res = await fetch(url.href, { redirect: "manual", signal });
    if (res.status >= 300 && res.status < 400) {
      await res.body?.cancel().catch(() => undefined);
      if (hop >= MAX_REDIRECTS) throw new ModelError("redirect", `${entry.id}: more than ${MAX_REDIRECTS} redirects`);
      const location = res.headers.get("location");
      if (!location) throw new ModelError("redirect", `${entry.id}: a redirect without a location`);
      url = checkUrl(new URL(location, url).href);
      continue;
    }
    if (!res.ok || !res.body) {
      await res.body?.cancel().catch(() => undefined);
      throw new ModelError("http", `${entry.id}: HTTP ${res.status}`);
    }
    const declared = Number(res.headers.get("content-length") ?? NaN);
    if (Number.isFinite(declared) && declared > entry.bytes) {
      await res.body.cancel().catch(() => undefined);
      throw new ModelError("oversize", `${entry.id}: the server announces ${declared} bytes, the catalogue ${entry.bytes}`);
    }
    return res;
  }
}

/**
 * Downloads `entry` into <root>/voice/models/<id> unless a verified copy is
 * there. The bytes go to a partial of this call's own (<id>.<pid>.<random>.partial,
 * created exclusively) and only that file is renamed, after size and sha256
 * match; any failure removes it. Another download of the same id keeps its
 * own partial, so neither can publish the other's unverified bytes. Before the
 * rename the folder and the partial are checked again (same device and inode as
 * when the download began): a folder swapped meanwhile publishes nothing.
 */
export async function fetchModel(entry: ModelEntry, opts: { root: string; fetch?: ModelFetch; signal?: AbortSignal }): Promise<string> {
  checkEntry(entry);
  const dir = confinedDir(opts.root, true) as string;
  const dirId = fs.lstatSync(dir);
  const final = fileIn(dir, entry.id);
  if (await matches(final, entry)) return final;
  // A partial is never resumed: it may be a crashed download or planted bytes.
  removeStalePartials(dir, entry.id, Date.now());
  const partial = fileIn(dir, `${entry.id}.${process.pid}.${randomBytes(8).toString("hex")}${PARTIAL}`);
  const fetch = opts.fetch ?? ((url, init) => globalThis.fetch(url, init));
  let fh: fs.promises.FileHandle | undefined;
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  let mine: fs.Stats | undefined;
  // The pathnames below are used across awaits: they must still name this folder and this partial.
  const same = (a: fs.Stats, b: fs.Stats) => a.dev === b.dev && a.ino === b.ino;
  const stillOurs = (): boolean => {
    try {
      return confinedDir(opts.root, false) === dir && same(fs.lstatSync(dir), dirId) && mine !== undefined && same(fs.lstatSync(partial), mine);
    } catch {
      return false;
    }
  };
  try {
    const res = await open(entry, fetch, opts.signal);
    fh = await fs.promises.open(partial, "wx", 0o600);
    mine = await fh.stat();
    // The folder was checked before the awaits above: a parent swapped for a link meanwhile gets no bytes.
    if (!stillOurs()) throw new ModelError("path", `${dir} changed before the download began; nothing was stored`);
    const hash = createHash("sha256");
    let got = 0;
    reader = (res.body as ReadableStream<Uint8Array>).getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      got += value.byteLength;
      if (got > entry.bytes) throw new ModelError("oversize", `${entry.id}: more than the catalogue's ${entry.bytes} bytes`);
      hash.update(value);
      for (let off = 0; off < value.byteLength; ) {
        const { bytesWritten } = await fh.write(value, off, value.byteLength - off);
        if (bytesWritten <= 0) throw new ModelError("path", `${entry.id}: the file system took no bytes`);
        off += bytesWritten;
      }
    }
    reader = undefined;
    if (got !== entry.bytes) throw new ModelError("short", `${entry.id}: ${got} of ${entry.bytes} bytes`);
    if (hash.digest("hex") !== entry.sha256) throw new ModelError("checksum", `${entry.id}: the checksum does not match the catalogue`);
    await fh.sync();
    await fh.close();
    fh = undefined;
    if (!stillOurs()) throw new ModelError("path", `${dir} or its partial changed during the download; nothing was stored`);
    await fs.promises.rename(partial, final);
    // The rename goes by path: a folder swapped after the check above is caught here, and the file taken back.
    let published = false;
    try {
      published = confinedDir(opts.root, false) === dir && same(fs.lstatSync(dir), dirId) && same(fs.lstatSync(final), mine);
    } catch {
      /* not ours */
    }
    if (!published) {
      try {
        if (same(fs.lstatSync(final), mine)) fs.rmSync(final, { force: true });
      } catch {
        /* gone */
      }
      throw new ModelError("path", `${dir} changed while the model was stored; nothing was stored`);
    }
    return final;
  } catch (e) {
    await reader?.cancel().catch(() => undefined);
    await fh?.close().catch(() => undefined);
    // Only the partial this call created (same device and inode), wherever a swapped folder
    // carried it: after a swap the pathname may name someone else's file.
    try {
      if (mine && same(fs.lstatSync(partial), mine)) fs.rmSync(partial, { force: true });
    } catch {
      /* gone */
    }
    throw e;
  }
}

/** Stored models (never a partial); `verified` when size and sha256 match a catalogue entry. */
export async function listModels(root: string, catalogue: readonly ModelEntry[] = CATALOGUE): Promise<StoredModel[]> {
  const dir = confinedDir(root, false);
  if (!dir) return [];
  const byId = new Map(catalogue.map((e) => [e.id, e]));
  const out: StoredModel[] = [];
  for (const name of fs.readdirSync(dir).sort()) {
    if (!validId(name) || name.endsWith(PARTIAL)) continue;
    const file = fileIn(dir, name);
    const st = fs.lstatSync(file);
    if (!st.isFile()) continue;
    const entry = byId.get(name);
    out.push({ id: name, bytes: st.size, verified: entry !== undefined && (await matches(file, entry)) });
  }
  return out;
}

/** Removes one model and its partial; a symlink is removed, never followed. True when something was removed. */
export async function deleteModel(root: string, id: string): Promise<boolean> {
  checkId(id);
  const dir = confinedDir(root, false);
  if (!dir) return false;
  let removed = false;
  for (const name of [id, ...partialsOf(dir, id)]) {
    const file = fileIn(dir, name);
    try {
      fs.lstatSync(file);
    } catch {
      continue;
    }
    fs.rmSync(file, { force: true });
    removed = true;
  }
  return removed;
}

/** Removes <root>/voice/models and everything in it; the rest of <root>/voice stays. */
export async function deleteAll(root: string): Promise<void> {
  const dir = confinedDir(root, false);
  if (dir) fs.rmSync(dir, { recursive: true, force: true });
}
