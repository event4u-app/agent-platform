import type { Ctx } from "./context.js";

/** whoami: whether this caller counts as a person (§ Who may open), and why; a window asks it before it offers a person's act. */
export function whoamiCommand(c: Ctx): number {
  const caller = c.deps.caller.person ? "person" : "agent";
  return c.emit({ caller, reason: c.deps.caller.why }, `${caller}: ${c.deps.caller.why}\n`);
}
