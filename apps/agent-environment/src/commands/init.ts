import { propose, writeProposal } from "../init.js";
import type { Ctx } from "./context.js";

export function initCommand(c: Ctx): number {
  const p = propose(c.deps.cwd, c.a.one.get("out"));
  const print = c.a.flags.has("print");
  if (!print) writeProposal(p, c.a.flags.has("force"), c.deps.guard);
  const human = print
    ? p.text
    : `wrote ${p.file}\n${p.undecided.length} thing(s) init could not decide are listed at its end; agent-environment plan shows what it would start\n`;
  return c.emit({ file: p.file, written: !print, project: p.project, read: p.read, undecided: p.undecided, ...(print ? { text: p.text } : {}) }, human);
}
