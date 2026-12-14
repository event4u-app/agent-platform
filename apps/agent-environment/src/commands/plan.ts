import * as path from "node:path";

import { checkClockValue } from "../lifetime.js";
import { plan, resolveTarget } from "../environment.js";
import { parseSwitchFlags } from "../selection.js";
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
  const model: Record<string, Record<string, unknown>> = {};
  const networks: Record<string, unknown> = {};
  for (const f of m.compose.files) {
    const data = readYamlSource(path.resolve(composeDir, f))?.data;
    for (const [s, def] of Object.entries((data?.services ?? {}) as Record<string, Record<string, unknown>>)) if (!replaced.has(s)) model[s] = { ...(model[s] ?? {}), ...(def ?? {}) };
    for (const [n, def] of Object.entries((data?.networks ?? {}) as Record<string, unknown>)) networks[n] = { ...((networks[n] as object) ?? {}), ...((def as object) ?? {}) };
  }
  const p = plan(c.env, c.deps, t, forFlag, Object.keys(model).sort(), model, parseSwitchFlags(m, c.a.many.get("switch") ?? []), networks);
  const human = `${p.id}  (writes nothing)
  compose project  ${p.composeProject}${p.slotReserved ? "" : "  (slot not reserved yet)"}
  address          ${p.url}  (127.0.0.1 only)
  services         ${p.services.join(", ")} + ae-gateway
  routes           ${p.routes.map((r) => `${r.path} → ${r.service}:${r.port}`).join(", ")}
${p.parts.map((x) => `  ${x.repository.padEnd(16)} ${x.dir}  (${x.source === "main" ? "main checkout" : x.source === "tree" ? "tree" : "--tree"}${x.role === "dependency" ? ", dependency" : ""})${x.missing ? (x.role === "required" ? `  — no tree ${p.tree}: up refuses` : `  — no tree ${p.tree}: runs from the main checkout`) : ""}`).join("\n")}
${p.databases.map((d) => `  database         ${d.database} from ${d.template} in ${d.server}`).join("\n")}${p.databases.length ? "\n" : ""}  lifetime         ${p.clocks.lifetime.value} (${p.clocks.lifetime.source}), until ${p.clocks.lifetime.deadline ?? "never"}
  retention        ${p.clocks.retention.value} (${p.clocks.retention.source}) after it stops
  data             ${p.dataClass} (${p.dataClassSource})${p.template ? `; template built by ${p.template.build}, keyed by ${p.template.inputs.join(", ")}` : ""}
${p.switches.map((x) => `  switch           ${x.name} ${x.value} (${x.values.join("|")}; ${x.source}: ${x.detail})`).join("\n")}${p.switches.length ? "\n" : ""}${p.leftOut.length ? `  left out         ${p.leftOut.join(", ")}\n` : ""}${p.dependencies.map((d) => `  dependencies     ${d.service}: ${d.manager} into ${d.path} of this environment; downloads in ${d.cache}`).join("\n")}${p.dependencies.length ? "\n" : ""}  mail             ${p.effects.mail}
${p.effects.outbound.length ? `  outbound         ${p.effects.outbound.map((o) => `${o.key} → ${o.to}`).join(", ")}\n` : ""}${p.links.length ? `  probed           ${p.links.map((l) => `${l.from} → ${l.to}`).join(", ")}\n` : ""}${p.files.map((x) => `  file             ${x.service}: ${x.path} ${x.how === "mount" ? `mounted at ${x.target} (rendered in the home, not written into the tree)` : "written into the tree for a host-side tool, only where git ignores it"}\n`).join("")}${p.mounts.map((x) => `  mount            ${x.service}: ${x.target} (rendered in the home, read-only; shadows what is at that path)\n`).join("")}${p.networks.map((n) => `  network          ${n.network}: external in the project and joined only by ${n.services.join(", ")} here; its peers outside the stack are not in this environment\n`).join("")}`;
  return c.emit({ plan: p }, human);
}
