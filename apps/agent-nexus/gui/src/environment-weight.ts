/**
 * The expected memory of an environment before it starts (road-to-environments-started-from-nexus 2.2), from the
 * measured reading page (docs/evidence/environment-baseline-reading.md § 0.4 Weight): one environment with built
 * assets and without the queue worker, plus an own dev server for each one the plan runs in `watch`. A rough number
 * for the start dialog, never a promise; environment-weight.test.ts keeps it tied to the page.
 */

/** One environment, built assets, without the queue worker: ≈ 0.31 GiB. */
export const BASELINE_MIB = 317;
/** The web dev server after a compile: 803 MiB (the contract rounds an own watcher to about 0.8 GiB). */
export const DEV_SERVER_MIB = 803;

export interface WeightPlan {
  switches?: readonly { name?: unknown; kind?: unknown; value?: unknown }[];
}

/** Pure. */
export function estimateWeightMiB(plan: WeightPlan): number {
  const switches = Array.isArray(plan.switches) ? plan.switches : [];
  const watching = switches.filter((s) => s?.kind === "dev" && s.value === "watch").length;
  return BASELINE_MIB + watching * DEV_SERVER_MIB;
}
