import { pickId, resetEnv } from "../environment.js";
import type { Ctx } from "./context.js";
import { targetOptions } from "./context.js";

/** reset [<env>]: the databases become a fresh copy of the template. A person's act. */
export async function resetCommand(c: Ctx): Promise<number> {
  const id = pickId(c.deps, c.a.positional[1], targetOptions(c));
  const r = await resetEnv(c.env, c.deps, id, c.deps.caller);
  const human = `${id} reset${r.template.built ? ` (built the template ${r.template.database} from the seed first)` : ""}\n${r.databases.map((d) => `  ${d.database}: a fresh copy of ${d.from} (${d.copy})\n`).join("")}`;
  return c.emit({ ...r }, human);
}
