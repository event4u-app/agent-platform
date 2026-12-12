/**
 * The session's environment, in its status bar (road-to-environments-started-from-nexus 2.1): a chip with the
 * environment's state and id when one has a part in the folder the agent runs in; it opens that environment's card.
 */
import { useEffect, useState } from "react";
import { stateText } from "@event4u/environment-ui";

import { cn } from "../lib/utils.js";
import { t } from "../i18n/index.js";
import { envForPlace } from "../environment-bridge.js";
import { useEnvironments } from "./adapter/environments.js";
import { EnvironmentCards } from "./environment-cards.js";
import { Anchored, POPOVER_TRIGGER } from "./menus.js";

export function EnvironmentChip({ cwd }: { cwd: string | null | undefined }) {
  const { view } = useEnvironments();
  const [open, setOpen] = useState(false);
  const env = view.kind === "ok" ? envForPlace(view.environments, cwd) : null;
  // The open card belongs to one environment: when the session (or the reading) points at another, it closes
  // rather than letting Stop or Remove act on a different environment than the one the person opened.
  const id = env?.id ?? null;
  useEffect(() => setOpen(false), [id]);
  if (!env) return null;
  const state = stateText(env.state);
  return (
    <span className="relative inline-flex shrink-0">
      <button
        type="button"
        {...POPOVER_TRIGGER}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={t("envcard.chip.aria", { id: env.id, state })}
        title={t("envcard.chip.title", { id: env.id, state })}
        onClick={() => setOpen((o) => !o)}
        className={cn("inline-flex h-5 items-center gap-1 rounded px-1.5 hover:bg-ac-raise hover:text-ac-text", open && "bg-ac-raise text-ac-text")}
      >
        <span aria-hidden className={cn("size-1.5 rounded-full", env.state === "ready" ? "bg-ac-ok" : env.state === "failed" ? "bg-ac-alert-text" : "bg-ac-muted")} />
        <span>{state}</span>
        <span className="max-w-[140px] truncate font-ac-mono">{env.id}</span>
      </button>
      {open && (
        <Anchored onClose={() => setOpen(false)} className="absolute bottom-full right-0 z-30 mb-1 w-[360px]">
          <div role="dialog" aria-label={t("envcard.panel.label", { id: env.id })} className="rounded-[10px] border border-ac-line bg-ac-panel p-2 shadow-lg">
            <EnvironmentCards envs={[env]} />
          </div>
        </Anchored>
      )}
    </span>
  );
}
