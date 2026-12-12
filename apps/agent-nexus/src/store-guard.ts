// Every writer of a store passes this module (privacy roadmap D3, 2.2-2.4,
// 2.7). Two kinds of writer:
//
//   refuseSecrets   a write a person asked for (a name, an address, a message):
//                   a credential refuses it and the person is told which store
//                   and which category, never the value (D7).
//   cleanForStore   a write nobody can be asked about (hooks, logs, events): the
//   cleanJson       value is replaced with [redacted], the person is told once
//                   per process on stderr, and a local counter keeps the hits (D9).
//
// When the guard itself fails, an automated write is held in a local
// quarantine instead of being written unguarded or dropped; `rearmGuard` runs
// the guard over every held entry once it works again (2.7). No setting turns
// the guard off. The same file is in Agent Switch; keep the two equal.
// Its file access lives in ./store-guard-io.ts, one per product.
import { randomBytes } from "node:crypto";

import { appendHeld, claimHeld, heldPuttingBack, heldReadable, listHeld, readHeld, readHitsText, removeHeld, strandedAside, writeHitsText } from "./store-guard-io.js";
import { describeRefusal, type GuardRefusal, guardWrite, REDACTED, redactForWrite, requireGuard, type WriteGuard } from "./vendor/secret-guard/index.js";

const PRODUCT = "agent-nexus";

// Both products share the root; each holds and replays only its own entries.
export { guardDir, quarantineDir } from "./store-guard-io.js";

/** A write a person asked for was refused; the message names store and category only. */
export class StoreRefused extends Error {
  readonly refusal: GuardRefusal;
  constructor(refusal: GuardRefusal) {
    super(
      refusal.reason === "secret-found"
        ? `${describeRefusal(refusal)}. Nothing was saved; leave the credential out and try again.`
        : `${describeRefusal(refusal)}: the credential check is not working, so nothing was saved.`,
    );
    this.name = "StoreRefused";
    this.refusal = refusal;
  }
}

let active: WriteGuard | null | undefined = guardWrite;
/** Tests only: replace the guard (null = missing, a throwing function = broken). */
export function setGuardForTests(g: WriteGuard | null | undefined): void {
  active = g;
}
const guard = (): WriteGuard => requireGuard(active);

const told = new Set<string>();
function tell(line: string): void {
  if (told.has(line)) return;
  told.add(line);
  try {
    process.stderr.write(`${line}\n`);
  } catch {
    // stderr closed (daemon): the counter below still records it
  }
}

type Hits = Record<string, { count: number; categories: Record<string, number>; last: string }>;

/** Hits per store, kept on this machine; no value, no text. */
export function readGuardHits(): Hits {
  try {
    const t = readHitsText();
    if (!t) return {};
    const v = JSON.parse(t);
    return v && typeof v === "object" ? (v as Hits) : {};
  } catch {
    return {};
  }
}

function count(refusal: GuardRefusal): void {
  try {
    const hits = readGuardHits();
    const h = hits[refusal.store] ?? { count: 0, categories: {}, last: "" };
    h.count += 1;
    for (const f of refusal.findings) h.categories[f.kind] = (h.categories[f.kind] ?? 0) + 1;
    h.last = new Date().toISOString();
    hits[refusal.store] = h;
    writeHitsText(JSON.stringify(hits, null, 2) + "\n");
  } catch {
    // the counter is a convenience; the redaction already happened
  }
}

/** For a write a person asked for: throws {@link StoreRefused} on a credential or a broken guard. */
export function refuseSecrets(store: string, text: string): void {
  const r = guard()(store, text);
  if (!r.ok) throw new StoreRefused(r);
}

/** Every string in `value`, for a person-facing write of a structured value. */
export function refuseSecretsIn(store: string, value: unknown): void {
  for (const s of strings(value)) refuseSecrets(store, s);
}

function* strings(value: unknown): Generator<string> {
  if (typeof value === "string") yield value;
  else if (Array.isArray(value)) for (const v of value) yield* strings(v);
  else if (value && typeof value === "object") for (const [k, v] of Object.entries(value)) {
    yield k;
    yield* strings(v);
  }
}

type Held = { at: string; store: string; text: string };
const replayers = new Map<string, (text: string) => void>();

/** An append-style store registers how a held entry is written once the guard works again. */
export function onRearm(store: string, replay: (text: string) => void): void {
  replayers.set(store, replay);
}

function hold(store: string, text: string): void {
  try {
    appendHeld(`${store.replace(/[^A-Za-z0-9._-]/g, "_")}.jsonl`, JSON.stringify({ at: new Date().toISOString(), store, text } satisfies Held) + "\n");
  } catch {
    // nowhere to hold it (a link on the way included): the write is dropped rather than stored unguarded
  }
  tell(`${PRODUCT}: the credential check is not working; writes to ${store} are held in quarantine until it does (${PRODUCT} privacy status)`);
}

/**
 * For a write nobody can be asked about: the text to store, with every value
 * the guard finds replaced, or null when the guard failed and the text was held
 * in quarantine instead (the caller writes nothing).
 */
