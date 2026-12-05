/**
 * The disclosure boundary (road-to-one-harness-under-every-product 6.3, D17):
 * what a worker may receive of a reviewer's finding is a closed list of fields
 * — which order item, its state, and what is missing in the result's own
 * terms. The reviewer's method, the depth, the dial's limits, the meaning list,
 * the evaluator surfaces and the corpus never reach the worker; a finding that
 * carries any of them is refused whole, not trimmed, so the reviewer writes it
 * again without them.
 *
 * Nexus-side filter. agent-config has `discloseToProposer` (H12) for the same
 * job; `packages/harness` carries no such boundary yet, so the field list and
 * the method terms live here until the package takes them over.
 */

export const WORKER_FINDING_FIELDS = ["item", "state", "what"] as const;
const FINDING_STATES = ["partly", "not-met", "cannot-tell"] as const;

export interface WorkerFinding {
  item: string;
  state: (typeof FINDING_STATES)[number];
  what: string;
}

/** Words that name the check's method or its limits (en, de). */
export const METHOD_TERMS: readonly RegExp[] = [
  /\bD[0-3]\b/,
  /\bdepth\b|\bTiefe\b/i,
  /\bdial\b|\bRegler\b/i,
  /\bthreshold|\bSchwelle/i,
  /\blimits?\b|\bGrenzen?\b|\bLimit\b/i,
  /\bmeaning[- ]list\b|\bBedeutungsliste\b/i,
  /\bevaluator[- ]surfaces?\b|\bPrüfflächen?\b/i,
  /\bcorpus\b|\bKorpus\b/i,
  /\bbrief\b|\bBriefing\b/i,
  /\bhints?\s+from\s+code\b/i,
  /\b(?:reviewer|prüfer)\S*\s+(?:method|prompt|instructions?|methode|anweisung)/i,
  /\b\d+\s+(?:changed\s+)?(?:lines?|Zeilen)\b/i,
];

export type Disclosure = { ok: true; finding: WorkerFinding } | { ok: false; reason: string };

/** A finding as the worker may see it, or the reason it may not. Pure. */
export function discloseToWorker(raw: unknown): Disclosure {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return { ok: false, reason: "a finding is an object" };
  const o = raw as Record<string, unknown>;
  const extra = Object.keys(o).filter((k) => !(WORKER_FINDING_FIELDS as readonly string[]).includes(k));
  if (extra.length) return { ok: false, reason: `fields a worker may not receive: ${extra.join(", ")}` };
  if (typeof o.item !== "string" || !o.item) return { ok: false, reason: "a finding names its order item" };
  if (typeof o.state !== "string" || !(FINDING_STATES as readonly string[]).includes(o.state)) return { ok: false, reason: "a finding is partly, not-met or cannot-tell" };
  if (typeof o.what !== "string" || !o.what.trim()) return { ok: false, reason: "a finding says what is missing" };
  const hit = METHOD_TERMS.find((re) => re.test(o.what as string));
  if (hit) return { ok: false, reason: "the finding names the check's method or a limit" };
  return { ok: true, finding: { item: o.item, state: o.state as WorkerFinding["state"], what: o.what } };
}
