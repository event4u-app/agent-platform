/**
 * The tool's own flags for a start's reach (road-to-projects-that-know-their-repositories
 * J6, after probe 0.2): `--add-dir <folder>` once per reached folder beyond the one the
 * tool runs in, for a tool whose capability record says `addDir`; nothing for any other
 * (Codex reaches its start checkout only). Read from the capability record, never from a
 * provider name. Pure.
 */

import * as path from "node:path";

import { PROVIDER_CAPABILITIES } from "./protocol/provider-capabilities.js";

const key = (p: string) => (process.platform === "win32" ? path.resolve(p).toLowerCase() : path.resolve(p));

/** The folders a command line already names after `--add-dir` (either form). */
function given(args: readonly string[]): Set<string> {
  const out = new Set<string>();
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a === "--") break;
    if (a === "--add-dir" && args[i + 1] !== undefined) out.add(key(args[++i]!));
    else if (a.startsWith("--add-dir=")) out.add(key(a.slice("--add-dir=".length)));
  }
  return out;
}

/** Whether the tool takes added folders: its capability record's `addDir`. */
export function takesAddDir(providerId: string): boolean {
  return (PROVIDER_CAPABILITIES as Record<string, { addDir: boolean } | undefined>)[providerId]?.addDir === true;
}

/**
 * `--add-dir` pairs for `reach` without `startCwd`, each folder once, leaving out a folder
 * `already` (the rest of the command line) names; [] when the tool cannot take them.
 */
export function reachArgs(providerId: string, reach: readonly string[], startCwd: string, already: readonly string[] = []): string[] {
  if (!takesAddDir(providerId)) return [];
  const seen = given(already);
  seen.add(key(startCwd));
  const out: string[] = [];
  for (const dir of reach) {
    if (!path.isAbsolute(dir) || seen.has(key(dir))) continue;
    seen.add(key(dir));
    out.push("--add-dir", dir);
  }
  return out;
}
