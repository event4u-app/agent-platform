/**
 * Files the user drops or pastes into the chat (road-to-agent-switch-v3-client
 * Phase 2). Images become content blocks; a file inside the session's folder is
 * named as `@relative/path`; any other file is copied into a per-session
 * staging folder first and named by that copy.
 *
 * The staging folder belongs to Agent Nexus: files are written exclusively
 * (never through an existing name or link), named by their SHA-256, size-capped
 * and removed after STAGING_TTL_MS. A text file (UTF-8, no NUL byte) and every
 * file name pass the credential check before the copy; one holding a credential
 * is refused and nothing is staged. A binary file is not scanned: the detector
 * reads text, and a binary's bytes are not a text a person typed.
 */

import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";

import { confineBelow, confineDir, removeConfined, stillConfined, writeConfined, type ConfinedDir } from "../plain-dir.js";
import { refuseSecrets, StoreRefused } from "../store-guard.js";

export const MAX_ATTACHMENT_BYTES = 20 * 1024 * 1024;
export const STAGING_TTL_MS = 7 * 24 * 3600 * 1000;

const IMAGE_MAGIC: [string, number[]][] = [
  ["image/png", [0x89, 0x50, 0x4e, 0x47]],
  ["image/jpeg", [0xff, 0xd8, 0xff]],
  ["image/gif", [0x47, 0x49, 0x46, 0x38]],
];

/** The image type by its first bytes, never by its name. Pure. */
export function sniffImage(b: Uint8Array): string | null {
  for (const [type, magic] of IMAGE_MAGIC) if (magic.every((x, i) => b[i] === x)) return type;
  // WEBP: "RIFF" .... "WEBP"
  if (b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) return "image/webp";
  return null;
}

export class AttachmentRefused extends Error {}

export type Incoming = { image: { mediaType: string; data: string } } | { file: { name: string; data: string } } | { path: string };

export type Resolved = { kind: "image"; mediaType: string; data: string } | { kind: "ref"; ref: string };

/** The staging folder of one session. */
export function stagingDir(root: string, sessionKey: string): string {
  return path.join(root, "attachments", crypto.createHash("sha256").update(sessionKey).digest("hex").slice(0, 32));
}

const safeName = (n: string) => path.basename(n).replace(/[^A-Za-z0-9._-]+/g, "_").slice(-80) || "file";

/** The bytes as text when they are text (valid UTF-8 without a NUL byte); null for a binary file. Pure. */
export function textOf(bytes: Buffer): string | null {
  if (bytes.includes(0)) return null;
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

function stage(dir: string, name: string, bytes: Buffer): string {
  // No refusal quotes a name before the guard checked it: a credential can sit in a file name.
  if (bytes.length > MAX_ATTACHMENT_BYTES) throw new AttachmentRefused(`the file is larger than ${MAX_ATTACHMENT_BYTES / 1024 / 1024} MB`);
  try {
    refuseSecrets("attachments", safeName(name));
    const text = textOf(bytes);
    if (text !== null) refuseSecrets("attachments", text);
  } catch (err) {
    // The bridge tells the person; the message names the store and the category, never the value.
    if (err instanceof StoreRefused) throw new AttachmentRefused(err.message);
    throw err;
  }
  // `<root>/attachments/<session>`: both folders plain, below the state root's real path.
  const box = refusedPlainly(() =>
    confineDir(path.dirname(path.dirname(dir)), [path.basename(path.dirname(dir)), path.basename(dir)], (d, real) => `the staging folder ${d} is a link; attachments are staged only inside ${real}`),
  );
  const sha = crypto.createHash("sha256").update(bytes).digest("hex");
  const leaf = `${sha.slice(0, 16)}-${safeName(name)}`;
  try {
    // Exclusive: fails if anything — a file or a planted link — already has the name.
    refusedPlainly(() => writeConfined(box, leaf, bytes, { exclusive: true }));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
    if (!sameStaged(box, leaf, sha)) throw new AttachmentRefused(`${safeName(name)}: the staging name is taken by something else`);
  }
  return path.join(dir, leaf);
}

/** The file already at `leaf` is a regular one (opened without following a link) in the still-checked folder, holding these bytes. */
function sameStaged(box: ConfinedDir, leaf: string, sha: string): boolean {
  const file = path.join(box.dir, leaf);
  let fd: number;
  try {
    if (!fs.lstatSync(file).isFile() || !stillConfined(box)) return false;
    fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
  } catch {
    return false;
  }
  try {
    const st = fs.fstatSync(fd);
    if (!st.isFile() || st.size > MAX_ATTACHMENT_BYTES || !stillConfined(box)) return false;
    return crypto.createHash("sha256").update(fs.readFileSync(fd)).digest("hex") === sha;
  } finally {
    fs.closeSync(fd);
  }
}

/** A refusal of the confined store (an Error with no code) reaches the person as an AttachmentRefused. */
function refusedPlainly<T>(fn: () => T): T {
  try {
    return fn();
  } catch (err) {
    if (err instanceof Error && !(err as NodeJS.ErrnoException).code && !(err instanceof AttachmentRefused)) throw new AttachmentRefused(err.message);
    throw err;
  }
}

/** A file-system error names the path, whose name the guard has not checked: the bridge gets the code only. */
function unquoted<T>(fn: () => T): T {
  try {
    return fn();
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code) throw new AttachmentRefused(`the file could not be read (${code})`);
    throw err;
  }
}

