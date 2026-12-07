/**
 * What each ACP agent said it can do when it last answered `initialize`, so
 * `agents --json` can carry it without starting the agent. An agent that never
 * answered has no record: the readout says null, never a guess from its name.
 *
 * File: `<ROOT>/acp-capabilities.json` = `{ v: 1, agents: { <agent>: { <key>: boolean } } }`.
 */

import * as fs from "node:fs";
import * as path from "node:path";

import { ROOT, ensureRoot } from "./profiles.js";
import { parseProviderCapabilities, type ProviderCapabilities } from "./protocol/provider-capabilities.js";

export const ACP_CAPABILITIES_FILE = path.join(ROOT, "acp-capabilities.json");
const AGENT_ID = /^[a-z0-9][a-z0-9-]{0,31}$/;

export function readAcpCapabilities(file: string = ACP_CAPABILITIES_FILE): Record<string, ProviderCapabilities> {
  try {
    const raw = JSON.parse(fs.readFileSync(file, "utf8")) as { agents?: unknown };
    const agents = raw && typeof raw.agents === "object" && raw.agents && !Array.isArray(raw.agents) ? (raw.agents as Record<string, unknown>) : {};
    const out: Record<string, ProviderCapabilities> = {};
    for (const [agent, v] of Object.entries(agents)) {
      const caps = AGENT_ID.test(agent) ? parseProviderCapabilities(v) : null;
      if (caps) out[agent] = caps;
    }
    return out;
  } catch {
    return {};
  }
}

/** Replaces `agent`'s record. Never throws: recording must not end a chat. */
export function recordAcpCapabilities(agent: string, caps: ProviderCapabilities, file: string = ACP_CAPABILITIES_FILE): void {
  if (!AGENT_ID.test(agent)) return;
  const all = { ...readAcpCapabilities(file), [agent]: caps };
  try {
    if (file === ACP_CAPABILITIES_FILE) ensureRoot();
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ v: 1, agents: all }, null, 2) + "\n", { mode: 0o600 });
    fs.renameSync(tmp, file);
  } catch {
    /* a full disk or a read-only root: the readout stays at what it knew */
  }
}
