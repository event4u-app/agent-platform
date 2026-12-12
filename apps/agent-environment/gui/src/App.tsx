import { useCallback, useEffect, useState } from "react";
import {
  EnvironmentCard,
  Overview,
  SettingsPage,
  StartDialog,
  type ClockSource,
  type EnvironmentRecord,
  type EnvironmentSettings,
  type SettingKey,
} from "@event4u/environment-ui";
import { t, useLang } from "./i18n/index.js";
import * as ipc from "./ipc.js";

type Tab = "environments" | "start" | "settings";

/** How often the window reads `status --json` again while it is open. */
export const POLL_MS = 15_000;

const MANIFEST_PATH = /^(\/|[A-Za-z]:[\\/]).*\.ya?ml$/;
const TREE_NAME = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,119}$/;

function message(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

export function App({ now = () => new Date() }: { now?: () => Date }) {
  useLang();
  const [tab, setTab] = useState<Tab>("environments");
  const [envs, setEnvs] = useState<EnvironmentRecord[] | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [clock, setClock] = useState(now());
  // Whether the CLI counts this window as a person (contract § Who may open): only
  // then is a lifetime of never offered. Until it answers, and on any error: no.
  const [person, setPerson] = useState(false);

  useEffect(() => {
    let live = true;
    ipc
      .whoami()
      .then((p) => live && setPerson(p))
      .catch(() => live && setPerson(false));
    return () => {
      live = false;
    };
  }, []);

  const refresh = useCallback(async () => {
    try {
      const list = await ipc.listEnvironments();
      setEnvs(list);
      setError(null);
      setClock(now());
      setSelected((s) => (s && list.some((e) => e.id === s) ? s : (list[0]?.id ?? null)));
    } catch (e) {
      setError(t("app.error.cli", { message: message(e) }));
    }
  }, [now]);

  useEffect(() => {
    void refresh();
    const id = setInterval(() => void refresh(), POLL_MS);
    return () => clearInterval(id);
  }, [refresh]);

  const act = async (fn: () => Promise<void>) => {
    setBusy(true);
    try {
      await fn();
      setError(null);
    } catch (e) {
      setError(t("app.error.cli", { message: message(e) }));
    } finally {
      setBusy(false);
      await refresh();
    }
  };

  const current = envs?.find((e) => e.id === selected) ?? null;
  return (
    <div className="flex h-screen flex-col gap-3 p-4">
      <header className="flex items-center justify-between">
        <h1 className="text-lg font-semibold">{t("app.title")}</h1>
        <nav className="flex gap-1" aria-label={t("app.tabs")}>
          {(["environments", "start", "settings"] as const).map((k) => (
            <button key={k} type="button" aria-pressed={tab === k} className={`rounded px-2 py-1 text-sm ${tab === k ? "bg-accent" : ""}`} onClick={() => setTab(k)}>
              {t(`app.tab.${k}`)}
            </button>
          ))}
          <button type="button" className="rounded px-2 py-1 text-sm" onClick={() => void refresh()}>
            {t("app.refresh")}
          </button>
        </nav>
      </header>
      {error && (
        <p role="alert" className="rounded bg-destructive/10 px-2 py-1 text-sm text-destructive">
          {error}
        </p>
      )}
      {notice && (
        <p role="status" className="rounded bg-accent px-2 py-1 text-sm">
          {notice}
        </p>
      )}
      <main className="min-h-0 flex-1 overflow-auto">
        {tab === "environments" &&
          (envs === null ? (
            <p className="text-sm text-muted-foreground">{t("app.loading")}</p>
          ) : (
            <div className="flex flex-col gap-4">
              <Overview environments={envs} now={clock} selected={selected} onSelect={setSelected} />
              {current && (
                <EnvironmentCard
                  env={current}
                  now={clock}
                  busy={busy}
                  onOpen={(url) => void act(() => ipc.openAddress(url))}
                  onCopy={(url) => void ipc.copyText(url).then(() => setNotice(t("app.copied")))}
                  onStart={(id) => void act(() => ipc.startAgain(id))}
                  onStop={(id) => void act(() => ipc.stop(id))}
                  onExtend={(id) => void act(() => ipc.extend(id))}
                />
              )}
            </div>
          ))}
        {tab === "start" && (
          <StartTab
            now={clock}
            person={person}
            busy={busy}
            onStarted={() => {
              setNotice(t("app.start.started"));
              setTab("environments");
              void refresh();
            }}
          />
        )}
        {tab === "settings" && <SettingsTab />}
      </main>
    </div>
  );
}

function StartTab({ now, person, busy, onStarted }: { now: Date; person: boolean; busy: boolean; onStarted: () => void }) {
  const [manifest, setManifest] = useState("");
  const [tree, setTree] = useState("main");
  const [defaults, setDefaults] = useState<{ value: string; source: ClockSource } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const valid = MANIFEST_PATH.test(manifest.trim()) && TREE_NAME.test(tree.trim());

  if (defaults)
    return (
      <StartDialog
        target={`${tree.trim()} · ${manifest.trim()}`}
        defaultLifetime={defaults}
        person={person}
        now={now}
        busy={busy || starting}
        error={error}
        onCancel={() => setDefaults(null)}
        onStart={(req) => {
          setStarting(true);
          ipc
            .startNew(manifest.trim(), tree.trim(), req.for)
            .then(onStarted, (e) => setError(t("app.error.cli", { message: message(e) })))
            .finally(() => setStarting(false));
        }}
      />
    );
  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (!valid) return;
        ipc.defaultLifetime(manifest.trim(), tree.trim()).then(
          (d) => {
            setError(null);
            setDefaults(d);
          },
          (e2) => setError(t("app.error.cli", { message: message(e2) })),
        );
      }}
    >
      <label className="flex flex-col gap-1 text-sm">
        <span>{t("app.start.manifest")}</span>
        <input className="rounded border border-border bg-background px-2 py-1" value={manifest} onChange={(e) => setManifest(e.target.value)} />
        <span className="text-xs text-muted-foreground">{t("app.start.manifestHint")}</span>
      </label>
      <label className="flex flex-col gap-1 text-sm">
        <span>{t("app.start.tree")}</span>
        <input className="w-48 rounded border border-border bg-background px-2 py-1" value={tree} onChange={(e) => setTree(e.target.value)} />
      </label>
      {!valid && manifest !== "" && <p className="text-xs text-destructive">{t("app.start.invalid")}</p>}
      {error && (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}
      <button type="submit" disabled={!valid} className="w-fit rounded bg-primary px-3 py-1 text-sm text-primary-foreground disabled:opacity-50">
        {t("app.start.continue")}
      </button>
    </form>
  );
}

function SettingsTab() {
  const [settings, setSettings] = useState<EnvironmentSettings | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => {
    ipc.readSettings().then(
      (s) => {
        setSettings(s);
        setError(null);
      },
      (e) => setError(t("app.settings.unavailable", { message: message(e) })),
    );
  }, []);
  useEffect(load, [load]);
  if (!settings)
    return error ? (
      <p role="alert" className="text-sm text-destructive">
        {error}
      </p>
    ) : (
      <p className="text-sm text-muted-foreground">{t("app.loading")}</p>
    );
  return (
    <div className="flex flex-col gap-2">
      <SettingsPage
        key={JSON.stringify(settings)}
        settings={settings}
        busy={busy}
        error={error}
        onSave={(changed: Partial<Record<SettingKey, string>>) => {
          setBusy(true);
          setSaved(false);
          ipc
            .writeSettings(changed)
            .then(
              () => {
                setSaved(true);
                load();
              },
              (e) => setError(t("app.error.cli", { message: message(e) })),
            )
            .finally(() => setBusy(false));
        }}
      />
      {saved && <p role="status" className="text-xs">{t("app.settings.saved")}</p>}
    </div>
  );
}
