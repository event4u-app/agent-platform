/**
 * The Crowd runs page wired to the CLI: `crowd list` read when shown, every
 * two seconds while a run is starting, running or stopping, and every ten
 * seconds otherwise while the page is mounted, so a run asked from a terminal
 * shows its card. A read is applied only if no later-started read already was. Start / Decline are `crowd answer … --from-window`, the person's
 * click in this window: no other path in the window reaches an answer.
 */

import { useCallback, useEffect, useRef, useState } from "react";

import * as ipc from "../../ipc.js";
import { t } from "../../i18n/index.js";
import { CrowdPage, crowdActive } from "../crowd.js";

export const CROWD_POLL_MS = 2000;
export const CROWD_IDLE_POLL_MS = 10000;

export interface CrowdsSlotProps {
  toast: (t: { tone: "alert" | "info"; text: string }) => void;
  read?: typeof ipc.listCrowds;
  answer?: typeof ipc.answerCrowd;
  stop?: typeof ipc.stopCrowd;
  off?: typeof ipc.crowdOff;
  on?: typeof ipc.crowdOn;
  nowMs?: () => number;
}

const message = (e: unknown) => (e instanceof Error ? e.message.split("\n")[0]! : String(e));

/** Whether the Crowd runs page is offered: not on a CLI without `crowd` (older-cli.ts). Read once;
 *  any other failure keeps it offered, as the page shows that failure itself. */
export function useCrowdKnown(read: typeof ipc.listCrowds = ipc.listCrowds): boolean {
  const [known, setKnown] = useState(true);
  useEffect(() => {
    read().then(
      () => setKnown(true),
      (e: unknown) => setKnown(!(e instanceof ipc.CliLacksCommand)),
    );
  }, [read]);
  return known;
}

export function CrowdsSlot({ toast, read = ipc.listCrowds, answer = ipc.answerCrowd, stop = ipc.stopCrowd, off = ipc.crowdOff, on = ipc.crowdOn, nowMs = Date.now }: CrowdsSlotProps) {
  const [data, setData] = useState<Awaited<ReturnType<typeof ipc.listCrowds>> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [lacking, setLacking] = useState(false);
  const [now, setNow] = useState(nowMs());
  const started = useRef(0);
  const applied = useRef(0);
  const load = useCallback(
    () => {
      const seq = ++started.current;
      const fresh = () => seq > applied.current && ((applied.current = seq), true);
      return read().then(
        (r) => fresh() && (setData(r), setError(null), setLacking(false), setNow(nowMs())),
        (e: unknown) => fresh() && (e instanceof ipc.CliLacksCommand ? (setData({ off: false, runs: [], cards: [] }), setLacking(true)) : setError(message(e))),
      );
    },
    // `nowMs` is a clock; a new function each render must not restart the reads.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [read],
  );
  useEffect(() => void load(), [load]);
  const active = !!data?.runs.some((r) => crowdActive(r.state));
  useEffect(() => {
    const timer = setInterval(() => void load(), active ? CROWD_POLL_MS : CROWD_IDLE_POLL_MS);
    return () => clearInterval(timer);
  }, [active, load]);
  const act = (what: string, run: () => Promise<void>) => void run().then(load, (e: unknown) => (toast({ tone: "alert", text: `${what}: ${message(e)}` }), load()));
  return (
    <CrowdPage
      runs={data?.runs ?? null}
      cards={data?.cards ?? []}
      off={data?.off ?? false}
      error={error}
      lacking={lacking}
      nowMs={now}
      onAnswer={(id, a) => act(t("crowd.toast.answer"), () => answer(id, a))}
      onStop={(id) => act(t("crowd.toast.stop"), () => stop(id))}
      onOff={() => act(t("crowd.toast.off"), off)}
      onOn={() => act(t("crowd.toast.on"), on)}
    />
  );
}
