/**
 * A share confirmed in a window (roadmap 8.7). The window shows the facts of a
 * `share --preview` in a native dialog; on the act-labelled button it writes
 * `<home>/share-confirm/<env id>.json` and runs the act with `--from-window`
 * and a one-time token in AGENT_ENVIRONMENT_SHARE_CONFIRM. The file holds the
 * token's sha-256, never the token, so the token exists only in that one
 * process's environment. This module checks and consumes that proof; it never
 * writes one.
 *
 * A proof passes once: it is claimed by renaming it to a unique name and is
 * deleted after reading. It lives at most 60 s, binds the operation, the
 * environment, the run or share it was shown for (`instance`), the data class,
 * the resolved address and the absolute deadline, and lives in a real folder of
 * this user that nobody else may enter (no group or other bits). It is opened
 * only after lstat calls it a regular file, never through a symlink and never
 * blocking (a FIFO is refused, not waited on). Expired or unreadable files are
 * swept after each check.
 *
 * What stops a forged proof: the CLI refuses `--from-window` below an agent
 * before it reads a proof (requirePerson first). Residual: a same-user process
 * outside every agent's tree can place a file and set the token, as it can type
 * the id on a pty today (environment.md § Sharing — threat model).
 */
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";

import { type Env, homePath } from "./home.js";
import { ENV_ID } from "./state.js";

export const CONFIRM_ENV = "AGENT_ENVIRONMENT_SHARE_CONFIRM";
export const CONFIRM_SCHEMA = 1;
/** The longest a proof may live, whatever its file says. */
export const MAX_LIFETIME_MS = 60_000;
/** How far ahead of this clock a proof's creation time may be. */
export const CLOCK_SKEW_MS = 5_000;
/** A file in the folder that does not read as a proof is swept once it is this old. */
export const UNREADABLE_AFTER_MS = 10 * 60_000;
const MAX_BYTES = 4_096;
const HEX64 = /^[0-9a-f]{64}$/;

const REFUSED = "the window's confirmation";

export type ShareOperation = "share" | "share-for";

/** The facts a proof binds, recomputed under the environment's lock. */
export interface ShareFacts {
  operation: ShareOperation;
  env: string;
  dataClass: string;
  address: string;
  /** The absolute deadline (ISO) the act sets. */
  until: string;
  /** share: the run's start (the record's created when it has none); share-for: the running share's since. */
  instance: string;
}

export type ProofCheck = { ok: true } | { refused: string };

/** `<home>/share-confirm`, whether it exists or not. */
export const confirmDir = (env: Env): string => path.join(homePath(env), "share-confirm");

/**
 * Reads the token once and deletes it from `env` and from this process's
 * environment, so nothing this process starts (docker compose) inherits it.
 */
export function takeConfirmToken(env: Env = process.env): string | undefined {
  const token = env[CONFIRM_ENV];
  delete (env as Record<string, string | undefined>)[CONFIRM_ENV];
  delete process.env[CONFIRM_ENV];
  return token;
}

const code = (e: unknown): string | undefined => (e as NodeJS.ErrnoException)?.code;

/**
 * "plain" when `dir` is a real folder of this user with no group or other bits,
 * "absent" when it does not exist, "open" when another user owns it or others
 * may enter it, else "other" (a symlink, a file). Owner and mode are not read
 * on Windows, which has neither (the window refuses to share there).
 */
function folderKind(dir: string): "plain" | "absent" | "open" | "other" {
  let st: fs.Stats;
  try {
    st = fs.lstatSync(dir);
  } catch (e) {
    return code(e) === "ENOENT" ? "absent" : "other";
  }
  if (!st.isDirectory()) return "other";
  if (process.platform === "win32" || typeof process.getuid !== "function") return "plain";
  return st.uid === process.getuid() && (st.mode & 0o077) === 0 ? "plain" : "open";
}

