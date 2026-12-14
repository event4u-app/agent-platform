/**
 * The catalog group (S-D11; docs/contracts/mcp.md § Catalog): `nexus_find`
 * and `nexus_read` reach every read verb through two tools, so the main tool
 * list stays inside its budget; `nexus_propose` and `proposal_get` carry
 * proposals (src/link/proposals.ts).
 *
 * `nexus_read` dispatches from a table built only from tier-0, read-only tools
 * and looked up by the exact name, so a writing tool cannot be reached through
 * it by any spelling. It never widens the door: a verb of a group the server
 * does not serve is refused, and the read tools apply the folder scope themselves.
 */

import { inScope, type Door } from "./door.js";
import { parseProposal, receipt, type ProposalStore } from "./proposals.js";
import { ForeignBudget } from "./foreign.js";
import type { CollisionReading, FolderEnvironment } from "../environment-session.js";
import { environmentGetTool } from "./environment-get.js";
import type { ReadDeps } from "./read.js";
import { obj, READ, str, type Json, type Tool } from "./tool.js";

/** Whether a tool may sit in `nexus_read`'s dispatch table. */
export function isReadEntry(t: Tool): boolean {
  const a = t.annotations;
  return t.tier === 0 && t.listTier === undefined && t.callTier === undefined && a.readOnlyHint === true && a.destructiveHint === false && !t.name.startsWith("nexus_");
}

const oneLine = (d: string): string => {
  const first = d.split(/(?<=\.)\s/)[0].replace(/\s+/g, " ").trim();
  return first.length <= 160 ? first : `${first.slice(0, 159)}…`;
};

export interface CatalogDeps {
  door: Door;
  proposals?: () => ProposalStore;
  mcpStatus?: () => unknown;
  read?: ReadDeps;
  /** The machine-capacity readout (spawn roadmap 3.8); absent: `capacity_status` is not offered. */
  capacity?: () => Promise<unknown>;
  /** The environment of a session's folder (environment roadmap 5.2); absent, or without `read`: `environment_get` is not offered. */
  environment?: (cwd: string) => FolderEnvironment;
  /** The collision check of a session's environment (untouched roadmap 3.3), read by `environment_get` only when asked. */
  environmentCollisions?: (cwd: string) => CollisionReading;
  /** This session, for `environment_get` without a session; absent: it must be named. */
  whoami?: () => { session: string | null };
}

