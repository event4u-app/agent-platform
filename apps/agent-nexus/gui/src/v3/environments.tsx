/**
 * The Environments page (road-to-environments-started-from-nexus 2.4): packages/environment-ui's overview of every
 * environment of the machine and the card of the selected one. Pure: the reading and the actions come in through
 * props (adapter/environments-page.tsx wires the window's one reading). The page handles every kind of reading, so
 * it stays right while it is open and Agent Environment disappears.
 */

import { useState } from "react";
import { EnvironmentCard, Overview, type ShareCredential } from "@event4u/environment-ui";

import { t } from "../i18n/index.js";
import type { EnvironmentView } from "../environment-bridge.js";
import { EnvironmentEditor } from "./environment-cards.js";
import type { EnvironmentActions } from "./adapter/environments.js";
import { PageBody } from "./pages.js";

export const ENVIRONMENT_INSTALL_COMMAND = "npm install -g @event4u/agent-environment";

export function EnvironmentsPage({ view, now, busy, actions, credentials = {} }: { view: EnvironmentView; now: Date; busy: ReadonlySet<string>; actions: EnvironmentActions; credentials?: Readonly<Record<string, ShareCredential>> }) {
  const [selected, setSelected] = useState<string | null>(null);
  return (
    <PageBody title={t("environments.page.title")} sub={t("environments.page.sub")}>
      {view.kind === "loading" && <p className="text-[13px] text-ac-muted">{t("environments.page.loading")}</p>}
      {view.kind === "unavailable" && (
        <div role="alert" className="rounded-md border border-ac-warn bg-ac-warn-tint px-3 py-2 text-xs text-ac-warn-text">
          {view.message}
        </div>
      )}
      {view.kind === "absent" && (
        <p className="text-[13px] text-ac-muted">
          {t("environments.page.absentBefore")} <code className="font-mono text-ac-text">{ENVIRONMENT_INSTALL_COMMAND}</code> {t("environments.page.absentAfter")}
        </p>
      )}
      {view.kind === "lacking" && <p className="text-[13px] text-ac-muted">{t("environments.page.lacking")}</p>}
      {view.kind === "ok" && (
        <div className="flex flex-col gap-4">
          <Overview environments={view.environments} now={now} selected={current(view, selected)?.id ?? null} onSelect={setSelected} />
          {(() => {
            const env = current(view, selected);
            return env ? (
              <div className="flex flex-col gap-1.5">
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
            ) : null;
          })()}
        </div>
      )}
    </PageBody>
  );
}

/** The selected environment, else the first by id (the overview's own order); none when there are none. Pure. */
function current(view: Extract<EnvironmentView, { kind: "ok" }>, selected: string | null) {
  const sorted = [...view.environments].sort((a, b) => a.id.localeCompare(b.id));
  return sorted.find((e) => e.id === selected) ?? sorted[0] ?? null;
}
