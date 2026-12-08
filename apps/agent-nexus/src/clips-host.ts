// The clip store's host side: the only place that hands SQLite to src/clips/,
// which stays free of the rest of Nexus (docs/contracts/clips.md).
import * as os from "node:os";
import * as path from "node:path";

import { type ClipStore, type OpenOptions, openClipStore } from "./clips/store.js";
import { openDriverSync } from "./store/driver.js";

/**
 * Same root as profiles.ts's ROOT: $AGENT_SWITCH_HOME, else ~/.agent-switch
 * with os.homedir(). Read on every call so a changed $AGENT_SWITCH_HOME applies.
 */
export const clipsDir = (): string => path.join(process.env.AGENT_SWITCH_HOME ?? path.join(os.homedir(), ".agent-switch"), "clips");

/** `create: false` refuses ("off") instead of creating a missing folder; an add opens with it. */
export function openClips(opts: Omit<Partial<OpenOptions>, "dir" | "open"> = {}): ClipStore {
  return openClipStore({ ...opts, dir: clipsDir(), open: openDriverSync });
}
