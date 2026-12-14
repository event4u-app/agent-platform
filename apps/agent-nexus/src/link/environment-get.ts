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

import type { CollisionReading, FolderEnvironment } from "../environment-session.js";
import { inScope, type Door } from "./door.js";
import type { ReadDeps } from "./read.js";
import { obj, READ, str, type Json, type Tool } from "./tool.js";

export const ENVIRONMENT_START =
  "Starting, stopping, extending or toggling it is Agent Environment's own MCP server (agent-environment mcp serve, run in the session's folder); sharing, removing and a lifetime of never are the person's.";

export function environmentGetTool(read: ReadDeps, environment: (cwd: string) => FolderEnvironment, door: Door, whoami: () => { session: string | null }, collisions?: (cwd: string) => CollisionReading): Tool {
  return {
    name: "environment_get",
    title: "Session environment",
    description:
      "The Agent Environment a session works in: id, state, loopback address and the command that reads its state, or none; installed false without Agent Environment. collisions: true also reads the collision check: a service name another Compose project or a hand-started container answers to on one of its networks (check on, off for the project, or null). No secret, share address or folder. Starting one is agent-environment mcp serve, not Nexus.",
    inputSchema: obj({ session: str("provider/account/sessionId or a session id; omit for this session."), collisions: { type: "boolean", description: "Also read the collision check (one more read-only call); default false." } as Json }),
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
      const out: Record<string, unknown> = { session: s.key, installed: r.kind !== "absent", environment: r.kind === "found" ? { id: r.environment.id, state: r.environment.state, url: r.environment.url, statusCommand: r.environment.statusCommand } : null, start: ENVIRONMENT_START };
      if (a.collisions === true) out.collisions = r.kind === "found" ? collisionsOut(collisions, s.cwd) : null;
      return out;
    },
  };
}

/** The collision reading as `environment_get` gives it: engine names only; null when it could not be read. */
function collisionsOut(read: ((cwd: string) => CollisionReading) | undefined, cwd: string): { check: "on" | "off" | null; found: { alias: string; network: string; projects: string[]; services: string[] }[] } | null {
  if (!read) return null;
  let r: CollisionReading;
  try {
    r = read(cwd);
  } catch {
    return null;
  }
  if (r.kind !== "read") return null;
  return { check: r.check, found: r.collisions.map((c) => ({ alias: c.alias, network: c.network, projects: [...c.projects], services: [...c.services] })) };
}
