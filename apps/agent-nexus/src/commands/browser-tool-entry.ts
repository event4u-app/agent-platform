/**
 * `agent-nexus browser tool-entry <account> [--leg public|signed-in] [--tool ID] [--json]`
 * — the start entry of a host's browser tool for the account (roadmap
 * road-to-a-browser-the-agent-enters-by-its-own-door, 3.1). It writes nothing:
 * the entry is printed, for a host without a per-session MCP flag (Codex,
 * Antigravity) to take by hand.
 *
 * `agent-nexus browser tool-entry --public-leg [off|<tool>|status] [--json]` —
 * the setting `browser.publicLeg` (3.2): which tool a hosted Claude session
 * started by Nexus gets on the public leg. Default off; no tool is a default
 * (owner decision BQ8 is open).
 */

import * as path from "node:path";

import { BROWSER_TOOLS, mcpConfigJson, toolEntry, type ToolEntryResult } from "../agent-seat-entry.js";
import { PUBLIC_LEG_SETTING, readPublicLeg, writePublicLeg } from "../agent-seat-session.js";
import { die, requireProfile, ROOT } from "../profiles.js";
import type { ProviderId } from "../providers.js";
import { logActivity } from "./shared.js";

type Flags = Record<string, string | boolean>;

const USAGE = "usage: agent-nexus browser tool-entry <account> [--leg public|signed-in] [--tool ID] [--json] | tool-entry --public-leg [off|<tool>|status] [--json]";

/** Stands for the hosted session's id; Nexus fills it in at the start. */
export const SESSION_PLACEHOLDER = "SESSION";

export interface ToolEntryRow {
  tool: string;
  result: ToolEntryResult;
}

/** One row per tool asked for (all when none is named). Pure over its inputs. */
export function toolEntryRows(account: string, leg: string, tool: string | undefined, root: string, platform: NodeJS.Platform): ToolEntryRow[] {
  const sessionDir = path.join(root, "host", "browser", SESSION_PLACEHOLDER);
  const ids = tool !== undefined ? [tool] : BROWSER_TOOLS.map((t) => t.id);
  return ids.map((id) => ({ tool: id, result: toolEntry({ tool: id, leg, account, seat: null, sessionDir, platform }) }));
}

export function cmdBrowserToolEntry(providerId: ProviderId, account: string | undefined, flags: Flags): void {
  const json = flags.json === true;
  if ("public-leg" in flags) return publicLeg(flags["public-leg"], json);
  for (const k of ["leg", "tool"]) if (k in flags && typeof flags[k] !== "string") die(USAGE);
  const leg = typeof flags.leg === "string" ? flags.leg : "public";
  const tool = typeof flags.tool === "string" ? flags.tool : undefined;
  const n = requireProfile(providerId, account, "browser tool-entry");
  const rows = toolEntryRows(n, leg, tool, ROOT, process.platform);
  const refused = rows.filter((r) => !r.result.ok);
  if (json) {
    console.log(JSON.stringify({ account: n, leg, sessionPlaceholder: SESSION_PLACEHOLDER, entries: rows.map((r) => ({ tool: r.tool, ...r.result })) }));
    if (refused.length) process.exitCode = 1;
    return;
  }
  if (refused.length === rows.length) {
    const first = refused[0].result;
    die(first.ok ? USAGE : first.refusal.message);
  }
  console.log(`Browser tool entries for ${n}, ${leg} leg. Unverified: no tool has passed the folder, allowlist and evaluation spikes yet.`);
  console.log(`${SESSION_PLACEHOLDER} stands for the session; a hosted Claude session started by Nexus gets its own folder when the setting is on (agent-nexus browser tool-entry --public-leg <tool>).`);
  for (const r of rows) {
    console.log("");
    if (!r.result.ok) {
      console.log(`${r.tool}: refused — ${r.result.refusal.message}`);
      continue;
    }
    const e = r.result.entry;
    console.log(`${r.tool} (pinned ${e.pin}):`);
    console.log(mcpConfigJson(e).trimEnd());
    for (const g of e.gaps) console.log(`  gap: ${g}`);
  }
}

function publicLeg(v: string | boolean | undefined, json: boolean): void {
  const file = path.join(ROOT, PUBLIC_LEG_SETTING);
  if (typeof v === "string" && v.startsWith("-")) die(USAGE);
  if (typeof v === "string" && v !== "status") {
    const next = v === "off" ? null : v;
    try {
      if (readPublicLeg(file) !== next) {
        writePublicLeg(file, next);
        logActivity("settings", null, `browser tool for hosted sessions ${next ?? "off"}`, "user changed it");
      }
    } catch (e) {
      die(`${(e as Error).message} (known: ${BROWSER_TOOLS.map((t) => t.id).join(", ")})`);
    }
  } else if (v !== undefined && v !== true && v !== "status") die(USAGE);
  const tool = readPublicLeg(file);
  if (json) console.log(JSON.stringify({ publicLeg: tool }));
  else console.log(tool ? `Browser tool for hosted Claude sessions: ${tool} (public leg, a temporary folder per session, removed at host end).` : "Browser tool for hosted sessions: OFF.");
}
