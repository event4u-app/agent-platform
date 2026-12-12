import * as path from "node:path";

import { checkClockValue } from "../lifetime.js";
import { plan, resolveTarget } from "../environment.js";
import { readYamlSource } from "../sources.js";
import type { Ctx } from "./context.js";
import { targetOptions } from "./context.js";

export function planCommand(c: Ctx): number {
  const forFlag = c.a.one.get("for");
  if (forFlag !== undefined) checkClockValue(forFlag, "--for");
  const t = resolveTarget(c.deps, targetOptions(c));
  const m = t.manifest;
  const composeDir = m.compose.repository ? (m.repositories[m.compose.repository]?.path as string) : m.dir;
  const replaced = new Set(m.data.databases.map((d) => d.replaces));
  const services = new Set<string>();
  for (const f of m.compose.files) for (const s of Object.keys(readYamlSource(path.resolve(composeDir, f))?.data?.services ?? {})) if (!replaced.has(s)) services.add(s);
  const p = plan(c.env, c.deps, t, forFlag, [...services].sort());
  const human = `${p.id}  (writes nothing)
  compose project  ${p.composeProject}${p.slotReserved ? "" : "  (slot not reserved yet)"}
  address          ${p.url}  (127.0.0.1 only)
  services         ${p.services.join(", ")} + ae-gateway
  routes           ${p.routes.map((r) => `${r.path} → ${r.service}:${r.port}`).join(", ")}
${p.parts.map((x) => `  ${x.repository.padEnd(16)} ${x.dir}  (${x.source === "main" ? "main checkout" : x.source === "tree" ? "tree" : "--tree"})`).join("\n")}
${p.databases.map((d) => `  database         ${d.database} from ${d.template} in ${d.server}`).join("\n")}${p.databases.length ? "\n" : ""}  lifetime         ${p.clocks.lifetime.value} (${p.clocks.lifetime.source}), until ${p.clocks.lifetime.deadline ?? "never"}
  retention        ${p.clocks.retention.value} (${p.clocks.retention.source}) after it stops
${p.links.length ? `  probed           ${p.links.map((l) => `${l.from} → ${l.to}`).join(", ")}\n` : ""}`;
  return c.emit({ plan: p }, human);
}
