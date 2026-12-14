/**
 * Settings › Environments (road-to-environments-started-from-nexus 2.5): whether the window shows Agent Environment's
 * clock warnings as notices, and the product's global defaults of the three clocks and the warning lead. The defaults
 * page is packages/environment-ui's; it writes through `agent-environment settings` one key at a time.
 */

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { CONTRACT, MachinesPage, readsContract, SETTING_KEYS, SettingsPage, parseMachines, parseSettings, type AddMachineRequest, type EnvironmentSettings, type MachineRecord, type SettingKey } from "@event4u/environment-ui";

import * as ipc from "../ipc.js";
import { t } from "../i18n/index.js";
import { useRun } from "../redesign/screens/settings/prefs.js";
import { Switch } from "../ui/Switch.js";
import { ENVIRONMENT_NOTICES, type NoticesStore } from "./adapter/environment-notices.js";
import { ENVIRONMENT_INSTALL_COMMAND } from "./environments.js";
import { Group, Row } from "./settings.js";

export function EnvironmentSettings() {
  return (
    <>
      <Group title={t("environments.settings.noticesGroup")}>
        <EnvironmentNoticesRow />
        <EnvironmentAutosweepRow />
      </Group>
      <Group title={t("environments.settings.sessionGroup")}>
        <EnvironmentSessionRow />
        <TaskFoldersRow />
      </Group>
      <Group title={t("environments.settings.defaults")}>
        <EnvironmentDefaults />
      </Group>
      <Group title={t("environments.settings.machines")}>
        <EnvironmentMachines />
      </Group>
    </>
  );
}

/** What the machines page reads and does (road-to-environments-wherever-they-run 3.3); each act is one CLI call. */
export interface MachinesIo {
  list(reach: boolean): Promise<ipc.EnvironmentAnswer>;
  settings(): Promise<ipc.EnvironmentAnswer>;
  whoami(): Promise<ipc.EnvironmentAnswer>;
  add(r: AddMachineRequest): Promise<ipc.EnvironmentAnswer>;
  install(name: string): Promise<ipc.EnvironmentAnswer>;
  uninstall(name: string): Promise<ipc.EnvironmentAnswer>;
  remove(name: string): Promise<ipc.EnvironmentAnswer>;
  setDefault(name: string): Promise<ipc.EnvironmentAnswer>;
}

export const MACHINES_IO: MachinesIo = {
  list: ipc.environmentMachines,
  settings: ipc.environmentSettings,
  whoami: ipc.environmentWhoami,
  add: (r) => ipc.environmentMachineAdd(r),
  install: ipc.environmentMachineInstall,
  uninstall: ipc.environmentMachineUninstall,
  remove: ipc.environmentMachineRemove,
  setDefault: ipc.environmentSetDefaultMachine,
};

/** The product's machines in Nexus's settings: the shared page, never deleting data (uninstall without --data). */
export function EnvironmentMachines({ io = MACHINES_IO }: { io?: MachinesIo } = {}) {
  const [machines, setMachines] = useState<MachineRecord[] | null>(null);
  const [def, setDef] = useState("local");
  const [person, setPerson] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback(
    async (reach = false) => {
      const [list, settings, who] = await Promise.all([io.list(reach), io.settings(), io.whoami()]);
      if (!list.ok) {
        setError(t("environments.error.action", { message: list.message || list.reason }));
        return;
      }
      try {
        setMachines(parseMachinesAnswer(list.value));
      } catch {
        setError(t("environments.error.unreadable"));
        return;
      }
      const row = settings.ok && Array.isArray(settings.value.settings) ? (settings.value.settings as { key?: unknown; value?: unknown }[]).find((r) => r?.key === "machine.default") : undefined;
      setDef(typeof row?.value === "string" && row.value ? row.value : "local");
      setPerson(who.ok && who.value.caller === "person");
      setError(null);
    },
    [io],
  );
  useEffect(() => {
    void load();
  }, [load]);
  const act = (fn: () => Promise<ipc.EnvironmentAnswer>, reach = false) => {
    setBusy(true);
    fn()
      .then((a) => {
        if (!a.ok) setError(t("environments.error.action", { message: a.message || a.reason }));
        return load(reach);
      })
      .finally(() => setBusy(false));
  };
  if (!machines) return error ? <p role="alert" className="text-xs text-ac-warn-text">{error}</p> : <p className="text-xs text-ac-muted">{t("environments.start.loading")}</p>;
  return (
    <MachinesPage
      machines={machines}
      defaultMachine={def}
      person={person}
      busy={busy}
      error={error}
      onReach={() => act(() => io.list(true), true)}
      onAdd={(r) => act(() => io.add(r))}
      onInstall={(n) => act(() => io.install(n))}
      onUninstall={(n) => act(() => io.uninstall(n))}
      onRemove={(n) => act(() => io.remove(n))}
      onSetDefault={(n) => act(() => io.setDefault(n))}
    />
  );
}

