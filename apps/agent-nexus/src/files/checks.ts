/**
 * Approved checks after a move (road-to-a-project-tree-that-keeps-its-references R10, step 4.3).
 *
 * A check that runs project code (autoload dump, type check, tests) runs only as a
 * command the person approved for that root, and only as the exact text approved:
 * a changed character is another command and needs its own approval. Nothing here
 * builds, extends or guesses a command; `runChecks` runs the stored text and
 * nothing else. Results carry the phase (`before` / `after` the move) so
 * `compareChecks` can tell a failure the move caused from one that was there.
 *
 * Store: `<state root>/files-checks.json` (store-manifest row `files-checks`),
 * `{ schema: 1, approved: [{ root, command, approvedAt }] }`, root a real path.
 * Written atomically (temp file renamed over it), mode 0o600; keys and entry
 * members this version does not know are kept. Way out: `files checks revoke`,
 * or deleting the file.
 */

import { spawnSync, type SpawnSyncOptions } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";

import { guardWrite, redactForWrite } from "../vendor/secret-guard/index.js";
import { FileRefused, type RefusalCode } from "./paths.js";

export const checksFile = (stateRoot: string) => path.join(stateRoot, "files-checks.json");
export const MAX_COMMAND = 1000;
export const OUTPUT_CAP = 4096;
const MAX_BUFFER = 16 * 1024 * 1024;

export interface ApprovedCheck {
  root: string;
  command: string;
  approvedAt: string;
}

export type CheckPhase = "before" | "after";

export interface CheckResult {
  root: string;
  command: string;
  phase: CheckPhase;
  ok: boolean;
  exitCode: number | null;
  timedOut: boolean;
  /** The last 4 KB of stdout then stderr, credential values masked. */
  output: string;
}

export type CheckOutcome = "ok" | "broke" | "still-failing" | "fixed" | "after-only";

export type Runner = (
  command: string,
  opts: SpawnSyncOptions,
) => { status: number | null; signal: string | null; stdout: string | Buffer | null; stderr: string | Buffer | null; error?: Error };

const defaultRunner: Runner = (command, opts) => spawnSync(command, opts);

// "bad-command" is this module's own refusal; the shared union in ./paths.ts does not list it yet.
const refuse = (code: RefusalCode, message: string): FileRefused => new FileRefused(code, message);

/** One line of text, 1–1000 characters, not only blanks. Pure. */
export function validCommand(command: unknown): command is string {
  return typeof command === "string" && command.trim() !== "" && command.length <= MAX_COMMAND && !/[\r\n\0]/.test(command);
}

function checkCommand(command: string): void {
  if (!validCommand(command)) {
    throw refuse("bad-command", `a check is one line of 1 to ${MAX_COMMAND} characters (no line breaks, no NUL)`);
  }
}

/** An existing root, as its real path. */
function realRoot(root: string): string {
  if (!path.isAbsolute(root)) throw refuse("bad-root", `the root is an absolute path: ${root}`);
  let real: string;
  try {
    real = fs.realpathSync.native(root);
  } catch {
    throw refuse("bad-root", `no folder at ${root}`);
  }
  if (!fs.statSync(real).isDirectory()) throw refuse("bad-root", `not a folder: ${root}`);
  return real;
}

/** The stored spelling of a root that may be gone (revoke and list still find its entries). */
function rootKey(root: string): string {
  try {
    return fs.realpathSync.native(root);
  } catch {
    return path.resolve(root);
  }
}

type Raw = Record<string, unknown> & { approved: Record<string, unknown>[] };

function readRaw(file: string): Raw {
  let text: string;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return { schema: 1, approved: [] };
    throw e;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw refuse("conflict", `${file} is not readable JSON; fix it or delete it to start over`);
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw refuse("conflict", `${file} is not a checks store; fix it or delete it to start over`);
  }
  const obj = parsed as Record<string, unknown>;
  const approved = Array.isArray(obj.approved) ? obj.approved.filter((e): e is Record<string, unknown> => typeof e === "object" && e !== null && !Array.isArray(e)) : [];
  return { ...obj, approved };
}

function writeRaw(file: string, raw: Raw): void {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ ...raw, schema: 1 }, null, 2) + "\n", { mode: 0o600 });
  fs.renameSync(tmp, file);
}

const asCheck = (e: Record<string, unknown>): ApprovedCheck | null =>
  typeof e.root === "string" && validCommand(e.command)
    ? { root: e.root, command: e.command, approvedAt: typeof e.approvedAt === "string" ? e.approvedAt : "" }
    : null;