export function cleanForStore(store: string, text: string): string | null {
  const r = guard()(store, text);
  if (r.ok) return text;
  if (r.reason !== "secret-found") {
    hold(store, text);
    return null;
  }
  count(r);
  tell(`${PRODUCT}: a credential was kept out of ${store} (${[...new Set(r.findings.map((f) => f.kind))].join(", ")}); the value was not stored`);
  return redactForWrite(store, text).text;
}

/** {@link cleanForStore} over every string of a structured value; null when the guard failed. */
export function cleanJson<T>(store: string, value: T): T | null {
  const text = JSON.stringify(value);
  if (text === undefined) return value;
  const r = guard()(store, text);
  if (r.ok) return value;
  if (r.reason !== "secret-found") {
    hold(store, text);
    return null;
  }
  const walk = (v: unknown): unknown => {
    if (typeof v === "string") return cleanForStore(store, v) ?? "";
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)]));
    return v;
  };
  const cleaned = walk(value) as T;
  // A value split across fields can pass field by field; the whole is checked once more.
  if (guard()(store, JSON.stringify(cleaned)).ok) return cleaned;
  const blank = (v: unknown): unknown =>
    typeof v === "string" ? REDACTED : Array.isArray(v) ? v.map(blank) : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, blank(x)])) : v;
  return blank(cleaned) as T;
}

export type QuarantineState = { stores: Record<string, number>; total: number };

/** `<store>.jsonl.draining-<pid>-<tag>`: a held file a re-arm claimed and has not finished. */
const DRAINING = /^(.+\.jsonl)\.draining-(\d+)(?:-[0-9a-f]+)?$/;

/**
 * The held file a quarantine entry belongs to (`<store>.jsonl`), or null for anything else. An entry a
 * stopped claim or remove left under its aside name, its own name taken meanwhile, belongs to the file it was.
 */
const heldFile = (f: string): string | null => {
  const was = strandedAside(f) ?? f;
  return DRAINING.exec(was)?.[1] ?? (was.endsWith(".jsonl") ? was : null);
};

/** A drain, or a stranded aside entry, this process or a gone one left: taken up again. One a live process holds is its own. */
function leftOver(f: string): boolean {
  if (strandedAside(f) !== null) return true;
  const m = DRAINING.exec(f);
  if (!m) return false;
  const pid = Number(m[2]);
  if (pid === process.pid) return true;
  try {
    process.kill(pid, 0);
    return false;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "ESRCH";
  }
}

/** What is held, per store; no text. A file a re-arm claimed but has not finished still counts. */
export function quarantineState(): QuarantineState {
  const stores: Record<string, number> = {};
  let total = 0;
  // No quarantine folder (or one the io module will not read): nothing held here.
  for (const f of listHeld()) {
    const base = heldFile(f);
    if (!base || heldPuttingBack(f)) continue;
    const n = (readHeld(f) ?? "").split("\n").filter(Boolean).length;
    if (n) {
      const store = base.slice(0, -".jsonl".length);
      stores[store] = (stores[store] ?? 0) + n;
      total += n;
    }
  }
  return { stores, total };
}

export type Rearm = { working: boolean; replayed: number; refused: number; superseded: number; kept: number };

/**
 * Once the guard works again: every held entry passes it. An entry with a
 * credential is dropped (and counted); a clean one is written by its store's
 * replay, or dropped as superseded where the store is rewritten whole on its
 * next write; one the guard fails on again stays held. Each file is renamed
 * before it is read, so a write held meanwhile lands in a fresh file and is
 * never removed with the drained one. A file a re-arm of this process or of a
 * gone one claimed and did not finish is taken up again; one that cannot be
 * read is not claimed. While the guard still fails, everything stays held.
 */
export function rearmGuard(): Rearm {
  const out: Rearm = { working: false, replayed: 0, refused: 0, superseded: 0, kept: 0 };
  const probe = guard()("guard.probe", "probe");
  if (!probe.ok) return out;
  out.working = true;
  for (const f of listHeld()) {
    const base = heldFile(f);
    if (!base || (base !== f && !leftOver(f)) || heldPuttingBack(f)) continue;
    // One that cannot be read (past the size limit, no permission) keeps its name and stays
    // counted: claimed, it would sit under a draining name nothing looks at again.
    if (!heldReadable(f)) continue;
    const draining = `${base}.draining-${process.pid}-${randomBytes(4).toString("hex")}`;
    if (!claimHeld(f, draining)) continue;
    const body = readHeld(draining);
    // Unreadable after all: left draining, never removed unread; the next re-arm takes it up again.
    if (body === null) continue;
    for (const line of body.split("\n").filter(Boolean)) {
      let held: Held;
      try {
        held = JSON.parse(line) as Held;
      } catch {
        out.superseded++;
        continue;
      }
      const r = guard()(held.store, held.text);
      if (!r.ok && r.reason !== "secret-found") {
        hold(held.store, held.text);
        out.kept++;
        continue;
      }
      if (!r.ok) {
        count(r);
        out.refused++;
        continue;
      }
      const replay = replayers.get(held.store);
      if (replay) {
        replay(held.text);
        out.replayed++;
      } else out.superseded++;
    }
    removeHeld(draining);
  }
  return out;
}
