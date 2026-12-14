// The measurement rules of road-to-two-environments-side-by-side 2.5: what one
// run records, the alternating order of paired runs, and the summary (median
// and maximum per value; never a p95 from ten runs).

/** One environment's start inside a paired run. */
export interface RunRecord {
  profile: string;
  pair: number;
  /** Which environment of the pair started first in this run: the order alternates. */
  order: "a-first" | "b-first";
  env: "a" | "b";
  machine: { os: string; arch: string; cpus: number; memoryBytes: number };
  engine: { version: string; os: string; cpus: number; memoryBytes: number };
  baseLoad: { load1: number; containers: number };
  commits: Record<string, string>;
  images: Record<string, string>;
  dataClass: string;
  cache: "cold" | "warm";
  /** Whether the environment's built images were on the engine before this start. */
  imagesPresent: boolean;
  /** Seconds from `up` to `ready`. The roadmap asks for `verified`, which does not exist yet; named in the record. */
  secondsToReady: number;
  readyMeaning: "ready (verified not yet available)";
  memoryPeakBytes: number;
  diskDeltaBytes: number;
  leftoversAfterRemove: { containers: number; volumes: number; networks: number; images: number };
}

/** The order of pair `i` (0-based): even pairs start A first, odd pairs B first. */
export const orderOf = (i: number): "a-first" | "b-first" => (i % 2 === 0 ? "a-first" : "b-first");

export function median(xs: readonly number[]): number {
  if (!xs.length) return Number.NaN;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? (s[m] as number) : ((s[m - 1] as number) + (s[m] as number)) / 2;
}

export interface Summary {
  profile: string;
  runs: number;
  /** Per value: median and maximum. A percentile is not given: ten runs do not carry one. */
  values: Record<string, { median: number; max: number }>;
  machines: string[];
}

const NUMERIC: readonly (keyof RunRecord)[] = ["secondsToReady", "memoryPeakBytes", "diskDeltaBytes"];

/** Summary per profile; machines are listed, never pooled into one number across machines. */
export function summarize(records: readonly RunRecord[]): Summary[] {
  const byKey = new Map<string, RunRecord[]>();
  for (const r of records) {
    const key = [r.profile, r.machine.os, r.machine.arch, r.machine.cpus, r.machine.memoryBytes, r.engine.version, r.engine.os, r.engine.cpus, r.engine.memoryBytes].join("\u0000");
    byKey.set(key, [...(byKey.get(key) ?? []), r]);
  }
  return [...byKey.values()].map((rs) => {
    const values: Summary["values"] = {};
    for (const k of NUMERIC) {
      const xs = rs.map((r) => r[k] as number);
      values[k] = { median: median(xs), max: Math.max(...xs) };
    }
    const left = rs.map((r) => r.leftoversAfterRemove.containers + r.leftoversAfterRemove.volumes + r.leftoversAfterRemove.networks + r.leftoversAfterRemove.images);
    values.leftoversAfterRemove = { median: median(left), max: Math.max(...left) };
    const m = rs[0] as RunRecord;
    return { profile: m.profile, runs: rs.length, values, machines: [`${m.machine.os}/${m.machine.arch}, ${m.machine.cpus} CPUs; engine ${m.engine.version} (${m.engine.os}), limit ${m.engine.cpus} CPUs / ${m.engine.memoryBytes} bytes`] };
  });
}
