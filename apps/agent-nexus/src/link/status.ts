/**
 * `agent-nexus mcp status [--json]` (road-to-one-session-behind-every-door 7.6):
 * the cap, the switches the servers that called recently run with (known only
 * from their audit lines — a server that has had no call yet is not seen), and
 * the counts of the last 24 hours. Reads only.
 */

import { ROOT } from "../profiles.js";
import { auditFile, readAudit, type McpAuditLine } from "./audit.js";
import { DEFAULT_DOOR, mcpSettingsFile, readCap, type Door, type Tier } from "./door.js";

export const RECENT_MS = 24 * 3_600_000;

export interface McpStatus {
  cap: Tier | null;
  capFile: string;
  defaultDoor: Door;
  auditFile: string;
  servers: { pid: number; client: string; door: McpAuditLine["door"]; lastAt: string; running: boolean }[];
  recent: { since: string; calls: number; allowed: number; refused: number; byTool: Record<string, number>; refusedBy: Record<string, number> };
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false; // gone, or not this user's: an MCP server runs as the same user
  }
}

const bump = (m: Record<string, number>, k: string) => {
  m[k] = (m[k] ?? 0) + 1;
};
const sorted = (m: Record<string, number>) => Object.fromEntries(Object.entries(m).sort(([a], [b]) => a.localeCompare(b)));

export function mcpStatus(root: string = ROOT, now: number = Date.now()): McpStatus {
  const since = now - RECENT_MS;
  const recent = readAudit(root).filter((l) => Date.parse(l.at) >= since);
  const byTool: Record<string, number> = {};
  const refusedBy: Record<string, number> = {};
  const servers = new Map<number, McpStatus["servers"][number]>();
  let allowed = 0;
  for (const l of recent) {
    bump(byTool, l.tool);
    if (l.outcome === "allowed") allowed++;
    else bump(refusedBy, l.refusedBy ?? "unknown");
    servers.set(l.pid, { pid: l.pid, client: l.client, door: l.door, lastAt: l.at, running: false });
  }
  for (const s of servers.values()) s.running = alive(s.pid);
  return {
    cap: readCap(root),
    capFile: mcpSettingsFile(root),
    defaultDoor: { ...DEFAULT_DOOR, groups: [...DEFAULT_DOOR.groups] },
    auditFile: auditFile(root),
    servers: [...servers.values()].sort((a, b) => b.lastAt.localeCompare(a.lastAt)),
    recent: { since: new Date(since).toISOString(), calls: recent.length, allowed, refused: recent.length - allowed, byTool: sorted(byTool), refusedBy: sorted(refusedBy) },
  };
}

/** The status for a person. */
export function statusText(s: McpStatus): string {
  const lines = [
    `MCP cap: ${s.cap === null ? "none (each server's --tier applies)" : `tier ${s.cap}`}  ·  change: agent-nexus mcp cap 0|1|2|3|off`,
    `Without switches mcp serve runs at tier ${s.defaultDoor.tier} with the ${s.defaultDoor.groups.join(", ")} group.`,
    `Last 24 h: ${s.recent.calls} calls, ${s.recent.allowed} allowed, ${s.recent.refused} refused.`,
  ];
  for (const v of s.servers) {
    const d = v.door;
    lines.push(`  pid ${v.pid} ${v.running ? "running" : "ended"}  ${v.client}  tier ${d.tier}, ${d.groups.join(",")}${d.readOnly ? ", read-only" : ""}${d.scoped ? ", scoped" : ""}  last call ${v.lastAt}`);
  }
  return lines.join("\n");
}
