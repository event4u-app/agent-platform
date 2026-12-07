/**
 * What the ACP bridge did not understand, counted per agent
 * (road-to-parts-that-say-what-they-can-do 2.2): the `acp:*` and
 * `acp-request:*` kinds that became `unknown` events, so `doctor` can show
 * them and the "ACP v2" trigger of that roadmap can be read.
 *
 * Counts only. A kind is the agent's own word, so a kind that does not look
 * like an identifier is kept as one unreadable mark, never as its text.
 *
 * File: `<ROOT>/acp-unknown.json` = `{ v: 1, agents: { <agent>: { <kind>: count } } }`.
 */

import * as fs from "node:fs";
import * as path from "node:path";

import { ROOT, ensureRoot } from "./profiles.js";

export const ACP_UNKNOWN_FILE = path.join(ROOT, "acp-unknown.json");
const AGENT_ID = /^[a-z0-9][a-z0-9-]{0,31}$/;
const KIND = /^acp(-request)?:[A-Za-z0-9_./-]{1,64}$/;
const MAX_KINDS = 32;
const UNREADABLE = "acp:(unreadable)";
const MORE = "acp:(more)";

export type AcpUnknownCounts = Record<string, Record<string, number>>;

const count = (v: unknown): number => (Number.isInteger(v) && (v as number) > 0 ? (v as number) : 0);

export function readAcpUnknown(file: string = ACP_UNKNOWN_FILE): AcpUnknownCounts {
  try {
    const raw = JSON.parse(fs.readFileSync(file, "utf8")) as { agents?: unknown };
    const agents = raw && typeof raw.agents === "object" && raw.agents && !Array.isArray(raw.agents) ? (raw.agents as Record<string, unknown>) : {};
    const out: AcpUnknownCounts = {};
    for (const [agent, kinds] of Object.entries(agents)) {
      if (!AGENT_ID.test(agent) || !kinds || typeof kinds !== "object" || Array.isArray(kinds)) continue;
      const row: Record<string, number> = {};
      for (const [k, n] of Object.entries(kinds as Record<string, unknown>)) if ((KIND.test(k) || k === UNREADABLE || k === MORE) && count(n)) row[k] = count(n);
      if (Object.keys(row).length) out[agent] = row;
    }
    return out;
  } catch {
    return {};
  }
}

/** Adds one turn's counts for `agent`. Never throws: counting must not end a chat. */
export function recordAcpUnknown(agent: string, seen: Readonly<Record<string, number>>, file: string = ACP_UNKNOWN_FILE): void {
  if (!AGENT_ID.test(agent)) return;
  const all = readAcpUnknown(file);
  const row = { ...(all[agent] ?? {}) };
  let added = false;
  for (const [raw, n] of Object.entries(seen)) {
    if (!raw.startsWith("acp") || !count(n)) continue;
    let k = KIND.test(raw) ? raw : UNREADABLE;
    if (!(k in row) && Object.keys(row).filter((x) => x !== MORE).length >= MAX_KINDS) k = MORE;
    row[k] = (row[k] ?? 0) + count(n);
    added = true;
  }
  if (!added) return;
  all[agent] = row;
  try {
    if (file === ACP_UNKNOWN_FILE) ensureRoot();
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ v: 1, agents: all }, null, 2) + "\n", { mode: 0o600 });
    fs.renameSync(tmp, file);
  } catch {
    /* a full disk or a read-only root: the chat goes on uncounted */
  }
}
