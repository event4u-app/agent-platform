/**
 * The real state behind the read-only account tools (src/link/accounts.ts),
 * kept apart so the tools themselves stay pure and testable. Every function
 * here only reads: `resolveDir` is the resolver of `dir --json` without
 * `cmdDir`'s writing steps (`appendPick`, `syncClaudeProfile`,
 * `checkSingleLoad`), and nothing returns a config dir.
 */

import { resolveDir } from "../commands/routing.js";
import { HOME, ROOT, activeFor, listProfiles } from "../profiles.js";
import type { AccountsDeps } from "./accounts.js";
import { readLimits } from "./ops.js";

export function liveAccountsDeps(): AccountsDeps {
  return {
    limits: (provider) => readLimits(provider),
    active: activeFor,
    names: listProfiles,
    resolve: (provider, exclude) => resolveDir(provider, false, process.cwd(), exclude),
    home: HOME,
    root: ROOT,
  };
}
