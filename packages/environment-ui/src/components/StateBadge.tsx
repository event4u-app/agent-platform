import type { EnvState } from "../contract.js";
import { stateText } from "../format.js";
import { useLang } from "../i18n/index.js";

const TONE: Record<EnvState, string> = {
  starting: "border-primary/40 text-primary",
  ready: "border-success/40 text-success",
  degraded: "border-primary/40 text-primary",
  failed: "border-destructive/40 text-destructive",
  stopped: "border-border text-muted-foreground",
  parked: "border-border text-muted-foreground",
};

export function StateBadge({ state }: { state: EnvState }) {
  useLang();
  return (
    <span data-testid="env-state" data-state={state} className={`inline-flex items-center rounded border px-1.5 py-0.5 text-xs ${TONE[state] ?? TONE.stopped}`}>
      {stateText(state)}
    </span>
  );
}
