/** The words of the two conversation notices (a clear, a part missing) — drawn by the chat, copied by the export. */

import { t, tp } from "../i18n/index.js";
import type { CarryMark } from "../transforms.js";

/** What was carried over a clear, as one line: "Carried over: handoff · 2 pinned messages · automatically". Pure. */
export function carryLine(carry: CarryMark | undefined): string {
  const bits = [t(`conversation.carry.${carry?.kind ?? "none"}` as const)];
  if (carry?.pins) bits.push(tp("conversation.carry.pins", carry.pins, { count: carry.pins }));
  if (carry?.automatic) bits.push(t("conversation.carry.automatic"));
  return t("conversation.carry.line", { what: bits.join(" · ") });
}

/** A notice the GUI words itself (the CLI stores no text for these): null for the kinds that carry their own. Pure. */
export function conversationNotice(kind: string, carry?: CarryMark): { text: string; detail?: string; tip: string } | null {
  if (kind === "cleared") return { text: t("conversation.cleared"), detail: carryLine(carry), tip: t("conversation.cleared.tip") };
  if (kind === "part-missing") return { text: t("conversation.partMissing"), tip: t("conversation.partMissing.tip") };
  return null;
}
