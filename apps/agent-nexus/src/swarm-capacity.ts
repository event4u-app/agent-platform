/**
 * What a swarm start asks the machine (road-to-a-spawn-the-machine-can-carry
 * 3.2–3.5): `admit(tier)` before each start. `interactive` (the person's own
 * start, and "start anyway") never waits; `batch` (members 2..n) waits on
 * `hold`. `unknown` never holds (D2). Each admitted start is counted as a
 * reservation by the capacity module itself (3.4). The service also `record`s:
 * it samples and writes the verdict file, being its only writer (3.1).
 */

export type StartTier = "interactive" | "batch";

export interface Admission {
  verdict: "go" | "hold" | "unknown";
  /** A stable code: ok, memory-low, load-high, no-reading, … */
  reason: string;
  /** With the hold off (shadow): whether it would have held. */
  wouldHold?: boolean;
}

export interface SwarmCapacity {
  admit(tier: StartTier): Promise<Admission>;
}

export interface ServiceCapacity extends SwarmCapacity {
  /** Samples once and writes the verdict file. */
  record(): Promise<void>;
}

/** The capacity module's real answers, loaded on first use so a light command never loads the readers. */
export function defaultCapacity(o: { admitOptions?: () => Omit<import("./capacity/index.js").AdmitOptions, "id"> } = {}): ServiceCapacity {
  const mod = () => import("./capacity/index.js");
  let debounce: import("./capacity/index.js").DebounceState | null = null;
  return {
    admit: async (tier) => {
      // `admitOptions`: a reading (or settings) handed in, for a test of this adapter; absent, the module reads them itself.
      const r = await (await mod()).admit(tier, o.admitOptions?.() ?? {});
      return { verdict: r.verdict, reason: r.reason, wouldHold: r.wouldHold };
    },
    record: async () => {
      const c = await mod();
      const sample = await c.sampleOnce();
      const settings = c.readCapacitySettings();
      const now = Date.now();
      // The file says what a start that may wait would meet now; the service's own debounce, no reservation of its own.
      const r = c.verdict(sample, c.reservations.total(now), "batch", settings, { now, state: debounce ?? c.FRESH_STATE });
      debounce = r.state;
      c.writeVerdictFile(c.verdictRecord(sample, r, settings, "batch"));
    },
  };
}
