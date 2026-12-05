/**
 * The order check's fixed texts (road-to-one-harness-under-every-product 5.1,
 * 6.4, m4 I6): the packet a reviewer reads and the closing lines a run ends
 * with. Byte-pinned: tests/order-texts.test.ts holds a hash per version (kept
 * there, apart from the words), so a
 * wording change is a new version beside the old one, and a record that names
 * an old version can still be rendered with the words it was written with.
 *
 * English only: the packet goes to a model, the closing lines are CLI output.
 * The GUI shows the same facts through its own translation tables.
 */

import type { Brief } from "../vendor/harness/index.js";

export interface PacketText {
  header: string;
  order: string;
  diff: string;
  ledger: string;
  tests: string;
  claims: string;
  hints: string;
  none: string;
}

export interface ClosingText {
  unrequested: string;
  readings: string;
  altered: string;
  notMet: string;
  overall: string;
  reviewer: string;
  unavailable: string;
}

/** Never edit a version in place; add the next one and move the current pointer. */
export const PACKET_TEXTS: Readonly<Record<string, PacketText>> = {
  "packet-v1": {
    header: "Compare the owner's order with the result. A pass means the result matches the order as written.",
    order: "Order (later items replace the ones they name):",
    diff: "Diff against the session's starting state:",
    ledger: "Ledger:",
    tests: "Test files the run changed:",
    claims: "The worker's claims (statements to test, not arguments):",
    hints: "Hints from code:",
    none: "(none)",
  },
};

export const CLOSING_TEXTS: Readonly<Record<string, ClosingText>> = {
  "closing-v1": {
    unrequested: "Unrequested",
    readings: "Readings",
    altered: "Altered meaning",
    notMet: "Not met",
    overall: "Overall",
    reviewer: "Reviewer",
    unavailable: "unavailable",
  },
};

export const PACKET_TEXT_VERSION = "packet-v1";
export const CLOSING_TEXT_VERSION = "closing-v1";


/** The reviewer's packet: the brief as text, in a fixed order, nothing added. Pure. */
export function renderPacket(brief: Brief, version: string = PACKET_TEXT_VERSION): string {
  const w = PACKET_TEXTS[version];
  if (!w) throw new Error(`unknown packet text version ${version}`);
  const list = (lines: string[]) => (lines.length ? lines : [`  ${w.none}`]);
  const out = [`text-version: ${version} (brief ${brief.textVersion})`, `depth: ${brief.depth}`, w.header, "", w.order];
  out.push(...list(brief.order.items.map((i) => `  ${i.id} [${i.kind}]${i.replaces ? ` replaces ${i.replaces}` : ""} ${i.text}`)));
  out.push("", w.diff);
  out.push(...list(brief.result.diff.flatMap((f) => [`  ${f.status} ${f.from ? `${f.from} → ` : ""}${f.path}`, ...f.removed.map((l) => `    -${l}`), ...f.added.map((l) => `    +${l}`)])));
  out.push("", w.ledger);
  out.push(...list(brief.result.ledger.map((l) => `  ${l.at} ${l.tool} ${l.effect.verb} ${l.effect.object} → ${l.verdict}/${l.outcome}`)));
  out.push("", w.tests);
  out.push(...list(brief.result.testsChanged.map((p) => `  ${p}`)));
  out.push("", w.claims);
  out.push(...list(brief.result.claims.map((c) => `  claim: ${c}`)));
  out.push("", w.hints);
  out.push(...list(brief.hints.map((h) => `  ${h.kind}${h.path ? ` ${h.path}` : ""}`)));
  return out.join("\n") + "\n";
}