/** Approves `command` for `root`, stored verbatim. The same text twice is one entry. */
export function approveCheck(file: string, root: string, command: string): ApprovedCheck {
  checkCommand(command);
  // The text is stored and shown verbatim, so a credential in it is refused, never masked into another command.
  const g = guardWrite("files-checks", command);
  if (!g.ok) throw refuse("secret", `the command carries a credential (${[...new Set(g.findings.map((f) => f.kind))].join(", ")}); pass it through the environment instead`);
  const real = realRoot(root);
  const raw = readRaw(file);
  const have = raw.approved.map(asCheck).find((c) => c && c.root === real && c.command === command);
  if (have) return have;
  const entry: ApprovedCheck = { root: real, command, approvedAt: new Date().toISOString() };
  raw.approved.push({ ...entry });
  writeRaw(file, raw);
  return entry;
}

/** Removes one command of a root, or every command of it; the count removed. */
export function revokeCheck(file: string, root: string, command?: string): number {
  if (!path.isAbsolute(root)) throw refuse("bad-root", `the root is an absolute path: ${root}`);
  const key = rootKey(root);
  const raw = readRaw(file);
  const keep = raw.approved.filter((e) => !(e.root === key && (command === undefined || e.command === command)));
  const removed = raw.approved.length - keep.length;
  if (removed > 0) writeRaw(file, { ...raw, approved: keep });
  return removed;
}

/** The approved commands, of one root or all. */
export function listChecks(file: string, root?: string): ApprovedCheck[] {
  const key = root === undefined ? undefined : rootKey(root);
  return readRaw(file)
    .approved.map(asCheck)
    .filter((c): c is ApprovedCheck => c !== null && (key === undefined || c.root === key));
}

/** The last `cap` bytes of `text`, never starting inside a character. Pure. */
export function tail(text: string, cap = OUTPUT_CAP): string {
  const b = Buffer.from(text, "utf8");
  if (b.length <= cap) return text;
  let i = b.length - cap;
  while (i < b.length && (b[i] & 0xc0) === 0x80) i++;
  return b.subarray(i).toString("utf8");
}

const str = (v: string | Buffer | null): string => (v === null ? "" : typeof v === "string" ? v : v.toString("utf8"));

/**
 * Runs, in each given root, exactly the text stored for that root at this moment (the
 * store is read again before each command, so one revoked meanwhile does not start),
 * through the platform shell, with the root as working folder, stdin closed, a
 * timeout and a capped output. Nothing else runs.
 */
export function runChecks(
  file: string,
  roots: readonly string[],
  opts: { phase: CheckPhase; timeoutMs?: number; runner?: Runner },
): CheckResult[] {
  const timeout = opts.timeoutMs ?? 120000;
  const runner = opts.runner ?? defaultRunner;
  const stored = listChecks(file);
  const out: CheckResult[] = [];
  for (const root of [...new Set(roots.map(realRoot))]) {
    for (const c of stored) {
      if (c.root !== root) continue;
      // Approved at this moment, verbatim: a command revoked while an earlier one ran does not start.
      if (!listChecks(file, root).some((x) => x.command === c.command)) continue;
      const r = runner(c.command, {
        cwd: root,
        shell: true,
        timeout,
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
        maxBuffer: MAX_BUFFER,
      });
      const timedOut = (r.error as NodeJS.ErrnoException | undefined)?.code === "ETIMEDOUT";
      const raw = str(r.stdout) + str(r.stderr) + (r.error && !timedOut ? `\n${r.error.message}` : "");
      const output = tail(redactForWrite("files-checks", raw).text);
      out.push({ root, command: c.command, phase: opts.phase, ok: !timedOut && !r.error && r.status === 0, exitCode: r.status, timedOut, output });
    }
  }
  return out;
}

/** Per (root, command) of `after`: what the move changed. Pure. */
export function compareChecks(before: readonly CheckResult[], after: readonly CheckResult[]): { root: string; command: string; outcome: CheckOutcome }[] {
  const key = (r: CheckResult) => `${r.root}\0${r.command}`;
  const was = new Map(before.map((r) => [key(r), r.ok]));
  return after.map((r) => {
    const b = was.get(key(r));
    const outcome: CheckOutcome = b === undefined ? "after-only" : b ? (r.ok ? "ok" : "broke") : r.ok ? "fixed" : "still-failing";
    return { root: r.root, command: r.command, outcome };
  });
}
