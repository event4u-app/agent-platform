// sweep (D8): idempotent, run at the start of every command. It stops what is
// past its lifetime (slot, data and address stay), removes with its data what is
// past its retention, marks an operation whose process is gone as failed, and
// drops finished operation records after a week. An engine error on one
// environment is reported and the others still go.
import * as fs from "node:fs";
import * as path from "node:path";

import { type Deps, NoLongerDue, removeEnv, stopEnv, underEnvLock } from "./environment.js";
import { listContainers, listResources, L, type Resource } from "./compose.js";
import { EnvError, EXIT } from "./errors.js";
import { type Env, layout, openHome, withLock } from "./home.js";
import { past } from "./lifetime.js";
import { oldOps, readOp, removeOp, settle } from "./ops.js";
import { rebuildLost } from "./rebuild.js";
import { unshareEnv } from "./share.js";
import { GATEWAY_SERVICE } from "./gateway.js";
import { listSlots, releaseSlot } from "./slots.js";
import { ENV_ID, type EnvRecord, listStates, readState, RUNNING, writeState } from "./state.js";

export const OP_KEEP_MS = 7 * 86_400_000;

export interface SweepAction {
  env: string;
  action: "stopped" | "removed" | "unshared" | "degraded" | "failed-op" | "released" | "error";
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
  /** Ask the engine what runs and correct a record that says ready while its parts are down (labels decide what runs). */
  reconcile?: boolean;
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
  for (const a of opts.reconcile ? await reconcile(env, deps) : []) actions.push(a);
  // Decided on this listing, taken before any lock; each step decides again on the record it reads under the lock.
  const shareOver = (r: EnvRecord): boolean => !!r.share && past(r.share.until, now);
  const sharedBlind = (r: EnvRecord): boolean => r.bind.shared && !r.share;
  const lifetimeOver = (r: EnvRecord): boolean => (RUNNING.includes(r.state) || r.state === "failed") && past(r.clocks.lifetime.deadline, now);
  const retentionOver = (r: EnvRecord): boolean => (r.state === "stopped" || r.state === "parked" || r.state === "failed") && past(r.clocks.retention.deadline, now);
  for (const rec of listStates(env)) {
    try {
      if (rec.op) {
        const op = readOp(env, rec.op);
        const s = op && op.state === "running" ? settle(env, op, now, deps.guard) : op;
        if (s && s.state === "running") continue;
        // Also an operation another pass already ended failed (`oldOps`, tree 4.7): its record is not left `starting`.
        if (s && s.state === "failed" && rec.state === "starting") {
          await underEnvLock(env, deps, rec.id, async (cur) => void writeState(env, { ...cur, state: "failed", reason: s.error }, now, deps.guard), (cur) => cur.op === rec.op && cur.state === "starting", 15_000, false);
          actions.push({ env: rec.id, action: "failed-op", detail: s.error ?? "" });
          continue;
        }
      }
      if (shareOver(rec)) {
        await unshareEnv(env, deps, rec.id, shareOver);
        actions.push({ env: rec.id, action: "unshared", detail: `the share ran out at ${rec.share?.until}; back on 127.0.0.1, its credential deleted` });
      } else if (sharedBlind(rec)) {
        // Fail closed: off loopback with no known deadline (a record rebuilt without a share-deadline label).
        await unshareEnv(env, deps, rec.id, sharedBlind);
        actions.push({ env: rec.id, action: "unshared", detail: `bound to ${rec.bind.address} with no known share deadline; back on 127.0.0.1` });
      }
      if (lifetimeOver(rec)) {
        const r = await stopEnv(env, deps, rec.id, `the lifetime ran out at ${rec.clocks.lifetime.deadline}`, lifetimeOver);
        actions.push({ env: rec.id, action: "stopped", detail: `lifetime ran out; removed with its data after ${r.retentionDeadline}` });
      } else if (retentionOver(rec)) {
        await removeEnv(env, deps, rec.id, true, null, retentionOver);
        actions.push({ env: rec.id, action: "removed", detail: `retention ran out at ${rec.clocks.retention.deadline}` });
      }
    } catch (e) {
      // Another process changed it since the listing: the next sweep decides on the new record.
      if (e instanceof NoLongerDue) continue;
      actions.push({ env: rec.id, action: "error", detail: (e as Error).message });
    }
  }
  for (const a of await releaseUnrecorded(env, deps)) actions.push(a);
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

const isGateway = (r: Resource): boolean => r.labels["com.docker.compose.service"] === GATEWAY_SERVICE || r.name.includes(`-${GATEWAY_SERVICE}-`);
const isOneOff = (r: Resource): boolean => /^true$/i.test(r.labels["com.docker.compose.oneoff"] ?? "");

/**
 * The engine decides what runs (D8): a record that says ready or degraded is
 * corrected when its containers are not running, e.g. after the engine or the
 * machine restarted before the lifetime ran out (every part has restart: "no").
 * None running: stopped as by `stop` (the retention starts, a share ends). The
 * gateway down, or a part exited: degraded, naming them. An engine that does
 * not answer changes nothing here.
 */
export async function reconcile(env: Env, deps: Deps, only?: string): Promise<SweepAction[]> {
  const recs = listStates(env).filter((r) => (r.state === "ready" || r.state === "degraded") && (only === undefined || r.id === only));
  if (!recs.length) return [];
  let containers: Resource[];
  try {
    containers = (await listContainers(deps.engine, { owned: true, ...(only ? { id: only } : {}) })).filter((r) => !isOneOff(r));
  } catch {
    return [];
  }
  const actions: SweepAction[] = [];
  for (const rec of recs) {
    const mine = containers.filter((r) => r.labels[L.id] === rec.id);
    const down = mine.filter((r) => r.state !== "running");
    // The container listing belongs to the record as listed: a record written since (a start) is decided by the next round.
    const unchanged = (cur: EnvRecord): boolean => cur.updated === rec.updated;
    try {
      if (!mine.some((r) => r.state === "running")) {
        const r = await stopEnv(env, deps, rec.id, "its containers were not running (the engine or the machine restarted); agent-environment start starts it again", unchanged);
        actions.push({ env: rec.id, action: "stopped", detail: `its containers were not running; removed with its data after ${r.retentionDeadline}` });
      } else if (down.length && (rec.state === "ready" || down.some(isGateway))) {
        const parts = down.map((r) => r.labels["com.docker.compose.service"] ?? r.name).sort();
        // No wait: every status runs this, and a held lock means another process is changing the record (a removal
        // holds it for minutes); the next round decides on what it wrote.
        try {
          await underEnvLock(env, deps, rec.id, async (cur) => void writeState(env, { ...cur, state: "degraded", reason: `not running: ${parts.join(", ")}; agent-environment up ${rec.id} starts them again` }, deps.now(), deps.guard), unchanged, 0, false);
        } catch (e) {
          if (e instanceof EnvError && e.exit === EXIT.busy) continue;
          throw e;
        }
        actions.push({ env: rec.id, action: "degraded", detail: `not running: ${parts.join(", ")}` });
      }
    } catch (e) {
      if (e instanceof NoLongerDue) continue;
      actions.push({ env: rec.id, action: "error", detail: (e as Error).message });
    }
  }
  return actions;
}

/** Slot rows whose environment has no record: a start cut off before its first record, or a rollback cut off between removing a new record and releasing its slot (tree 4.8 (3)). */
function unrecordedSlots(env: Env): string[] {
  const home = openHome(env, false);
  if (!home) return [];
  return listSlots(env).map((s) => s.env).filter((id) => ENV_ID.test(id) && !recorded(home, env, id));
}

/** A record, or anything at its place (one that cannot be read, or looked at, is no absence). */
function recorded(home: string, env: Env, id: string): boolean {
  if (readState(env, id) !== null) return true;
  try {
    fs.lstatSync(path.dirname(layout(home).state(id)));
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code !== "ENOENT";
  }
}

/**
 * Releases each slot row no record names, under that environment's lock (a start reserves the slot and writes the
 * record under it, so a held lock is a start between the two and is left alone) and only while the engine has nothing
 * labelled for it (a record lost while its containers run keeps the port its slot gives; `sweep` rebuilds it). An
 * engine that does not answer releases nothing.
 */
async function releaseUnrecorded(env: Env, deps: Deps): Promise<SweepAction[]> {
  const rows = unrecordedSlots(env);
  const home = openHome(env, false);
  if (!rows.length || !home) return [];
  let labelled: Set<string>;
  try {
    labelled = new Set((await listResources(deps.engine, { owned: true })).map((r) => r.labels[L.id] ?? ""));
  } catch {
    return [];
  }
  const actions: SweepAction[] = [];
  for (const id of rows) {
    if (labelled.has(id)) continue;
    try {
      const freed = await withLock(layout(home).envLock(id), { what: `environment ${id}`, waitMs: 0 }, async () => (recorded(home, env, id) ? false : releaseSlot(env, id, deps.guard)));
      if (freed) actions.push({ env: id, action: "released", detail: "its slot, which no record named (a start or its rollback was cut off)" });
    } catch (e) {
      if (e instanceof EnvError && e.exit === EXIT.busy) continue;
      actions.push({ env: id, action: "error", detail: (e as Error).message });
    }
  }
  return actions;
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
  ) || unrecordedSlots(env).length > 0;
}
