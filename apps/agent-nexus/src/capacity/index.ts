/**
 * Machine capacity (road-to-a-spawn-the-machine-can-carry; docs/contracts/machine-capacity.md).
 *
 * - {@link sampleOnce}: one reading of this machine (the service's 2 s writer calls it, 3.1).
 * - {@link admit}: whether a start of a tier may go now, honouring the hold setting
 *   (off: never `hold`, `wouldHold` says what it would have done) and counting each
 *   admitted start as a reservation.
 * - {@link capacityStatus}: the read-only readout of `capacity status`, `remote rpc`
 *   `capacity.status` and the MCP tool `capacity_status`.
 */

import { randomBytes } from "node:crypto";

import { Prober } from "./probe.js";
import { hostSources, readSample, type ReaderSources, type Sample } from "./sample.js";
import { readCapacitySettings, type CapacitySettings } from "./settings.js";
import { FRESH_STATE, Reservations, verdict, type CandidateId, type DebounceState, type Reason, type Tier, type VerdictKind, type VerdictResult } from "./verdict.js";
import { readVerdictFile, VERDICT_VERSION, type VerdictRecord } from "./verdict-file.js";
import { countWaitingMembers } from "../swarms.js";

export * from "./verdict.js";
export * from "./settings.js";
export * from "./verdict-file.js";
export { Prober } from "./probe.js";
export { hostSources, readSample, type ReaderSources, type Sample } from "./sample.js";

/** This process's probe runner: at most one probe alive, with back-off, for every reading here. */
const prober = new Prober();
/** Starts this process admitted, in memory only. */
export const reservations = new Reservations();
let debounce: DebounceState = FRESH_STATE;

/** One reading of this machine (or of `src`). Never throws. */
export function sampleOnce(src: ReaderSources = hostSources(prober)): Promise<Sample> {
  return readSample(src);
}

/** The verdict file's record for `result`, made from `sample` for `tier` by this process. */
export function verdictRecord(sample: Sample, result: VerdictResult, settings: CapacitySettings, tier: Tier, pid = process.pid): VerdictRecord {
  return {
    version: VERDICT_VERSION,
    verdict: result.verdict,
    reason: result.reason,
    sampledAt: sample.sampledAt,
    tier,
    writer: { pid, product: "agent-nexus" },
    hold: settings.hold,
    wouldHold: result.wouldHold,
    sample,
    candidates: result.candidates,
    active: result.active,
  };
}

export interface AdmitOptions {
  /** The start's id, for its reservation; absent: a fresh one. */
  id?: string;
  /** The reading to judge on; absent: a fresh verdict file's sample, else a live one (`interactive`: none). null: no reading. */
  sample?: Sample | null;
  now?: number;
  settings?: CapacitySettings;
  reservations?: Reservations;
  /** The debounce state to start from; absent: this process's own, which is then updated. */
  state?: DebounceState;
  /** A live reading when no fresh verdict file exists; default {@link sampleOnce}. */
  sampler?: () => Promise<Sample | null>;
}

export interface AdmitResult {
  verdict: VerdictKind;
  reason: Reason;
  /** The machine would hold this start; with the hold off it goes anyway (shadow). */
  wouldHold: boolean;
  /** The hold setting the answer honoured. */
  hold: boolean;
  /** The reservation id when the start was admitted; null when held. */
  reservation: string | null;
  result: VerdictResult;
}

/**
 * Whether a start of `tier` may go now. `go` and `unknown` admit it and reserve
 * its memory; `hold` (only with the hold on, never for `interactive`) reserves nothing.
 *
 * Without a given sample it judges on a fresh verdict file: when the file holds,
 * the service already debounced that hold, so a start that may wait holds too
 * with the file's reason (a new process's own debounce must not turn it back into
 * `hold-pending`); when it says go, the verdict is made again with this process's
 * reservations on top. No fresh file: a live reading — except for `interactive`,
 * which never waits and so never waits for a probe either.
 */
