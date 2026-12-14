// The named actions of the selected environment (road-to-environments-that-leave-the-project-untouched 3.1):
// what `actions --json` lists, each runnable with `run <env> <action> --json`. A shell needs a terminal,
// so the window names the command instead of a button. Names, commands and descriptions are the
// manifest's own words and stay as written.
import { useEffect, useState } from "react";
import { t } from "./i18n/index.js";
import * as ipc from "./ipc.js";

function message(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

export function ActionsPanel({ env, machine, running: envRuns }: { env: string; machine: string; running: boolean }) {
  const [actions, setActions] = useState<ipc.ActionInfo[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [running, setRunning] = useState<string | null>(null);
  const [result, setResult] = useState<ipc.ActionResult | null>(null);

  useEffect(() => {
    let live = true;
    setActions(null);
    setResult(null);
    setError(null);
    ipc.listActions(env, machine).then(
      (list) => live && setActions(list),
      (e) => live && setError(t("app.error.cli", { message: message(e) })),
    );
    return () => {
      live = false;
    };
  }, [env, machine]);

  const run = (name: string) => {
    setRunning(name);
    setError(null);
    ipc
      .runAction(env, name, machine)
      .then(setResult, (e) => setError(t("app.error.cli", { message: message(e) })))
      .finally(() => setRunning(null));
  };

  return (
    <section className="flex flex-col gap-2 rounded border border-border p-3" aria-label={t("app.actions.title")}>
      <h2 className="text-sm font-semibold">{t("app.actions.title")}</h2>
      {error && (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}
      {actions === null && !error && <p className="text-xs text-muted-foreground">{t("app.loading")}</p>}
      {actions !== null && (
        <ul className="flex flex-col gap-1">
          {actions.map((a) => (
            <li key={a.name} className="flex items-center justify-between gap-2 text-sm" data-testid="action-row">
              <div className="flex min-w-0 flex-col">
                <code>{a.name}</code>
                <span className="truncate text-xs text-muted-foreground">
                  {a.builtIn && a.name === "logs"
                    ? t("app.actions.logs")
                    : t("app.actions.where", { service: a.service ?? "", command: a.command.join(" ") })}
                  {a.description ? ` · ${a.description}` : ""}
                </span>
              </div>
              {a.interactive ? (
                <span className="text-xs text-muted-foreground">{t("app.actions.terminal", { command: `agent-environment run ${env} ${a.name}` })}</span>
              ) : (
                <button
                  type="button"
                  className="rounded bg-primary px-2 py-1 text-xs text-primary-foreground disabled:opacity-50"
                  disabled={running !== null || (!envRuns && a.name !== "logs")}
                  aria-label={t("app.actions.runOne", { name: a.name })}
                  onClick={() => run(a.name)}
                >
                  {running === a.name ? t("app.actions.running") : t("app.actions.run")}
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {!envRuns && actions !== null && <p className="text-xs text-muted-foreground">{t("app.actions.notRunning")}</p>}
      {result && (
        <div role="status" className="flex flex-col gap-1">
          <p className={`text-xs ${result.exit === 0 ? "" : "text-destructive"}`}>
            {result.exit === 0 ? t("app.actions.ok", { name: result.action }) : t("app.actions.failed", { name: result.action, code: result.exit })}
          </p>
          {result.output !== "" && <pre className="max-h-64 overflow-auto rounded bg-muted p-2 text-xs">{result.output}</pre>}
          {result.truncated && <p className="text-xs text-muted-foreground">{t("app.actions.truncated")}</p>}
        </div>
      )}
    </section>
  );
}
