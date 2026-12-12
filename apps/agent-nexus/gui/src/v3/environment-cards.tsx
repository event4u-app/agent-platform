/**
 * One environment card per environment, wired to the window's one environment reading (road-to-environments-started-from-nexus
 * 2.1). The card is packages/environment-ui's: Nexus lays it out and hands it the actions, it never redraws it.
 */
import { EnvironmentCard, RunningEditor, type EnvironmentRecord, type ShareCredential } from "@event4u/environment-ui";

import { useEnvironments, type EnvironmentActions } from "./adapter/environments.js";

export function EnvironmentCards({ envs }: { envs: readonly EnvironmentRecord[] }) {
  const { now, busy, actions, credentials } = useEnvironments();
  return (
    <div className="flex flex-col gap-3">
      {envs.map((env) => (
        <div key={env.id} className="flex flex-col gap-1.5">
          <EnvironmentCard
            env={env}
            now={now}
            busy={busy.has(env.id)}
            onOpen={actions.open}
            onCopy={actions.copy}
            onStart={(id) => void actions.start(id)}
            onStop={(id) => void actions.stop(id)}
            onExtend={(id) => void actions.extend(id)}
            onRemove={(id) => void actions.park(id)}
          />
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
