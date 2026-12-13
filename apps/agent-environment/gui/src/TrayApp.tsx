import { useCallback, useEffect, useState } from "react";
import { EnvironmentCard, LOCAL_MACHINE, envKey, RUNNING_STATES, type EnvironmentRecord } from "@event4u/environment-ui";
import { t, useLang } from "./i18n/index.js";
import * as ipc from "./ipc.js";
import { POLL_MS } from "./App.js";

/** The tray popover: the running environments with stop and extend, and the way to the window. */
export function TrayApp({ now = () => new Date() }: { now?: () => Date }) {
  useLang();
  const [envs, setEnvs] = useState<EnvironmentRecord[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const refresh = useCallback(async () => {
    try {
      setEnvs(await ipc.listEnvironments());
      setError(null);
    } catch (e) {
      setError(t("app.error.cli", { message: e instanceof Error ? e.message : String(e) }));
    }
  }, []);
  useEffect(() => {
    void refresh();
    const id = setInterval(() => void refresh(), POLL_MS);
    return () => clearInterval(id);
  }, [refresh]);
  const act = (fn: () => Promise<void>) => {
    setBusy(true);
    fn()
      .catch((e) => setError(t("app.error.cli", { message: e instanceof Error ? e.message : String(e) })))
      .finally(() => {
        setBusy(false);
        void refresh();
      });
  };
  const running = (envs ?? []).filter((e) => RUNNING_STATES.includes(e.state));
  const at = now();
  return (
    <div className="flex flex-col gap-2 rounded-lg border border-border bg-background p-3">
      <h1 className="text-sm font-semibold">{t("tray.title")}</h1>
      {error && (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}
      {envs !== null && running.length === 0 && <p className="text-xs text-muted-foreground">{t("tray.none")}</p>}
      {running.map((e) => (
        <EnvironmentCard key={envKey(e)} env={e} now={at} busy={busy} onStop={(id) => act(() => ipc.stop(id, e.machine ?? LOCAL_MACHINE))} onExtend={(id) => act(() => ipc.extend(id, e.machine ?? LOCAL_MACHINE))} />
      ))}
      <div className="flex justify-between">
        <button type="button" className="text-xs underline" onClick={() => void ipc.showWindow()}>
          {t("tray.open")}
        </button>
        <button type="button" className="text-xs underline" onClick={() => void ipc.quitApp()}>
          {t("tray.quit")}
        </button>
      </div>
    </div>
  );
}
