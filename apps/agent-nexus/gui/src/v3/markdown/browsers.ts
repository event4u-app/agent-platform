/** The browsers installed on this machine, as the app finds them (src-tauri/src/browsers.rs),
 *  and opening a link with one of them. The native side checks the link again and only
 *  starts a browser it found itself: `id` names one of the list, never a program. */
import { invoke } from "@tauri-apps/api/core";

export interface Browser {
  id: string;
  name: string;
}

let cached: Promise<Browser[]> | null = null;

/** Read once per window; a failed read is tried again next time. */
export function listBrowsers(): Promise<Browser[]> {
  cached ??= invoke<Browser[]>("browsers_list").then(
    (xs) => (Array.isArray(xs) ? xs.filter((b) => typeof b?.id === "string" && typeof b?.name === "string") : []),
    (e: unknown) => {
      cached = null;
      throw e;
    },
  );
  return cached;
}

export function openLinkWith(id: string, url: string): Promise<void> {
  return invoke<void>("browser_open", { id, url });
}

/** For tests: forget the list read so far. */
export function resetBrowsersForTests(): void {
  cached = null;
}