/** Read a path the user dropped: a regular file only, never through a link, size-capped. */
function readDropped(p: string): Buffer {
  const st = fs.lstatSync(p);
  // The name is not checked yet (stage() does that): no refusal here quotes it.
  if (st.isSymbolicLink()) throw new AttachmentRefused("that is a link; drop the file itself");
  if (!st.isFile()) throw new AttachmentRefused("that is not a file");
  if (st.size > MAX_ATTACHMENT_BYTES) throw new AttachmentRefused(`the file is larger than ${MAX_ATTACHMENT_BYTES / 1024 / 1024} MB`);
  const fd = fs.openSync(p, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
  try {
    return fs.readFileSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}

/** One attachment → an image block or an `@` reference. */
export function resolveAttachment(a: Incoming, opts: { cwd: string; staging: string }): Resolved {
  if ("image" in a) {
    const bytes = Buffer.from(a.image.data, "base64");
    if (bytes.length > MAX_ATTACHMENT_BYTES) throw new AttachmentRefused(`the image is larger than ${MAX_ATTACHMENT_BYTES / 1024 / 1024} MB`);
    const type = sniffImage(bytes);
    if (!type) throw new AttachmentRefused("that is not an image Claude can read (PNG, JPEG, GIF, WebP)");
    return { kind: "image", mediaType: type, data: a.image.data };
  }
  if ("file" in a) {
    const bytes = Buffer.from(a.file.data, "base64");
    const type = sniffImage(bytes);
    if (type && bytes.length <= MAX_ATTACHMENT_BYTES) return { kind: "image", mediaType: type, data: a.file.data };
    return { kind: "ref", ref: `@${stage(opts.staging, a.file.name, bytes)}` };
  }
  const abs = path.resolve(opts.cwd, a.path);
  const rel = path.relative(opts.cwd, abs);
  if (rel && !rel.startsWith("..") && !path.isAbsolute(rel)) {
    const st = unquoted(() => fs.lstatSync(abs));
    if (!st.isFile() || st.isSymbolicLink()) throw new AttachmentRefused("that is not a file");
    return { kind: "ref", ref: `@${rel.split(path.sep).join("/")}` };
  }
  const bytes = unquoted(() => readDropped(abs));
  const type = sniffImage(bytes);
  if (type) return { kind: "image", mediaType: type, data: bytes.toString("base64") };
  return { kind: "ref", ref: `@${stage(opts.staging, path.basename(abs), bytes)}` };
}

/** Remove staged files older than the TTL; returns how many went. */
export function cleanStaging(root: string, now = Date.now()): number {
  const linked = (d: string) => `${d} is a link; nothing is swept through it`;
  let removed = 0;
  let top: ConfinedDir;
  let dirs: string[];
  try {
    if (!fs.existsSync(path.join(root, "attachments"))) return 0;
    // A linked attachments/ or session folder is skipped: nothing is deleted through it.
    top = confineDir(root, ["attachments"], linked);
    dirs = fs.readdirSync(top.dir);
  } catch {
    return 0;
  }
  for (const d of dirs) {
    let box: ConfinedDir;
    let files: string[];
    try {
      if (!fs.lstatSync(path.join(top.dir, d)).isDirectory()) continue;
      box = confineBelow(top, [d], linked);
      files = fs.readdirSync(box.dir);
    } catch {
      continue;
    }
    for (const f of files) {
      try {
        const st = fs.lstatSync(path.join(box.dir, f));
        if (!st.isDirectory() && now - st.mtimeMs > STAGING_TTL_MS && removeConfined(box, f)) removed++;
      } catch {
        // gone already
      }
    }
  }
  return removed;
}
