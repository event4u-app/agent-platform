/**
 * The order and result records of a bridged session (road-to-one-harness-
 * under-every-product 5.1, D13). Code collects both; no model reads anything
 * here and no token is spent.
 *
 * The order record holds the owner's turns only, in the order they came: the
 * first one is the task, a turn that opens with a correction marker replaces
 * the task or correction before it (later wins), an answered question is an
 * answer, a turn that is a process instruction is one. The agent's text, a
 * notice the agent's program adds in the user role, and a turn the host says
 * the owner did not type (8.4) never enter.
 *
 * The result record holds the diff against the session's starting state
 * (start-state.ts), the ledger lines the host recorded (none: empty, never
 * invented), the test files the run changed, and the worker's closing message
 * cut into claims to test — it enters nowhere else.
 */

import type { AsEvent } from "../timeline/events.js";
import { CLAIM_MAX_CHARS, TEST_FILE, type DiffFile, type LedgerEntry, type OrderItem, type OrderRecord, type ResultRecord } from "../vendor/harness/index.js";
import { recognizes } from "./process.js";

/** A turn that opens with one of these corrects what came before it (en, de). */
export const CORRECTION_MARKERS: readonly RegExp[] = [
  /^(?:no|nope|wait|actually|instead|correction|scratch that|not that|rather|change of plan)\b/i,
  /^(?:nein|doch nicht|stopp|halt|korrektur|lieber|stattdessen|eigentlich|nicht so|anders)\b/i,
];

export const isCorrection = (text: string): boolean => CORRECTION_MARKERS.some((re) => re.test(text.trim()));

export interface OrderOptions {
  /** Whether a user turn is the owner's own typed turn; absent: every user turn is. */
  ownerTurn?: (id: string) => boolean;
}

/** The order record from a session's timeline. Pure. */
export function orderFromTimeline(events: readonly AsEvent[], o: OrderOptions = {}): OrderRecord {
  const items: OrderItem[] = [];
  const at = new Map<string, string>();
  let lastOrder: string | undefined;
  for (const e of events) {
    if (e.t === "turn" && e.at) at.set(e.id, e.at);
    else if (e.t === "message" && e.role === "user") {
      if (o.ownerTurn && !o.ownerTurn(e.id)) continue;
      const text = e.text.trim();
      if (!text) continue;
      const when = at.get(e.id) ?? "unknown";
      if (!lastOrder) {
        items.push({ id: e.id, kind: "task", text, at: when });
        lastOrder = e.id;
      } else if (isCorrection(text)) {
        items.push({ id: e.id, kind: "correction", text, at: when, replaces: lastOrder });
        lastOrder = e.id;
      } else if (recognizes(text).length > 0) {
        items.push({ id: e.id, kind: "process", text, at: when });
      } else {
        items.push({ id: e.id, kind: "task", text, at: when });
        lastOrder = e.id;
      }
    } else if (e.t === "question.resolved" && e.answers) {
      const text = Object.entries(e.answers)
        .map(([q, a]) => `${q} → ${a}`)
        .join("\n");
      if (text) items.push({ id: e.id, kind: "answer", text, at: at.get(e.id) ?? "unknown" });
    }
  }
  return { items };
}

/** The items still in force: an item a later one replaces drops out. Pure. */
export function effectiveItems(order: OrderRecord): OrderItem[] {
  const replaced = new Set(order.items.map((i) => i.replaces).filter((x): x is string => !!x));
  return order.items.filter((i) => !replaced.has(i.id));
}

/** The worker's closing message as claims: one per sentence or list line, each at most CLAIM_MAX_CHARS. Pure. */
export function claimsOf(text: string): string[] {
  return text
    .split(/\n+/)
    .map((l) => l.replace(/^\s*(?:[-*•]|\d+[.)])\s+/, "").trim())
    .flatMap((l) => l.split(/(?<=[.!?])\s+(?=[A-ZÄÖÜ0-9])/))
    .map((c) => c.trim())
    .filter(Boolean)
    .map((c) => (c.length > CLAIM_MAX_CHARS ? c.slice(0, CLAIM_MAX_CHARS) : c));
}

/** The result record. `ledger` absent: none was recorded, so it is empty. Pure. */
export function resultRecord(r: { start: string; diff: DiffFile[]; ledger?: LedgerEntry[]; closing?: string | null }): ResultRecord {
  return {
    start: r.start,
    diff: r.diff,
    ledger: r.ledger ?? [],
    testsChanged: r.diff.filter((f) => TEST_FILE.test(f.path)).map((f) => f.path),
    claims: claimsOf(r.closing ?? ""),
  };
}
