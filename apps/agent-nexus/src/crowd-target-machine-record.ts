/**
 * The shape of the target machine on a crowd record (capacity roadmap 2.1, CA4) and its
 * reader, with no SSH in it: `crowd-runs.ts` reads records through this file alone. The
 * recording is `crowd-target-machine.ts`, the SSH reading `remote-capacity.ts`.
 */

import { REASONS, type VerdictKind } from "./vendor/capacity/verdict.js";

/** Never more samples on one record than this: a 300 s run at 10 s needs about 32. */
export const MAX_TARGET_SAMPLES = 100;

/** Why the target machine's room was not seen; `local`: the target is this machine (loopback), so there is no other machine to read. */
export const NOT_SEEN_REASONS = ["local", "bad-host", "no-ssh", "ssh-failed", "timeout", "too-large", "no-nexus", "off", "not-answered", "bad-reply"] as const;
export type TargetNotSeen = (typeof NOT_SEEN_REASONS)[number];

export interface TargetSample {
  /** Epoch ms of the far side's sample by its own clock; null when it had none. */
  sampledAt: number | null;
  /** Epoch ms on the generator machine when the answer came. */
  readAt: number;
  verdict: VerdictKind;
  reason: string;
  cpu: "known" | "unknown";
  source: "file" | "live";
}

export interface CrowdTargetMachine {
  /** What `capacity.status` answered over the owner's SSH login. No host name: the run's own `host` names the target. */
  samples: TargetSample[];
  /** The last reason a reading saw nothing; with no samples, why the target machine was not seen at all. */
  notSeen?: TargetNotSeen;
  /** Readings that failed, hung, or were skipped while one was in flight. Absent when none. */
  missed?: number;
}

const VERDICTS: readonly VerdictKind[] = ["go", "hold", "unknown"];
/** A reason the verdict defines, else `other`. */
const reasonOf = (v: unknown): string => ((REASONS as readonly unknown[]).includes(v) ? (v as string) : "other");
const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

/** One stored target machine with only its known fields; malformed or empty reads as absent. */
export function targetMachineOf(v: unknown): CrowdTargetMachine | undefined {
  if (!v || typeof v !== "object" || Array.isArray(v)) return undefined;
  const t = v as Record<string, unknown>;
  const seen = new Set<number>();
  const samples: TargetSample[] = [];
  for (const raw of Array.isArray(t.samples) ? t.samples : []) {
    const s = raw as Record<string, unknown> | null;
    if (!s || typeof s !== "object" || !finite(s.readAt) || !VERDICTS.includes(s.verdict as VerdictKind)) continue;
    const at = finite(s.sampledAt) ? s.sampledAt : null;
    if (at !== null) {
      if (seen.has(at)) continue;
      seen.add(at);
    }
    samples.push({ sampledAt: at, readAt: s.readAt, verdict: s.verdict as VerdictKind, reason: reasonOf(s.reason), cpu: s.cpu === "known" ? "known" : "unknown", source: s.source === "file" ? "file" : "live" });
    if (samples.length >= MAX_TARGET_SAMPLES) break;
  }
  const notSeen = (NOT_SEEN_REASONS as readonly string[]).includes(t.notSeen as string) ? (t.notSeen as TargetNotSeen) : undefined;
  if (!samples.length && !notSeen) return undefined;
  return { samples, ...(notSeen ? { notSeen } : {}), ...(Number.isInteger(t.missed) && (t.missed as number) > 0 ? { missed: t.missed as number } : {}) };
}
