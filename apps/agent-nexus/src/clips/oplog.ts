// Collections merged by an operation log (docs/contracts/clips.md § "Devices and collection merge
// (C9)"). Each collection change is one op; the collections a store shows are a pure function of the
// set of ops it holds, so two stores holding the same ops show the same collections, whatever order
// the ops arrived in. Clips are named by content (kind and sha-256), never by a store's local id.
import { createHash } from "node:crypto";

export type OpKind = "create" | "rename" | "delete" | "add" | "remove";

/** d: the writing store's device id · s: its counter · t: its clock (ms) · c: the collection's uid · n: a name · k: a clip key. */
export interface Op {
  d: string;
  s: number;
  t: number;
  o: OpKind;
  c: string;
  n?: string;
  k?: string;
}

export interface MergedCollection {
  uid: string;
  name: string;
  /** Clip keys, sorted. */
  members: string[];
}

export const DEVICE_ID = /^[0-9a-f]{16}$/;
export const COLLECTION_UID = /^[0-9a-f]{32}$/;
export const CLIP_KEY = /^(?:text|file|image):[0-9a-f]{64}$/;
export const MAX_COLLECTION_NAME = 100;
/** The largest counter an op may carry: far above any real log, far below where integers stop being exact. */
export const MAX_OP_COUNTER = 2 ** 40;
/** How far ahead of the receiver's clock an incoming op may be stamped (24 h); later ones are refused. */
export const MAX_FUTURE_MS = 24 * 3600 * 1000;
/** The source app of a clip that arrived through a collection sync. */
export const SYNC_SOURCE_APP = "remote:sync";
const KINDS: readonly OpKind[] = ["create", "rename", "delete", "add", "remove"];
const NAMED = new Set<OpKind>(["create", "rename"]);
const KEYED = new Set<OpKind>(["add", "remove"]);
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;

/** A collection's uid from its name: the same name created on two machines is one collection. */
export const uidForName = (name: string): string => createHash("sha256").update(`collection\u0000${name}`).digest("hex").slice(0, 32);

/** A clip's key: its kind and the sha-256 of its bytes (a text clip's UTF-8). */
export const clipKey = (kind: string, digest: string): string => `${kind}:${digest}`;

/** A collection name as the store keeps it: 1-100 characters, no control character, no space at either end. */
export const validCollectionName = (n: unknown): n is string => typeof n === "string" && n.length > 0 && n.length <= MAX_COLLECTION_NAME && n === n.trim() && !CONTROL.test(n);

/** The op, or undefined for anything that is not exactly one (an unknown field refuses it). */
export function parseOp(x: unknown): Op | undefined {
  if (!x || typeof x !== "object" || Array.isArray(x)) return undefined;
  const f = x as Record<string, unknown>;
  const o = f.o as OpKind;
  if (typeof o !== "string" || !KINDS.includes(o)) return undefined;
  const allowed = new Set(["d", "s", "t", "o", "c", ...(NAMED.has(o) ? ["n"] : []), ...(KEYED.has(o) ? ["k"] : [])]);
  if (Object.keys(f).some((k) => !allowed.has(k))) return undefined;
  if (typeof f.d !== "string" || !DEVICE_ID.test(f.d)) return undefined;
  if (!Number.isSafeInteger(f.s) || (f.s as number) < 1 || (f.s as number) > MAX_OP_COUNTER) return undefined;
  if (!Number.isSafeInteger(f.t) || (f.t as number) < 0) return undefined;
  if (typeof f.c !== "string" || !COLLECTION_UID.test(f.c)) return undefined;
  const op: Op = { d: f.d, s: f.s as number, t: f.t as number, o, c: f.c };
  if (NAMED.has(o)) {
    if (!validCollectionName(f.n)) return undefined;
    op.n = f.n;
  }
  if (KEYED.has(o)) {
    if (typeof f.k !== "string" || !CLIP_KEY.test(f.k)) return undefined;
    op.k = f.k;
  }
  return op;
}

/** The total order every store agrees on: time, then device id, then counter. */
export function compareOps(a: Op, b: Op): number {
  return a.t - b.t || (a.d < b.d ? -1 : a.d > b.d ? 1 : 0) || a.s - b.s;
}

/** An op's whole content as one string: two ops are the same op when these are equal. */
export const opDigest = (o: Op): string => JSON.stringify([o.d, o.s, o.t, o.o, o.c, o.n ?? null, o.k ?? null]);

