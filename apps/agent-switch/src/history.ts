/**
 * Own-profile usage history — a small ring buffer per profile for the GUI
 * sparkline. Capped at 720 samples (≈ 30 days hourly); mode 0600. Records only
 * the profile's own window utilization, never anything cross-account.
 */

import * as fs from "node:fs";
import * as path from "node:path";

import { keepUnknown, readStored } from "./keep-unknown.js";
import { withFileLockSync } from "./locks.js";
import { writeJsonAtomic } from "./shared-json.js";
import { UsageSnapshot } from "./usage.js";

export const MAX_SAMPLES = 720; // 30 days at one sample/hour

export interface HistorySample {
  at: string; // ISO
  windows: { key: string; utilization: number | null }[];
}

export function readHistory(file: string): HistorySample[] {
  try {
    const data = JSON.parse(fs.readFileSync(file, "utf8"));
    return Array.isArray(data?.samples) ? data.samples : [];
  } catch {
    return [];
  }
}

/** Minimum spacing between two recorded samples. The ring holds MAX_SAMPLES
 *  (720) and the chart spans ~30 days, so ~one sample/hour fills it. Frequent
 *  callers — a GUI refresh every few minutes, the 60s daemon poll — would
 *  otherwise pack 720 samples into a few hours and shrink the window to that.
 *  55 min (not a full 60) so a refresh landing slightly early still counts. */
export const HISTORY_MIN_GAP_MS = 55 * 60 * 1000;

/**
 * Throttled append: record `snapshot` only when the newest existing sample is
 * at least {@link HISTORY_MIN_GAP_MS} older (or there is none). This is the entry
 * point every recorder uses so no caller's cadence can bloat the ring. Time is
 * the snapshot's own `capturedAt`; an unparseable one always records.
 */
export function recordHistorySample(file: string, snapshot: UsageSnapshot, seams: { beforeLock?: () => void } = {}): HistorySample[] {
  seams.beforeLock?.();
  // The spacing is checked under the lock, so two recorders never both append.
  return withFileLockSync(file, () => {
    const samples = readHistory(file);
    const capturedMs = Date.parse(snapshot.capturedAt);
    const last = samples[samples.length - 1];
    if (last && Number.isFinite(capturedMs)) {
      const lastMs = Date.parse(last.at);
      if (Number.isFinite(lastMs) && capturedMs - lastMs < HISTORY_MIN_GAP_MS) return samples;
    }
    return appendUnlocked(file, snapshot);
  });
}

/** Append a snapshot as one sample, trimming to the newest MAX_SAMPLES. */
export function appendSample(file: string, snapshot: UsageSnapshot): HistorySample[] {
  return withFileLockSync(file, () => appendUnlocked(file, snapshot));
}

/** The append itself; the caller holds the file's lock. */
function appendUnlocked(file: string, snapshot: UsageSnapshot): HistorySample[] {
  const stored = readStored(file) as any;
  const samples = readHistory(file);
  samples.push({
    at: snapshot.capturedAt,
    windows: snapshot.windows.map((w) => ({ key: w.key, utilization: w.utilization })),
  });
  const trimmed = samples.slice(-MAX_SAMPLES);
  writeJsonAtomic(file, keepUnknown(stored, { schema: stored?.schema, samples: readHistory(file) }, { schema: 1, samples: trimmed }));
  return trimmed;
}

/** The utilization series for one window key, oldest → newest (nulls dropped). */
export function seriesFor(samples: HistorySample[], windowKey: string): number[] {
  return samples
    .map((s) => s.windows.find((w) => w.key === windowKey)?.utilization)
    .filter((u): u is number => typeof u === "number");
}

/** The last snapshot read for a profile, kept unthrottled next to the history:
 *  `dir` trusts usage only while it is minutes old, and the history keeps at
 *  most one sample an hour. Holds the snapshot only, never a token. */
export const LATEST_FILE = "usage-latest.json";

export function writeLatestSnapshot(file: string, snapshot: UsageSnapshot): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(snapshot) + "\n", { mode: 0o600 });
  fs.renameSync(tmp, file);
}

export function readLatestSnapshot(file: string): { snapshot: UsageSnapshot; capturedMs: number } | null {
  try {
    const snapshot = JSON.parse(fs.readFileSync(file, "utf8")) as UsageSnapshot;
    const capturedMs = Date.parse(snapshot?.capturedAt);
    return Array.isArray(snapshot?.windows) && !isNaN(capturedMs) ? { snapshot, capturedMs } : null;
  } catch {
    return null;
  }
}
