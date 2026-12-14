/**
 * The expected memory of an environment, from the measured reading page (docs/evidence/environment-baseline-reading.md
 * § 0.4 Weight): one environment with built assets and without the queue worker, plus an own dev server for each one
 * that runs in `watch`. A rough number for a start dialog, never a promise; tests/weight.test.ts keeps it tied to the page.
 */

/** One environment, built assets, without the queue worker: ≈ 0.31 GiB. */
export const BASELINE_MIB = 317;
/** The web dev server after a compile: 803 MiB. */
export const DEV_SERVER_MIB = 803;

/** The API queue worker (Horizon, local profile): 1.70 GiB, the only switched part the page measured. */
export const WORKER_MIB = Math.round(1.7 * 1024);

export interface Weight {
  memoryMiB: number;
}

const of = (watching: number): Weight => ({ memoryMiB: BASELINE_MIB + watching * DEV_SERVER_MIB });

/** From a record's switches (name → state): every state `watch` is a dev server. */
export function weightOfSwitches(switches: Readonly<Record<string, string>>): number {
  return of(Object.values(switches).filter((v) => v === "watch").length).memoryMiB;
}

/** From a plan's switch rows. */
export function weightOfPlan(rows: readonly { kind: string; value: string }[]): number {
  return of(rows.filter((r) => r.kind === "dev" && r.value === "watch").length).memoryMiB;
}

export const weightView = (memoryMiB: number): Weight => ({ memoryMiB });

export interface WeightPart {
  switch: string;
  value: string;
  memoryMiB: number;
  /** measured: a number from the reading page; fallback: a part the page did not measure, at the flat number. */
  source: "measured" | "fallback";
}

/**
 * The estimate from a selection (road-to-an-environment-that-says-what-it-runs 3.4): the baseline plus each selected
 * part's measured weight — a dev server that watches, a switched part that is on (measured as the queue worker), and
 * an own stack, which the page did not measure and so counts at the flat number. Off, built and shared add nothing.
 */
export function estimateOfSwitches(switches: Readonly<Record<string, string>>): { memoryMiB: number; parts: WeightPart[] } {
  const parts: WeightPart[] = [];
  for (const [name, value] of Object.entries(switches)) {
    if (value === "watch") parts.push({ switch: name, value, memoryMiB: DEV_SERVER_MIB, source: "measured" });
    else if (value === "on") parts.push({ switch: name, value, memoryMiB: WORKER_MIB, source: "measured" });
    else if (value === "own") parts.push({ switch: name, value, memoryMiB: BASELINE_MIB, source: "fallback" });
  }
  return { memoryMiB: parts.reduce((n, p) => n + p.memoryMiB, BASELINE_MIB), parts };
}
