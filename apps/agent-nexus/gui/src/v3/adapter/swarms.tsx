/**
 * The Swarms page wired to the CLI: `swarm list` read when shown and every few
 * seconds while it stays open (members land one by one after a start), with
 * `swarm status` for each running swarm in the same tick (swarm roadmap 2.2), a
 * comparison started with `swarm evaluate` and opened in its session.
 *
 * The task is not in `swarms.json` (1.1, schema 2 keeps its sha): it is read from
 * a member's transcript through the timeline read, held in this view's state
 * only, and shown only when a member's first messages hold it.
 */

import { useCallback, useEffect, useRef, useState } from "react";

import * as ipc from "../../ipc.js";
import { t } from "../../i18n/index.js";
import { pollTopic } from "./engine-notices.js";
import { SwarmsPage } from "../swarm.js";
import type { AsEvent } from "../timeline.js";

export const SWARMS_POLL_MS = 5000;

export interface SwarmsSlotProps {
  onNew: () => void;
  open: (key: string) => void;
  exists: (key: string) => boolean;
  /** Opens a session that was just started, before the sessions list knows it (a hosted start's tab). Absent: `open`. */
  openNew?: (key: string) => void;
  toast: (t: { tone: "alert" | "info"; text: string }) => void;
  /** Sessions list read again, so a comparison's new session can be opened. */
  refresh?: () => void;
  read?: typeof ipc.listSwarms;
  evaluate?: typeof ipc.evaluateSwarm;
  remove?: typeof ipc.removeSwarm;
  status?: typeof ipc.swarmStatus;
  take?: typeof ipc.takeSwarm;
  end?: typeof ipc.endSwarm;
  startMember?: typeof ipc.startSwarmMember;
  /** A member's first events, where its task is (the CLI's own read: `--from 0 --before 40`). */
  timeline?: (key: string) => Promise<{ events: AsEvent[] }>;
  nowMs?: () => number;
}

/** Tries per swarm to find its task in a member's transcript, per mount: a member just started may not hold it yet. */
const TASK_TRIES = 3;

const firstEvents = (key: string) => ipc.sessionTimeline(key, { from: 0, before: 40 });

async function sha256(text: string): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(d), (b) => b.toString(16).padStart(2, "0")).join("");
}

/** The task as a transcript holds it: the first user message whose trimmed text has the swarm's sha (as `swarm results` reads it). */
export async function taskFromEvents(events: readonly AsEvent[], taskSha: string): Promise<string | null> {
  for (const e of events) if (e.t === "message" && e.role === "user" && (await sha256(e.text.trim())) === taskSha) return e.text.trim();
  return null;
}

/** A swarm whose members may still change: not ended, one started or held by the machine. */
const running = (s: ipc.SwarmJson) => !s.endedAt && s.members.some((m) => (m.state === "started" && !!m.key) || m.state === "waiting");

const message = (e: unknown) => (e instanceof Error ? e.message.split("\n")[0]! : String(e));

/** The CLI's refusals of `swarm end --keep N` carry a code (review 2.9): worded here; any other error keeps its own text. */
function endRefusal(e: unknown): string {
  const text = message(e);
  const code = /\b(keep-stale|not-taken):/.exec(text)?.[1];
  return code === "keep-stale" ? t("swarm.toast.keepStale") : code === "not-taken" ? t("swarm.toast.notTaken") : text;
}

/** Whether New session offers New swarm: not before `swarm list` answered, and not on a CLI without
 *  `swarm` (older-cli.ts). Read once; any other failure keeps it offered, as the Swarms page shows that failure itself. */
export function useNewSwarm(read: typeof ipc.listSwarms = ipc.listSwarms): boolean {
  const [offered, setOffered] = useState(false);
  useEffect(() => {
    read().then(
      () => setOffered(true),
      (e: unknown) => setOffered(!(e instanceof ipc.CliLacksCommand)),
    );
  }, [read]);
  return offered;
}

