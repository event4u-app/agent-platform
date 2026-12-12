/**
 * The generator machine on a crowd record (road-to-a-capacity-measured-from-another-machine
 * 1.1): the machine the crowd was sent from, and how much room it had while it sent it.
 *
 * - Facts: OS, cores, total memory and its own interface addresses. No user names
 *   and no host names: a record may be shown or shared.
 * - The target's resolved addresses (CA8): beside the generator's own addresses, they
 *   are what can later say "different machines" — or not.
 * - Verdict samples (CA3): one before the first request, one every 2 s while the run
 *   lives, one after the last. Each comes from the verdict file when its `sampledAt`
 *   is fresh and new since the previous sample, else from a live reading. A sample
 *   whose `sampledAt` was recorded already is not counted.
 *
 * The verdict says whether the machine has room for another agent start
 * (docs/contracts/machine-capacity.md); it is not a load-generator benchmark, and on
 * Windows CPU is `unknown`. Reading it never stops or slows a crowd run: a reading
 * that fails is no sample, and a target that does not resolve has no addresses.
 */

import * as dns from "node:dns/promises";
import * as fs from "node:fs";
import * as os from "node:os";

import { reservations, sampleOnce } from "./capacity/index.js";
import { readCapacitySettings, type CapacitySettings } from "./capacity/settings.js";
import { verdict } from "./capacity/verdict.js";
import { readVerdictFile, verdictFilePath } from "./capacity/verdict-file.js";
import type { Sample } from "./capacity/sample.js";
import { addressesOf, MAX_ADDRESSES, MAX_GENERATOR_SAMPLES, reasonCode, type CrowdGenerator, type GeneratorSample, type MachineFacts } from "./crowd-generator-record.js";

export * from "./crowd-generator-record.js";

/** How often the generator's room is read while a run lives (CA3). */
export const GENERATOR_INTERVAL_MS = 2000;
/** How long the target's name may take to resolve. */
export const RESOLVE_TIMEOUT_MS = 3000;

export interface FactsSources {
  platform?: string;
  cores?: () => number;
  totalmem?: () => number;
  interfaces?: () => NodeJS.Dict<Array<Pick<os.NetworkInterfaceInfo, "address">>>;
}

/** This machine's facts (or those of `src`). Never throws. */
export function machineFacts(src: FactsSources = {}): MachineFacts {
  const safe = <T>(f: () => T, d: T): T => {
    try {
      return f();
    } catch {
      return d;
    }
  };
  const cores = safe(src.cores ?? (() => (typeof os.availableParallelism === "function" ? os.availableParallelism() : os.cpus().length)), 0);
  const total = safe(src.totalmem ?? (() => os.totalmem()), 0);
  const ifs = safe(src.interfaces ?? (() => os.networkInterfaces()), {});
  const addresses = Object.values(ifs).flatMap((list) => (list ?? []).map((i) => i.address));
  const kept = addressesOf(addresses);
  return {
    os: src.platform ?? process.platform,
    cores: Number.isInteger(cores) && cores > 0 ? cores : 0,
    memoryMiB: total > 0 ? Math.round(total / 2 ** 20) : null,
    addresses: kept,
    ...(kept.length >= MAX_ADDRESSES && new Set(addresses.map((a) => a.replace(/%.*$/s, "").toLowerCase())).size > MAX_ADDRESSES ? { addressesCut: true as const } : {}),
  };
}

/** The host part of `hostname[:port]` or `[v6]:port`. */
export function hostPart(host: string): string {
  const v6 = /^\[([^\]]+)\](?::\d+)?$/.exec(host);
  if (v6) return v6[1]!;
  return host.replace(/:\d+$/, "");
}

export interface ResolveOptions {
  lookup?: (host: string) => Promise<Array<{ address: string }>>;
  timeoutMs?: number;
}

/** What `host` resolves to, every address once; [] on a failure or when it takes longer than the timeout. */
export async function resolveTarget(host: string, o: ResolveOptions = {}): Promise<string[]> {
  const lookup = o.lookup ?? ((h: string) => dns.lookup(h, { all: true, verbatim: true }));
  let timer: NodeJS.Timeout | undefined;
  // Not unref'd: while the lookup hangs this timer is all that settles the wait.
  const hung = new Promise<null>((r) => {
    timer = setTimeout(() => r(null), o.timeoutMs ?? RESOLVE_TIMEOUT_MS);
  });
  try {
    const got = await Promise.race([lookup(hostPart(host)).catch(() => null), hung]);
    return got ? addressesOf(got.map((x) => x.address)) : [];
  } finally {
    clearTimeout(timer);
  }
}

export interface ReaderOptions {
  /** The verdict file; default the one both products read. */
  file?: string;
  now?: () => number;
  /** A live reading of this machine; default {@link sampleOnce}. */
  live?: () => Promise<Sample | null>;
  settings?: () => CapacitySettings;
}

/**
 * The CA3 reader: given the `sampledAt` of the previous sample, the verdict file when
 * it is fresh and newer, else a live reading judged like `capacity status` (a start
 * that may wait, without debounce).
 */
