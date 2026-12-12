import { pickId, switchEnv } from "../environment.js";
import type { Ctx } from "./context.js";
import { targetOptions } from "./context.js";

/** switch [<env>] <name> <value>: one switch, stack or dev server of an environment. */
export async function switchCommand(c: Ctx): Promise<number> {
  const rest = c.a.positional.slice(1);
  const [given, name, value] = rest.length === 3 ? rest : [undefined, rest[0], rest[1]];
  const id = pickId(c.deps, given, targetOptions(c));
  const r = await switchEnv(c.env, c.deps, id, name as string, value as string);
  const list = (label: string, xs: string[]): string => (xs.length ? `  ${label}: ${xs.join(", ")}\n` : "");
  const human = r.applied
    ? `${id}: ${r.switch} ${r.was} → ${r.value}\n${list("recreated (their values changed)", r.restarted)}${list("started", r.started)}${list("removed", r.stopped)}${r.restarted.length + r.started.length + r.stopped.length ? "" : "  nothing to restart: no part's values changed\n"}  state ${r.state}\n`
    : `${id}: ${r.switch} ${r.was} → ${r.value}; it does not run (${r.state}), so it takes effect at its next start\n`;
  return c.emit({ ...r }, human);
}
