import { begin, resolveTarget, runUp, pickId } from "../environment.js";
import { type Capacity, capacityBeforeStart } from "../capacity.js";
import { logShadow } from "../capacity-shadow.js";
import { EnvError, EXIT, usage } from "../errors.js";
import { claimWorker, endLaunch, follow, markLaunch, readOp, writeOp, type OpEvent } from "../ops.js";
import { loadManifest, type Manifest } from "../manifest.js";
import { type ChangeReader, gitChanges, parseSwitchFlags, resolveSwitches } from "../selection.js";
import { type EnvRecord, mustState, readState, RUNNING } from "../state.js";
import { ensureSupervisor } from "../supervisor.js";
import { estimateOfSwitches } from "../weight.js";
import { CONTRACT, type Ctx, targetOptions } from "./context.js";

const MiB = 1024 ** 2;

/**
 * What a start adds, in MiB (road-to-an-environment-that-says-what-it-runs 3.3, 3.4): for an environment with a record,
 * the selection its start will take — computed as the start computes it (resolveSwitches on the record's trees, so a
 * dev server not set by hand is decided again from its tree's changes; read-only); for one that runs, how much heavier
 * that selection is (0 or less: no check). Without a record: each switch's flag, else the manifest's default.
 */
function adds(m: Manifest | null, before: EnvRecord | null, flags: Readonly<Record<string, string>>, changes: ChangeReader): number {
  const next = m && before ? resolveSwitches(m, { values: before.switches, sources: before.switchSources ?? {} }, before.trees, flags, changes).values : null;
  if (before && RUNNING.includes(before.state)) return estimateOfSwitches(next ?? { ...before.switches, ...flags }).memoryMiB - estimateOfSwitches(before.switches).memoryMiB;
  if (next) return estimateOfSwitches(next).memoryMiB;
  const chosen: Record<string, string> = { ...(before?.switches ?? {}) };
  for (const [name, s] of Object.entries(m?.switches ?? {})) chosen[name] = chosen[name] ?? s.default;
  return estimateOfSwitches({ ...chosen, ...flags }).memoryMiB;
}

/** The capacity line a person reads: today's verdict and, in shadow, the one that counts everything. */
export const capacityText = (cap: Capacity): string =>
  `capacity: ${cap.verdict} (agents obey this); counting everything: ${cap.shadow.new}${cap.shadow.reasons.length ? ` — ${cap.shadow.reasons.join("; ")}` : ""} (shadow, not binding yet)\n`;

/** The capacity as --json carries it. */
export const capacityJson = (cap: Capacity): Record<string, unknown> => ({ verdict: cap.verdict, wouldHold: cap.verdict === "hold" ? cap.reasons : [], machine: cap.machine, engine: cap.engine, shadow: cap.shadow });

const eventText = (e: OpEvent): string => `  ${e.step}: ${e.status}${e.detail ? ` — ${e.detail}` : ""}\n`;

