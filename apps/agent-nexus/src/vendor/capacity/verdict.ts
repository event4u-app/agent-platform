// Generated from packages/capacity by its bin/vendor.mjs. Do not edit; change the package and re-run.
/**
 * The machine verdict (spawn roadmap 1.3, 3.4; docs/contracts/machine-capacity.md):
 * `go`, `hold` or `unknown` for one start of one tier, with a stable reason code
 * and the numbers behind it. Pure: the debounce state comes in and goes out.
 *
 * - `unknown` never holds: no sample, a sample older than 10 s, or one without a
 *   usable signal (memory or pressure; the load average alone is not one).
 * - Any holding signal holds; no usable signal is `unknown`; else `go`.
 * - `interactive` (the person's own start) is never `hold`: it reads `go` with
 *   `wouldHold` set, so a readout can still say the machine is full.
 * - Debounce: a measured signal flips go → hold only on the second holding
 *   sample in a row. Room already promised to admitted starts (reservations)
 *   holds at once — it is accounting, not a noisy measurement.
 * - Hysteresis: once holding on memory, release only at reserve + 3 points.
 */

import type { Sample } from "./sample.js";
import type { CapacitySettings } from "./settings.js";

export const TIERS = ["interactive", "verify", "batch", "background"] as const;
export type Tier = (typeof TIERS)[number];
export const isTier = (v: unknown): v is Tier => typeof v === "string" && (TIERS as readonly string[]).includes(v);

export type VerdictKind = "go" | "hold" | "unknown";

export const REASONS = [
  "ok",
  "hold-pending",
  "memory-low",
  "cgroup-memory",
  "memory-pressure",
  "cpu-pressure",
  "mac-pressure-warn",
  "mac-pressure-critical",
  "load-high",
  "stale",
  "no-reading",
] as const;
export type Reason = (typeof REASONS)[number];

/** A sample older than this is stale: `unknown`. */
export const STALE_MS = 10_000;
/** Percentage points above the reserve at which a memory hold releases. */
export const HYSTERESIS_POINTS = 3;
export const CANDIDATES = { r10: 10, r15: 15, r20: 20 } as const;
export type CandidateId = keyof typeof CANDIDATES;

export interface DebounceState {
  /** The last verdict held (debounced, before the tier). */
  holding: boolean;
  /** That hold was on memory: the release needs the hysteresis margin. */
  memoryHolding: boolean;
  /** Holding samples in a row. */
  streak: number;
  /** The sample the streak last counted; the same sample read again is not a second one. */
  lastSampledAt: number | null;
}

export const FRESH_STATE: DebounceState = Object.freeze({ holding: false, memoryHolding: false, streak: 0, lastSampledAt: null });

export interface VerdictNumbers {
  freeAfterPercent: number | null;
  availableMiB: number | null;
  totalMiB: number | null;
  reservedMiB: number;
  psiMemory: number | null;
  psiCpu: number | null;
  loadPerCore: number | null;
  macPressure: string | null;
}

export interface VerdictResult {
  verdict: VerdictKind;
  reason: Reason;
  /** The machine would hold this start (before the tier lets an interactive one through). */
  wouldHold: boolean;
  candidates: Record<CandidateId, VerdictKind>;
  active: CandidateId;
  numbers: VerdictNumbers;
  state: DebounceState;
}

export interface VerdictOptions {
  now: number;
  state?: DebounceState;
  /** false: the momentary verdict, without the two-sample debounce (a readout). Default true. */
  debounce?: boolean;
}

const MiB = 2 ** 20;
const round = (n: number) => Math.round(n * 10) / 10;

const candidateOf = (pct: number): CandidateId => (`r${pct}` as CandidateId) in CANDIDATES ? (`r${pct}` as CandidateId) : "r15";

/** The non-memory signals that hold, in the order they are named. */
function otherSignals(s: Sample, st: CapacitySettings): Reason[] {
  const out: Reason[] = [];
  const memPsi = s.psi?.memorySome10 ?? null;
  const cpuPsi = s.psi?.cpuSome10 ?? null;
  if (st.psiMemoryHold !== null && memPsi !== null && memPsi >= st.psiMemoryHold) out.push("memory-pressure");
  if (st.macPressureHold !== "off" && s.macPressure !== null) {
    if (s.macPressure === "critical") out.push("mac-pressure-critical");
    else if (s.macPressure === "warn" && st.macPressureHold === "warn") out.push("mac-pressure-warn");
  }
  if (st.psiCpuHold !== null && cpuPsi !== null && cpuPsi >= st.psiCpuHold) out.push("cpu-pressure");
  if (st.loadPerCoreHold !== null && s.load && s.load.perCore >= st.loadPerCoreHold) out.push("load-high");
  return out;
}

/**
 * Whether the sample carries a signal the verdict can use: a memory reading or a
 * pressure reading. The load average alone is not one — it needs no probe, so it
 * survives a probe that hung or failed, and must not hold on its own then.
 */
const usable = (s: Sample): boolean => s.memory != null || s.psi?.memorySome10 != null || s.psi?.cpuSome10 != null || s.macPressure != null;

