// Generated from packages/capacity by its bin/vendor.mjs. Do not edit; change the package and re-run.
/**
 * The one verdict file both products read (D1, docs/contracts/machine-capacity.md):
 * `<state root>/capacity/verdict.json`. One writer — the Nexus service that owns
 * daemon.pid — writes it whole through a temp file and a rename; every reader
 * treats a record older than 10 s as stale, which is `unknown`, which never holds.
 * Way out: `agent-nexus capacity clear`, or uninstall --force with the whole root.
 */

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { isSample, type Sample } from "./sample.js";
import { CANDIDATES, isTier, STALE_MS, type CandidateId, type Reason, type Tier, type VerdictKind } from "./verdict.js";

/** The state root by the contract's resolution order: AGENT_SWITCH_HOME when set, else ~/.agent-switch. Pure. */
export const capacityRoot = (env: Readonly<Record<string, string | undefined>>, home: string): string => env.AGENT_SWITCH_HOME ?? path.join(home, ".agent-switch");

/** This process's state root, fixed at load as Nexus's own `ROOT` is, so both name the same folder. */
export const CAPACITY_ROOT = capacityRoot(process.env, os.homedir());

export const VERDICT_VERSION = 1;

export interface VerdictRecord {
  version: typeof VERDICT_VERSION;
  verdict: VerdictKind;
  reason: Reason;
  /** Epoch ms of the sample the verdict was made from. */
  sampledAt: number;
  /** The tier the verdict was made for (`batch`: any start that may wait). */
  tier: Tier;
  writer: { pid: number; product: "agent-nexus" | "agent-config" };
  /** Whether the writer holds starts on it (the `hold` setting); off: shadow. */
  hold: boolean;
  wouldHold: boolean;
  sample: Sample;
  candidates: Record<CandidateId, VerdictKind>;
  active: CandidateId;
}

export interface VerdictRead {
  record: VerdictRecord;
  ageMs: number;
  stale: boolean;
  /** What a reader acts on: the record's verdict, or `unknown` when stale. */
  verdict: VerdictKind;
  reason: Reason;
}

export const verdictFilePath = (root: string = CAPACITY_ROOT): string => path.join(root, "capacity", "verdict.json");

/** Writes `record` whole: a reader sees the old file or the new one, never half of either. */
export function writeVerdictFile(record: VerdictRecord, file = verdictFilePath()): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(record) + "\n", { mode: 0o644 });
  fs.renameSync(tmp, file);
}

const VERDICTS: readonly unknown[] = ["go", "hold", "unknown"];

/**
 * Whether `v` is a whole verdict record: every field present and of its kind, the
 * sample whole (see {@link isSample}), each candidate a verdict. A partial record
 * is not read at all — a reader falls back to a live reading, never to half a
 * record. `reason` stays any string: a reader shows an unknown code as a generic wait.
 */
const isRecord = (v: unknown): v is VerdictRecord => {
  const r = v as Record<string, unknown> | null;
  if (!r || typeof r !== "object" || Array.isArray(r)) return false;
  const writer = r.writer as Record<string, unknown> | null;
  const candidates = r.candidates as Record<string, unknown> | null;
  return (
    r.version === VERDICT_VERSION &&
    VERDICTS.includes(r.verdict) &&
    typeof r.reason === "string" &&
    typeof r.sampledAt === "number" &&
    Number.isFinite(r.sampledAt) &&
    isTier(r.tier) &&
    !!writer &&
    typeof writer === "object" &&
    typeof writer.pid === "number" &&
    (writer.product === "agent-nexus" || writer.product === "agent-config") &&
    typeof r.hold === "boolean" &&
    typeof r.wouldHold === "boolean" &&
    isSample(r.sample) &&
    !!candidates &&
    typeof candidates === "object" &&
    Object.keys(CANDIDATES).every((id) => VERDICTS.includes(candidates[id])) &&
    typeof r.active === "string" &&
    Object.hasOwn(CANDIDATES, r.active)
  );
};

/** The record and its age at `now`; null when there is none or it is not a whole verdict record. */
export function readVerdictFile(now = Date.now(), file = verdictFilePath()): VerdictRead | null {
  let raw: unknown;
  try {
    raw = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
  if (!isRecord(raw)) return null;
  const ageMs = Math.max(0, now - raw.sampledAt);
  const stale = ageMs > STALE_MS;
  return { record: raw, ageMs, stale, verdict: stale ? "unknown" : raw.verdict, reason: stale ? "stale" : raw.reason };
}

/** Removes the verdict file; true when there was one. */
export function clearVerdictFile(file = verdictFilePath()): boolean {
  try {
    fs.rmSync(file);
    return true;
  } catch {
    return false;
  }
}
