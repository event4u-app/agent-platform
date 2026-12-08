/**
 * The launch record a session continues (road-to-projects-that-know-their-
 * repositories 2.3, J5/J6). A `/clear` successor and a cross-account takeover
 * start without a launch record of their own; they read the record of the
 * session they continue, through recorded edges only (a `cleared` or
 * `continued_from` lineage on a SessionStart in the hook ring). Never inferred
 * from folders, timing or names, and nothing is written: the carried values are
 * the record's own, so a later project edit changes nothing here.
 */

import { readClearedEdges } from "./conversation-edges.js";
import { eventFile, readEvents } from "./hooks.js";
import { findLaunchReadOnly, type LaunchRecord } from "./launches.js";
import { ROOT } from "./profiles.js";
import { storeFile } from "./store/store.js";
import type { ClearedEdge } from "./vendor/agent-core/index.js";

export interface CarryDeps {
  find(provider: string, account: string, sessionId: string): LaunchRecord | null;
  /** The same array every call for one account: the walk indexes it once per array. */
  clearedEdges(provider: string, account: string): readonly ClearedEdge[];
  /** The parent keys of every recorded `continued_from` SessionStart of that session in that account's ring, newest first. */
  continuedFrom(provider: string, account: string, sessionId: string): readonly string[];
}

export interface CarriedLaunch {
  record: LaunchRecord;
  via: "own" | "cleared" | "continued";
  /** The key of the session whose record answered. */
  from: string;
}

const MAX_HOPS = 32;

function split(key: string): { provider: string; account: string; id: string } | null {
  const [provider, account, ...rest] = key.split("/");
  return provider && account && rest.length ? { provider, account, id: rest.join("/") } : null;
}

const parentIndexes = new WeakMap<readonly ClearedEdge[], Map<string, string>>();

/** The one recorded parent of a cleared child (the latest, if a ring repeats it). */
function clearedParent(deps: CarryDeps, key: string): string | null {
  const k = split(key);
  if (!k) return null;
  const edges = deps.clearedEdges(k.provider, k.account);
  let idx = parentIndexes.get(edges);
  if (!idx) {
    idx = new Map();
    for (const e of edges) idx.set(e.child, e.parent);
    parentIndexes.set(edges, idx);
  }
  return idx.get(key) ?? null;
}

/**
 * The record `key` starts with or continues; null when no recorded edge leads to one.
 * Cleared edges are followed child to parent (nearest ancestor first); takeover edges
 * are tried from the session and from each of its ancestors. A takeover edge is walked
 * once, so a session that moved A to B to C to B still finds a valid older path, and a
 * true cycle ends with null.
 */
export function carriedLaunch(key: string, deps: CarryDeps): CarriedLaunch | null {
  const edgesSeen = new Set<string>();
  const walk = (start: string, continued: boolean, depth: number): CarriedLaunch | null => {
    const chain = [start];
    const inChain = new Set(chain);
    for (let p = clearedParent(deps, start); p && !inChain.has(p) && chain.length <= MAX_HOPS * 4; p = clearedParent(deps, p)) {
      chain.push(p);
      inChain.add(p);
    }
    for (let i = 0; i < chain.length; i++) {
      const k = split(chain[i]);
      const rec = k ? deps.find(k.provider, k.account, k.id) : null;
      if (rec) return { record: rec, via: continued ? "continued" : i === 0 ? "own" : "cleared", from: chain[i] };
    }
    if (depth >= MAX_HOPS) return null;
    for (const node of chain) {
      const k = split(node);
      if (!k) continue;
      for (const parent of deps.continuedFrom(k.provider, k.account, k.id)) {
        const edge = `${node}>${parent}`;
        if (edgesSeen.has(edge)) continue;
        edgesSeen.add(edge);
        const r = walk(parent, true, depth + 1);
        if (r) return r;
      }
    }
    return null;
  };
  return walk(key, false, 0);
}

/**
 * The deps over the real stores. Nothing here writes: the launch store is opened read-only
 * (an absent file is no record). Ring reads, edge maps and lookups are kept for the life of
 * the object; make one per list call, since one list asks for every row.
 */
export function defaultCarryDeps(root = ROOT, file = storeFile(root)): CarryDeps {
  const edges = new Map<string, ClearedEdge[]>();
  const continued = new Map<string, Map<string, string[]>>();
  const found = new Map<string, LaunchRecord | null>();
  const continuedOf = (provider: string, account: string) => {
    const k = `${provider}/${account}`;
    let m = continued.get(k);
    if (!m) {
      m = new Map();
      for (const e of readEvents(eventFile(root, provider, account))) {
        if (e.event !== "SessionStart" || !e.sessionId || e.lineage?.kind !== "continued_from" || !e.lineage.parent?.includes("/")) continue;
        const list = m.get(e.sessionId) ?? [];
        const at = list.indexOf(e.lineage.parent);
        if (at >= 0) list.splice(at, 1);
        list.unshift(e.lineage.parent); // the ring is oldest first: the newest ends up first
        m.set(e.sessionId, list);
      }
      continued.set(k, m);
    }
    return m;
  };
  return {
    find: (provider, account, sessionId) => {
      const k = `${provider}/${account}/${sessionId}`;
      if (!found.has(k)) found.set(k, findLaunchReadOnly(file, provider, account, sessionId));
      return found.get(k) ?? null;
    },
    clearedEdges: (provider, account) => {
      const k = `${provider}/${account}`;
      let e = edges.get(k);
      if (!e) edges.set(k, (e = readClearedEdges(provider, [account], root)));
      return e;
    },
    continuedFrom: (provider, account, sessionId) => continuedOf(provider, account).get(sessionId) ?? [],
  };
}

/** What a session's launch recorded, own or carried; null when no record is reachable. */
export function carriedReach(key: string, deps: CarryDeps = defaultCarryDeps()): { projectId: string | null; projectRevision: number | null; reach: string[] } | null {
  const c = carriedLaunch(key, deps);
  return c ? { projectId: c.record.projectId, projectRevision: c.record.projectRevision, reach: c.record.reach } : null;
}
