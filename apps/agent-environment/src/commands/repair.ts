import { pickId, repairEnv } from "../environment.js";
import type { Ctx } from "./context.js";
import { targetOptions } from "./context.js";

/** repair [<env>] <service>: one part recreated by name; the others, the data and the volumes stay (two-environments 1.2). */
export async function repairCommand(c: Ctx): Promise<number> {
  const rest = c.a.positional.slice(1);
  const [given, service] = rest.length === 2 ? rest : [undefined, rest[0]];
  const id = pickId(c.deps, given, targetOptions(c));
  const r = await repairEnv(c.env, c.deps, id, service as string);
  const broken = r.links.filter((l) => l.ok === false).map((l) => `${l.from} → ${l.to}`);
  const human = `${id}: recreated ${r.service}; the other parts, the data and the volumes stayed\n  state ${r.state}${r.reason ? ` — ${r.reason}` : ""}\n${broken.length ? `  still broken: ${broken.join(", ")}\n` : ""}`;
  // As switch: the act is done once the part was recreated; the state it left is in the answer.
  return c.emit({ ...r }, human);
}
