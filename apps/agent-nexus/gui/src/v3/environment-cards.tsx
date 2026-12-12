/**
 * One environment card per environment, wired to the window's one environment reading (road-to-environments-started-from-nexus
 * 2.1). The card is packages/environment-ui's: Nexus lays it out and hands it the actions, it never redraws it.
 * The state per part and the values of each switch cost the engine a reading per environment, so a card reads them
 * once when it shows and again after an action of its environment, never with the 30 s reading.
 */
import { useEffect, useRef, useState } from "react";
import { EnvironmentCard, RunningEditor, type EnvironmentRecord, type ShareCredential } from "@event4u/environment-ui";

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
  const { now, busy, actions, credentials } = useEnvironments();
  return (
    <div className="flex flex-col gap-3">
      {envs.map((env) => (
        <div key={env.id} className="flex flex-col gap-1.5">
          <WiredCard env={env} />
          <EnvironmentEditor env={env} now={now} busy={busy.has(env.id)} actions={actions} credential={credentials[env.id]} />
        </div>
      ))}
    </div>
  );
}

/** The editor of a running environment (road-to-environments-started-from-nexus 2.3): every act is the provider's, so each
 *  runs once per environment at a time and a reading follows it. Drawn under the card wherever the card is. */
export function EnvironmentEditor({ env, now, busy, actions, credential }: { env: EnvironmentRecord; now: Date; busy: boolean; actions: EnvironmentActions; credential?: ShareCredential }) {
  return (
    <RunningEditor
      env={env}
      now={now}
      busy={busy}
      onExtend={(id) => void actions.extend(id)}
      onSetEnd={(id, until) => void actions.setEnd(id, until)}
      onKeepForever={(id) => void actions.keepForever(id)}
      onStop={(id) => void actions.stop(id)}
      onRetention={(id, d) => void actions.setRetention(id, d)}
      onShare={(id, m) => void actions.share(id, m)}
      onLengthen={(id, m) => void actions.lengthen(id, m)}
      onUnshare={(id) => void actions.unshare(id)}
      credential={credential ?? null}
      onDismissCredential={actions.dismissCredential}
    />
  );
}
