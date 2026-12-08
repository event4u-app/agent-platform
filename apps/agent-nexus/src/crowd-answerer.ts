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
 * The window's path is refused on the same facts (windowRefusal), without the
 * terminal: the app's own call never runs below an agent, an agent's does.
 *
 * Residual, stated: a same-user process that strips its environment and is
 * re-parented away from every agent (a double fork, `at`, `launchd`) cannot be
 * told apart from the person here. For Claude agents the crowd seam
 * (crowd-seam.ts) refuses the tool call that would start one on the crowd's
 * behalf; a script file, encoded text, a Codex or agy session and a profile
 * without Agent Nexus's hooks stay outside it.
 *
 * Two more residuals of the window's check, kept on purpose:
 *  - On Windows the process table cannot be read, so a Codex child that strips
 *    its markers passes windowRefusal (`crowd on --from-window`). Crowd starts are
 *    refused on Windows anyway, and the window is the only way back from
 *    `crowd off` there.
 *  - The window's own CLI call inherits the app's environment: an app started
 *    from a shell that carries CLAUDECODE (or another marker) has its real
 *    confirmation refused. That fails closed; start the app from the desktop.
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

/**
 * Why the window's path (`answer --start --from-window`, `on --from-window`) is
 * refused for these facts, or null. The app's own call never runs below an agent
 * or in its embedded terminal; an agent's call does, so it is refused before the
 * person's proof is touched. A terminal does not matter here. An unreadable
 * process table alone does not refuse: Windows has none, and refusing there would
 * leave `crowd off` without a way back. Pure.
 */
export function windowRefusal(f: AnswererFacts): string | null {
  const why = ((): string | null => {
    if (f.host?.inPane) return "this process runs inside an Agent Nexus pane";
    if (f.host?.underAgent) return "this process runs below an agent (claude, codex or agy)";
    const marker = INSIDE_AGENT.find((k) => typeof f.env[k] === "string" && f.env[k] !== "");
    if (marker) return `this process runs below an agent (${marker} is set)`;
    if (f.env.AGENT_SWITCH_ORIGIN === "pty") return "this is the app's own terminal, where agents run";
    return null;
  })();
  return why === null ? null : `the window's start is refused here: ${why}`;
}
