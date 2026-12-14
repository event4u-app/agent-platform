import { capacityBeforeStart } from "../capacity.js";
import { logShadow } from "../capacity-shadow.js";
import { pickId, switchEnv } from "../environment.js";
import { EnvError, EXIT } from "../errors.js";
import { loadManifest } from "../manifest.js";
import { checkSwitchValue, gitChanges, resolveSwitches } from "../selection.js";
import { readState, RUNNING } from "../state.js";
import { estimateOfSwitches } from "../weight.js";
import type { Ctx } from "./context.js";
import { targetOptions } from "./context.js";
import { capacityJson, capacityText } from "./up.js";

const MiB = 1024 ** 2;

/** switch [<env>] <name> <value>: one switch, stack or dev server of an environment. */
export async function switchCommand(c: Ctx): Promise<number> {
  const rest = c.a.positional.slice(1);
  const [given, name, value] = rest.length === 3 ? rest : [undefined, rest[0], rest[1]];
  const id = pickId(c.deps, given, targetOptions(c));
  // More load on a running environment (a dev server that watches, an own stack, a part turned on) is checked like a
  // start (road-to-an-environment-that-says-what-it-runs 3.3): an agent's switch holds, a person's never waits.
  const rec = readState(c.env, id);
  let cap = null;
  if (rec && RUNNING.includes(rec.state) && typeof name === "string" && typeof value === "string" && rec.switches[name] !== value) {
    let valid = true;
    let next: Record<string, string> = { ...rec.switches, [name]: value };
    try {
      const m = loadManifest(rec.manifest);
      checkSwitchValue(m, name, value);
      // The selection the switch will take, computed as switchEnv computes it: another dev server not set by hand is
      // decided again from its tree's changes (read-only here).
      const sources = { ...(rec.switchSources ?? {}), [name]: { source: "hand" as const, detail: "switched by hand" } };
      next = resolveSwitches(m, { values: next, sources }, rec.trees, { [name]: value }, c.deps.changes ?? gitChanges).values;
    } catch {
      valid = false; // switchEnv says what is wrong
    }
    const more = estimateOfSwitches(next).memoryMiB - estimateOfSwitches(rec.switches).memoryMiB;
    if (more > 0 && valid) {
      cap = await capacityBeforeStart(c.env, c.deps.engine, c.deps.now(), { id, estimateBytes: more * MiB });
      logShadow(c.env, cap, { env: id, kind: "switch", person: c.deps.caller.person, at: c.deps.now() }, c.deps.guard);
      if (cap.verdict === "hold" && !c.deps.caller.person) {
        throw new EnvError(EXIT.busy, `${id}: ${name} is not switched to ${value}: ${cap.reasons.join("; ")}. Try again later, or a person switches it (a person's switch never waits)`, { needs: "capacity", capacity: cap });
      }
    }
  }
  const r = await switchEnv(c.env, c.deps, id, name as string, value as string);
  if (cap?.verdict === "hold") c.io.err(`agent-environment: warning: switched by a person although ${cap.reasons.join("; ")}\n`);
  const list = (label: string, xs: string[]): string => (xs.length ? `  ${label}: ${xs.join(", ")}\n` : "");
  const human = r.applied
    ? `${id}: ${r.switch} ${r.was} → ${r.value}\n${list("recreated (their values changed)", r.restarted)}${list("started", r.started)}${list("removed", r.stopped)}${r.restarted.length + r.started.length + r.stopped.length ? "" : "  nothing to restart: no part's values changed\n"}  state ${r.state}\n`
    : `${id}: ${r.switch} ${r.was} → ${r.value}; it does not run (${r.state}), so it takes effect at its next start\n`;
  return c.emit({ ...r, capacity: cap ? capacityJson(cap) : null }, `${human}${cap ? capacityText(cap) : ""}`);
}