/** `machine list --json` read through the shared contract's reader. */
function parseMachinesAnswer(value: Record<string, unknown>): MachineRecord[] {
  return parseMachines(JSON.stringify({ contract: CONTRACT, ...value }));
}

/** The `environment-notices` switch, read again each time the page opens. A CLI without the command (older-cli.ts)
 *  leaves it disabled; the window then keeps showing notices. One write at a time: the switch waits for it. */
export function EnvironmentNoticesRow({
  read = ipc.getEnvironmentNotices,
  write = ipc.setEnvironmentNotices,
  store = ENVIRONMENT_NOTICES,
}: { read?: () => Promise<boolean>; write?: (on: boolean) => Promise<void>; store?: NoticesStore } = {}) {
  const run = useRun();
  const [readable, setReadable] = useState(false);
  const [writing, setWriting] = useState(false);
  /** Read synchronously: a click while a write runs sends nothing. */
  const pending = useRef(false);
  const state = useSyncExternalStore(store.subscribe, store.get);
  useEffect(() => {
    let live = true;
    read().then(
      (on) => {
        if (!live) return;
        store.set(on);
        setReadable(true);
      },
      () => live && setReadable(false),
    );
    return () => {
      live = false;
    };
  }, [read, store]);
  async function toggle(next: boolean) {
    if (pending.current) return;
    pending.current = true;
    setWriting(true);
    const before = store.get();
    store.set(next);
    try {
      const ok = await run(async () => (await write(next), true));
      // Written: the switch shows it, even if a re-read answered the old value meanwhile; refused: what it was.
      if (ok) store.set(next);
      else if (before !== "unknown") store.set(before === "on");
    } finally {
      pending.current = false;
      setWriting(false);
    }
  }
  return (
    <Row title={t("environments.settings.notices")} detail={t("environments.settings.noticesDetail")}>
      <Switch label={t("environments.settings.notices")} checked={state !== "off"} disabled={!readable || state === "unknown" || writing} onChange={(v) => void toggle(v)} />
    </Row>
  );
}

/** The names `environment session status` answers with; shown in the row so a person sees what a session would get. */
const SESSION_VARIABLES = "AGENT_NEXUS_ENVIRONMENT, AGENT_NEXUS_ENVIRONMENT_URL, AGENT_NEXUS_ENVIRONMENT_STATUS";

/** The `environment session` switch (roadmap 5.1): off unless turned on. Read each time the page opens; a CLI without
 *  the command (older-cli.ts) leaves it disabled and off. One write at a time; a refused write turns it back. */
/** A write that is still running, kept outside the row: a row opened again meanwhile reads only after it lands. */
let sessionWrite: Promise<unknown> | null = null;

export function EnvironmentSessionRow({ read = ipc.getEnvironmentSession, write = ipc.setEnvironmentSession }: { read?: () => Promise<boolean>; write?: (on: boolean) => Promise<void> } = {}) {
  const run = useRun();
  const [on, setOn] = useState<boolean | null>(null);
  const [writing, setWriting] = useState(false);
  const pending = useRef(false);
  useEffect(() => {
    let live = true;
    (sessionWrite ? sessionWrite.catch(() => {}).then(read) : read()).then(
      (v) => live && setOn(v),
      () => live && setOn(null),
    );
    return () => {
      live = false;
    };
  }, [read]);
  async function toggle(next: boolean) {
    if (pending.current || on === null) return;
    pending.current = true;
    setWriting(true);
    const before = on;
    setOn(next);
    try {
      const writing = write(next);
      sessionWrite = writing;
      const ok = await run(async () => (await writing, true));
      setOn(ok ? next : before);
    } finally {
      sessionWrite = null;
      pending.current = false;
      setWriting(false);
    }
  }
  return (
    <Row title={t("environments.settings.session")} detail={t("environments.settings.sessionDetail", { variables: SESSION_VARIABLES })}>
      <Switch label={t("environments.settings.session")} checked={on === true} disabled={on === null || writing} onChange={(v) => void toggle(v)} />
    </Row>
  );
}

/** The `environment autosweep` switch: the Agent Nexus service sweeps Agent Environment every five minutes. */
export function EnvironmentAutosweepRow({
  read = ipc.environmentAutosweep,
  write = ipc.setEnvironmentAutosweep,
}: { read?: () => Promise<boolean | null>; write?: (on: boolean) => Promise<void> } = {}) {
  return <CliSwitchRow read={read} write={write} title={t("environments.settings.autosweep")} detail={t("environments.settings.autosweepDetail")} />;
}

