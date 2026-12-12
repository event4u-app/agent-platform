// sweep (D8): idempotent, run at the start of every command. It stops what is
// past its lifetime (slot, data and address stay), removes with its data what is
// past its retention, marks an operation whose process is gone as failed, and
// drops finished operation records after a week. An engine error on one
// environment is reported and the others still go.
import { type Deps, removeEnv, stopEnv } from "./environment.js";
import { listResources, L, type Resource } from "./compose.js";
import { type Env } from "./home.js";
import { past } from "./lifetime.js";
import { oldOps, readOp, removeOp, settle } from "./ops.js";
import { rebuildLost } from "./rebuild.js";
import { unshareEnv } from "./share.js";
import { listStates, RUNNING, writeState } from "./state.js";

export const OP_KEEP_MS = 7 * 86_400_000;

export interface SweepAction {
  env: string;
  action: "stopped" | "removed" | "unshared" | "failed-op" | "error";
  detail: string;
}

export interface SweepResult {
  actions: SweepAction[];
  opsDropped: number;
  /** Resources labelled for an environment that has no state here and could not be rebuilt (only with `orphans`). */
  orphans: Resource[] | null;
  /** Environments whose lost state file was written again from the engine's labels (only with `rebuild`). */
  rebuilt: string[];
}

export interface SweepOptions {
  orphans?: boolean;
  /** Ask the engine for labelled resources without a state and rebuild their records first (roadmap 3.4). */
  rebuild?: boolean;
}

export async function sweep(env: Env, deps: Deps, opts: SweepOptions = {}): Promise<SweepResult> {
  const now = deps.now();
  const actions: SweepAction[] = [];
  let rebuilt: string[] = [];
  let left: Resource[] | null = null;
  if (opts.rebuild) {
    const r = await rebuildLost(env, deps);
    rebuilt = r.rebuilt;
    left = r.orphans;
  }
  for (const rec of listStates(env)) {
    try {
      if (rec.op) {
        const op = readOp(env, rec.op);
        if (op && op.state === "running") {
          const s = settle(env, op, now, deps.guard);
          if (s.state === "running") continue;
          if (rec.state === "starting") {
            writeState(env, { ...rec, state: "failed", reason: s.error }, now, deps.guard);
            actions.push({ env: rec.id, action: "failed-op", detail: s.error ?? "" });
            continue;
          }
        }
      }
      if (rec.share && past(rec.share.until, now)) {
        await unshareEnv(env, deps, rec.id);
        actions.push({ env: rec.id, action: "unshared", detail: `the share ran out at ${rec.share.until}; back on 127.0.0.1, its credential deleted` });
      } else if (rec.bind.shared && !rec.share) {
        // Fail closed: off loopback with no known deadline (a record rebuilt without a share-deadline label).
        await unshareEnv(env, deps, rec.id);
        actions.push({ env: rec.id, action: "unshared", detail: `bound to ${rec.bind.address} with no known share deadline; back on 127.0.0.1` });
      }
      if ((RUNNING.includes(rec.state) || rec.state === "failed") && past(rec.clocks.lifetime.deadline, now)) {
        const r = await stopEnv(env, deps, rec.id, `the lifetime ran out at ${rec.clocks.lifetime.deadline}`);
        actions.push({ env: rec.id, action: "stopped", detail: `lifetime ran out; removed with its data after ${r.retentionDeadline}` });
      } else if ((rec.state === "stopped" || rec.state === "parked" || rec.state === "failed") && past(rec.clocks.retention.deadline, now)) {
        await removeEnv(env, deps, rec.id, true, null);
        actions.push({ env: rec.id, action: "removed", detail: `retention ran out at ${rec.clocks.retention.deadline}` });
      }
    } catch (e) {
      actions.push({ env: rec.id, action: "error", detail: (e as Error).message });
    }
  }
  let opsDropped = 0;
  for (const id of oldOps(env, now, OP_KEEP_MS)) {
    removeOp(env, id);
    opsDropped++;
  }
  let orphans: Resource[] | null = null;
  if (opts.orphans) {
    if (left !== null) orphans = left;
    else {
      const known = new Set(listStates(env).map((s) => s.id));
      orphans = (await listResources(deps.engine, { owned: true })).filter((r) => !known.has(r.labels[L.id] ?? ""));
    }
  }
  return { actions, opsDropped, orphans, rebuilt };
}

/** Whether any deadline or a dead operation needs sweep's work; lets every command skip the engine otherwise. */
export function sweepDue(env: Env, now: Date): boolean {
  return listStates(env).some(
    (rec) =>
      (!!rec.share && past(rec.share.until, now)) ||
      (rec.bind.shared && !rec.share) ||
      ((RUNNING.includes(rec.state) || rec.state === "failed") && past(rec.clocks.lifetime.deadline, now)) ||
      ((rec.state === "stopped" || rec.state === "parked" || rec.state === "failed") && past(rec.clocks.retention.deadline, now)) ||
      (rec.op !== null && rec.state === "starting"),
  );
}