export async function admit(tier: Tier, opts: AdmitOptions = {}): Promise<AdmitResult> {
  const now = opts.now ?? Date.now();
  const settings = opts.settings ?? readCapacitySettings();
  const res = opts.reservations ?? reservations;
  let sample: Sample | null;
  let fileHold: VerdictRecord | null = null;
  if (opts.sample !== undefined) sample = opts.sample;
  else {
    const file = readVerdictFile(now);
    if (file && !file.stale) {
      sample = file.record.sample;
      if (file.record.verdict === "hold") fileHold = file.record;
    } else sample = tier === "interactive" ? null : await (opts.sampler ?? sampleOnce)();
  }
  const own = settings.reservationMiB * 2 ** 20;
  let r = verdict(sample, res.total(now) + own, tier, settings, { now, state: opts.state ?? debounce });
  if (fileHold && (r.reason === "ok" || r.reason === "hold-pending")) {
    const memory = fileHold.reason === "memory-low" || fileHold.reason === "cgroup-memory";
    r = {
      ...r,
      verdict: tier === "interactive" ? "go" : "hold",
      reason: fileHold.reason,
      wouldHold: true,
      state: { ...r.state, holding: true, memoryHolding: memory, streak: Math.max(2, r.state.streak) },
    };
  }
  // An interactive start without a reading has nothing to debounce: it leaves this process's state alone.
  if (opts.state === undefined && !(tier === "interactive" && sample === null)) debounce = r.state;
  // `interactive` never waits: with no reading it is a plain go, never `unknown`.
  const base: VerdictKind = tier === "interactive" && r.verdict === "unknown" ? "go" : r.verdict;
  const held = base === "hold" && settings.hold;
  const v: VerdictKind = base === "hold" && !settings.hold ? "go" : base;
  let reservation: string | null = null;
  if (!held) {
    reservation = opts.id ?? randomBytes(6).toString("hex");
    res.add(reservation, own, now, settings.reservationTtlSeconds * 1000);
  }
  return { verdict: v, reason: r.reason, wouldHold: r.wouldHold, hold: settings.hold, reservation, result: r };
}

export interface CapacityStatus {
  verdict: VerdictKind;
  reason: Reason;
  sampledAt: number | null;
  ageMs: number | null;
  stale: boolean;
  writer: VerdictRecord["writer"] | null;
  /** Whether Nexus holds starts (the setting); off: shadow, readout only. */
  hold: boolean;
  sample: Sample | null;
  candidates: Record<CandidateId, VerdictKind>;
  active: CandidateId;
  /** Swarm members waiting on the machine now. */
  waiting: number;
  /** `file`: a fresh verdict file was read; `live`: this call sampled the machine itself. */
  source: "file" | "live";
}

export interface StatusOptions {
  now?: number;
  /** A live reading when no fresh verdict file exists; default {@link sampleOnce}. */
  sample?: () => Promise<Sample | null>;
  settings?: CapacitySettings;
  /** Members held now; default {@link countWaitingMembers}. */
  waiting?: () => number;
}

/** The readout: a fresh verdict file when one exists, else a live sample judged for a start that may wait. Read only. */
export async function capacityStatus(opts: StatusOptions = {}): Promise<CapacityStatus> {
  const settings = opts.settings ?? readCapacitySettings();
  const file = readVerdictFile(opts.now ?? Date.now());
  const waiting = (opts.waiting ?? countWaitingMembers)();
  if (file && !file.stale) {
    const r = file.record;
    return { verdict: r.verdict, reason: r.reason, sampledAt: r.sampledAt, ageMs: file.ageMs, stale: false, writer: r.writer, hold: settings.hold, sample: r.sample, candidates: r.candidates, active: r.active, waiting, source: "file" };
  }
  const sample = await (opts.sample ?? sampleOnce)();
  const now = opts.now ?? Date.now();
  // The live reading shows the momentary verdict: a readout has no previous sample to debounce on.
  const r = verdict(sample, reservations.total(now), "batch", settings, { now, debounce: false });
  return {
    verdict: r.verdict,
    reason: r.reason,
    sampledAt: sample?.sampledAt ?? null,
    ageMs: sample ? Math.max(0, now - sample.sampledAt) : null,
    stale: r.reason === "stale",
    writer: null,
    hold: settings.hold,
    sample,
    candidates: r.candidates,
    active: r.active,
    waiting,
    source: "live",
  };
}