/** up and start: an operation id at once, then its progress until it ends (or, with --detach, nothing more). */
export async function upCommand(c: Ctx, kind: "up" | "start"): Promise<number> {
  const opts = targetOptions(c);
  const forFlag = kind === "up" ? c.a.one.get("for") : undefined;
  const given = c.a.positional[1];
  let id: string;
  let t = null;
  if (kind === "up" && given === undefined) {
    t = resolveTarget(c.deps, opts);
    id = t.id;
  } else {
    id = pickId(c.deps, given, opts);
    if (kind === "start") mustState(c.env, id);
  }
  const flags = c.a.many.get("switch") ?? [];
  let switchFlags: Record<string, string> = {};
  if (flags.length) switchFlags = parseSwitchFlags(t ? t.manifest : loadManifest(mustState(c.env, id).manifest), flags);
  // Capacity before a start (roadmap "Capacity"): an agent's start holds, a person's never waits. A running
  // environment is checked only when its new selection is heavier (3.3).
  const before = readState(c.env, id);
  let manifest: Manifest | null = t ? t.manifest : null;
  if (!manifest && before) {
    try {
      manifest = loadManifest(before.manifest);
    } catch {
      manifest = null;
    }
  }
  const more = adds(manifest, before, switchFlags, c.deps.changes ?? gitChanges);
  const cap = before && RUNNING.includes(before.state) && more <= 0 ? null : await capacityBeforeStart(c.env, c.deps.engine, c.deps.now(), { id, estimateBytes: more * MiB });
  if (cap) logShadow(c.env, cap, { env: id, kind, person: c.deps.caller.person, at: c.deps.now() }, c.deps.guard);
  if (cap?.verdict === "hold" && !c.deps.caller.person) {
    throw new EnvError(EXIT.busy, `${id} is not started: ${cap.reasons.join("; ")}. Try again later, or a person starts it (a person's start never waits)`, { needs: "capacity", capacity: cap });
  }
  const b = await begin(c.env, c.deps, kind, t, id, forFlag, switchFlags);
  const line = (data: Record<string, unknown>): void => c.io.out(`${JSON.stringify({ contract: CONTRACT, ...data })}\n`);
  const wouldHold = cap?.verdict === "hold" ? cap.reasons : [];
  if (c.json) line({ event: "accepted", op: b.op.id, env: id, kind: b.op.kind, joined: b.joined, url: b.record.url, capacity: cap ? capacityJson(cap) : null });
  else c.io.out(`operation ${b.op.id} for ${id} (${b.joined ? "joined the one running" : "started"})\n${cap ? capacityText(cap) : ""}`);
  if (wouldHold.length) c.io.err(`agent-environment: warning: started by a person although ${wouldHold.join("; ")}\n`);
  // The environment runs from here on, so the clocks need their watcher (roadmap 3.3).
  ensureSupervisor(c.env, c.deps);
  if (c.a.flags.has("detach")) {
    if (!b.joined) {
      // Marked before the worker starts, so a reader while it names itself does not end the operation (tree 4.8 (3)).
      markLaunch(c.env, b.op.id, c.deps.now());
      const pid = c.deps.spawnDetached(["__op", b.op.id]);
      const op = readOp(c.env, b.op.id);
      if (op && typeof pid === "number") writeOp(c.env, { ...op, pid }, c.deps.guard);
      endLaunch(c.env, b.op.id);
    }
    if (!c.json) c.io.out(`follow it: agent-environment up ${id}\n`);
    return EXIT.ok;
  }
  const onEvent = (e: OpEvent): void => (c.json ? line({ event: "progress", ...e }) : c.io.out(eventText(e)));
  if (b.joined) await follow(c.env, b.op.id, onEvent, { now: c.deps.now, sleep: c.deps.sleep }, c.deps.guard);
  else await runUp(c.env, c.deps, id, b.op.id, onEvent);
  return finish(c, id, b.op.id);
}

function finish(c: Ctx, id: string, opId: string): number {
  const rec = mustState(c.env, id);
  const op = readOp(c.env, opId);
  const ok = rec.state === "ready";
  if (c.json) c.io.out(`${JSON.stringify({ contract: CONTRACT, event: "result", op: opId, env: id, state: rec.state, reason: rec.reason, url: rec.url, links: rec.links, lifetime: rec.clocks.lifetime, retention: rec.clocks.retention, share: rec.clocks.share, sources: rec.sources ?? null, reachable: rec.reachable ?? null, verified: rec.verified === undefined ? null : rec.verified, opState: op?.state ?? null })}\n`);
  else {
    const k = rec.clocks;
    const verified = rec.verified === null || rec.verified === undefined ? "not checked" : rec.verified.ok ? "verified" : "not verified";
    c.io.out(ok ? `${id} ready at ${rec.url} (stops ${k.lifetime.deadline ?? "never"}; ${verified})\n` : `${id} ${rec.state}: ${rec.reason ?? "see the steps above"}\n`);
    // 4.2: the effective deadlines, each with its source.
    c.io.out(`  lifetime ${k.lifetime.value} (${k.lifetime.source}); retention ${k.retention.value} (${k.retention.source}) after it stops; share ${k.share.value} (${k.share.source})\n`);
  }
  return ok ? EXIT.ok : EXIT.failed;
}

/** The detached worker behind up --detach. */
export async function opWorker(c: Ctx): Promise<number> {
  const opId = c.a.positional[1] as string;
  // Named before it is read (tree 4.8 (3)): its parent may be cut off before it records this pid, and a reader that
  // ended the operation first wins, so the worker then refuses instead of running an operation recorded as failed.
  if (!claimWorker(c.env, opId, process.pid)) throw usage(`no running operation ${opId}`);
  const op = readOp(c.env, opId);
  if (!op || op.state !== "running") throw usage(`no running operation ${opId}`);
  await runUp(c.env, c.deps, op.env, opId, () => {});
  return EXIT.ok;
}