/** The `worktree-default task-folders` switch: the trees of linked members of one environment repository sit side by side. */
export function TaskFoldersRow({
  read = ipc.taskFolders,
  write = ipc.setTaskFolders,
}: { read?: () => Promise<boolean | null>; write?: (on: boolean) => Promise<void> } = {}) {
  return <CliSwitchRow read={read} write={write} title={t("environments.settings.taskFolders")} detail={t("environments.settings.taskFoldersDetail")} />;
}

/** A switch over one CLI setting, read again each time the page opens; a CLI without the command (null, older-cli.ts) or
 *  one that cannot answer leaves it disabled. One write at a time: the switch waits for it, and a refused write shows
 *  what it was. */
function CliSwitchRow({
  read,
  write,
  title,
  detail,
}: { read: () => Promise<boolean | null>; write: (on: boolean) => Promise<void>; title: string; detail: string }) {
  const run = useRun();
  const [value, setValue] = useState<boolean | null>(null);
  const [writing, setWriting] = useState(false);
  const pending = useRef(false);
  useEffect(() => {
    let live = true;
    read().then(
      (on) => live && !pending.current && setValue(on),
      () => live && setValue(null),
    );
    return () => {
      live = false;
    };
  }, [read]);
  async function toggle(next: boolean) {
    if (pending.current) return;
    pending.current = true;
    setWriting(true);
    const before = value;
    setValue(next);
    try {
      const ok = await run(async () => (await write(next), true));
      if (!ok) setValue(before);
    } finally {
      pending.current = false;
      setWriting(false);
    }
  }
  return (
    <Row title={title} detail={detail}>
      <Switch label={title} checked={value === true} disabled={value === null || writing} onChange={(v) => void toggle(v)} />
    </Row>
  );
}

export interface EnvironmentSettingsIo {
  settings(): Promise<ipc.EnvironmentAnswer>;
  set(key: ipc.EnvironmentSetting, value: string): Promise<ipc.EnvironmentAnswer>;
}

const SETTINGS_IO: EnvironmentSettingsIo = { settings: ipc.environmentSettings, set: ipc.environmentSetSetting };

type Reading = { kind: "loading" } | { kind: "absent" } | { kind: "lacking" } | { kind: "unavailable"; message: string } | { kind: "ok"; settings: EnvironmentSettings };

/** What one `environment settings --json` answer means for the page. Pure. */
function readingOf(answer: ipc.EnvironmentAnswer): Reading {
  if (!answer.ok) {
    if (answer.reason === "not-installed") return { kind: "absent" };
    if (answer.reason === "lacking") return { kind: "lacking" };
    return { kind: "unavailable", message: answer.message || answer.reason };
  }
  if (answer.value.installed === false) return { kind: "absent" };
  if (!readsContract(answer.value.contract)) return { kind: "unavailable", message: t("environments.error.contract") };
  try {
    return { kind: "ok", settings: parseSettings(JSON.stringify(answer.value)) };
  } catch {
    return { kind: "unavailable", message: t("environments.error.unreadable") };
  }
}

export function EnvironmentDefaults({ io = SETTINGS_IO }: { io?: EnvironmentSettingsIo } = {}) {
  const [reading, setReading] = useState<Reading>({ kind: "loading" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const load = useCallback(async () => setReading(readingOf(await io.settings())), [io]);
  useEffect(() => void load(), [load]);

  async function save(changed: Partial<Record<SettingKey, string>>) {
    setBusy(true);
    setSaved(false);
    setError(null);
    try {
      for (const key of SETTING_KEYS) {
        const value = changed[key];
        if (value === undefined) continue;
        const a = await io.set(`clock.${key}`, value);
        if (!a.ok) {
          setError(t("environments.error.action", { message: a.message || a.reason }));
          return;
        }
      }
      setSaved(true);
    } finally {
      await load();
      setBusy(false);
    }
  }

  if (reading.kind === "loading") return <p className="text-[13px] text-ac-muted">{t("environments.page.loading")}</p>;
  if (reading.kind === "absent")
    return (
      <p className="text-[13px] text-ac-muted">
        {t("environments.settings.absent")} <code className="font-mono text-ac-text">{ENVIRONMENT_INSTALL_COMMAND}</code>
      </p>
    );
  if (reading.kind === "lacking") return <p className="text-[13px] text-ac-muted">{t("environments.page.lacking")}</p>;
  if (reading.kind === "unavailable")
    return (
      <div role="alert" className="rounded-md border border-ac-warn bg-ac-warn-tint px-3 py-2 text-xs text-ac-warn-text">
        {reading.message}
      </div>
    );
  return (
    <div className="flex flex-col gap-2">
      {/* Read again after a save: the page starts from the values the product now answers. */}
      <SettingsPage key={JSON.stringify(reading.settings)} settings={reading.settings} busy={busy} error={error} onSave={(changed) => void save(changed)} />
      {saved && (
        <p role="status" className="text-xs text-ac-ok">
          {t("environments.settings.saved")}
        </p>
      )}
    </div>
  );
}
