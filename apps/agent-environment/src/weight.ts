/**
 * The expected memory of an environment, from the measured reading page (docs/evidence/environment-baseline-reading.md
 * § 0.4 Weight): one environment with built assets and without the queue worker, plus an own dev server for each one
 * that runs in `watch`. A rough number for a start dialog, never a promise; tests/weight.test.ts keeps it tied to the page.
 */

/** One environment, built assets, without the queue worker: ≈ 0.31 GiB. */
export const BASELINE_MIB = 317;
/** The web dev server after a compile: 803 MiB. */
export const DEV_SERVER_MIB = 803;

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
