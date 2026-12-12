import { allStates, logs, pickId, statusOf } from "../environment.js";
import { usage } from "../errors.js";
import { mustState, type EnvRecord } from "../state.js";
import type { Ctx } from "./context.js";
import { targetOptions } from "./context.js";

const row = (s: EnvRecord): string => `${s.id.padEnd(28)} ${s.state.padEnd(9)} ${s.url.padEnd(26)} ${s.clocks.lifetime.deadline ? `stops ${s.clocks.lifetime.deadline}` : s.clocks.retention.deadline ? `removed after ${s.clocks.retention.deadline}` : "no deadline"}${s.reason ? `  (${s.reason})` : ""}\n`;

export async function statusCommand(c: Ctx): Promise<number> {
  const given = c.a.positional[1];
  if (given === undefined) {
    const all = allStates(c.env);
    return c.emit({ environments: all }, all.length ? all.map(row).join("") : "no environments\n");
  }
  const v = await statusOf(c.env, c.deps, mustState(c.env, given), c.a.flags.has("services"));
  const human = `${row(v)}  tree ${v.tree}, slot ${v.slot}, compose project ${v.composeProject}
${Object.entries(v.trees).map(([k, t]) => `  ${k}: ${t.dir} (${t.source})`).join("\n")}
${v.links.map((l) => `  ${l.from} → ${l.to}: ${l.ok ? "answered" : `broken (${l.detail})`}`).join("\n")}${v.services ? `\n${v.services.map((s) => `  ${s.service}: ${s.state}${s.health ? ` (${s.health})` : ""}`).join("\n")}` : ""}
`;
  return c.emit({ environment: v }, human);
}

export function urlCommand(c: Ctx): number {
  const id = pickId(c.deps, c.a.positional[1], targetOptions(c));
  const s = mustState(c.env, id);
  return c.emit({ env: id, url: s.url, state: s.state, shared: s.bind.shared }, `${s.url}\n`);
}

export async function logsCommand(c: Ctx): Promise<number> {
  const id = pickId(c.deps, c.a.positional[1], targetOptions(c));
  const tailArg = c.a.one.get("tail") ?? "200";
  const tail = Number(tailArg);
  if (!Number.isInteger(tail) || tail < 1 || tail > 100_000) throw usage("--tail takes a number of lines, 1 to 100000");
  const text = await logs(c.env, c.deps, mustState(c.env, id), c.a.positional[2], tail);
  return c.emit({ env: id, service: c.a.positional[2] ?? null, logs: text }, text);
}
