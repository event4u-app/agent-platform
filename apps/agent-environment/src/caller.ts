// Opening is a person's act (D11): a lifetime of never, and a removal that
// deletes data, need a caller that is not an agent session. The rule is Agent
// Nexus's (start-mode.ts), copied here, not imported: a person is a process with
// no agent marker in its environment AND no agent program among its parents. A
// process table that cannot be read counts as an agent (fail closed). There is
// no terminal requirement, so a window started by the person is a person; a
// typed confirmation that needs a terminal (sharing real data) asks for one on
// its own. No flag can claim to be a person. Stopping and shortening stay open
// to every caller.
import { spawnSync } from "node:child_process";
import * as path from "node:path";

import { refused } from "./errors.js";

/** Variables agent hosts set in the processes they start (Agent Nexus's INSIDE_AGENT and the hosts' own), and the one a call forwarded to a machine for an agent carries (machine.ts). */
export const AGENT_MARKERS: readonly string[] = ["CLAUDECODE", "CLAUDE_CODE_ENTRYPOINT", "CODEX_THREAD_ID", "CODEX_SANDBOX", "AGENT_SWITCH_HOST_PANE", "AGENT_SWITCH_PARENT_SESSION", "ANTIGRAVITY_AGENT", "GEMINI_CLI", "AGENT_ENVIRONMENT_FORWARDED_FOR_AGENT"];

export interface Caller {
  person: boolean;
  why: string;
}

/** A process table row: parent pid and command line. */
export interface ProcRow {
  ppid: number;
  args: string;
}

/** What the parents of this process say: an agent program among them (named), or none. Null: the table could not be read. */
export type Ancestry = { agent: string | null } | null;

const AGENT_PACKAGE = /\/@anthropic-ai\/claude-code\/|\/@openai\/codex\//;

/** A `claude` or `codex` program, or either one's npm package (Agent Nexus's isAgentProgram). Pure. */
export function isAgentProgram(args: string): boolean {
  const bin = path.basename(args.trim().split(/\s+/)[0] ?? "");
  return bin === "claude" || bin === "codex" || AGENT_PACKAGE.test(args);
}

/** `ps -o pid=,ppid=,args=` output as a table. Pure. */
export function parsePs(out: string): Map<number, ProcRow> {
  const table = new Map<number, ProcRow>();
  for (const line of out.split("\n")) {
    const m = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line);
    if (m) table.set(Number(m[1]), { ppid: Number(m[2]), args: m[3] as string });
  }
  return table;
}

/** Walks `self`'s parents and names the first agent program among them. Pure. */
export function ancestryOf(table: Map<number, ProcRow>, self: number): { agent: string | null } {
  const seen = new Set<number>([self]);
  let pid = table.get(self)?.ppid;
  while (pid !== undefined && pid > 1 && !seen.has(pid) && seen.size < 256) {
    seen.add(pid);
    const row = table.get(pid);
    if (!row) break;
    if (isAgentProgram(row.args)) return { agent: /\/@openai\/codex\//.test(row.args) ? "codex" : /\/@anthropic-ai\/claude-code\//.test(row.args) ? "claude" : path.basename(row.args.trim().split(/\s+/)[0] ?? "") };
    pid = row.ppid;
  }
  return { agent: null };
}

/** The process table, or null where it cannot be read (Windows, no `ps`). */
export function readProcessTable(platform: NodeJS.Platform = process.platform): Map<number, ProcRow> | null {
  if (platform === "win32") return null;
  // Absolute paths first: a caller's PATH must not hide the process table.
  for (const ps of ["/bin/ps", "/usr/bin/ps", "ps"]) {
    try {
      const r = spawnSync(ps, ["-ax", "-o", "pid=,ppid=,args="], { encoding: "utf8", maxBuffer: 64 << 20 });
      if (r.error || r.status !== 0 || typeof r.stdout !== "string") continue;
      const table = parsePs(r.stdout);
      if (table.size) return table;
    } catch {
      // the next one
    }
  }
  return null;
}

/** This process's ancestry, or null when the process table cannot be read. */
export function readAncestry(platform: NodeJS.Platform = process.platform, self: number = process.pid): Ancestry {
  const table = readProcessTable(platform);
  return table === null || !table.has(self) ? null : ancestryOf(table, self);
}

export function callerFrom(env: Readonly<Record<string, string | undefined>>, ancestry: Ancestry): Caller {
  const marker = AGENT_MARKERS.find((k) => typeof env[k] === "string" && env[k] !== "");
  if (marker) return { person: false, why: `this runs inside an agent session (${marker} is set)` };
  if (ancestry === null) return { person: false, why: "the process table cannot be read, so an agent among this process's parents cannot be ruled out" };
  if (ancestry.agent) return { person: false, why: `an agent program (${ancestry.agent}) is among this process's parents` };
  return { person: true, why: "no agent marker and no agent program among its parents" };
}

/** A caller decided on first use: the process table is read only by a command that asks. */
export function lazyCaller(decide: () => Caller): Caller {
  let c: Caller | null = null;
  const get = (): Caller => (c ??= decide());
  return {
    get person() {
      return get().person;
    },
    get why() {
      return get().why;
    },
  };
}

export function requirePerson(c: Caller, what: string): void {
  if (!c.person) throw refused(`${what} is a person's act; ${c.why}. Run it yourself, outside an agent session.`, { needs: "person" });
}
