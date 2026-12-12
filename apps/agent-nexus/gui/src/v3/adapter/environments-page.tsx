/** The Environments page wired to the window's one environment reading (road-to-environments-started-from-nexus 2.4). */

import { useRef, type ComponentProps } from "react";

import type { EnvironmentView } from "../../environment-bridge.js";
import { EnvironmentsPage } from "../environments.js";
import { V3Window } from "../window.js";
import { useEnvironments } from "./environments.js";

type Slots = ComponentProps<typeof V3Window>["slots"];

export function EnvironmentsSlot() {
  const { view, now, busy, actions, credentials } = useEnvironments();
  return <EnvironmentsPage view={view} now={now} busy={busy} actions={actions} credentials={credentials} />;
}

/** The window's slots plus the Environments page, once Agent Environment has answered: with the product absent or too
 *  old nothing else in the window changes (roadmap AC-N1). `offered`: it answered before in this window, so a reading
 *  that fails later shows the page's own message instead of taking an open tab away. Pure. */
export function withEnvironmentsPage(view: EnvironmentView, slots: Slots, offered = false): Slots {
  const keep = view.kind === "ok" || (offered && view.kind !== "absent" && view.kind !== "lacking");
  return keep ? { ...slots, environments: () => <EnvironmentsSlot /> } : slots;
}

/** V3Window inside the environment reading: the one place that gives the window its Environments page. */
export function V3WindowWithEnvironments(props: ComponentProps<typeof V3Window>) {
  const { view } = useEnvironments();
  const offered = useRef(false);
  if (view.kind === "ok") offered.current = true;
  if (view.kind === "absent" || view.kind === "lacking") offered.current = false;
  return <V3Window {...props} slots={withEnvironmentsPage(view, props.slots, offered.current)} />;
}
