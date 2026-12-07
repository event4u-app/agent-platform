/**
 * The Swarms page wired to the CLI: `swarm list` read when shown and every few
 * seconds while it stays open (members land one by one after a start), a
 * comparison started with `swarm evaluate` and opened in its session.
 */

import { useCallback, useEffect, useState } from "react";

import * as ipc from "../../ipc.js";
import { t } from "../../i18n/index.js";
import { pollTopic } from "./engine-notices.js";
import { SwarmsPage } from "../swarm.js";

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
  nowMs?: () => number;
}

const message = (e: unknown) => (e instanceof Error ? e.message.split("\n")[0]! : String(e));

/** Whether New session offers New swarm: not on a CLI without `swarm` (older-cli.ts). Read once;
 *  any other failure keeps it offered, as the Swarms page shows that failure itself. */
export function useNewSwarm(read: typeof ipc.listSwarms = ipc.listSwarms): boolean {
  const [offered, setOffered] = useState(true);
  useEffect(() => {
    read().then(
      () => setOffered(true),
      (e: unknown) => setOffered(!(e instanceof ipc.CliLacksCommand)),
    );
  }, [read]);
  return offered;
}

export function SwarmsSlot({ onNew, open, exists, openNew, toast, refresh, read = ipc.listSwarms, evaluate = ipc.evaluateSwarm, remove = ipc.removeSwarm, nowMs = Date.now }: SwarmsSlotProps) {
  const [swarms, setSwarms] = useState<ipc.SwarmJson[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [lacking, setLacking] = useState(false);
  const load = useCallback(
    () =>
      read().then(
        (r) => (setSwarms(r.swarms), setError(null), setLacking(false)),
        (e: unknown) => (e instanceof ipc.CliLacksCommand ? (setSwarms([]), setLacking(true)) : setError(message(e))),
      ),
    [read],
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
      onRemove={(id) =>
        void remove(id).then(load, (e: unknown) => toast({ tone: "alert", text: `${t("swarm.toast.remove")}: ${message(e)}` }))
      }
    />
  );
}
