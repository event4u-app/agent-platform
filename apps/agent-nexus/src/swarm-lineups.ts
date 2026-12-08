/**
 * Saved line-ups for a compete swarm (road-to-a-swarm-judged-by-its-work 6.3):
 * a name, the shape, the members (tool, model, effort) and the comparison
 * mode — what the person would otherwise pick again each time. No prompt, no
 * role, no account, no folder: the parser drops every other key, on read and
 * on write, so a line-up cannot carry a task. The one free text is the name:
 * owner-typed, one line, at most {@link LINEUP_NAME_MAX} characters, and a
 * credential in it refuses the write (privacy 2.2).
 */

import * as fs from "node:fs";
import * as path from "node:path";

import { withFileLockSync } from "./locks.js";
import { ROOT, ensureRoot } from "./profiles.js";
import { isProviderId } from "./providers.js";
import { refuseSecretsIn, cleanJson } from "./store-guard.js";
import { PLAIN_CHOICE } from "./choice-token.js";
import { checkMemberTokens, type SwarmMember } from "./swarm-plan.js";
import { EVALUATION_MODES } from "./swarm-modes.js";
import type { EvaluationMode } from "./swarms.js";

export const LINEUPS_FILE = path.join(ROOT, "swarm-lineups.json");
export const LINEUPS_SCHEMA = 1;
export const LINEUP_NAME_MAX = 40;
/** A line-up has the members of a swarm, so at most as many. */
const MEMBERS_MAX = 12;

export interface Lineup {
  name: string;
  shape: "compete";
  members: SwarmMember[];
  mode: EvaluationMode;
}

/** The name as stored, or why it is refused. */
export function lineupName(v: unknown): string {
  const name = typeof v === "string" ? v.trim() : "";
  if (!name) throw new Error("a line-up needs a name");
  // `swarm lineup remove -x` would read the name as a flag, so such a line-up could never be removed.
  if (name.startsWith("-")) throw new Error("a line-up name cannot start with a dash");
  if (/[\r\n]/.test(name)) throw new Error("a line-up name is one line");
  // The app's allowlist takes no control character in a name, so such a line-up could not be removed from it.
  if (/[\x00-\x1f\x7f]/.test(name)) throw new Error("a line-up name holds no tab or other control character");
  if ([...name].length > LINEUP_NAME_MAX) throw new Error(`a line-up name is at most ${LINEUP_NAME_MAX} characters`);
  return name;
}

function memberOf(v: any): SwarmMember | null {
  if (!v || typeof v !== "object" || !isProviderId(v.tool) || (v.tool !== "claude" && v.tool !== "codex")) return null;
  const model = typeof v.model === "string" ? v.model : "";
  const effort = typeof v.effort === "string" ? v.effort : "";
  // A model or thinking level that is no token may be free text: the member, and so the line-up, is dropped.
  if ((model !== "" && !PLAIN_CHOICE.test(model)) || (effort !== "" && !PLAIN_CHOICE.test(effort))) return null;
  return { tool: v.tool, model, effort };
}

function lineupOf(v: any): Lineup | null {
  if (!v || typeof v !== "object" || v.shape !== "compete" || !EVALUATION_MODES.includes(v.mode)) return null;
  let name: string;
  try {
    name = lineupName(v.name);
  } catch {
    return null;
  }
  const members = (Array.isArray(v.members) ? v.members : []).map(memberOf);
  if (members.length === 0 || members.length > MEMBERS_MAX || members.some((m: SwarmMember | null) => m === null)) return null;
  return { name, shape: "compete", members: members as SwarmMember[], mode: v.mode };
}

/** Every saved line-up, in the order saved; a missing or broken file reads as none. */
export function readLineups(file: string = LINEUPS_FILE): Lineup[] {
  try {
    const raw = JSON.parse(fs.readFileSync(file, "utf8"));
    if (!Array.isArray(raw?.lineups)) return [];
    return raw.lineups.map(lineupOf).filter((l: Lineup | null): l is Lineup => l !== null);
  } catch {
    return [];
  }
}

/** A store file that exists but could not be read: nothing is written over it (as swarms 1.4). */
export class LineupsStoreUnreadable extends Error {
  constructor(readonly file: string, code: string) {
    super(`swarm-lineups: ${file} could not be read (${code}), so nothing was written over it; fix its permissions or move it away`);
    this.name = "LineupsStoreUnreadable";
  }
}

/** A write the guard held because it was not working: nothing was saved. */
export class LineupsNotSaved extends Error {
  constructor() {
    super("swarm-lineups: the credential check is not working, so nothing was saved");
    this.name = "LineupsNotSaved";
  }
}

function readForWrite(file: string): Lineup[] {
  let text: string;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code ?? "unknown error";
    if (code === "ENOENT") return [];
    throw new LineupsStoreUnreadable(file, code);
  }
  try {
    if (Array.isArray(JSON.parse(text)?.lineups)) return readLineups(file);
  } catch {
    // Not JSON: kept aside below.
  }
  fs.renameSync(file, `${file}.broken-${new Date().toISOString().replace(/[:.]/g, "-")}`);
  return [];
}

function write(lineups: Lineup[], file: string): void {
  const doc = cleanJson("swarm-lineups", { schema: LINEUPS_SCHEMA, lineups });
  if (doc === null) throw new LineupsNotSaved();
  if (file === LINEUPS_FILE) ensureRoot();
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(doc, null, 2) + "\n", { mode: 0o600 });
  fs.renameSync(tmp, file);
}

/** Saves a line-up; one of the same name is replaced in place. Anything but the four fields is dropped. */
export function saveLineup(l: Lineup, file: string = LINEUPS_FILE): Lineup {
  const name = lineupName(l.name);
  if (!EVALUATION_MODES.includes(l.mode)) throw new Error("--mode is council, arena or panel");
  if (!Array.isArray(l.members) || l.members.length === 0) throw new Error("a line-up needs at least one member");
  for (const m of l.members) checkMemberTokens({ model: typeof m?.model === "string" ? m.model : "", effort: typeof m?.effort === "string" ? m.effort : "" }, "a line-up");
  const clean = lineupOf({ name, shape: "compete", members: l.members, mode: l.mode });
  if (!clean) throw new Error("a line-up needs at least one member, each a claude or codex tool");
  // The owner typed the name: a credential in it refuses the write.
  refuseSecretsIn("swarm-lineups", clean);
  return withFileLockSync(file, () => {
    const all = readForWrite(file);
    const i = all.findIndex((x) => x.name === clean.name);
    if (i < 0) all.push(clean);
    else all[i] = clean;
    write(all, file);
    return clean;
  });
}

export function removeLineup(name: string, file: string = LINEUPS_FILE): boolean {
  return withFileLockSync(file, () => {
    const all = readForWrite(file);
    const next = all.filter((x) => x.name !== name.trim());
    if (next.length === all.length) return false;
    write(next, file);
    return true;
  });
}
