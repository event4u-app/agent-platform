/**
 * Agent Switch and Agent Nexus write the same files under the state folder, and
 * each knows only part of what the other stores. A writer rebuilds the value it
 * is about to save over the stored one it was read from, so the other product's
 * data survives a save here.
 */

import * as fs from "node:fs";

type Obj = Record<string, unknown>;

const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);

function same(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((x, i) => same(x, b[i]));
  if (!isObj(a) || !isObj(b)) return false;
  const ka = Object.keys(a).filter((k) => a[k] !== undefined);
  const kb = Object.keys(b).filter((k) => b[k] !== undefined);
  return ka.length === kb.length && ka.every((k) => same(a[k], b[k]));
}

/**
 * `stored` is the parsed file, `seen` what this product's reader made of it,
 * `next` what it wants to write. A value left as read keeps its stored form, and
 * a member the reader did not take keeps its place. A member the reader took and
 * the writer removed stays removed, so a deliberate delete or rename still works.
 * Arrays are values: a changed array is written as `next`.
 */
export function keepUnknown(stored: unknown, seen: unknown, next: unknown): unknown {
  if (stored === undefined) return next;
  if (!isObj(stored) || !isObj(next)) return same(next, seen) ? stored : next;
  const known: Obj = isObj(seen) ? seen : {};
  const out: Obj = {};
  for (const [k, v] of Object.entries(stored)) {
    if (k in next) out[k] = keepUnknown(v, known[k], next[k]);
    else if (!(k in known)) out[k] = v;
  }
  for (const [k, v] of Object.entries(next)) if (!(k in out)) out[k] = v;
  return out;
}

/** The parsed file, or undefined when it is absent or not JSON. */
export function readStored(file: string): unknown {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return undefined;
  }
}