/** A regular file's text, never through a symlink, never blocking; null when it is not one or cannot be read. */
function readPlain(file: string): string | null {
  let fd: number | undefined;
  try {
    // Only what lstat calls a regular file is opened; O_NONBLOCK so a FIFO swapped in after the lstat cannot hold the lock.
    if (!fs.lstatSync(file).isFile()) return null;
    fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0));
    const st = fs.fstatSync(fd);
    if (!st.isFile() || st.size > MAX_BYTES) return null;
    if (!fs.lstatSync(file).isFile()) return null;
    return fs.readFileSync(fd, "utf8");
  } catch {
    return null;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

function parse(text: string | null): Record<string, unknown> | null {
  if (text === null) return null;
  try {
    const v: unknown = JSON.parse(text);
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

const sha256 = (token: string): string => crypto.createHash("sha256").update(token, "ascii").digest("hex");

/** Constant-time comparison of the token's digest with the one on file. */
function digestMatches(doc: Record<string, unknown>, token: string): boolean {
  const stored = doc.sha256;
  if (typeof stored !== "string" || !HEX64.test(stored) || !HEX64.test(token)) return false;
  return crypto.timingSafeEqual(Buffer.from(sha256(token), "utf8"), Buffer.from(stored, "utf8"));
}

/** Removes expired proofs and, by their age on disk, files that do not read as one. Never follows a symlinked folder. */
export function sweepProofs(dir: string, now: number): void {
  if (folderKind(dir) !== "plain") return;
  let names: string[];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return;
  }
  for (const name of names) {
    const file = path.join(dir, name);
    try {
      const st = fs.lstatSync(file);
      if (st.isDirectory()) continue;
      const doc = st.isFile() ? parse(readPlain(file)) : null;
      const expires = doc?.expires;
      const stale = typeof expires === "number" && Number.isFinite(expires) ? expires <= now : now - st.mtimeMs > UNREADABLE_AFTER_MS;
      if (stale) fs.unlinkSync(file);
    } catch {
      // Gone already, or not ours to remove: the next sweep tries again.
    }
  }
}

/** Two deadlines are the same instant. */
const sameInstant = (a: unknown, b: string): boolean => typeof a === "string" && !Number.isNaN(Date.parse(a)) && Date.parse(a) === Date.parse(b);

/** Why a claimed proof does not hold for these facts, or null when it does. */
function proofRefusal(doc: Record<string, unknown> | null, facts: ShareFacts, token: string, now: number): string | null {
  const mismatch = `${REFUSED} does not match this share`;
  if (!doc || doc.schema !== CONFIRM_SCHEMA || doc.env !== facts.env || !digestMatches(doc, token)) return mismatch;
  const { created, expires } = doc;
  if (!Number.isInteger(created) || !Number.isInteger(expires)) return mismatch;
  const c = created as number;
  const x = expires as number;
  if (c > now + CLOCK_SKEW_MS || x <= c || x - c > MAX_LIFETIME_MS) return mismatch;
  if (x <= now) return `${REFUSED} has expired; confirm again in the window`;
  const same =
    doc.operation === facts.operation &&
    doc.dataClass === facts.dataClass &&
    doc.address === facts.address &&
    sameInstant(doc.until, facts.until) &&
    typeof doc.instance === "string" &&
    doc.instance !== "" &&
    doc.instance === facts.instance;
  return same ? null : `${mismatch} (the operation, data class, address, deadline, run or share differ, or changed since the window asked); confirm again in the window`;
}

/**
 * Checks and consumes the proof for `facts`. A token that does not match the
 * file's digest leaves the file in place: whoever does not hold the token must
 * not burn the person's confirmation. A matching token consumes the file
 * whatever the rest says, so a proof is used at most once. `now` is the time
 * of the consume: callers read their clock right before this call.
 */
export function consumeProof(facts: ShareFacts, token: string | undefined, o: { dir: string; now: number }): ProofCheck {
  try {
    return consume(facts, token, o.dir, o.now);
  } finally {
    // After the check, so an expired proof is reported as expired before it goes.
    sweepProofs(o.dir, o.now);
  }
}

function consume(facts: ShareFacts, token: string | undefined, dir: string, now: number): ProofCheck {
  if (!token) return { refused: `${REFUSED} is missing; confirm the share in the window` };
  const kind = folderKind(dir);
  if (kind === "other") return { refused: `${REFUSED} folder is not a plain folder (${dir})` };
  if (kind === "open") return { refused: `${REFUSED} folder is not private to this user: it must be your own folder with mode 0700 (${dir})` };
  if (kind === "absent" || !ENV_ID.test(facts.env)) return { refused: `${REFUSED} is missing or already used` };

  const file = path.join(dir, `${facts.env}.json`);
  try {
    fs.lstatSync(file);
  } catch {
    return { refused: `${REFUSED} is missing or already used` };
  }
  // Peek: only the holder of the token may consume the file.
  const peek = parse(readPlain(file));
  if (!peek || !digestMatches(peek, token)) return { refused: `${REFUSED} does not match this share` };

  const claimed = path.join(dir, `.${facts.env}.${process.pid}.${crypto.randomBytes(8).toString("hex")}.claimed`);
  try {
    fs.renameSync(file, claimed);
  } catch {
    return { refused: `${REFUSED} is missing or already used` };
  }
  let doc: Record<string, unknown> | null;
  try {
    doc = parse(readPlain(claimed));
  } finally {
    try {
      fs.unlinkSync(claimed);
    } catch {
      // The sweep removes it by age.
    }
  }
  const why = proofRefusal(doc, facts, token, now);
  return why ? { refused: why } : { ok: true };
}
