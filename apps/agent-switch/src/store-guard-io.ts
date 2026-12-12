// The file access of the store guard (src/store-guard.ts), kept per product so
// the guard itself stays the same file in Agent Switch and Agent Nexus. Here
// every folder is a plain part below the state root and every write, read,
// rename and delete goes through `plain-dir.ts` / `plain-read.ts` (shared with
// Agent Nexus through packages/app-support): a symlink or junction on the way is
// refused, never followed (road-to-a-quarantine-kept-inside-its-root 1.2).
import * as fs from "node:fs";
import * as path from "node:path";

import { appendConfined, confineDir, recoverAsides, renameConfined, stillConfined, strandedAside, writeConfined, type ConfinedDir } from "./plain-dir.js";
import { existingConfined, listConfined, readConfinedText, removeConfined } from "./plain-read.js";

const PRODUCT = "agent-switch";

const root = (): string => process.env.AGENT_SWITCH_HOME ?? path.join(process.env.HOME ?? process.env.USERPROFILE ?? ".", ".agent-switch");
export const guardDir = (): string => path.join(root(), "guard");
// Both products share the root; each holds and replays only its own entries.
export const quarantineDir = (): string => path.join(guardDir(), "quarantine", PRODUCT);

const HITS = "hits.json";
const GUARD = ["guard"] as const;
const QUARANTINE = ["guard", "quarantine", PRODUCT] as const;
const linked = (dir: string, realRoot: string) => `${dir} is a symlink or junction; the store guard keeps nothing outside ${realRoot}`;
/** A held file is read whole and never grows past this: a write that would take it past is not held. */
const HELD_MAX = 256 * 1024 * 1024;

/** The quarantine folder as it stands, never created; null when missing or reached through a link. */
const heldDir = (): ConfinedDir | null => existingConfined(root(), QUARANTINE, linked);

/** The hits counter's text; null when there is none or it is reached through a link. */
export function readHitsText(): string | null {
  const c = existingConfined(root(), GUARD, linked);
  return c && readConfinedText(c, HITS);
}

/** Replaces the hits counter (0600). Throws when the folder is a link. */
export function writeHitsText(text: string): void {
  writeConfined(confineDir(root(), GUARD, linked), HITS, text);
}

/**
 * Appends one line to a held file (0600 when new). Throws when there is nowhere to hold it, a link on
 * the way included, and when the line would take the file past what a re-arm reads.
 */
export function appendHeld(name: string, line: string): void {
  const c = confineDir(root(), QUARANTINE, linked);
  if (sizeOf(c, name) + Buffer.byteLength(line) > HELD_MAX) throw new Error(`${path.join(c.dir, name)} is full (${HELD_MAX} bytes); nothing more is held in it`);
  appendConfined(c, name, line);
}

const sizeOf = (c: ConfinedDir, name: string): number => {
  try {
    return fs.lstatSync(path.join(c.dir, name)).size;
  } catch {
    return 0;
  }
};

/** A held file's aside name a stopped claim left behind (see `strandedAside`) maps to the name it had. */
export { strandedAside } from "./plain-dir.js";

/**
 * A stranded aside entry whose file has a second name: another process is putting it back right now (a link
 * made, the aside name not removed yet). The name it goes back under holds the same lines, so it is not read twice.
 * Remaining window: two processes re-arming while a stranded claim is put back can each take one of its names
 * between a listing and a claim and replay its lines twice; a re-arm runs from one process at a time.
 */
export function heldPuttingBack(name: string): boolean {
  const c = heldDir();
  if (!c || strandedAside(name) === null) return false;
  try {
    return fs.lstatSync(path.join(c.dir, name)).nlink > 1;
  } catch {
    return false;
  }
}

/**
 * The names in the quarantine folder; none when it is missing or reached through a link. A claim stopped
 * between its two renames is put back under its name first, a remove stopped there is finished; a claim whose
 * name was taken meanwhile stays under its aside name, listed with the rest.
 */
export function listHeld(): string[] {
  const c = heldDir();
  if (!c) return [];
  recoverAsides(c);
  return listConfined(c);
}

/** A held file's text; null when it cannot be read there (a link, the folder moved, past the limit). */
export function readHeld(name: string): string | null {
  const c = heldDir();
  return c && readConfinedText(c, name, HELD_MAX);
}

/**
 * Whether `readHeld` can take the file whole: a plain file within the limit that opens for reading.
 * Nothing is read; a re-arm asks before it claims the file.
 */
export function heldReadable(name: string): boolean {
  const c = heldDir();
  if (!c || !stillConfined(c)) return false;
  const file = path.join(c.dir, name);
  try {
    const st = fs.lstatSync(file);
    if (!st.isFile() || st.size > HELD_MAX) return false;
    fs.closeSync(fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0)));
    return true;
  } catch {
    return false;
  }
}

/** Renames a held file to `draining` before it is read; false when that cannot happen there. */
export function claimHeld(name: string, draining: string): boolean {
  const c = heldDir();
  if (!c) return false;
  try {
    renameConfined(c, name, draining);
    return true;
  } catch {
    return false;
  }
}

/** Removes a drained file; a folder reached through a link has nothing removed. */
export function removeHeld(name: string): void {
  removeConfined(heldDir(), name);
}
