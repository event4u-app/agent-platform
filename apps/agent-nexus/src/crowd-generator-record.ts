/**
 * The shape of the generator machine on a crowd record (capacity roadmap 1.1) and its
 * reader, with no machine reading in it: `crowd-runs.ts` reads records through this
 * file alone. The recording itself is `crowd-generator.ts`.
 */

import type { VerdictKind } from "./vendor/capacity/verdict.js";

/** Never more samples on one record than this: a 300 s run at 2 s needs about 150. */
export const MAX_GENERATOR_SAMPLES = 400;
/** Addresses kept per side (an interface list can be long); past it the record says `addressesCut`. */
export const MAX_ADDRESSES = 128;
/** A verdict reason is a code (`memory-low`); anything else is kept as `other`, so no free text reaches a record. */
const REASON = /^[a-z0-9][a-z0-9-]{0,39}$/;
export const reasonCode = (v: unknown): string => (typeof v === "string" && REASON.test(v) ? v : "other");

export interface GeneratorSample {
  /** Epoch ms of the reading the verdict was made from. */
  sampledAt: number;
  verdict: VerdictKind;
  reason: string;
  /** `file`: the Nexus service's verdict file; `live`: read here. */
  source: "file" | "live";
  /** `unknown` where the load average says nothing (Windows, WSL): the room was not fully seen. */
  cpu: "known" | "unknown";
}

export interface CrowdGenerator {
  /** `process.platform` of the generator machine. */
  os: string;
  cores: number;
  /** Total memory, MiB; null when it could not be read. */
  memoryMiB: number | null;
  /** The generator's own interface addresses, loopback included. */
  addresses: string[];
  /** More addresses than {@link MAX_ADDRESSES}: the list is not whole, so it cannot prove two machines apart (CA8). */
  addressesCut?: true;
  /** What the target's host name resolved to when the run started; [] when it did not resolve. */
  target: string[];
  samples: GeneratorSample[];
  /** Readings that failed, hung, or were skipped while one was in flight: gaps in what was seen. Absent when none. */
  missed?: number;
}

export type MachineFacts = Pick<CrowdGenerator, "os" | "cores" | "memoryMiB" | "addresses" | "addressesCut">;

const VERDICTS: readonly VerdictKind[] = ["go", "hold", "unknown"];

/** An address without its zone (`fe80::1%en0` → `fe80::1`): a zone names an interface on one machine only. */
const bare = (a: string): string => a.replace(/%.*$/s, "").toLowerCase();

/** Addresses as strings, each once, at most {@link MAX_ADDRESSES}. */
export const addressesOf = (v: unknown): string[] =>
  Array.isArray(v) ? [...new Set(v.filter((x): x is string => typeof x === "string" && x.length > 0 && x.length <= 64).map(bare))].slice(0, MAX_ADDRESSES) : [];

/** One stored generator with only its known fields; null-ish or malformed reads as absent. */
export function generatorOf(v: unknown): CrowdGenerator | undefined {
  if (!v || typeof v !== "object" || Array.isArray(v)) return undefined;
  const g = v as Record<string, unknown>;
  if (typeof g.os !== "string" || !g.os) return undefined;
  const seen = new Set<number>();
  const samples: GeneratorSample[] = [];
  for (const raw of Array.isArray(g.samples) ? g.samples : []) {
    const s = raw as Record<string, unknown> | null;
    if (!s || typeof s !== "object") continue;
    if (typeof s.sampledAt !== "number" || !Number.isFinite(s.sampledAt) || seen.has(s.sampledAt)) continue;
    if (!VERDICTS.includes(s.verdict as VerdictKind)) continue;
    seen.add(s.sampledAt);
    samples.push({
      sampledAt: s.sampledAt,
      verdict: s.verdict as VerdictKind,
      reason: reasonCode(s.reason),
      source: s.source === "file" ? "file" : "live",
      cpu: s.cpu === "known" ? "known" : "unknown",
    });
    if (samples.length >= MAX_GENERATOR_SAMPLES) break;
  }
  return {
    os: g.os.slice(0, 16),
    cores: Number.isInteger(g.cores) && (g.cores as number) > 0 ? (g.cores as number) : 0,
    memoryMiB: Number.isInteger(g.memoryMiB) && (g.memoryMiB as number) > 0 ? (g.memoryMiB as number) : null,
    addresses: addressesOf(g.addresses),
    ...(g.addressesCut === true || (Array.isArray(g.addresses) && new Set(g.addresses).size > MAX_ADDRESSES) ? { addressesCut: true as const } : {}),
    target: addressesOf(g.target),
    samples,
    ...(Number.isInteger(g.missed) && (g.missed as number) > 0 ? { missed: g.missed as number } : {}),
  };
}
