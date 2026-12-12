import { pickId, removeEnv, stopEnv } from "../environment.js";
import type { Ctx } from "./context.js";
import { targetOptions } from "./context.js";

export async function stopCommand(c: Ctx): Promise<number> {
  const id = pickId(c.deps, c.a.positional[1], targetOptions(c));
  const r = await stopEnv(c.env, c.deps, id, "stopped by hand");
  return c.emit({ ...r }, `${id} stopped; slot, data and address stay${r.retentionDeadline ? `; removed with its data after ${r.retentionDeadline} unless started again` : ""}\n`);
}

export async function removeCommand(c: Ctx): Promise<number> {
  const id = pickId(c.deps, c.a.positional[1], targetOptions(c));
  const data = c.a.flags.has("data");
  const r = await removeEnv(c.env, c.deps, id, data, c.deps.caller);
  const list = (label: string, xs: string[]): string => (xs.length ? `  ${label}: ${xs.join(", ")}\n` : "");
  const human = `${id} removed${data ? " with its data" : ""}
${list("containers", r.removed.containers)}${list("networks", r.removed.networks)}${list("volumes", r.removed.volumes)}${list("databases", r.removed.databases)}${list("files in trees", r.removed.files)}${r.removed.slot !== null ? `  slot ${r.removed.slot} is free again\n` : ""}${
    data ? "" : `kept: volumes, ${r.kept.databases.length ? `databases ${r.kept.databases.join(", ")}, ` : ""}slot ${r.kept.slot}; agent-environment remove ${id} --data deletes them\n`
  }${r.kept.files.length ? `left in place (edited since they were written): ${r.kept.files.join(", ")}\n` : ""}`;
  return c.emit({ ...r }, human);
}
