/**
 * Is the `anx` a shell finds first ours? (road-to-one-session-behind-every-door 1.1.)
 * npm refuses to link `anx` over another npm package's bin on its own (EEXIST); what it
 * cannot see is an `anx` from elsewhere — Homebrew, a hand-made script — earlier on
 * PATH, which would silently answer instead of the front door. Run once after install
 * (`postinstall`, warn only, never fails the install) and as a `doctor` row for an
 * install that ran with `--ignore-scripts`.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import type { DoctorCheck } from "./doctor.js";

export interface AnxProbe {
  env: NodeJS.ProcessEnv;
  platform: NodeJS.Platform;
  /** This package's dist/anx.js. */
  own: string;
  exists(p: string): boolean;
  realpath(p: string): string;
  /** The first few KiB of a file: an npm, pnpm or Windows shim names its target in it. */
  head(p: string): string;
}

const norm = (p: string) => p.replace(/\\/g, "/").toLowerCase();

/**
 * The `anx` files of the first PATH folder that has any. On Windows a folder can hold
 * several (npm writes `anx`, `anx.cmd` and `anx.ps1`), and which one runs depends on
 * the shell (cmd.exe follows PATHEXT, PowerShell prefers `.ps1`), so all of them count.
 */
function firstAnxFolder(p: AnxProbe): string[] {
  const win = p.platform === "win32";
  const dirs = (p.env.PATH ?? p.env.Path ?? "").split(win ? ";" : ":").filter(Boolean);
  const exts = win ? [...new Set([...(p.env.PATHEXT ?? ".COM;.EXE;.BAT;.CMD").split(";").filter(Boolean).map((e) => e.toLowerCase()), ".ps1", ""])] : [""];
  // Joined with the platform's own separator, so a Windows path reads as one on any host.
  const join = (d: string, n: string) => (win ? `${d.replace(/[\\/]+$/, "")}\\${n}` : path.posix.join(d, n));
  for (const d of dirs) {
    const here = exts.map((e) => join(d, `anx${e}`)).filter((f) => p.exists(f));
    if (here.length > 0) return here;
  }
  return [];
}

function isOurs(p: AnxProbe, file: string): boolean {
  let real = file;
  try {
    real = p.realpath(file);
  } catch {
    /* a dangling link is not ours */
  }
  if (norm(real) === norm(p.own)) return true;
  let text = "";
  try {
    text = norm(p.head(file));
  } catch {
    return false;
  }
  return text.includes("@event4u/agent-nexus/dist/anx.js");
}

/** The path of an `anx` that comes first on PATH and is not ours, or null. */
export function anxCollision(p: AnxProbe): string | null {
  return firstAnxFolder(p).find((f) => !isOurs(p, f)) ?? null;
}

export function anxOnPathCheck(p: AnxProbe = machineProbe()): DoctorCheck {
  const here = firstAnxFolder(p);
  if (here.length === 0) {
    return { id: "anx-on-path", status: "info", title: "anx is not on PATH", detail: "The short front door is linked by a global npm install; agent-nexus does the same work under its long name." };
  }
  const hit = here.find((f) => !isOurs(p, f));
  if (hit === undefined) return { id: "anx-on-path", status: "ok", title: "anx is Agent Nexus's front door", detail: here[0] };
  return {
    id: "anx-on-path",
    status: "warn",
    title: "Another anx comes first on PATH",
    detail: `${hit} answers to anx before Agent Nexus does, so anx does not reach Agent Nexus.`,
    fix: "Use the long name (agent-nexus run, agent-nexus help), or put npm's global bin folder before that one on PATH.",
  };
}

export function machineProbe(): AnxProbe {
  return {
    env: process.env,
    platform: process.platform,
    own: path.join(path.dirname(fileURLToPath(import.meta.url)), "anx.js"),
    // A regular file only (through a link): a FIFO named anx would block the read below.
    exists: (f) => {
      try {
        return fs.statSync(f).isFile();
      } catch {
        return false;
      }
    },
    realpath: (f) => fs.realpathSync.native(f),
    head: (f) => {
      const fd = fs.openSync(f, "r");
      try {
        const buf = Buffer.alloc(4096);
        return buf.subarray(0, fs.readSync(fd, buf, 0, buf.length, 0)).toString("utf8");
      } finally {
        fs.closeSync(fd);
      }
    },
  };
}

/** package.json `postinstall`: one warning on stderr when another anx answers first; never fails. */
export function postinstall(): void {
  try {
    const other = anxCollision(machineProbe());
    if (other) console.error(`agent-nexus: another anx comes first on PATH (${other}); anx will not reach Agent Nexus there. The long name agent-nexus works the same.`);
  } catch {
    /* an install never fails on this check */
  }
}
