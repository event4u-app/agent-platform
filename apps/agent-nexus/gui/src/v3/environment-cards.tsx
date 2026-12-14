/**
 * One environment card per environment, wired to the window's one environment reading (road-to-environments-started-from-nexus
 * 2.1). The card is packages/environment-ui's: Nexus lays it out and hands it the actions, it never redraws it.
 * The state per part and the values of each switch cost the engine a reading per environment, so a card reads them
 * once when it shows and again after an action of its environment, never with the 30 s reading.
 */
import { useEffect, useRef, useState } from "react";
import { isRemote, envKey, EnvironmentCard, RunningEditor, type EnvironmentRecord, type ShareCredential } from "@event4u/environment-ui";

import { useEnvironments, type EnvironmentActions, type EnvironmentParts } from "./adapter/environments.js";

/** One card wired to the window's reading. `now`, `busy` and `actions` come from it unless the caller (a page that
 *  takes them as props) passes its own. `detail`: the Environments page's selected card, which lists every repository
 *  of the source record and every failing check; elsewhere the card says the three statements in a line each. */
export function WiredCard({ env, detail = false, ...own }: { env: EnvironmentRecord; now?: Date; busy?: ReadonlySet<string>; actions?: EnvironmentActions; detail?: boolean }) {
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
  // One id may run on two machines (road-to-environments-wherever-they-run 3.2): the card keys and acts by machine and id.
  const k = envKey(env);
  const round = acted.get(k) ?? 0;
  useEffect(() => {
    if (!readParts) return;
    const mine = ++reads.current;
    void readParts(k).then((p) => {
      // An older answer never overwrites a newer one; a card that is gone takes none.
      if (live.current && mine === reads.current && p) setParts(p);
    });
    // A new state in the shared reading (starting → ready, a lifetime that stopped it) makes the parts read before it stale.
  }, [readParts, k, round, env.state]);
  const { setSwitch, repair, logs: readLogs } = actions;
  const merged: EnvironmentRecord = parts ? { ...env, ...parts } : env;
  return (
    <EnvironmentCard
      env={merged}
      now={now}
      busy={busy.has(k)}
      detail={detail}
      onOpen={actions.open}
      onCopy={actions.copy}
      onStart={() => void actions.start(k)}
      onStop={() => void actions.stop(k)}
      onExtend={() => void actions.extend(k)}
      onRemove={() => void actions.park(k)}
      {...(setSwitch ? { onSwitch: (_id: string, name: string, value: string) => void setSwitch(k, name, value) } : {})}
      {...(repair ? { onRepair: (_id: string, service: string) => void repair(k, service) } : {})}
      {...(readLogs
        ? {
            onLogs: (_id: string, service?: string) =>
              void readLogs(k, service).then((text) => {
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
        <div key={envKey(env)} className="flex flex-col gap-1.5">
          <WiredCard env={env} />
          <EnvironmentEditor env={env} now={now} busy={busy.has(envKey(env))} actions={actions} credential={credentials[envKey(env)]} />
        </div>
      ))}
    </div>
  );
}

/** The editor of a running environment (road-to-environments-started-from-nexus 2.3): every act is the provider's, so each
 *  runs once per environment at a time and a reading follows it. Drawn under the card wherever the card is. */
export function EnvironmentEditor({ env, now, busy, actions, credential }: { env: EnvironmentRecord; now: Date; busy: boolean; actions: EnvironmentActions; credential?: ShareCredential }) {
  const k = envKey(env);
  // The app's own dialogs (keep forever, share) confirm on this machine and act on this machine's environments only:
  // on another machine the product refuses a window's share, so the editor does not offer them there.
  const here = !isRemote(env);
  return (
    <RunningEditor
      env={env}
      now={now}
      busy={busy}
      onExtend={() => void actions.extend(k)}
      onSetEnd={(_id, until) => void actions.setEnd(k, until)}
      {...(here ? { onKeepForever: () => void actions.keepForever(k) } : {})}
      onStop={() => void actions.stop(k)}
      onRetention={(_id, d) => void actions.setRetention(k, d)}
      {...(here ? { onShare: (_id: string, m: 15 | 30) => void actions.share(k, m), onLengthen: (_id: string, m: 15 | 30) => void actions.lengthen(k, m) } : {})}
      onUnshare={() => void actions.unshare(k)}
      credential={credential ?? null}
      onDismissCredential={actions.dismissCredential}
    />
  );
}
