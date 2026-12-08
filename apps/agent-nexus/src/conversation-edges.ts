/**
 * The conversation a session is a part of (road-to-a-window-that-keeps-its-
 * conversation, D1/D5, steps 1.1 and 1.4). The chain rules are the session
 * core's (src/vendor/agent-core/conversation.ts); this file reads the edges and
 * folds the list.
 *
 * An edge is only ever a recorded `cleared` lineage on a SessionStart in the
 * hook ring — written by the hook (a `/clear` in the same Claude process) or by
 * the bridge that started the successor. Never inferred from timing, folders or
 * names (ADR-007, D2).
 */

import { eventFile, readEvents, type HookEventRecord } from "./hooks.js";
import { ROOT } from "./profiles.js";
import type { CarryMark, ClearedEdge, Conversation } from "./vendor/agent-core/index.js";

const CARRY_KINDS = new Set(["handoff", "note", "none"]);

/** A carry mark as recorded, or undefined when it is not one. Only counts and a flag are kept. */
function carryOf(v: unknown): CarryMark | undefined {
  if (!v || typeof v !== "object") return undefined;
  const o = v as Record<string, unknown>;
  if (typeof o.kind !== "string" || !CARRY_KINDS.has(o.kind)) return undefined;
  return {
    kind: o.kind as CarryMark["kind"],
    ...(Number.isInteger(o.pins) && (o.pins as number) >= 0 ? { pins: o.pins as number } : {}),
    ...(typeof o.automatic === "boolean" ? { automatic: o.automatic } : {}),
  };
}

/** Every recorded clear of one provider, in ring order per account. A bare parent id is in the child's account. Pure. */
export function clearedEdges(provider: string, eventsByAccount: ReadonlyMap<string, readonly HookEventRecord[]>): ClearedEdge[] {
  const out: ClearedEdge[] = [];
  for (const [account, events] of eventsByAccount) {
    for (const e of events) {
      if (e.event !== "SessionStart" || !e.sessionId || e.lineage?.kind !== "cleared" || !e.lineage.parent) continue;
      const parent = e.lineage.parent.includes("/") ? e.lineage.parent : `${provider}/${account}/${e.lineage.parent}`;
      const carry = carryOf((e.lineage as { carry?: unknown }).carry);
      out.push({ child: `${provider}/${account}/${e.sessionId}`, parent, ...(carry ? { carry } : {}) });
    }
  }
  return out;
}

/** The recorded clears of `accounts`, read from their hook rings. */
export function readClearedEdges(provider: string, accounts: readonly string[], root = ROOT): ClearedEdge[] {
  return clearedEdges(provider, new Map(accounts.map((a) => [a, readEvents(eventFile(root, provider, a))])));
}

/** What the fold reads of a `sessions --json` row. */
interface ListRow {
  provider: string;
  profile?: string;
  sessionId?: string;
  summary?: unknown;
  parent?: unknown;
  children?: unknown;
  childCount?: unknown;
}

const keyOfRow = (r: ListRow): string | null => (r.profile && r.sessionId ? `${r.provider}/${r.profile}/${r.sessionId}` : null);

/**
 * One row per conversation (1.4): a `cleared` successor is never a row of its
 * own. The row stands under the root's key with the tip's state — the tip's row
 * when it is listed, else the newest listed part — and the root's summary when
 * the root is listed. A parent or child that is a part of the same conversation
 * is dropped; `rootFields(rootKey, rootRow)` adds what is stored per root (its
 * parent, its library entry). Every row with a key gets `conversation`; a row
 * without one (a window before its first turn) passes through. Order: the
 * standing row takes its representative's place. Pure.
 */
export function foldConversations<R extends ListRow>(
  rows: readonly R[],
  conversationOf: (key: string) => Conversation,
  rootFields: (rootKey: string, rootRow: R | undefined) => Record<string, unknown>,
): (R & { conversation: Conversation })[] {
  const convs = rows.map((r) => {
    const key = keyOfRow(r);
    return key ? conversationOf(key) : null;
  });
  const byKey = new Map<string, R>();
  rows.forEach((r) => {
    const key = keyOfRow(r);
    if (key) byKey.set(key, r);
  });
  /** The listed row that speaks for a conversation: its tip, else the newest listed part. */
  const repOf = (c: Conversation): R | undefined => [...c.parts].reverse().map((p) => byKey.get(p)).find((r) => r !== undefined);

  const out: (R & { conversation: Conversation })[] = [];
  rows.forEach((r, i) => {
    const c = convs[i];
    if (!c) return void out.push(r as R & { conversation: Conversation });
    if (repOf(c) !== r) return;
    if (c.parts.length === 1) return void out.push({ ...r, conversation: c });
    const parts = new Set(c.parts);
    const rootRow = byKey.get(c.root);
    const [, account, ...id] = c.root.split("/");
    const stand: Record<string, unknown> = { ...(r as Record<string, unknown>), profile: account, sessionId: id.join("/") };
    if (rootRow && "summary" in rootRow) stand.summary = rootRow.summary;
    if (typeof stand.parent === "string" && parts.has(stand.parent)) delete stand.parent;
    if (Array.isArray(r.children)) {
      const kept = (r.children as { sessionKey?: string }[]).filter((ch) => !ch.sessionKey || !parts.has(ch.sessionKey));
      stand.children = kept;
      if (typeof r.childCount === "number") stand.childCount = r.childCount - (r.children.length - kept.length);
    }
    Object.assign(stand, rootFields(c.root, rootRow), { conversation: c });
    out.push(stand as unknown as R & { conversation: Conversation });
  });
  return out;
}

/** What a ref candidate needs for the fold (agent-core's RefCandidate). */
interface Candidate {
  key: string;
  title: string | null;
}

/**
 * A ref names a conversation once (1.1, 1.4): its gathered parts fold into one
 * candidate, the tip's (else the newest gathered part), so the key a ref gives
 * is the session that runs now. Its title is the root's: the stored name, else
 * the root's own title when gathered. Order: the kept candidate's place. Pure.
 */
export function foldCandidates<C extends Candidate>(cands: readonly C[], conversationOf: (key: string) => Conversation, names: ReadonlyMap<string, string>): C[] {
  const convs = cands.map((c) => conversationOf(c.key));
  const byKey = new Map(cands.map((c) => [c.key, c]));
  const out: C[] = [];
  cands.forEach((c, i) => {
    const conv = convs[i];
    if (conv.parts.length === 1) return void out.push(c);
    const rep = [...conv.parts].reverse().map((p) => byKey.get(p)).find((x) => x !== undefined);
    if (rep !== c) return;
    // The root's stored name; one an older version stored under a later part (newest first); the root's own title.
    const title = names.get(conv.root) ?? [...conv.parts].reverse().map((p) => names.get(p)).find((n) => n !== undefined) ?? byKey.get(conv.root)?.title ?? c.title;
    out.push(title === c.title ? c : { ...c, title });
  });
  return out;
}
