/**
 * The place in the app where Agent Switch's sign-in window shows (owner,
 * 2026-11-29: inside the dialog, not as a window of its own). claude.ai cannot
 * be framed, so the window stays a real webview; it is frameless and kept
 * exactly over the slot a dialog marks with `data-signin-slot`.
 */

import { invoke } from "@tauri-apps/api/core";
import { getSignInAuto, type SignInAuto } from "./settings-store.js";

export interface SlotRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** The marked slot's box in CSS pixels from the page's top left, or null when no dialog shows one. */
export function signInSlot(doc: Pick<Document, "querySelector"> = document): SlotRect | null {
  const el = doc.querySelector<HTMLElement>("[data-signin-slot]");
  if (!el) return null;
  const r = el.getBoundingClientRect();
  if (r.width < 50 || r.height < 50) return null;
  return { x: Math.round(r.left), y: Math.round(r.top), width: Math.round(r.width), height: Math.round(r.height) };
}

/** Keep the sign-in window over `el` while it moves or changes size; returns the stop. */
export function followSlot(el: HTMLElement, place: (slot: SlotRect) => void = (slot) => void invoke("signin_window_place", { slot }).catch(() => undefined)): () => void {
  let last = "";
  const update = () => {
    const r = el.getBoundingClientRect();
    const slot = { x: Math.round(r.left), y: Math.round(r.top), width: Math.round(r.width), height: Math.round(r.height) };
    const key = JSON.stringify(slot);
    if (key === last || slot.width < 50 || slot.height < 50) return;
    last = key;
    place(slot);
  };
  const ro = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(update);
  ro?.observe(el);
  window.addEventListener("resize", update);
  // The dialog animates in and can scroll: follow it for its first moments, then on events only.
  const settle = window.setInterval(update, 250);
  const stopSettle = window.setTimeout(() => window.clearInterval(settle), 3000);
  return () => {
    ro?.disconnect();
    window.removeEventListener("resize", update);
    window.clearInterval(settle);
    window.clearTimeout(stopSettle);
  };
}

let skipSteps = false;

/** The dialog showing the sign-in skips the global sign-in steps for this one sign-in (it fills in only). */
export function skipSignInSteps(on: boolean): void {
  skipSteps = on;
}

/** The steps the sign-in window opening now does by itself: the global setting, unless this sign-in skips them. */
export function signInStepsNow(): SignInAuto {
  return skipSteps ? "off" : getSignInAuto();
}

/** Close the sign-in window (the dialog showing its slot went away). */
export function closeSignIn(): Promise<void> {
  return invoke<void>("signin_window", { op: "close", url: null, email: null, slot: null, auto: null }).catch(() => undefined);
}
