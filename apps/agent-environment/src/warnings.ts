// Warnings before a clock strikes (roadmap 3.5): one line per running clock
// whose deadline is within the warning lead. Every surface shows them from
// `status --json`; the supervisor sends the operating system's notification
// when no surface is open.
import * as fs from "node:fs";

import { usage } from "./errors.js";
import type { GuardInput } from "./guard.js";
import { type Env, layout, openHome, readJson, writeGuarded } from "./home.js";
import { parseDuration } from "./lifetime.js";
import type { ClockName } from "./manifest.js";
import type { EnvRecord } from "./state.js";

export interface Warning {
  env: string;
  clock: ClockName;
  deadline: string;
  /** Whole minutes left, rounded up. */
  minutes: number;
  message: string;
}

const WHAT: Record<ClockName, string> = { lifetime: "stops", retention: "is removed with its data", share: "stops being shared" };

export function warningsOf(recs: readonly EnvRecord[], now: Date, lead: string): Warning[] {
  const leadMs = parseDuration(lead) ?? 15 * 60_000;
  const out: Warning[] = [];
  for (const rec of recs) {
    for (const clock of ["lifetime", "retention", "share"] as const) {
      const d = rec.clocks[clock].deadline;
      if (d === null) continue;
      if (clock === "share" && !rec.bind.shared) continue;
      const left = Date.parse(d) - now.getTime();
      if (left <= 0 || left > leadMs) continue;
      const minutes = Math.ceil(left / 60_000);
      const extend = clock === "lifetime" ? `; agent-environment lifetime ${rec.id} --extend 1h keeps it` : clock === "retention" ? `; agent-environment start ${rec.id} keeps it` : "";
      out.push({ env: rec.id, clock, deadline: d, minutes, message: `${rec.id} ${WHAT[clock]} in ${minutes} min (${d})${extend}` });
    }
  }
  return out;
}

/** A surface (a window, a tray, a terminal that watches status) counts as open this long after it last read status. */
export const SURFACE_OPEN_MS = 3 * 60_000;
const SURFACE = /^[a-z0-9][a-z0-9-]{0,39}$/;

export function checkSurface(name: string): string {
  if (!SURFACE.test(name)) throw usage("--surface takes a short name: [a-z0-9-], at most 40");
  return name;
}

/** Records that the surface `name` read the warnings at `now` (status --json --surface <name>). */
export function touchSurface(env: Env, name: string, now: Date, guard?: GuardInput): void {
  const home = openHome(env) as string;
  const file = layout(home).surfaces;
  const seen = readJson<Record<string, string>>(file) ?? {};
  for (const [k, v] of Object.entries(seen)) if (now.getTime() - Date.parse(v) > 7 * 86_400_000) delete seen[k];
  seen[name] = now.toISOString();
  writeGuarded("environment.surfaces", file, `${JSON.stringify(seen, null, 2)}\n`, guard);
}

/** The surfaces that read the warnings within SURFACE_OPEN_MS. */
export function openSurfaces(env: Env, now: Date): string[] {
  const home = openHome(env, false);
  if (!home || !fs.existsSync(layout(home).surfaces)) return [];
  const seen = readJson<Record<string, string>>(layout(home).surfaces) ?? {};
  return Object.entries(seen)
    .filter(([, at]) => now.getTime() - Date.parse(at) <= SURFACE_OPEN_MS)
    .map(([k]) => k)
    .sort();
}
