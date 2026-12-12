// Slots: a small number per environment, reserved in the home under a lock and
// released only by a removal that takes the data with it. Every name and the
// entry port derive from it, so an address stays the same across stop and start.
import { type Env, layout, openHome, readJson, withLock, writeGuarded } from "./home.js";
import { busy } from "./errors.js";
import type { GuardInput } from "./guard.js";
import { readSettings } from "./settings.js";

export interface SlotRow {
  slot: number;
  env: string;
  at: string;
}

interface SlotFile {
  schema: 1;
  slots: SlotRow[];
}

function read(home: string): SlotFile {
  return readJson<SlotFile>(layout(home).slots) ?? { schema: 1, slots: [] };
}

export function listSlots(env: Env): SlotRow[] {
  const home = openHome(env, false);
  return home ? read(home).slots : [];
}

export function slotOf(env: Env, id: string): number | null {
  return listSlots(env).find((s) => s.env === id)?.slot ?? null;
}

/** The slot `id` holds, else the lowest free one, reserved now. */
export async function reserveSlot(env: Env, id: string, now: Date, guard?: GuardInput): Promise<number> {
  const home = openHome(env) as string;
  const max = readSettings(env).maxSlots;
  return withLock(layout(home).slotsLock, { what: "the slot table", waitMs: 15_000 }, () => {
    const f = read(home);
    const held = f.slots.find((s) => s.env === id);
    if (held) return held.slot;
    const taken = new Set(f.slots.map((s) => s.slot));
    let slot = 0;
    while (taken.has(slot)) slot++;
    if (slot >= max) throw busy(`all ${max} slots are reserved; remove an environment with --data, or raise slots.max`);
    f.slots.push({ slot, env: id, at: now.toISOString() });
    f.slots.sort((a, b) => a.slot - b.slot);
    writeGuarded("environment.slots", layout(home).slots, `${JSON.stringify(f, null, 2)}\n`, guard);
    return slot;
  });
}

/** The lowest slot a reservation would take now; writes nothing. */
export function predictSlot(env: Env, id: string): number {
  const rows = listSlots(env);
  const held = rows.find((s) => s.env === id);
  if (held) return held.slot;
  const taken = new Set(rows.map((s) => s.slot));
  let slot = 0;
  while (taken.has(slot)) slot++;
  return slot;
}

export async function releaseSlot(env: Env, id: string, guard?: GuardInput): Promise<boolean> {
  const home = openHome(env, false);
  if (!home) return false;
  return withLock(layout(home).slotsLock, { what: "the slot table", waitMs: 15_000 }, () => {
    const f = read(home);
    const before = f.slots.length;
    f.slots = f.slots.filter((s) => s.env !== id);
    if (f.slots.length === before) return false;
    writeGuarded("environment.slots", layout(home).slots, `${JSON.stringify(f, null, 2)}\n`, guard);
    return true;
  });
}

export const portOf = (env: Env, slot: number): number => readSettings(env).portBase + slot;

/**
 * Takes exactly `slot` for `id` (a state rebuilt from labels keeps its slot).
 * False when another environment holds that slot.
 */
export async function claimSlot(env: Env, id: string, slot: number, now: Date, guard?: GuardInput): Promise<boolean> {
  const home = openHome(env) as string;
  return withLock(layout(home).slotsLock, { what: "the slot table", waitMs: 15_000 }, () => {
    const f = read(home);
    const at = f.slots.find((s) => s.slot === slot);
    if (at) return at.env === id;
    if (f.slots.some((s) => s.env === id)) return false;
    f.slots.push({ slot, env: id, at: now.toISOString() });
    f.slots.sort((a, b) => a.slot - b.slot);
    writeGuarded("environment.slots", layout(home).slots, `${JSON.stringify(f, null, 2)}\n`, guard);
    return true;
  });
}
