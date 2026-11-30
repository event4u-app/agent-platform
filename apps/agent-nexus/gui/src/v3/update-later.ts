/**
 * "Later" on a tool update (spec §10.4). The CLI's `needs later` knows only
 * its own items, so an update is held here: by its item id and the version it
 * offered, until a newer version comes out. Kept in localStorage, which the
 * window and the tray share; without it, held for this run only.
 */

import { useSyncExternalStore } from "react";

const KEY = "as.v3.updateLater";
const listeners = new Set<() => void>();
let held: Readonly<Record<string, string>> | null = null;

function read(): Readonly<Record<string, string>> {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? "{}") as unknown;
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
    return Object.fromEntries(Object.entries(raw).filter((e): e is [string, string] => typeof e[1] === "string"));
  } catch {
    return {};
  }
}

/** The held updates, item id → the version put off. */
export function heldUpdates(): Readonly<Record<string, string>> {
  return (held ??= read());
}

/** Puts off each update `id` offered at `version`; a newer version shows again. */
export function holdUpdates(items: readonly { id: string; version: string }[]): void {
  if (items.length === 0) return;
  held = { ...heldUpdates(), ...Object.fromEntries(items.map((i) => [i.id, i.version])) };
  try {
    localStorage.setItem(KEY, JSON.stringify(held));
  } catch {
    /* no or blocked storage: held for this run */
  }
  for (const l of listeners) l();
}

/** Tests: forget what is held, in memory and in the store. */
export function resetHeldUpdates(): void {
  held = null;
  try {
    localStorage.removeItem(KEY);
  } catch {
    /* no or blocked storage */
  }
}

export const isUpdateItem = (id: string) => id.startsWith("update:");

function subscribe(l: () => void): () => void {
  listeners.add(l);
  // The other window held one.
  const onStorage = (e: StorageEvent) => {
    if (e.key !== KEY && e.key !== null) return;
    held = read();
    l();
  };
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(l);
    window.removeEventListener("storage", onStorage);
  };
}

/** The held updates, current when either window holds one. */
export const useHeldUpdates = () => useSyncExternalStore(subscribe, heldUpdates, heldUpdates);
