/**
 * One history for a conversation across clears (road-to-a-window-that-keeps-its-
 * conversation 2.1, 2.3; C3). The parts are read oldest first and joined; between
 * two parts stands a `cleared` notice, and a part whose transcript is gone is one
 * `part-missing` notice in its place — never a silently shorter history. The
 * notices are written here from the recorded edge (its carry mark), never stored. Pure.
 */

import type { CarryMark } from "../vendor/agent-core/index.js";
import type { AsEvent } from "./events.js";

export interface ChainPart {
  key: string;
  /** The part's events; null: its transcript is gone. */
  events: readonly AsEvent[] | null;
  /** What the clear into this part carried, as the edge records it. */
  carry?: CarryMark;
}

export const PART_MISSING_TEXT = "An earlier part of this conversation is no longer on disk.";

const CARRIED: Record<CarryMark["kind"], string> = { handoff: "the handoff", note: "a note the agent wrote", none: "" };

/** The divider's words, in English (the window draws its own from `kind` and `carry`). Pure. */
export function clearedText(carry: CarryMark | undefined): string {
  const head = `Context cleared here${carry?.automatic ? " (automatically)" : ""}: the agent does not have what is above.`;
  if (!carry) return head;
  const pins = carry.pins ? `${carry.pins} ${carry.pins === 1 ? "pin" : "pins"}` : "";
  const what = [CARRIED[carry.kind], pins].filter(Boolean).join(", ");
  return what ? `${head} Carried: ${what}.` : `${head} Nothing was carried.`;
}

/**
 * The conversation's events, oldest part first, each naming the part it came from (`part`; a
 * divider names the part it opens). A one-part conversation is its own events, untagged. Pure.
 */
export function chainEvents(parts: readonly ChainPart[]): AsEvent[] {
  const out: AsEvent[] = [];
  const many = parts.length > 1;
  parts.forEach((p, i) => {
    const part = many ? { part: p.key } : {};
    if (i > 0) out.push({ t: "notice", id: `cleared:${p.key}`, kind: "cleared", text: clearedText(p.carry), ...(p.carry ? { carry: { ...p.carry } } : {}), ...part });
    if (p.events === null) out.push({ t: "notice", id: `part-missing:${p.key}`, kind: "part-missing", text: PART_MISSING_TEXT, ...part });
    else if (many) for (const e of p.events) out.push({ ...e, ...part });
    else out.push(...p.events);
  });
  return out;
}
