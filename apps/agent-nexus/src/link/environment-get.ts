/**
 * `environment_get` (road-to-environments-started-from-nexus 5.2): which Agent Environment a session works in, read
 * through the catalog only (docs/contracts/mcp.md § Catalog and proposals). The answer is what
 * src/environment-session.ts lets out — id, state, loopback address, status command — and never a secret name, a
 * share or bind address, a database or a folder.
 *
 * Nexus only names it. Starting, stopping, extending or toggling an environment is Agent Environment's own MCP
 * server (its contract § Agents: `mcp serve`); sharing, removing and a lifetime of never are a person's. So no
 * acting environment tool exists here.
 */

import type { FolderEnvironment } from "../environment-session.js";
import { inScope, type Door } from "./door.js";
import type { ReadDeps } from "./read.js";
import { obj, READ, str, type Tool } from "./tool.js";

export const ENVIRONMENT_START =
  "Starting, stopping, extending or toggling it is Agent Environment's own MCP server (agent-environment mcp serve, run in the session's folder); sharing, removing and a lifetime of never are the person's.";

export function environmentGetTool(read: ReadDeps, environment: (cwd: string) => FolderEnvironment, door: Door, whoami: () => { session: string | null }): Tool {
  return {
    name: "environment_get",
    title: "Session environment",
    description:
      "The Agent Environment a session works in: id, state, loopback address and the command that reads its state, or none; installed false without Agent Environment. No secret, share address or folder. Starting one is agent-environment mcp serve, not Nexus.",
    inputSchema: obj({ session: str("provider/account/sessionId or a session id; omit for this session.") }),
    tier: 0,
    group: "sessions",
    annotations: READ,
    call: (a) => {
      const ref = typeof a.session === "string" && a.session ? a.session : whoami().session;
      if (!ref) throw new Error("this session is unknown — pass session");
      const s = read.session(ref);
      // Outside the scope or without a known folder it answers like an unknown session: the scope does not tell what lies beyond it.
      if (!s || !s.cwd || !inScope(door.scope, s.cwd)) throw new Error(`no session ${ref}`);
      let r: FolderEnvironment;
      try {
        r = environment(s.cwd);
      } catch {
        r = { kind: "unavailable", reason: "failed" }; // never a thrown message: it could carry the product's output
      }
      if (r.kind === "unavailable") throw new Error(`Agent Environment could not be read (${r.reason})`);
      return { session: s.key, installed: r.kind !== "absent", environment: r.kind === "found" ? { id: r.environment.id, state: r.environment.state, url: r.environment.url, statusCommand: r.environment.statusCommand } : null, start: ENVIRONMENT_START };
    },
  };
}
