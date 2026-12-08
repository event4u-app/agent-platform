/**
 * Who may answer a crowd on a terminal (road-to-a-crowd-that-asks-before-it-
 * arrives 2.4, review amendment H1). The terminal path of `crowd answer --start`
 * and `crowd on` takes the person's typed host as their answer. An agent can
 * type too: the app's embedded terminal (gui/src-tauri/src/pty.rs) runs agents,
 * and any agent with a shell can open a pseudo-terminal. So the terminal path is
 * refused when this process runs below an agent (a `claude`, `codex` or `agy`
 * process among its parents, their npm packages included), inside an Agent Nexus
 * tmux pane, or with an agent's or the app terminal's marker in its environment.
 * Where the process table cannot be read, it is refused too: the person can
 * still answer in their own terminal elsewhere or in the Agent Nexus window.
 *
 * Residual, stated: a same-user process that strips its environment and is
 * re-parented away from every agent (a double fork, `at`, `launchd`) cannot be
 * told apart from the person here.
 */

import { INSIDE_AGENT, isAgentProgram, processFacts, readProcessTable, type HostFacts, type ProcRow } from "./start-mode.js";

/** What the terminal path is decided on; tests pass these, never an env var or flag. */
export interface AnswererFacts {
  /** stdin and stdout are both terminals. */
  tty: boolean;
  env: Record<string, string | undefined>;
  /** The host facts for crowd (agy counts as an agent), or null when the process table cannot be read. */
  host: HostFacts | null;
}

/** Antigravity's CLI and its desktop app. */
const ANTIGRAVITY = /\/Antigravity\.app\//;
const ANTIGRAVITY_BINS = new Set(["agy", "antigravity"]);

/** A `claude`, `codex` or `agy` program (or their packages / Antigravity's app). Pure. */
export function isCrowdAgentProgram(args: string): boolean {
  if (isAgentProgram(args) || ANTIGRAVITY.test(args)) return true;
  const bin = (args.trim().split(/\s+/)[0] ?? "").split("/").pop() ?? "";
  return ANTIGRAVITY_BINS.has(bin.toLowerCase());
}

/** Host facts for crowd from a process table; null stays null (unreadable). The pane needs no name here. Pure. */
export function crowdHostFacts(table: Map<number, ProcRow> | null, self: number): HostFacts | null {
  return table === null ? null : processFacts(table, self, () => null, isCrowdAgentProgram);
}

/** This process's facts, read once when asked. */
export function answererFactsHere(): AnswererFacts {
  return { tty: !!process.stdin.isTTY && !!process.stdout.isTTY, env: process.env, host: crowdHostFacts(readProcessTable(), process.pid) };
}

const ELSEWHERE = "answer in your own terminal or in the Agent Nexus window";

/** Why the terminal path is refused for these facts, or null when the person may type the answer. Pure. */
export function terminalRefusal(f: AnswererFacts): string | null {
  const why = ((): string | null => {
    if (f.host === null) return "the process table cannot be read, so an agent above this terminal cannot be ruled out";
    if (f.host.inPane) return "this terminal is inside an Agent Nexus pane";
    if (f.host.underAgent) return "this terminal runs below an agent (claude, codex or agy)";
    const marker = INSIDE_AGENT.find((k) => typeof f.env[k] === "string" && f.env[k] !== "");
    if (marker) return `this terminal runs below an agent (${marker} is set)`;
    if (f.env.AGENT_SWITCH_ORIGIN === "pty") return "this is the app's own terminal, where agents run";
    return null;
  })();
  return why === null ? null : `the typed answer is refused here: ${why}; ${ELSEWHERE}`;
}
