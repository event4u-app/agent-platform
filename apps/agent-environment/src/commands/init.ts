import { propose, writeProposal } from "../init.js";
import type { Ctx } from "./context.js";

export function initCommand(c: Ctx): number {
  const p = propose(c.deps.cwd, c.a.one.get("out"), c.env);
  const print = c.a.flags.has("print");
  const w = print ? null : writeProposal(p, c.a.flags.has("force"), c.deps.guard);
  const human = print
    ? p.text
    : `${w?.appended ? "added the environment section to" : "wrote"} ${p.file}\n${p.undecided.length} thing(s) init could not decide are listed at its end; agent-environment plan shows what it would start\n`;
  return c.emit({ file: p.file, written: !print, project: w?.project ?? p.project, read: p.read, undecided: p.undecided, ...(w?.appended ? { appended: true } : {}), ...(print ? { text: p.text } : {}) }, human);
}
