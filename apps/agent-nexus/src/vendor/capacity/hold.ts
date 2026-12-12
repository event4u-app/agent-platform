// Generated from packages/capacity by its bin/vendor.mjs. Do not edit; change the package and re-run.
/**
 * Whether a start outside Nexus's own admission (a harness seat, tier `verify`)
 * waits on the machine. It reads the verdict file only and never samples: the
 * one writer already debounced the hold, and a reader that sampled itself would
 * be a second writer's worth of probes.
 *
 * Only a fresh, whole record that says `hold` and whose writer holds (`hold`
 * on) holds, and never an `interactive` start. Absent, stale, partial or
 * `unknown` is `unknown`, which never holds (D2); a writer in shadow says
 * `wouldHold` and lets the start go.
 */

import { readVerdictFile } from "./verdict-file.js";
import type { Reason, Tier, VerdictKind } from "./verdict.js";

export interface MachineHold {
  verdict: VerdictKind;
  reason: Reason;
  /** The start waits now. */
  held: boolean;
  /** The machine would hold it (also with the writer in shadow, or for `interactive`). */
  wouldHold: boolean;
}

export interface MachineHoldOptions {
  now?: number;
  /** The verdict file; absent: this process's resolved path. */
  file?: string;
}

export function machineHold(tier: Tier, opts: MachineHoldOptions = {}): MachineHold {
  const read = opts.file === undefined ? readVerdictFile(opts.now ?? Date.now()) : readVerdictFile(opts.now ?? Date.now(), opts.file);
  if (!read) return { verdict: "unknown", reason: "no-reading", held: false, wouldHold: false };
  if (read.stale || read.verdict === "unknown") return { verdict: "unknown", reason: read.reason, held: false, wouldHold: false };
  if (read.verdict === "go") return { verdict: "go", reason: read.reason, held: false, wouldHold: read.record.wouldHold };
  const held = tier !== "interactive" && read.record.hold;
  return { verdict: held ? "hold" : "go", reason: read.reason, held, wouldHold: true };
}
