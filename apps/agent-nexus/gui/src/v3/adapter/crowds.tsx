/**
 * The Crowd runs page wired to the CLI: `crowd list` read when shown, every
 * two seconds while a run is starting, running or stopping, and every ten
 * seconds otherwise while the page is mounted, so a run asked from a terminal
 * shows its card. A read is applied only if no later-started read already was. Decline is `crowd answer … --decline --from-window`; Start is the native
 * confirmation (`ipc.startCrowd`): a cancelled dialog leaves the card asked and shows a note.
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
  readRamps?: typeof ipc.listCrowdRamps;
  declineRamp?: typeof ipc.declineCrowdRamp;
  rampOff?: typeof ipc.crowdRampOff;
  nowMs?: () => number;
}

const message = (e: unknown) => (e instanceof Error ? e.message.split("\n")[0]! : String(e));

/** What one `crowd list` read said about the CLI: still out, it answered, it lacks `crowd` (older-cli.ts), or it failed otherwise. */
export type CrowdProbe = "probing" | "known" | "lacking" | "failed";

/** The `crowd list` probe, read once. */
export function useCrowdProbe(read: typeof ipc.listCrowds = ipc.listCrowds): CrowdProbe {
  const [probe, setProbe] = useState<CrowdProbe>("probing");
  useEffect(() => {
    let live = true;
    read().then(
      () => live && setProbe("known"),
      (e: unknown) => live && setProbe(e instanceof ipc.CliLacksCommand ? "lacking" : "failed"),
    );
    return () => void (live = false);
  }, [read]);
  return probe;
}

/** Whether the Crowd runs page is offered: not on a CLI without `crowd` (older-cli.ts). While the
 *  probe is out, and after any other failure, it stays offered, as the page shows that failure itself. */
export function useCrowdKnown(read: typeof ipc.listCrowds = ipc.listCrowds): boolean {
  return useCrowdProbe(read) !== "lacking";
}

/**
 * Whether New session offers New crowd run: once the probe answered and the CLI is not one without
 * `crowd` (a failure for another reason does not hide it for good: the ask shows its own error), and not where the CLI cannot start a run (`crowdSupported` in src/crowd-supervise.ts: Windows),
 * as an asked run there would wait on a card nobody can answer. Pure.
 */
export const crowdAskOffered = (probe: CrowdProbe, platform: "mac" | "windows" | "linux"): boolean => (probe === "known" || probe === "failed") && platform !== "windows";

export function CrowdsSlot({ toast, read = ipc.listCrowds, answer = ipc.answerCrowd, stop = ipc.stopCrowd, off = ipc.crowdOff, on = ipc.crowdOn, readRamps = ipc.listCrowdRamps, declineRamp = ipc.declineCrowdRamp, rampOff = ipc.crowdRampOff, nowMs = Date.now }: CrowdsSlotProps) {
  const [data, setData] = useState<Awaited<ReturnType<typeof ipc.listCrowds>> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [lacking, setLacking] = useState(false);
  // Ramps are read after `crowd list` answered (a CLI without `crowd` is never asked for ramps), together with it.
  const [ramps, setRamps] = useState<Awaited<ReturnType<typeof ipc.listCrowdRamps>> | null>(null);
  const [rampsLacking, setRampsLacking] = useState(false);
  const [rampsError, setRampsError] = useState<string | null>(null);
  const [now, setNow] = useState(nowMs());
  const started = useRef(0);
  const applied = useRef(0);
  // The ramp list has its own sequence: an earlier, slower ramp response must never replace a later one.
  const rampStarted = useRef(0);
  const rampApplied = useRef(0);
  const load = useCallback(
    () => {
      const seq = ++started.current;
      const fresh = () => seq > applied.current && ((applied.current = seq), true);
      return read().then(
        (r) => {
          if (!fresh()) return;
          setData(r), setError(null), setLacking(false), setNow(nowMs());
          const rampSeq = ++rampStarted.current;
          const rampFresh = () => rampSeq > rampApplied.current && ((rampApplied.current = rampSeq), true);
          return readRamps().then(
            (x) => rampFresh() && (setRamps(x), setRampsLacking(false), setRampsError(null)),
            (e: unknown) => rampFresh() && (e instanceof ipc.CliLacksCommand ? (setRamps(null), setRampsLacking(true), setRampsError(null)) : setRampsError(message(e))),
          );
        },
        (e: unknown) => fresh() && (e instanceof ipc.CliLacksCommand ? (setData({ off: false, runs: [], cards: [] }), setLacking(true)) : setError(message(e))),
      );
    },
    // `nowMs` is a clock; a new function each render must not restart the reads.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [read, readRamps],
  );
  useEffect(() => void load(), [load]);
  const active = !!data?.runs.some((r) => crowdActive(r.state));
  useEffect(() => {
    const timer = setInterval(() => void load(), active ? CROWD_POLL_MS : CROWD_IDLE_POLL_MS);
    return () => clearInterval(timer);
  }, [active, load]);
  const [note, setNote] = useState<string | null>(null);
  const act = (what: string, run: () => Promise<void>) => void run().then(load, (e: unknown) => (toast({ tone: "alert", text: `${what}: ${message(e)}` }), load()));
  return (
    <CrowdPage
      runs={data?.runs ?? null}
      cards={data?.cards ?? []}
      off={data?.off ?? false}
      error={error}
      note={note}
      lacking={lacking}
      nowMs={now}
      onAnswer={(id, a) => {
        setNote(null);
        act(t("crowd.toast.answer"), async () => {
          if ((await answer(id, a)) === "cancelled") setNote(t("crowd.note.notStarted"));
        });
      }}
      onStop={(id) => act(t("crowd.toast.stop"), () => stop(id))}
      onOff={() => act(t("crowd.toast.off"), off)}
      onOn={() => act(t("crowd.toast.on"), on)}
      rampCards={ramps?.cards}
      rampsOn={ramps?.on ?? false}
      rampsLacking={rampsLacking}
      rampsError={rampsError}
      onRampDecline={(id) => act(t("crowd.toast.rampDecline"), () => declineRamp(id))}
      onRampOff={() => act(t("crowd.toast.rampOff"), rampOff)}
    />
  );
}