/** The catalog's own tools; `others` are the server's main tools, the source of the dispatch table. */
export function catalogTools(others: Tool[], d: CatalogDeps): Tool[] {
  const own = (t: Omit<Tool, "group" | "tier" | "annotations"> & Partial<Pick<Tool, "tier" | "annotations">>): Tool => ({ tier: 0, annotations: READ, ...t, group: "catalog" });
  const store = (): ProposalStore => {
    if (!d.proposals) throw new Error("proposals are not available on this server");
    return d.proposals();
  };
  const extras: Tool[] = [
    own({
      name: "proposal_get",
      title: "Proposal",
      description: "A proposal's receipt: pending, accepted, declined or expired, and what accepting did.",
      inputSchema: obj({ id: str("From nexus_propose.") }, ["id"]),
      call: (a) => {
        const p = typeof a.id === "string" ? store().get(a.id) : null;
        if (!p) throw new Error(`no proposal ${typeof a.id === "string" ? a.id.slice(0, 32) : "(no id)"}`);
        return receipt(p);
      },
    }),
  ];
  const catalogOnly: Tool[] = d.mcpStatus
    ? [
        own({
          name: "mcp_status",
          title: "MCP status",
          description: "The MCP cap, the switches of servers that called in the last day, and that day's call counts. No arguments or answers.",
          inputSchema: obj(),
          call: () => d.mcpStatus!(),
        }),
      ]
    : [];
  // Machine capacity (spawn roadmap 3.8): read through the catalog only, in the link group; no session text.
  if (d.capacity) {
    const capacity = d.capacity;
    catalogOnly.push({
      ...own({
        name: "capacity_status",
        title: "Machine capacity",
        description:
          "Whether this machine has room for another agent now: verdict go, hold or unknown with a reason code (memory-low, memory-pressure, mac-pressure-warn, load-high, stale, …), the reading it was made from, the 10/15/20 % candidates, whether Agent Nexus holds starts on it and how many starts wait. unknown never holds.",
        inputSchema: obj(),
        call: () => capacity(),
      }),
      group: "link",
    });
  }
  // Projects (3.5): read through the catalog only, in the sessions group; the members' paths and nothing outside them.
  if (d.read?.projects) {
    const projects = d.read.projects;
    catalogOnly.push({
      ...own({
        name: "projects_list",
        title: "Projects",
        description:
          "The stored projects: id, name (marked foreign), pinned, and each member's folder, kind and whether it is the main repository. Archived projects, remotes and settings are left out; with --scope only members inside it.",
        inputSchema: obj(),
        call: () => {
          const b = new ForeignBudget();
          const out: Json[] = [];
          for (const p of projects()) {
            if (p.archived) continue;
            const members = p.members.filter((m) => inScope(d.door.scope, m.path)).map((m) => ({ path: m.path, kind: m.kind, main: m.main }));
            if (!members.length) continue;
            const f = b.row({ name: p.name }, `project:${p.id}`);
            if (!f) break;
            out.push({ id: p.id, name: f.name, pinned: p.pinned, members });
          }
          return { projects: out };
        },
      }),
      group: "sessions",
    });
  }
  // The session's environment (environment roadmap 5.2): read through the catalog only, in the sessions group.
  if (d.environment && d.read) catalogOnly.push(environmentGetTool(d.read, d.environment, d.door, d.whoami ?? (() => ({ session: null })), d.environmentCollisions));
  const entries = [...others, ...extras, ...catalogOnly].filter(isReadEntry);
  const table = new Map(entries.map((t) => [t.name, t]));
  const served = (t: Tool) => t.group === "catalog" || d.door.groups.includes(t.group);
  const verb = (t: Tool) => ({ name: t.name, tier: t.tier, description: oneLine(t.description), inputSchema: t.inputSchema });
  return [
    own({
      name: "nexus_find",
      title: "Find a read verb",
      description: "Search the read verbs nexus_read calls, by words: name, tier, one line, arguments. No words: all.",
      inputSchema: obj({ words: str("Words that must all appear.") }),
      call: (a) => {
        const words = typeof a.words === "string" ? a.words.toLowerCase().split(/\s+/).filter(Boolean) : [];
        const hay = (t: Tool) => `${t.name} ${t.name.replace("_", " ")} ${t.title} ${t.description}`.toLowerCase();
        return { verbs: entries.filter(served).filter((t) => words.every((w) => hay(t).includes(w))).map(verb) };
      },
    }),
    own({
      name: "nexus_read",
      title: "Call a read verb",
      description: "Call a read verb from nexus_find by its exact name with its arguments. Only reads: nothing here changes anything.",
      inputSchema: obj({ name: str("The verb's exact name."), arguments: { type: "object", description: "Its arguments." } }, ["name"]),
      call: (a, client) => {
        if (typeof a.name !== "string" || !a.name) throw new Error(`"name" is required`);
        const t = table.get(a.name);
        if (!t) throw new Error(`${JSON.stringify(a.name.slice(0, 64))} is not a read verb in the catalog (nexus_find lists them)`);
        if (!served(t)) throw new Error(`${t.name} is in group ${t.group}, which this server does not serve (mcp serve --groups).`);
        const args = a.arguments && typeof a.arguments === "object" && !Array.isArray(a.arguments) ? (a.arguments as Json) : {};
        const result = t.call(args, client);
        // A read that answers later (capacity_status takes a reading) is answered once it has.
        return result instanceof Promise ? result.then((r) => ({ name: t.name, result: r })) : { name: t.name, result };
      },
    }),
    own({
      name: "nexus_propose",
      title: "Propose to the person",
      description:
"Ask the person to start a session or send a message. Nothing happens until they accept in Agent Nexus; poll proposal_get.",
      inputSchema: obj(
        {
          kind: str("start or message", { enum: ["start", "message"] }),
          cwd: str("start: absolute folder"),
          account: str("start: provider/name (optional)"),
          prompt: str("start: the first prompt"),
          session: str("message: session key"),
          text: str("message: the text"),
        },
        ["kind"],
      ),
      tier: 1,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      call: (a, client) => {
        const what = parseProposal(a);
        if (what.kind === "start" && !inScope(d.door.scope, what.cwd)) throw new Error(`${what.cwd} is outside this server's scope (--scope)`);
        if (what.kind === "message" && d.read) {
          const s = d.read.session(what.session);
          if (!s) throw new Error(`no session ${what.session}`);
          if (!inScope(d.door.scope, s.cwd)) throw new Error(`${s.key} is outside this server's scope (--scope)`);
        } else if (what.kind === "message" && d.door.scope !== null) {
          throw new Error(`${what.session}: its folder cannot be read here, so it cannot be checked against --scope`);
        }
        return receipt(store().propose({ client, what }));
      },
    }),
    ...extras,
  ];
}
