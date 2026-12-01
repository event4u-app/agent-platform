/**
 * The background engines the window runs while it is open (hidden included —
 * a tray app stays up for weeks). Each lives in its own file with its pure core
 * exported for tests; this hook only composes them inside the store.
 */

import { useLimitAutoOpen } from "./limit-open.js";
import { useNotificationEngine } from "./notifications.js";
import { usePetAndTray } from "./pet.js";
import { useSessionsPoll } from "./sessions-poll.js";
import { useSignInRequests } from "./sign-in-requests.js";
import { useUpdateWatchers } from "./updates.js";
import { useUsageAutoRefresh } from "./usage-refresh.js";

export { ClaimGate } from "./gate.js";

/** `chatsHere`: how many chats this window runs right now. `limitAutoOpen: false`
 *  leaves the 2.11 near-limit sheet shut: the v3 window opens its own DecisionSheet.
 *  Everything but the start-up claim, which `ClaimGate` runs first. */
export function useEngines(opts: { chatsHere?: () => number; limitAutoOpen?: boolean } = {}): void {
  useNotificationEngine();
  useUsageAutoRefresh();
  useSessionsPoll();
  useSignInRequests();
  useUpdateWatchers(opts.chatsHere);
  usePetAndTray();
  useLimitAutoOpen(opts.limitAutoOpen !== false);
}
