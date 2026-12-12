// Opening is a person's act (D11): a lifetime of never, and a removal that
// deletes data, need a caller that is not an agent session. A person here is a
// terminal (stdin and stdout are TTYs) with no agent marker in the environment;
// anything else counts as an agent, so a pipe, a script and every agent host are
// refused. No flag can claim to be a person. Stopping and shortening stay open
// to every caller.
import { refused } from "./errors.js";

/** Variables agent hosts set in the processes they start (the markers Agent Nexus reads too). */
export const AGENT_MARKERS: readonly string[] = ["CLAUDECODE", "CLAUDE_CODE_ENTRYPOINT", "CODEX_THREAD_ID", "CODEX_SANDBOX", "AGENT_SWITCH_HOST_PANE", "AGENT_SWITCH_PARENT_SESSION", "ANTIGRAVITY_AGENT", "GEMINI_CLI"];

export interface Caller {
  person: boolean;
  why: string;
}

export function callerFrom(env: Readonly<Record<string, string | undefined>>, tty: boolean): Caller {
  const marker = AGENT_MARKERS.find((k) => typeof env[k] === "string" && env[k] !== "");
  if (marker) return { person: false, why: `this runs inside an agent session (${marker} is set)` };
  if (!tty) return { person: false, why: "this does not run in a terminal, so it cannot be told from an agent's call" };
  return { person: true, why: "a terminal with no agent marker" };
}

export function requirePerson(c: Caller, what: string): void {
  if (!c.person) throw refused(`${what} is a person's act; ${c.why}. Run it yourself in a terminal.`, { needs: "person" });
}
