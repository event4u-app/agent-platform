/**
 * One environment card per environment, wired to the window's one environment reading (road-to-environments-started-from-nexus
 * 2.1). The card is packages/environment-ui's: Nexus lays it out and hands it the actions, it never redraws it.
 */
import { EnvironmentCard, type EnvironmentRecord } from "@event4u/environment-ui";

import { useEnvironments } from "./adapter/environments.js";

export function EnvironmentCards({ envs }: { envs: readonly EnvironmentRecord[] }) {
  const { now, busy, actions } = useEnvironments();
  return (
    <div className="flex flex-col gap-3">
      {envs.map((env) => (
        <EnvironmentCard
          key={env.id}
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
      ))}
    </div>
  );
}
