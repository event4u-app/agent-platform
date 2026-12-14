/**
 * The session's environment, in its status bar (road-to-environments-started-from-nexus 2.1): a chip with the
 * environment's state and id when one has a part in the folder the agent runs in; it opens that environment's card.
 */
import { useEffect, useState } from "react";
import { TriangleAlert } from "lucide-react";
import { stateText } from "@event4u/environment-ui";

import { cn } from "../lib/utils.js";
import { t } from "../i18n/index.js";
import { envForPlace } from "../environment-bridge.js";
import { COLLISIONS_UNREAD, environmentCollisions, type EnvironmentCollisionsAnswer } from "../ipc.js";
import { useEnvironments } from "./adapter/environments.js";
import { EnvironmentCards } from "./environment-cards.js";
import { Anchored, POPOVER_TRIGGER } from "./menus.js";

type CollisionsRead = (dir: string) => Promise<EnvironmentCollisionsAnswer>;

export function EnvironmentChip({ cwd, readCollisions = environmentCollisions }: { cwd: string | null | undefined; readCollisions?: CollisionsRead }) {
  const { view } = useEnvironments();
  const [open, setOpen] = useState(false);
  const [collisions, setCollisions] = useState<EnvironmentCollisionsAnswer | null>(null);
  const env = view.kind === "ok" ? envForPlace(view.environments, cwd) : null;
  // The open card belongs to one environment: when the session (or the reading) points at another, it closes
  // rather than letting Stop or Remove act on a different environment than the one the person opened.
  const id = env?.id ?? null;
  useEffect(() => setOpen(false), [id]);
  // The collision check runs a compose reading of other projects: once per opening of the card, never polled.
  const dir = open && id && cwd ? cwd : null;
  useEffect(() => {
    setCollisions(null);
    if (!dir) return;
    let live = true;
    void readCollisions(dir).then(
      (a) => live && setCollisions(a),
      () => live && setCollisions(COLLISIONS_UNREAD),
    );
    return () => {
      live = false;
    };
  }, [dir, readCollisions]);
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
            <CollisionCheck answer={collisions} />
          </div>
        </Anchored>
      )}
    </span>
  );
}

/** What the collision check found for the session's folder; nothing while it reads or when the folder has no environment. */
function CollisionCheck({ answer }: { answer: EnvironmentCollisionsAnswer | null }) {
  if (!answer) return null;
  const muted = (text: string) => <p className="mt-2 px-1 text-[11px] text-ac-muted">{text}</p>;
  if (!answer.ok) return muted(t("envcard.collisions.failed"));
  const { check, collisions } = answer.value;
  if (check === null) return null;
  if (check === "off") return muted(t("envcard.collisions.off"));
  if (collisions.length === 0) return muted(t("envcard.collisions.none"));
  return (
    <div role="status" className="mt-2 rounded-md border border-ac-warn-line bg-ac-warn-tint px-2 py-1.5 text-[11px] text-ac-warn-text">
      <p className="flex items-center gap-1.5 font-medium">
        <TriangleAlert className="size-3.5 shrink-0" aria-hidden="true" />
        {t("envcard.collisions.title")}
      </p>
      <ul className="mt-1 space-y-0.5">
        {collisions.map((c) => (
          <li key={`${c.network}/${c.alias}`} className="break-words font-ac-mono">
            {t("envcard.collisions.line", { alias: c.alias, network: c.network, projects: c.projects.join(", ") })}
          </li>
        ))}
      </ul>
      <p className="mt-1">{t("envcard.collisions.hint")}</p>
    </div>
  );
}
