import { sweep } from "../sweep.js";
import type { Ctx } from "./context.js";

export async function sweepCommand(c: Ctx): Promise<number> {
  const r = await sweep(c.env, c.deps, { orphans: true });
  const human = `${r.actions.map((a) => `${a.env}: ${a.action} — ${a.detail}\n`).join("")}${r.orphans?.length ? `not mine (a label without a state here; nothing removed): ${r.orphans.map((o) => `${o.kind} ${o.name}`).join(", ")}\n` : ""}sweep: ${r.actions.length} action(s)\n`;
  return c.emit({ ...r }, human);
}
