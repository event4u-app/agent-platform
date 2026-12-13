import { begin, resolveTarget, runUp, pickId } from "../environment.js";
import { capacityBeforeStart } from "../capacity.js";
import { EnvError, EXIT, usage } from "../errors.js";
import { claimWorker, endLaunch, follow, markLaunch, readOp, writeOp, type OpEvent } from "../ops.js";
import { loadManifest } from "../manifest.js";
import { parseSwitchFlags } from "../selection.js";
import { mustState, readState, RUNNING } from "../state.js";
import { ensureSupervisor } from "../supervisor.js";
import { CONTRACT, type Ctx, targetOptions } from "./context.js";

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
  // Capacity before a start (roadmap "Capacity"): an agent's start holds, a person's never waits.
  const before = readState(c.env, id);
  const cap = before && RUNNING.includes(before.state) ? null : await capacityBeforeStart(c.env, c.deps.engine, c.deps.now());
  if (cap?.verdict === "hold" && !c.deps.caller.person) {
    throw new EnvError(EXIT.busy, `${id} is not started: ${cap.reasons.join("; ")}. Try again later, or a person starts it (a person's start never waits)`, { needs: "capacity", capacity: cap });
  }
  const b = await begin(c.env, c.deps, kind, t, id, forFlag, switchFlags);
  const line = (data: Record<string, unknown>): void => c.io.out(`${JSON.stringify({ contract: CONTRACT, ...data })}\n`);
  const wouldHold = cap?.verdict === "hold" ? cap.reasons : [];
  if (c.json) line({ event: "accepted", op: b.op.id, env: id, kind: b.op.kind, joined: b.joined, url: b.record.url, capacity: cap ? { verdict: cap.verdict, wouldHold, machine: cap.machine, engine: cap.engine } : null });
  else c.io.out(`operation ${b.op.id} for ${id} (${b.joined ? "joined the one running" : "started"})\n`);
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
  if (c.json) c.io.out(`${JSON.stringify({ contract: CONTRACT, event: "result", op: opId, env: id, state: rec.state, reason: rec.reason, url: rec.url, links: rec.links, lifetime: rec.clocks.lifetime, opState: op?.state ?? null })}\n`);
  else c.io.out(ok ? `${id} ready at ${rec.url} (stops ${rec.clocks.lifetime.deadline ?? "never"})\n` : `${id} ${rec.state}: ${rec.reason ?? "see the steps above"}\n`);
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
