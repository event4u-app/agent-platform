/**
 * What a held start says (road-to-environments-started-from-nexus 4.2). Agent Environment gates a start on the machine's
 * capacity verdict and the container engine's memory itself (its contract, Capacity before a start): a person's start
 * never waits and its `accepted` answer carries `capacity: {verdict, wouldHold, machine, engine}`; an agent's start is
 * refused with `needs: "capacity"`. The product's own sentences are English, so the window reads the two readings
 * and says the reason in its own language; the machine's reason code picks the sentence and is never shown.
 */

import type { EnvironmentAnswer } from "./ipc.js";
import { t } from "./i18n/index.js";

const obj = (x: unknown): Record<string, unknown> | null => (x && typeof x === "object" && !Array.isArray(x) ? (x as Record<string, unknown>) : null);
/** The machine's reason codes (docs/contracts/machine-capacity.md § Reason codes) by what they say. Any other code,
 *  including `hold-pending`, `stale`, `no-reading` and one a newer product adds, is read as the generic wait. */
const MEMORY_CODES = new Set(["memory-low", "cgroup-memory", "memory-pressure", "mac-pressure-warn", "mac-pressure-critical"]);
const BUSY_CODES = new Set(["load-high", "cpu-pressure"]);

/** The translated reason a `capacity` object holds a start, or null when nothing holds. Pure. */
export function capacityReasonOf(capacity: unknown): string | null {
  const c = obj(capacity);
  if (!c) return null;
  const wouldHold = Array.isArray(c.wouldHold) && c.wouldHold.length > 0;
  const machine = obj(c.machine);
  const engine = obj(c.engine);
  const parts: string[] = [];
  if (machine?.verdict === "hold") {
    const code = typeof machine.reason === "string" ? machine.reason : "";
    parts.push(MEMORY_CODES.has(code) ? t("environments.capacity.machineMemory") : BUSY_CODES.has(code) ? t("environments.capacity.machineBusy") : t("environments.capacity.generic"));
  }
  if (engine?.verdict === "hold") parts.push(t("environments.capacity.engine"));
  if (parts.length) return parts.join(" ");
  return wouldHold ? t("environments.capacity.generic") : null;
}

/** The reason a successful `up`/`start` would have been held for, or null. Pure. */
export function heldStartOf(answer: EnvironmentAnswer): string | null {
  return answer.ok ? capacityReasonOf(answer.value.capacity) : null;
}

/** "Not started: <reason>" for an agent's start refused on capacity; null for any other answer. Pure. */
export function refusedCapacityOf(answer: EnvironmentAnswer): string | null {
  if (answer.ok || answer.detail?.needs !== "capacity") return null;
  return t("environments.capacity.notStarted", { reason: capacityReasonOf(answer.detail.capacity) ?? t("environments.capacity.generic") });
}