export function generatorReader(o: ReaderOptions = {}): GeneratorRead {
  const file = o.file ?? verdictFilePath();
  const now = o.now ?? Date.now;
  return async (previous, notBefore) => {
    // Only a regular file is opened: a FIFO in its place would block this process (the read is synchronous).
    const regular = (() => {
      try {
        return fs.statSync(file).isFile();
      } catch {
        return false;
      }
    })();
    const read = regular ? readVerdictFile(now(), file) : null;
    const after = Math.max(previous === null ? -Infinity : previous + 1, notBefore ?? -Infinity);
    if (read && !read.stale && read.record.sampledAt >= after) {
      const r = read.record;
      return { sampledAt: r.sampledAt, verdict: r.verdict, reason: reasonCode(r.reason), source: "file", cpu: r.sample.cpu };
    }
    const sample = await (o.live ?? sampleOnce)();
    if (!sample) return null;
    const at = now();
    const v = verdict(sample, reservations.total(at), "batch", (o.settings ?? readCapacitySettings)(), { now: at, debounce: false });
    return { sampledAt: sample.sampledAt, verdict: v.verdict, reason: reasonCode(v.reason), source: "live", cpu: sample.cpu };
  };
}

/**
 * One reading given the previous sample's `sampledAt`; `notBefore`: a file reading must
 * be at least this new (the closing sample is taken after the last request, never before).
 */
export type GeneratorRead = (previous: number | null, notBefore?: number) => Promise<GeneratorSample | null>;

export interface RecorderOptions {
  /** The run's target, `hostname[:port]`. */
  host: string;
  intervalMs?: number;
  /** How long one reading may take before it counts as no sample. */
  readTimeoutMs?: number;
  facts?: () => MachineFacts;
  resolve?: (host: string) => Promise<string[]>;
  read?: GeneratorRead;
}

/** How long one reading may take: a probe that hangs is no sample and never holds the run. */
export const READ_TIMEOUT_MS = 5000;

/**
 * One run's recording: {@link begin} before the first request (facts, the target's
 * addresses, the first sample), {@link running} once the run goes (a sample every
 * interval), {@link end} after the last request (the closing sample). One reading at
 * a time: a tick while one is in flight is skipped. Nothing here throws, and no reading
 * waits longer than its timeout.
 */
export class GeneratorRecorder {
  private readonly samples: GeneratorSample[] = [];
  private facts: MachineFacts | null = null;
  private target: string[] = [];
  private timer: NodeJS.Timeout | null = null;
  private inFlight: Promise<void> | null = null;
  private missed = 0;
  private readonly read: GeneratorRead;

  constructor(private readonly o: RecorderOptions) {
    this.read = o.read ?? generatorReader();
  }

  private async readOnce(notBefore?: number): Promise<void> {
    let timer: NodeJS.Timeout | undefined;
    try {
      const last = this.samples.length ? this.samples[this.samples.length - 1]!.sampledAt : null;
      // Not unref'd: while the reading hangs this timer is all that settles the wait.
      const hung = new Promise<null>((r) => {
        timer = setTimeout(() => r(null), this.o.readTimeoutMs ?? READ_TIMEOUT_MS);
      });
      const s = await Promise.race([this.read(last, notBefore), hung]);
      // Nothing read, or timed out: a gap in what was seen.
      if (!s || !Number.isFinite(s.sampledAt)) return void this.missed++;
      if (this.samples.some((x) => x.sampledAt === s.sampledAt)) return;
      if (this.samples.length < MAX_GENERATOR_SAMPLES) this.samples.push(s);
    } catch {
      // A reading that fails is no sample, but a gap; the run goes on.
      this.missed++;
    } finally {
      clearTimeout(timer);
    }
  }

  /** One reading, unless one is in flight already (then that one is waited for). */
  private take(notBefore?: number): Promise<void> {
    if (!this.inFlight) this.inFlight = this.readOnce(notBefore).finally(() => (this.inFlight = null));
    return this.inFlight;
  }

  /** A tick: a reading, or a missed one when the previous is still in flight. */
  private tick(): void {
    if (this.inFlight) this.missed++;
    else void this.take();
  }

  /** Facts, the target's addresses and the sample before the first request. */
  async begin(): Promise<void> {
    this.facts = (this.o.facts ?? machineFacts)();
    this.target = await (this.o.resolve ?? resolveTarget)(this.o.host).catch(() => []);
    await this.take();
  }

  /** The run goes: a sample every interval until {@link end}. */
  running(): void {
    if (this.timer) return;
    this.timer = setInterval(() => this.tick(), this.o.intervalMs ?? GENERATOR_INTERVAL_MS);
    this.timer.unref?.();
  }

  /** Stops the ticks and takes the closing sample (after an in-flight one, so it is a new reading). */
  async end(): Promise<CrowdGenerator> {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    if (this.inFlight) await this.inFlight;
    await this.take(Date.now());
    const f = this.facts ?? (this.o.facts ?? machineFacts)();
    return { ...f, target: [...this.target], samples: [...this.samples], ...(this.missed ? { missed: this.missed } : {}) };
  }
}