const freeAfter = (s: Sample, reserved: number): number | null =>
  s.memory && s.memory.totalBytes > 0 ? (Math.max(0, s.memory.availableBytes - reserved) / s.memory.totalBytes) * 100 : null;

const memoryReason = (s: Sample): Reason => (s.memory?.source === "cgroup" ? "cgroup-memory" : "memory-low");

/**
 * The verdict for one start of `tier`. `reservedBytes`: memory already promised —
 * admitted starts not yet measured, plus this start's own reservation when it is
 * the one being judged (a readout passes the reservations alone).
 */
export function verdict(sample: Sample | null, reservedBytes: number, tier: Tier, settings: CapacitySettings, opts: VerdictOptions): VerdictResult {
  const state = opts.state ?? FRESH_STATE;
  const active = candidateOf(settings.reservePercent);
  const unknownAll = { r10: "unknown", r15: "unknown", r20: "unknown" } as Record<CandidateId, VerdictKind>;
  const numbers: VerdictNumbers = {
    freeAfterPercent: null,
    availableMiB: null,
    totalMiB: null,
    reservedMiB: round(reservedBytes / MiB),
    psiMemory: sample?.psi?.memorySome10 ?? null,
    psiCpu: sample?.psi?.cpuSome10 ?? null,
    loadPerCore: sample?.load ? round(sample.load.perCore * 100) / 100 : null,
    macPressure: sample?.macPressure ?? null,
  };
  const unknown = (reason: Reason): VerdictResult => ({ verdict: "unknown", reason, wouldHold: false, candidates: unknownAll, active, numbers, state: { ...FRESH_STATE } });
  if (!sample) return unknown("no-reading");
  if (opts.now - sample.sampledAt > STALE_MS) return unknown("stale");
  if (!usable(sample)) return unknown("no-reading");

  const others = otherSignals(sample, settings);
  const pctAfter = freeAfter(sample, reservedBytes);
  const pctMeasured = freeAfter(sample, 0);
  numbers.freeAfterPercent = pctAfter;
  if (sample.memory) {
    numbers.availableMiB = round(sample.memory.availableBytes / MiB);
    numbers.totalMiB = round(sample.memory.totalBytes / MiB);
  }

  const candidates = {} as Record<CandidateId, VerdictKind>;
  for (const [id, pct] of Object.entries(CANDIDATES) as [CandidateId, number][]) candidates[id] = others.length || (pctAfter !== null && pctAfter < pct) ? "hold" : "go";

  // Memory on the measured reading, with the release margin while a memory hold stands.
  const reserve = settings.reservePercent;
  const margin = state.holding && state.memoryHolding ? HYSTERESIS_POINTS : 0;
  const measuredMemory = pctMeasured !== null && pctMeasured < reserve + margin;
  const promisedMemory = !measuredMemory && pctAfter !== null && pctAfter < reserve + margin;
  const measured: Reason[] = [...(measuredMemory ? [memoryReason(sample)] : []), ...others];

  const newSample = sample.sampledAt !== state.lastSampledAt;
  let next: DebounceState;
  let decided: Reason | null = null;
  if (measured.length) {
    const streak = newSample ? state.streak + 1 : Math.max(1, state.streak);
    const settledHold = opts.debounce === false || state.holding || streak >= 2;
    next = { holding: settledHold, memoryHolding: settledHold && measuredMemory, streak, lastSampledAt: sample.sampledAt };
    decided = settledHold ? measured[0]! : "hold-pending";
  } else {
    next = { holding: false, memoryHolding: false, streak: 0, lastSampledAt: sample.sampledAt };
  }
  // Room already promised holds at once (and keeps a memory hold standing).
  if (promisedMemory && (decided === null || decided === "hold-pending")) {
    decided = memoryReason(sample);
    next = { ...next, holding: true, memoryHolding: true };
  }

  const holds = decided !== null && decided !== "hold-pending";
  const wouldHold = decided !== null;
  const result = (v: VerdictKind, reason: Reason): VerdictResult => ({ verdict: v, reason, wouldHold, candidates, active, numbers, state: next });
  if (!holds) return result("go", decided ?? "ok");
  return result(tier === "interactive" ? "go" : "hold", decided!);
}

interface Held {
  bytes: number;
  until: number;
}

/**
 * Memory promised to starts admitted but not yet measured (spawn roadmap 3.4).
 * In memory only: nothing is stored, nothing survives a restart. Each expires
 * after its ttl, or when the start's measured weight replaces it.
 */
export class Reservations {
  private readonly held = new Map<string, Held>();

  /** Reserves `bytes` for start `id` until `now + ttlMs`; the same id again replaces its reservation. */
  add(id: string, bytes: number, now: number, ttlMs: number): void {
    this.held.set(id, { bytes: Math.max(0, bytes), until: now + ttlMs });
  }

  /** The start's own weight is in the sample now: its reservation ends. */
  measured(id: string): void {
    this.held.delete(id);
  }

  /** Bytes still reserved at `now`; expired ones are dropped. */
  total(now: number): number {
    let sum = 0;
    for (const [id, h] of this.held) {
      if (h.until <= now) this.held.delete(id);
      else sum += h.bytes;
    }
    return sum;
  }

  get size(): number {
    return this.held.size;
  }
}
