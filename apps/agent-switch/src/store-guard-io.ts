// The file access of the store guard (src/store-guard.ts), kept per product so
// the guard itself stays the same file in Agent Switch and Agent Nexus. Here it
// is plain `fs` by path, as the guard always wrote; Agent Nexus confines every
// folder below the state root (its store-guard-io.ts).
import * as fs from "node:fs";
import * as path from "node:path";

const PRODUCT = "agent-switch";

const root = (): string => process.env.AGENT_SWITCH_HOME ?? path.join(process.env.HOME ?? process.env.USERPROFILE ?? ".", ".agent-switch");
export const guardDir = (): string => path.join(root(), "guard");
// Both products share the root; each holds and replays only its own entries.
export const quarantineDir = (): string => path.join(guardDir(), "quarantine", PRODUCT);

const hitsFile = (): string => path.join(guardDir(), "hits.json");
/** A held file is read whole and never grows past this: a write that would take it past is not held. */
const HELD_MAX = 256 * 1024 * 1024;

/** The hits counter's text; null when there is none. */
export function readHitsText(): string | null {
  try {
    return fs.readFileSync(hitsFile(), "utf8");
  } catch {
    return null;
  }
}

/** Replaces the hits counter (0600 when new). Throws when it cannot be written. */
export function writeHitsText(text: string): void {
  fs.mkdirSync(guardDir(), { recursive: true, mode: 0o700 });
  fs.writeFileSync(hitsFile(), text, { mode: 0o600 });
}

/** Appends one line to a held file (0600 when new). Throws when there is nowhere to hold it, or when the line would take the file past what a re-arm reads. */
export function appendHeld(name: string, line: string): void {
  fs.mkdirSync(quarantineDir(), { recursive: true, mode: 0o700 });
  const file = path.join(quarantineDir(), name);
  let size = 0;
  try {
    size = fs.statSync(file).size;
  } catch {
    /* new file */
  }
  if (size + Buffer.byteLength(line) > HELD_MAX) throw new Error(`${file} is full (${HELD_MAX} bytes); nothing more is held in it`);
  fs.appendFileSync(file, line, { mode: 0o600 });
}

/** The names in the quarantine folder; none when it is missing. */
export function listHeld(): string[] {
  try {
    return fs.readdirSync(quarantineDir());
  } catch {
    return [];
  }
}

/** A held file's text; null when it cannot be read (past the limit included). */
export function readHeld(name: string): string | null {
  try {
    const file = path.join(quarantineDir(), name);
    if (fs.statSync(file).size > HELD_MAX) return null;
    return fs.readFileSync(file, "utf8");
  } catch {
    return null;
  }
}

/** Whether `readHeld` can take the file whole: a file within the limit that opens for reading. Nothing is read. */
export function heldReadable(name: string): boolean {
  try {
    const file = path.join(quarantineDir(), name);
    const st = fs.statSync(file);
    if (!st.isFile() || st.size > HELD_MAX) return false;
    fs.closeSync(fs.openSync(file, "r"));
    return true;
  } catch {
    return false;
  }
}

/** Renames a held file to `draining` before it is read; false when that fails. */
export function claimHeld(name: string, draining: string): boolean {
  try {
    fs.renameSync(path.join(quarantineDir(), name), path.join(quarantineDir(), draining));
    return true;
  } catch {
    return false;
  }
}

/** Removes a drained file. */
export function removeHeld(name: string): void {
  fs.rmSync(path.join(quarantineDir(), name), { force: true });
}
