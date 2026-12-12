/**
 * One environment card per environment, wired to the window's one environment reading (road-to-environments-started-from-nexus
 * 2.1). The card is packages/environment-ui's: Nexus lays it out and hands it the actions, it never redraws it.
 * The state per part and the values of each switch cost the engine a reading per environment, so a card reads them
 * once when it shows and again after an action of its environment, never with the 30 s reading.
 */
import { useEffect, useRef, useState } from "react";
import { EnvironmentCard, type EnvironmentRecord } from "@event4u/environment-ui";

import { useEnvironments, type EnvironmentActions, type EnvironmentParts } from "./adapter/environments.js";

/** One card wired to the window's reading. `now`, `busy` and `actions` come from it unless the caller (a page that
 *  takes them as props) passes its own. */
export function WiredCard({ env, ...own }: { env: EnvironmentRecord; now?: Date; busy?: ReadonlySet<string>; actions?: EnvironmentActions }) {
  const ctx = useEnvironments();
  const { acted, readParts } = ctx;
  const now = own.now ?? ctx.now;
  const busy = own.busy ?? ctx.busy;
  const actions = own.actions ?? ctx.actions;
  const [parts, setParts] = useState<EnvironmentParts | null>(null);
  const [logs, setLogs] = useState<{ service: string | null; text: string } | null>(null);
  const reads = useRef(0);
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  const round = acted.get(env.id) ?? 0;
  useEffect(() => {
    if (!readParts) return;
    const mine = ++reads.current;
    void readParts(env.id).then((p) => {
      // An older answer never overwrites a newer one; a card that is gone takes none.
      if (live.current && mine === reads.current && p) setParts(p);
    });
    // A new state in the shared reading (starting → ready, a lifetime that stopped it) makes the parts read before it stale.
  }, [readParts, env.id, round, env.state]);
  const { setSwitch, logs: readLogs } = actions;
  const merged: EnvironmentRecord = parts ? { ...env, ...parts } : env;
  return (
    <EnvironmentCard
      env={merged}
      now={now}
      busy={busy.has(env.id)}
      onOpen={actions.open}
      onCopy={actions.copy}
      onStart={(id) => void actions.start(id)}
      onStop={(id) => void actions.stop(id)}
      onExtend={(id) => void actions.extend(id)}
      onRemove={(id) => void actions.park(id)}
      {...(setSwitch ? { onSwitch: (id: string, name: string, value: string) => void setSwitch(id, name, value) } : {})}
      {...(readLogs
        ? {
            onLogs: (id: string, service?: string) =>
              void readLogs(id, service).then((text) => {
                if (live.current && text !== null) setLogs({ service: service ?? null, text });
              }),
            logs,
            onCloseLogs: () => setLogs(null),
          }
        : {})}
    />
  );
}

export function EnvironmentCards({ envs }: { envs: readonly EnvironmentRecord[] }) {
  return (
    <div className="flex flex-col gap-3">
      {envs.map((env) => (
        <WiredCard key={env.id} env={env} />
      ))}
    </div>
  );
}
