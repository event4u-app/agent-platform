/**
 * The window's native confirmation of a crowd start (road-to-a-crowd-that-asks-
 * before-it-arrives 2.4, lane crowdconfirm). The app's Rust side shows the run's
 * facts in a native dialog; on Confirm it writes `crowd-confirm/<run id>.json`
 * under the state root and runs `crowd answer <id> --start --from-window` with a
 * one-time token in AGENT_NEXUS_CROWD_CONFIRM. The file holds the token's
 * sha-256, never the token, so the token exists only in that one process's
 * environment. This module checks and consumes that proof; it never writes one.
 *
 * A proof passes once: it is claimed by renaming it to a unique name and is
 * deleted after reading, so a used proof is gone (T3). It must be fresh (T4),
 * name this run and carry the run's own facts (T5), and live in a plain folder
 * (T8). Expired or unreadable files are swept on each check.
 *
 * What stops a forged proof: the CLI refuses `--from-window` below an agent
 * before it reads a proof (crowd-answerer.ts windowRefusal), and the crowd seam
 * (crowd-seam.ts) refuses a Claude agent's tool call that writes into this
 * folder or names it or the token. Residual: a same-user process outside every
 * agent's tree with a stripped environment, a write the seam cannot see (a
 * script file, encoded text, a Codex or agy session, a profile without Agent
 * Nexus's hooks) can still place a file and set the token; only an OS identity
 * would close that.
 */

import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";

import { ROOT } from "./profiles.js";
import { RUN_ID, type CrowdRun } from "./crowd-runs.js";

export const CONFIRM_ENV = "AGENT_NEXUS_CROWD_CONFIRM";
export const CONFIRM_DIR = path.join(ROOT, "crowd-confirm");
export const CONFIRM_SCHEMA = 1;
/** The longest a proof may live, whatever its file says (Rust writes 60 s). */
export const MAX_LIFETIME_MS = 120_000;
/** How far ahead of this clock a proof's creation time may be. */
export const CLOCK_SKEW_MS = 5_000;
/** A file in the folder that does not read as a proof is swept once it is this old. */
export const UNREADABLE_AFTER_MS = 10 * 60_000;
/** A proof holds a path of up to 2048 characters and the run's hosts; anything larger is not one. */
const MAX_BYTES = 16_384;
const HEX64 = /^[0-9a-f]{64}$/;

const REFUSED = "the window's confirmation";

export type ProofFacts = Pick<CrowdRun, "id" | "origin" | "path" | "hosts" | "load" | "visit">;
export type ProofCheck = { ok: true } | { refused: string };

/** Reads the token once and deletes it, so nothing this process starts inherits it. */
export function takeConfirmToken(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const token = env[CONFIRM_ENV];
  delete env[CONFIRM_ENV];
  return token;
}

const code = (e: unknown): string | undefined => (e as NodeJS.ErrnoException)?.code;

/** "plain" when `dir` is a real folder, "absent" when it does not exist, else "other" (a symlink, a file). */
function folderKind(dir: string): "plain" | "absent" | "other" {
  try {
    return fs.lstatSync(dir).isDirectory() ? "plain" : "other";
  } catch (e) {
    return code(e) === "ENOENT" ? "absent" : "other";
  }
}

/** A regular file's text, never through a symlink; null when it is not one or cannot be read. */
function readPlain(file: string): string | null {
  let fd: number | undefined;
  try {
    // O_NOFOLLOW where the platform has it; the lstat below covers the rest.
    fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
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

/**
 * Removes expired proofs and, by their age on disk, files that do not read as
 * one (half-written temps, leftovers of a crashed claim). Never follows a
 * symlinked folder and never recurses.
 */
export function sweepProofs(dir: string = CONFIRM_DIR, now: number = Date.now()): void {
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

/** Removes the proof of one run (crowd remove). Only a run id names a file. */
export function removeProof(id: string, dir: string = CONFIRM_DIR): void {
  if (!RUN_ID.test(id) || folderKind(dir) !== "plain") return;
  try {
    fs.unlinkSync(path.join(dir, `${id}.json`));
  } catch {
    // Absent: nothing to remove.
  }
}

/** The proof's hosts are exactly the run's: strings, same items, same order. */
function sameHosts(stored: unknown, hosts: readonly string[]): boolean {
  return Array.isArray(stored) && stored.length === hosts.length && stored.every((h, i) => typeof h === "string" && h === hosts[i]);
}

/** Why a claimed proof does not hold for this run, or null when it does. */
function proofRefusal(doc: Record<string, unknown> | null, run: ProofFacts, token: string, now: number): string | null {
  const mismatch = `${REFUSED} does not match this run`;
  if (!doc || doc.schema !== CONFIRM_SCHEMA || doc.run !== run.id || !digestMatches(doc, token)) return mismatch;
  const { created, expires } = doc;
  if (!Number.isInteger(created) || !Number.isInteger(expires)) return mismatch;
  const c = created as number;
  const x = expires as number;
  if (c > now + CLOCK_SKEW_MS || x <= c || x - c > MAX_LIFETIME_MS) return mismatch;
  if (x <= now) return `${REFUSED} has expired; confirm again in the window`;
  const same =
    doc.origin === run.origin &&
    doc.path === run.path &&
    doc.visitors === run.load.planned.visitors &&
    doc.seconds === run.load.planned.seconds &&
    doc.visitSha === run.visit.sha &&
    sameHosts(doc.hosts, run.hosts);
  return same ? null : `${mismatch} (the run changed since the window asked)`;
}

/**
 * Checks and consumes the proof for `run`. A token that does not match the
 * file's digest leaves the file in place: whoever does not hold the token must
 * not be able to burn the person's confirmation, and the file is useless to
 * them anyway (it holds a digest, never the token). A matching token consumes
 * the file whatever the rest says, so a proof is used at most once: the claim
 * is an atomic rename, and the claimed file is deleted after one read.
 */
export function consumeProof(run: ProofFacts, token: string | undefined, o: { dir?: string; now?: number } = {}): ProofCheck {
  const dir = o.dir ?? CONFIRM_DIR;
  const now = o.now ?? Date.now();
  try {
    return consume(run, token, dir, now);
  } finally {
    // After the check, so an expired proof is reported as expired before it goes.
    sweepProofs(dir, now);
  }
}

function consume(run: ProofFacts, token: string | undefined, dir: string, now: number): ProofCheck {
  if (!token) return { refused: `${REFUSED} is missing; confirm the start in the Agent Nexus window` };
  const kind = folderKind(dir);
  if (kind === "other") return { refused: `${REFUSED} folder is not a plain folder (${dir})` };
  if (kind === "absent" || !RUN_ID.test(run.id)) return { refused: `${REFUSED} is missing or already used` };

  const file = path.join(dir, `${run.id}.json`);
  let present = true;
  try {
    fs.lstatSync(file);
  } catch {
    present = false;
  }
  if (!present) return { refused: `${REFUSED} is missing or already used` };
  // Peek: only the holder of the token may consume the file.
  const peek = parse(readPlain(file));
  if (!peek || !digestMatches(peek, token)) return { refused: `${REFUSED} does not match this run` };

  const claimed = path.join(dir, `.${run.id}.${process.pid}.${crypto.randomBytes(8).toString("hex")}.claimed`);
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
  const why = proofRefusal(doc, run, token, now);
  return why ? { refused: why } : { ok: true };
}
