// Generated from packages/agent-core by its bin/vendor.mjs. Do not edit; change the package and re-run.
/**
 * A conversation across clears (road-to-a-window-that-keeps-its-conversation,
 * D1, step 1.1): the chain of recorded `cleared` edges. Its identity is the
 * first part (the root); the session that runs now is the last (the tip). No
 * table of its own: the host reads the edges from its lineage records (Agent
 * Nexus: src/conversation-edges.ts) and passes them in. Pure.
 */

/** What a clear carried into its successor, as the record says. */
export interface CarryMark {
  kind: 'handoff' | 'note' | 'none';
  pins?: number;
  automatic?: boolean;
}

/** One recorded clear: `child` started where `parent` was cleared. Keys are `provider/account/sessionId`. */
export interface ClearedEdge {
  child: string;
  parent: string;
  carry?: CarryMark;
}

/** A conversation: `parts` oldest first, `parts[0]` is the root, the last part the tip. */
export interface Conversation {
  root: string;
  parts: string[];
  tip: string;
  clears: number;
}

/**
 * One lookup over `edges`, for asking about many keys. A part with two recorded
 * parents, or two recorded successors, takes the edge recorded last (later in
 * `edges`). A loop in the records is broken at its smallest key, which then has
 * no parent — the same answer from every start. A self edge is no edge.
 */
export function conversationIndex(edges: readonly ClearedEdge[]): (key: string) => Conversation {
  const parentOf = new Map<string, string>();
  const order = new Map<string, number>();
  edges.forEach((e, i) => {
    if (!e.child || !e.parent || e.child === e.parent) return;
    parentOf.set(e.child, e.parent);
    order.set(e.child, i);
  });

  // Break every loop at its smallest key; a key's parents are walked once.
  const state = new Map<string, 1 | 2>();
  for (const start of [...parentOf.keys()].sort()) {
    const path: string[] = [];
    let cur: string | undefined = start;
    while (cur !== undefined && !state.has(cur)) {
      state.set(cur, 1);
      path.push(cur);
      cur = parentOf.get(cur);
    }
    if (cur !== undefined && state.get(cur) === 1) {
      const loop = path.slice(path.indexOf(cur));
      parentOf.delete(loop.reduce((a, b) => (b < a ? b : a)));
    }
    for (const p of path) state.set(p, 2);
  }

  const next = new Map<string, string>();
  for (const [child, parent] of parentOf) {
    const have = next.get(parent);
    if (have === undefined || order.get(child)! > order.get(have)!) next.set(parent, child);
  }

  const byRoot = new Map<string, Conversation>();
  return (key: string): Conversation => {
    let root = key;
    const up = new Set<string>([root]);
    for (let p = parentOf.get(root); p !== undefined && !up.has(p); p = parentOf.get(root)) {
      up.add(p);
      root = p;
    }
    const known = byRoot.get(root);
    if (known) return { ...known, parts: [...known.parts] };
    const parts = [root];
    const seen = new Set(parts);
    for (let c = next.get(root); c !== undefined && !seen.has(c); c = next.get(c)) {
      seen.add(c);
      parts.push(c);
    }
    const conv: Conversation = { root, parts, tip: parts[parts.length - 1], clears: parts.length - 1 };
    byRoot.set(root, conv);
    return { ...conv, parts: [...parts] };
  };
}

/** The conversation `key` is a part of; a key without edges is its own one-part conversation. */
export function conversationOf(key: string, edges: readonly ClearedEdge[]): Conversation {
  return conversationIndex(edges)(key);
}

/** The session that runs now in the conversation `root` names (any part works). */
export function tipOf(root: string, edges: readonly ClearedEdge[]): string {
  return conversationOf(root, edges).tip;
}
