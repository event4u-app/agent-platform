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
// the guard off. The same file is in Agent Nexus; keep the two equal.
import * as fs from "node:fs";
import * as path from "node:path";

import { describeRefusal, type GuardRefusal, guardWrite, REDACTED, redactForWrite, requireGuard, type WriteGuard } from "./vendor/secret-guard/index.js";

const PRODUCT = "agent-switch";

const root = (): string => process.env.AGENT_SWITCH_HOME ?? path.join(process.env.HOME ?? process.env.USERPROFILE ?? ".", ".agent-switch");
export const guardDir = (): string => path.join(root(), "guard");
const hitsFile = (): string => path.join(guardDir(), "hits.json");
// Both products share the root; each holds and replays only its own entries.
export const quarantineDir = (): string => path.join(guardDir(), "quarantine", PRODUCT);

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
    const v = JSON.parse(fs.readFileSync(hitsFile(), "utf8"));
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
    fs.mkdirSync(guardDir(), { recursive: true, mode: 0o700 });
    fs.writeFileSync(hitsFile(), JSON.stringify(hits, null, 2) + "\n", { mode: 0o600 });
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
    fs.mkdirSync(quarantineDir(), { recursive: true, mode: 0o700 });
    const file = path.join(quarantineDir(), `${store.replace(/[^A-Za-z0-9._-]/g, "_")}.jsonl`);
    fs.appendFileSync(file, JSON.stringify({ at: new Date().toISOString(), store, text } satisfies Held) + "\n", { mode: 0o600 });
  } catch {
    // nowhere to hold it: the write is dropped rather than stored unguarded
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

/** What is held, per store; no text. */
export function quarantineState(): QuarantineState {
  const stores: Record<string, number> = {};
  let total = 0;
  try {
    for (const f of fs.readdirSync(quarantineDir())) {
      if (!f.endsWith(".jsonl")) continue;
      const n = fs.readFileSync(path.join(quarantineDir(), f), "utf8").split("\n").filter(Boolean).length;
      if (n) {
        stores[f.slice(0, -".jsonl".length)] = n;
        total += n;
      }
    }
  } catch {
    // no quarantine folder: nothing held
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
 * never removed with the drained one. While the guard still fails, everything
 * stays held.
 */
export function rearmGuard(): Rearm {
  const out: Rearm = { working: false, replayed: 0, refused: 0, superseded: 0, kept: 0 };
  const probe = guard()("guard.probe", "probe");
  if (!probe.ok) return out;
  out.working = true;
  let files: string[] = [];
  try {
    files = fs.readdirSync(quarantineDir()).filter((f) => f.endsWith(".jsonl"));
  } catch {
    return out;
  }
  for (const f of files) {
    const file = path.join(quarantineDir(), f);
    const draining = `${file}.draining-${process.pid}`;
    try {
      fs.renameSync(file, draining);
    } catch {
      continue;
    }
    for (const line of fs.readFileSync(draining, "utf8").split("\n").filter(Boolean)) {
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
    fs.rmSync(draining, { force: true });
  }
  return out;
}
