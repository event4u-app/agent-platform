/**
 * The system trash, for `files delete` (R6): never a permanent delete.
 *
 * macOS: a rename into `~/.Trash` (same volume only; Finder's "Put Back" record is
 * not written, the journal is the way back). Linux: the freedesktop trash in
 * `$XDG_DATA_HOME/Trash` with its `.trashinfo` (same volume only). Windows: the
 * Recycle Bin through PowerShell's Microsoft.VisualBasic FileSystem; the bin does
 * not say where the item went, so the journal keeps a pre-image for undo.
 * Anything else, or another volume than the trash's: unavailable, and the delete
 * is refused rather than made permanent.
 */

import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { moveNoReplace, present } from "./prim.js";

export interface Trash {
  /** Why `abs` cannot go to the trash, or null when it can. */
  unavailable(abs: string): string | null;
  /** Where `put` will place `abs`, decided before the move so the journal can record it; null when the system does not say. */
  target(abs: string): string | null;
  /** Moves `abs` to the trash, at `target` when there is one. */
  put(abs: string, target: string | null): void;
  /** The system does not say where an item went: the journal must keep a pre-image. */
  readonly opaque: boolean;
  /** After an undo took `trashPath` back out: drop the trash's own record of it. */
  forget?(trashPath: string, original: string): void;
}

function devOf(p: string): number | null {
  try {
    return fs.statSync(p).dev;
  } catch {
    return null;
  }
}

/** A free name in `dir` for `base`: `base`, `base 2`, `base 3`… keeping the extension; `taken` also rules a name out (its .trashinfo exists). */
export function freeName(dir: string, base: string, taken: (name: string) => boolean = () => false): string {
  const free = (n: string) => !present(path.join(dir, n)) && !taken(n);
  if (free(base)) return base;
  const ext = path.extname(base);
  const stem = ext && ext !== base ? base.slice(0, -ext.length) : base;
  for (let i = 2; ; i++) {
    const n = `${stem} ${i}${ext && ext !== base ? ext : ""}`;
    if (free(n)) return n;
  }
}

const infoText = (abs: string) => `[Trash Info]\nPath=${encodeURI(abs)}\n`;

/** A trash that is a folder on the same volume (macOS `~/.Trash`, the freedesktop trash with `info`, a test's folder). */
export function folderTrash(bin: string, info?: string, dev: (p: string) => number | null = devOf): Trash {
  const infoOf = (name: string) => (info ? path.join(info, `${name}.trashinfo`) : null);
  return {
    opaque: false,
    unavailable(abs) {
      try {
        fs.mkdirSync(bin, { recursive: true, mode: 0o700 });
        if (info) fs.mkdirSync(info, { recursive: true, mode: 0o700 });
      } catch (e) {
        return `the trash folder ${bin} cannot be made: ${(e as Error).message}`;
      }
      const a = dev(path.dirname(abs));
      if (a === null || a !== dev(bin)) return "the item is on another volume than the trash; it is not deleted permanently instead";
      return null;
    },
    target(abs) {
      return path.join(bin, freeName(bin, path.basename(abs), (n) => present(infoOf(n) ?? "\0")));
    },
    put(abs, to) {
      if (!to) throw new Error("a folder trash needs a target");
      const ti = infoOf(path.basename(to));
      // The record first (exclusive: an existing one, even without its payload, is never replaced), then the item.
      if (ti) fs.writeFileSync(ti, `${infoText(abs)}DeletionDate=${new Date().toISOString().slice(0, 19)}\n`, { flag: "wx", mode: 0o600 });
      try {
        moveNoReplace(abs, to);
      } catch (e) {
        if (ti) fs.rmSync(ti, { force: true }); // made just above, by us
        throw e;
      }
    },
    forget(trashPath, original) {
      const ti = infoOf(path.basename(trashPath));
      if (!ti) return;
      // Only the record this service wrote for this item: another one keeps its place.
      try {
        if (fs.readFileSync(ti, "utf8").startsWith(infoText(original))) fs.rmSync(ti);
      } catch {
        /* none */
      }
    },
  };
}

function windowsTrash(): Trash {
  return {
    opaque: true,
    unavailable() {
      const r = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", "Add-Type -AssemblyName Microsoft.VisualBasic; 'ok'"], { encoding: "utf8", timeout: 15_000, windowsHide: true });
      return r.status === 0 && r.stdout.includes("ok") ? null : "the Recycle Bin cannot be reached (PowerShell did not answer)";
    },
    target: () => null,
    put(abs) {
      const isDir = fs.lstatSync(abs).isDirectory();
      // The path goes in through the environment, never into the command text.
      const cmd = `Add-Type -AssemblyName Microsoft.VisualBasic; [Microsoft.VisualBasic.FileIO.FileSystem]::${isDir ? "DeleteDirectory" : "DeleteFile"}($env:NEXUS_TRASH_PATH, 'OnlyErrorDialogs', 'SendToRecycleBin')`;
      const r = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", cmd], { encoding: "utf8", timeout: 60_000, windowsHide: true, env: { ...process.env, NEXUS_TRASH_PATH: abs } });
      if (r.status !== 0 || fs.existsSync(abs)) throw new Error(`the Recycle Bin refused it: ${(r.stderr || r.stdout).trim().split("\n")[0]}`);
    },
  };
}

/** The trash of this system. */
export function systemTrash(): Trash {
  if (process.platform === "darwin") return folderTrash(path.join(os.homedir(), ".Trash"));
  if (process.platform === "win32") return windowsTrash();
  if (process.platform === "linux") {
    const data = process.env.XDG_DATA_HOME || path.join(os.homedir(), ".local", "share");
    return folderTrash(path.join(data, "Trash", "files"), path.join(data, "Trash", "info"));
  }
  return { opaque: false, unavailable: () => `no system trash on ${process.platform}`, target: () => null, put: () => undefined };
}