/** Of two ops with one (device, counter), the one every store keeps: the one whose fields sort last. */
export const preferOp = (a: Op, b: Op): Op => (opDigest(b) > opDigest(a) ? b : a);

function dedupe(input: readonly Op[]): Op[] {
  const byId = new Map<string, Op>();
  for (const op of input) {
    const id = `${op.d}:${op.s}`;
    const had = byId.get(id);
    byId.set(id, had ? preferOp(had, op) : op);
  }
  return [...byId.values()];
}

const later = (a: Op | undefined, b: Op): Op => (!a || compareOps(b, a) > 0 ? b : a);

/**
 * The collections the ops describe. Per collection: its name is the last create or rename (last
 * writer wins); a delete is a tombstone; it exists when its last create, rename or add comes after
 * its last delete. Per (collection, clip): a member when the last of its adds, its removes and the
 * collection's deletes is an add. Two ops with one (device, counter) keep the one whose fields sort
 * last. Two collections ending with one name: the one with the smaller uid keeps it, each other gets
 * a bracketed part of its uid (6, 8, 12, 16 or 32 characters, then a counter after it), allocated
 * against every name the result holds, so no two names are ever equal. Sorted by uid.
 */
export function mergeOps(input: readonly Op[]): MergedCollection[] {
  type Acc = { name?: Op; live?: Op; dead?: Op; keys: Map<string, Op> };
  const acc = new Map<string, Acc>();
  for (const op of dedupe(input)) {
    let a = acc.get(op.c);
    if (!a) acc.set(op.c, (a = { keys: new Map() }));
    if (op.o === "create" || op.o === "rename") a.name = later(a.name, op);
    if (op.o === "delete") a.dead = later(a.dead, op);
    else if (op.o !== "remove") a.live = later(a.live, op);
    if (op.k) a.keys.set(op.k, later(a.keys.get(op.k), op));
  }
  const out: MergedCollection[] = [];
  for (const uid of [...acc.keys()].sort()) {
    const a = acc.get(uid)!;
    if (!a.live || (a.dead && compareOps(a.live, a.dead) < 0)) continue;
    const members = [...a.keys.entries()].filter(([, op]) => op.o === "add" && !(a.dead && compareOps(op, a.dead) < 0)).map(([k]) => k);
    out.push({ uid, name: a.name?.n ?? `Synced ${uid.slice(0, 6)}`, members: members.sort() });
  }
  // Every name a collection keeps as is (the smallest uid per name) is reserved first, so a suffix
  // cannot take a name another collection holds literally.
  const taken = new Set<string>();
  const losers: MergedCollection[] = [];
  for (const c of out) (taken.has(c.name) ? losers.push(c) : taken.add(c.name));
  for (const c of losers) {
    const base = c.name;
    const candidates = function* (): Generator<string> {
      for (const n of [6, 8, 12, 16, 32]) yield suffixed(base, `(${c.uid.slice(0, n)})`);
      for (let i = 2; ; i++) yield suffixed(base, `(${c.uid}) ${i}`);
    };
    for (const name of candidates()) {
      if (taken.has(name)) continue;
      c.name = name;
      taken.add(name);
      break;
    }
  }
  return out;
}

const suffixed = (base: string, tail: string): string => `${base.slice(0, Math.max(1, MAX_COLLECTION_NAME - tail.length - 1)).trimEnd()} ${tail}`.slice(0, MAX_COLLECTION_NAME);

/**
 * The member keys this device may send: a member of a live collection through an add this device wrote
 * itself that no later remove or delete undid. An op another device wrote — a peer's own ops in a sync —
 * never makes a clip here sendable, so a peer cannot pull history out of this store by naming it.
 */
export function ownMembers(input: readonly Op[], device: string | undefined): Set<string> {
  const out = new Set<string>();
  if (!device) return out;
  const ops = dedupe(input);
  const dead = new Map<string, Op>();
  const removed = new Map<string, Op>();
  for (const op of ops) {
    if (op.o === "delete") dead.set(op.c, later(dead.get(op.c), op));
    if (op.o === "remove") removed.set(`${op.c} ${op.k}`, later(removed.get(`${op.c} ${op.k}`), op));
  }
  const live = new Map(mergeOps(ops).map((c) => [c.uid, new Set(c.members)]));
  for (const op of ops) {
    if (op.o !== "add" || op.d !== device || !live.get(op.c)?.has(op.k!)) continue;
    const undone = [dead.get(op.c), removed.get(`${op.c} ${op.k}`)].some((x) => x && compareOps(x, op) > 0);
    if (!undone) out.add(op.k!);
  }
  return out;
}
