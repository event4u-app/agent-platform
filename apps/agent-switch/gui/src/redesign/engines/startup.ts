/**
 * One-off and reconcile work the classic window did on open:
 *
 * - push the persisted "minimize into Dock" preference to Rust so the native
 *   window-event handler matches the UI from the first minimize;
 * - reconcile shared setup toward its (default-on) preference: link profiles
 *   that are not linked yet (first launch, a freshly added account, a profile
 *   whose prompt history is still its own), or remove
 *   the links when the preference is off. Re-runs when the set of Claude
 *   accounts changes, which is how a new sign-in inherits the shared tree.
 *
 * - make this window's CLI the one terminals and the background service use
 *   (`agent-switch activate --auto`), so each installed app brings its own; a
 *   dev build's source-checkout CLI claims nothing.
 *
 * Theme and launch-at-login are applied before first paint in main.tsx.
 */

import { useEffect, useState } from "react";
import { activateCli, applyAutostartDefault, bridgeStatus, setMinimizeToDock, shareOff, shareOn, shareStatus, type ShareStatus } from "../../ipc.js";
import { getMinimizeToDock, getShareGlobal, getShareSource } from "../../settings-store.js";
import { useAS } from "../../vm/store.js";

export interface ShareDeps {
  status(): Promise<ShareStatus>;
  on(source: string): Promise<void>;
  off(): Promise<void>;
  pref(): boolean;
  source(): string;
}

const shareDeps: ShareDeps = { status: shareStatus, on: shareOn, off: shareOff, pref: getShareGlobal, source: getShareSource };

/** Returns what it did. No profiles → nothing to link (the CLI refuses). */
export async function reconcileShare(d: ShareDeps = shareDeps): Promise<"linked" | "unlinked" | "none"> {
  const s = await d.status();
  if (s.profiles.length === 0) return "none";
  // `prompts: false` = linked before prompt history was shared; absent = older CLI.
  if (d.pref() && s.profiles.some((p) => !p.shared || p.prompts === false)) {
    await d.on(d.source());
    return "linked";
  }
  if (!d.pref() && s.active) {
    await d.off();
    return "unlinked";
  }
  return "none";
}

/** What the gate shows beside Agent Nexus instead of a refusal: the bridge screen. */
export const BESIDE_NEXUS = "beside-nexus";

/** The CLI's refusal when the other product is installed for this user, else null. */
export function otherProductRefusal(e: unknown): string | null {
  const msg = e instanceof Error ? e.message : String(e);
  const at = msg.search(/Agent (Switch|Nexus) is installed for this user|A replace of Agent (Switch|Nexus) with Agent (Switch|Nexus) is in progress|Cannot verify ownership of /);
  return at < 0 ? null : msg.slice(at);
}

/** The refusal that keeps this app from running beside the other product; null
 *  once the claim went through, undefined while it is still running. */
export function useStartupEngines(check = 0): string | null | undefined {
  const s = useAS();
  const [activated, setActivated] = useState(false);
  const [refused, setRefused] = useState<string | null>(null);
  useEffect(() => {
    void setMinimizeToDock(getMinimizeToDock()).catch(() => {});
    // An installed app claims terminals and the background service for its own
    // CLI; under `task gui:dev` the CLI declines (`skipped`), so the everyday
    // setup stays on the installed version.
    // Launch-at-login waits for the claim: beside the other product it must not be turned on.
    // Beside Agent Nexus nothing is claimed: Nexus does the switching, and every
    // command this app would run goes to it.
    bridgeStatus()
      .then(async (b) => {
        if (!b.active) return claim();
        setRefused(BESIDE_NEXUS);
      })
      .finally(() => setActivated(true));
    // `check`: asked again after a refused release of Nexus's claim.
  }, [check]);

  function claim(): Promise<void> {
    return activateCli({ auto: true })
      .then(
        () => {
          setRefused(null);
          void applyAutostartDefault().catch(() => {});
        },
        (e: unknown) => {
          const refusal = otherProductRefusal(e);
          setRefused(refusal);
          if (!refusal) void applyAutostartDefault().catch(() => {});
        },
      );
  }

  const claudeKey = !activated || refused !== null || s.readiness === "starting" ? null : s.accounts.filter((a) => a.tool === "claude").map((a) => a.name).sort().join("\n");
  useEffect(() => {
    if (claudeKey === null) return;
    void reconcileShare().catch(() => {});
  }, [claudeKey]);
  return activated ? refused : undefined;
}