export function SwarmsSlot({ onNew, open, exists, openNew, toast, refresh, read = ipc.listSwarms, evaluate = ipc.evaluateSwarm, remove = ipc.removeSwarm, status = ipc.swarmStatus, take = ipc.takeSwarm, end = ipc.endSwarm, startMember = ipc.startSwarmMember, timeline = firstEvents, nowMs = Date.now }: SwarmsSlotProps) {
  const [swarms, setSwarms] = useState<ipc.SwarmJson[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [lacking, setLacking] = useState(false);
  const [live, setLive] = useState<Record<string, ipc.SwarmStatusJson>>({});
  const [modes, setModes] = useState<{ modes?: ipc.SwarmModeStates; modeReasons?: Partial<Record<ipc.SwarmMode, string>>; modeMissing?: Partial<Record<ipc.SwarmMode, ipc.SwarmModeMissing>> }>({});
  const [tasks, setTasks] = useState<Record<string, string>>({});
  const tries = useRef(new Map<string, number>());
  const findTask = useCallback(
    async (s: ipc.SwarmJson) => {
      const n = tries.current.get(s.id) ?? 0;
      if (!s.taskSha || n >= TASK_TRIES) return;
      tries.current.set(s.id, n + 1);
      for (const m of s.members) {
        if (!m.key) continue;
        const task = await timeline(m.key).then((r) => taskFromEvents(r.events, s.taskSha!), () => null);
        if (task) return void (tries.current.set(s.id, TASK_TRIES), setTasks((t) => ({ ...t, [s.id]: task })));
      }
    },
    [timeline],
  );
  const load = useCallback(
    () =>
      read().then(
        async (r) => {
          setSwarms(r.swarms);
          setModes({ ...(r.modes ? { modes: r.modes } : {}), ...(r.modeReasons ? { modeReasons: r.modeReasons } : {}), ...(r.modeMissing ? { modeMissing: r.modeMissing } : {}) });
          setError(null);
          setLacking(false);
          // One status read per running swarm; a failed read keeps the last one it had.
          const reads = await Promise.all(r.swarms.filter(running).map((s) => status(s.id).then((st) => [s.id, st] as const, () => null)));
          setLive((prev) => {
            const next: Record<string, ipc.SwarmStatusJson> = {};
            for (const s of r.swarms) if (running(s) && prev[s.id]) next[s.id] = prev[s.id]!;
            for (const x of reads) if (x) next[x[0]] = x[1];
            return next;
          });
          await Promise.all(r.swarms.map(findTask));
        },
        (e: unknown) => (e instanceof ipc.CliLacksCommand ? (setSwarms([]), setLacking(true)) : setError(message(e))),
      ),
    [read, status, findTask],
  );
  useEffect(() => {
    void load();
    // Swarm members are sessions: their events (views-that-are-told 2.3) read at once; with the watch held, once a minute.
    return pollTopic({ topics: ["sessions"], fastMs: SWARMS_POLL_MS, tick: load });
  }, [load]);
  return (
    <SwarmsPage
      swarms={swarms}
      error={error}
      lacking={lacking}
      status={live}
      tasks={tasks}
      {...(modes.modes ? { modes: modes.modes } : {})}
      {...(modes.modeReasons ? { modeReasons: modes.modeReasons } : {})}
      {...(modes.modeMissing ? { modeMissing: modes.modeMissing } : {})}
      nowMs={nowMs()}
      open={open}
      exists={exists}
      onNew={onNew}
      onCompare={async (id, mode, note) => {
        try {
          const key = await evaluate(id, mode, note);
          refresh?.();
          await load();
          if (key) (openNew ?? open)(key);
        } catch (e) {
          toast({ tone: "alert", text: `${t("swarm.toast.compare")}: ${message(e)}` });
          await load();
          throw e;
        }
      }}
      onTake={async (id, n) => {
        try {
          const r = await take(id, n);
          await load();
          return { lines: r.rest, ...(r.steps ? { steps: r.steps } : {}), taken: r.taken };
        } catch (e) {
          // A CLI without `swarm take` offers no button (its status has no `taken`); should one slip through, nothing is said.
          if (!(e instanceof ipc.CliLacksCommand)) toast({ tone: "alert", text: `${t("swarm.toast.take")}: ${message(e)}` });
          throw e;
        }
      }}
      onOthersPlan={async (id, n) => {
        try {
          const r = await end(id, false, n);
          return { lines: r.plan, ...(r.steps ? { steps: r.steps } : {}) };
        } catch (e) {
          toast({ tone: "alert", text: `${t("swarm.toast.endOthers")}: ${endRefusal(e)}` });
          throw e;
        }
      }}
      onEndOthers={async (id, n) => {
        try {
          const r = await end(id, true, n);
          // A tree the removal kept (git's own reason, as it is) is named, so the person knows it is still there (review 2.6).
          for (const k of r.kept ?? []) toast({ tone: "alert", text: t("swarm.toast.keptTree", { path: k.path, reason: k.reason }) });
          refresh?.();
          await load();
        } catch (e) {
          toast({ tone: "alert", text: `${t("swarm.toast.endOthers")}: ${endRefusal(e)}` });
          await load();
          throw e;
        }
      }}
      onStartAnyway={async (id, n) => {
        try {
          await startMember(id, n);
          refresh?.();
        } catch (e) {
          toast({ tone: "alert", text: `${t("capacity.wait.startAnyway")}: ${message(e)}` });
        }
        await load();
      }}
      onRemove={(id) =>
        void remove(id).then(load, (e: unknown) => toast({ tone: "alert", text: `${t("swarm.toast.remove")}: ${message(e)}` }))
      }
    />
  );
}
