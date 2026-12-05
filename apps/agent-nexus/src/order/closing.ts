/**
 * Closing lines by code (road-to-one-harness-under-every-product 5.8, D16,
 * D18): *unrequested*, *readings* and *altered meaning* are appended from the
 * reviewer's verdict, never from the worker's summary. Until a reviewer runs,
 * code computes what it can: the changed files no order item points at (the
 * dial's own `untargeted-file` signal) and the process instructions counted in
 * process.ts. The reviewer net is then shown as `unavailable`, never as checked.
 *
 * Nexus shows the same lines as a card (gui/src/v3/closing-card.tsx) and a
 * `departs` verdict as a Needs-you item (departsCandidate).
 */

import type { Candidate } from "../attention.js";
import { dial, type OrderRecord, type ResultRecord, type ReviewVerdict } from "../vendor/harness/index.js";
import { checkProcess, recognizer, type ProcessCheck, type ProcessEvidence } from "./process.js";
import { CLOSING_TEXTS, CLOSING_TEXT_VERSION } from "./texts.js";

/** D18: what a net did for this run. */
export type NetStatus = "enforced" | "advisory" | "unavailable";

export interface Closing {
  textVersion: string;
  /** Where readings and altered meaning came from: a reviewer's verdict, or code alone. */
  source: "verdict" | "code";
  unrequested: string[];
  readings: string[];
  alteredMeaning: ReviewVerdict["alteredMeaning"];
  /** Process instructions counted by code (5.7). */
  process: ProcessCheck[];
  /** The verdict's overall; null without a reviewer. */
  overall: ReviewVerdict["overall"] | null;
  status: { reviewer: NetStatus; unrequested: NetStatus; process: NetStatus };
}

export interface ClosingInput extends ProcessEvidence {
  order: OrderRecord;
  result: ResultRecord;
  verdict?: ReviewVerdict | null;
}

/**
 * Whether the order names any file. The same test as the dial's own (its
 * `orderPointsAt` is not exported by the package yet): without a named file the
 * dial raises no `untargeted-file`, and an empty list would read as "nothing
 * unrequested" when code simply cannot tell.
 */
const ORDER_NAMES_FILES = /[\w.-]+\/[\w./-]+|\b[\w-]+\.[a-z][a-z0-9]{0,4}\b/i;

/** The files code can name as unrequested; null when the order names no file at all, so code cannot tell. */
function unrequestedByCode(order: OrderRecord, result: ResultRecord): string[] | null {
  if (!ORDER_NAMES_FILES.test(order.items.map((i) => i.text).join("\n"))) return null;
  return [...new Set(dial({ diff: result.diff, order, ledger: result.ledger }).hints.filter((h) => h.kind === "untargeted-file").map((h) => h.path!))];
}

/** The closing lines of a run. Pure. */
export function closingLines(input: ClosingInput): Closing {
  const byCode = unrequestedByCode(input.order, input.result);
  const v = input.verdict ?? null;
  const unrequested = [...new Set([...(v?.unrequested ?? []), ...(byCode ?? [])])];
  return {
    textVersion: CLOSING_TEXT_VERSION,
    source: v ? "verdict" : "code",
    unrequested,
    readings: v ? [...v.readings] : [],
    alteredMeaning: v ? [...v.alteredMeaning] : [],
    process: checkProcess(input.order, input),
    overall: v?.overall ?? null,
    status: { reviewer: v ? "enforced" : "unavailable", unrequested: v || byCode ? "enforced" : "unavailable", process: "enforced" },
  };
}

/** The closing lines as CLI text, in the words of the closing's own text version. Pure. */
export function closingText(c: Closing): string {
  const w = CLOSING_TEXTS[c.textVersion];
  if (!w) throw new Error(`unknown closing text version ${c.textVersion}`);
  const lines: string[] = [];
  lines.push(`${w.unrequested}: ${c.status.unrequested === "unavailable" ? w.unavailable : c.unrequested.length ? c.unrequested.join(", ") : "—"}`);
  if (c.readings.length) lines.push(`${w.readings}: ${c.readings.join("; ")}`);
  for (const a of c.alteredMeaning) lines.push(`${w.altered}: ${a.what}: ${a.before} → ${a.after}`);
  for (const p of c.process.filter((x) => x.state === "not-met")) lines.push(`${w.notMet}: ${recognizer(p.instruction).label} (${p.count})`);
  if (c.overall) lines.push(`${w.overall}: ${c.overall}`);
  lines.push(`${w.reviewer}: ${c.status.reviewer === "unavailable" ? w.unavailable : c.status.reviewer}`);
  return lines.join("\n");
}

/** A `departs` verdict waits for the owner as a Needs-you item; anything else does not. Pure. */
export function departsCandidate(c: Closing, at: { session: string; who: string; since: string }): Candidate | null {
  if (c.overall !== "departs") return null;
  const detail = [...c.alteredMeaning.map((a) => `${a.what}: ${a.before} → ${a.after}`), ...c.unrequested].join(" · ");
  return {
    kind: "order",
    subject: at.session,
    session: at.session,
    who: at.who,
    what: "result departs from the order",
    ...(detail ? { detail } : {}),
    since: at.since,
    version: `${c.textVersion}:${c.unrequested.join(",")}:${c.alteredMeaning.map((a) => a.what).join(",")}`,
  };
}
