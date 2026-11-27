/**
 * ⌘. stops the running turn (spec §12) from anywhere in the window, but the
 * bridge that can stop it lives in the chat view. The view registers how to
 * stop its session while a turn runs; the window's key asks for it.
 */
import { useEffect, useRef } from "react";

const stops = new Map<string, { current: () => void }>();

/** While mounted, `stop` stops the running turn of `key`; null: no turn runs. */
export function useTurnStop(key: string | undefined, stop: (() => void) | null): void {
  const ref = useRef(stop);
  ref.current = stop;
  const on = !!stop;
  useEffect(() => {
    if (!key || !on) return;
    const entry = { current: () => ref.current?.() };
    stops.set(key, entry);
    return () => {
      if (stops.get(key) === entry) stops.delete(key);
    };
  }, [key, on]);
}

/** Stops the running turn of `key`; false when no view of it has a turn to stop. */
export function stopTurn(key: string): boolean {
  const s = stops.get(key);
  if (!s) return false;
  s.current();
  return true;
}
