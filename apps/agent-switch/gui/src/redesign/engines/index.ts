/**
 * The background engines the window runs while it is open (hidden included —
 * a tray app stays up for weeks). Each lives in its own file with its pure core
 * exported for tests; this hook only composes them inside the store.
 */

import { useLimitAutoOpen } from "./limit-open.js";
import { useNotificationEngine } from "./notifications.js";
import { usePetAndTray } from "./pet.js";
import { useSessionsPoll } from "./sessions-poll.js";
import { useUpdateWatchers } from "./updates.js";
import { useUsageAutoRefresh } from "./usage-refresh.js";

export { useStartupEngines } from "./startup.js";

/** Everything but the start-up claim, which runs first and can stop these. */
export function useEngines(): void {
  useNotificationEngine();
  useUsageAutoRefresh();
  useSessionsPoll();
  useUpdateWatchers();
  usePetAndTray();
  useLimitAutoOpen();
}
