/**
 * A session's taint and target for its header (road-to-one-harness-under-
 * every-product 8.2, D9, D12), from the tool calls in its timeline: each call
 * goes through the harness classifier; a call that reads content no owner
 * vetted raises the taint (`nextTaint`), and the target is the worst one any
 * state change reached. Reads do not set a target: a web read is not a change
 * on production. No state change yet: no target is claimed.
 */

import type { AsEvent } from "../timeline/events.js";
import { classify, nextTaint, worstTarget, type ClassifyContext, type Taint, type TargetClass } from "../vendor/harness/index.js";

export interface SessionTrust {
  taint: Taint;
  target: TargetClass | null;
}

/** Pure, given the classifier's context (project root, branch, environment file). */
export function sessionTrust(events: readonly AsEvent[], ctx: ClassifyContext): SessionTrust {
  let taint: Taint = "clean";
  const targets: TargetClass[] = [];
  for (const e of events) {
    if (e.t === "message" && e.role === "user") taint = nextTaint(taint, { kind: "owner" });
    if (e.t !== "tool.started") continue;
    const c = classify({ tool: e.name, input: e.input }, ctx);
    taint = nextTaint(taint, { kind: "read", label: c.untrusted ? "untrusted" : "trusted" });
    for (const eff of c.effects) if (eff.verb !== "read") targets.push(eff.target);
  }
  return { taint, target: targets.length ? worstTarget(targets) : null };
}
