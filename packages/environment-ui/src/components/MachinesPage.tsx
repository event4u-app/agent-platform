import { useId, useState } from "react";
import { LOCAL_MACHINE, MACHINE_TIERS, type MachineRecord, type MachineTier } from "../contract.js";
import { tierText } from "../format.js";
import { t, useLang } from "../i18n/index.js";

/** What `machine add` takes: a machine over an SSH alias, or a simulated one on a real machine. */
export type AddMachineRequest =
  | { kind: "ssh"; name: string; tier: MachineTier; ssh: string }
  | { kind: "simulated"; name: string; tier: MachineTier; on: string; memory: string | null; cpus: string | null };

export interface MachinesPageProps {
  machines: MachineRecord[];
  /** The setting machine.default; `local` is this machine. */
  defaultMachine: string;
  /** Adding, installing and removing a machine is a person's act; for an agent the page only shows. */
  person: boolean;
  /**
   * Whether the page may offer removing a machine's environments with their data. A window that never
   * deletes data (Agent Environment's, Agent Nexus's) leaves it off and names the terminal command.
   */
  allowData?: boolean;
  busy?: boolean;
  error?: string | null;
  /** Ask every machine whether it answers (`machine list --reach`). */
  onReach?: () => void;
  onAdd: (req: AddMachineRequest) => void;
  onInstall: (name: string) => void;
  onUninstall: (name: string, data: boolean) => void;
  onRemove: (name: string) => void;
  onSetDefault: (name: string) => void;
}

const NAME = /^[a-z0-9][a-z0-9-]{0,39}$/;
const ALIAS = /^[A-Za-z0-9][A-Za-z0-9._-]{0,252}$/;
const MEMORY = /^[1-9]\d{0,5}[mg]$/;
const CPUS = /^(?:[1-9]\d{0,2}|0\.\d{1,2}|[1-9]\d{0,2}\.\d{1,2})$/;

function reachText(m: MachineRecord): string | null {
  if (m.reachable === undefined) return null;
  if (!m.reachable) return m.reason ? t("env.machine.unreachableWhy", { reason: m.reason }) : t("env.machine.unreachable");
  return typeof m.memoryMiB === "number" ? t("env.machine.reachableMem", { mib: m.memoryMiB }) : t("env.machine.reachable");
}

/** Every machine of `machine list`, its ways in and out, and the default machine (wherever-they-run 3.3). */
export function MachinesPage({ machines, defaultMachine, person, allowData = false, busy, error, onReach, onAdd, onInstall, onUninstall, onRemove, onSetDefault }: MachinesPageProps) {
  useLang();
  const [leaving, setLeaving] = useState<string | null>(null);
  const [withData, setWithData] = useState(false);
  const real = machines.filter((m) => !m.simulated);
  return (
    <section aria-label={t("env.machine.title")} className="flex flex-col gap-3">
      <header className="flex items-baseline justify-between">
        <h2 className="text-base font-semibold">{t("env.machine.title")}</h2>
        {onReach && (
          <button type="button" className="text-xs underline" disabled={busy} onClick={onReach}>
            {t("env.machine.reach")}
          </button>
        )}
      </header>
      {!person && <p className="text-xs text-muted-foreground">{t("env.machine.personOnly")}</p>}
      {error && (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}
      <ul className="flex flex-col gap-2">
        <li data-testid="machine-row" className="flex items-center justify-between gap-2 rounded border border-border p-2 text-sm">
          <span>{t("env.machine.here")}</span>
          {defaultMachine === LOCAL_MACHINE ? (
            <span className="text-xs text-primary">{t("env.machine.isDefault")}</span>
          ) : (
            <button type="button" className="text-xs underline" disabled={busy} onClick={() => onSetDefault(LOCAL_MACHINE)}>
              {t("env.machine.makeDefault")}
            </button>
          )}
        </li>
        {machines.map((m) => {
          const reach = reachText(m);
          const named = leaving === m.name;
          return (
            <li key={m.name} data-testid="machine-row" aria-label={t("env.machine.label", { name: m.name })} className="flex flex-col gap-1 rounded border border-border p-2 text-sm">
              <div className="flex items-center justify-between gap-2">
                <span className="font-medium">{m.name}</span>
                <span className="text-xs text-muted-foreground">{tierText(m.tier)}</span>
              </div>
              <p className="text-xs text-muted-foreground">
                {m.simulated
                  ? t("env.machine.simulatedOn", { on: m.simulated.on, memory: m.simulated.memory ?? "–", cpus: m.simulated.cpus ?? "–" })
                  : t("env.machine.viaSsh", { ssh: m.ssh })}
                {" · "}
                {m.installed ? t("env.machine.installed", { version: m.installed.version }) : t("env.machine.notInstalled")}
                {reach && ` · ${reach}`}
              </p>
              <div className="flex flex-wrap gap-2 text-xs">
                {defaultMachine === m.name ? (
                  <span className="text-primary">{t("env.machine.isDefault")}</span>
                ) : (
                  m.installed && (
                    <button type="button" className="underline" disabled={busy} onClick={() => onSetDefault(m.name)}>
                      {t("env.machine.makeDefault")}
                    </button>
                  )
                )}
                {person && !m.installed && (
                  <button type="button" className="underline" disabled={busy} onClick={() => onInstall(m.name)}>
                    {t("env.machine.install")}
                  </button>
                )}
                {person && (m.installed || m.simulated) && !named && (
                  <button
                    type="button"
                    className="underline"
                    disabled={busy}
                    onClick={() => {
                      setLeaving(m.name);
                      setWithData(false);
                    }}
                  >
                    {t("env.machine.uninstall")}
                  </button>
                )}
                {person && !m.installed && !m.simulated && (
                  <button type="button" className="underline" disabled={busy} onClick={() => onRemove(m.name)}>
                    {t("env.machine.remove")}
                  </button>
                )}
              </div>
              {named && (
                <div role="group" aria-label={t("env.machine.uninstallOf", { name: m.name })} className="flex flex-col gap-1 rounded bg-destructive/10 p-2 text-xs">
                  <p>{t("env.machine.uninstallWhat", { name: m.name })}</p>
                  {m.simulated && <p>{t("env.machine.uninstallSimulated", { on: m.simulated.on })}</p>}
                  {allowData ? (
                    <label className="flex items-center gap-2">
                      <input type="checkbox" checked={withData} onChange={(e) => setWithData(e.target.checked)} />
                      {t("env.machine.withData")}
                    </label>
                  ) : (
                    <p>{t("env.machine.dataAtTerminal", { name: m.name })}</p>
                  )}
                  <div className="flex gap-2">
                    <button type="button" className="rounded border border-border px-2 py-0.5" onClick={() => setLeaving(null)}>
                      {t("env.start.cancel")}
                    </button>
                    <button
                      type="button"
                      className="rounded bg-destructive px-2 py-0.5 text-destructive-foreground"
                      disabled={busy}
                      onClick={() => {
                        setLeaving(null);
                        onUninstall(m.name, allowData && withData);
                      }}
                    >
                      {t("env.machine.uninstallConfirm")}
                    </button>
                  </div>
                </div>
              )}
            </li>
          );
        })}
      </ul>
      {person && <AddMachine real={real} busy={busy} onAdd={onAdd} />}
    </section>
  );
}

function AddMachine({ real, busy, onAdd }: { real: MachineRecord[]; busy?: boolean | undefined; onAdd: (req: AddMachineRequest) => void }) {
  const ids = { name: useId(), ssh: useId(), sshHint: useId(), tier: useId(), tierHint: useId(), on: useId(), memory: useId(), cpus: useId() };
  const [kind, setKind] = useState<"ssh" | "simulated">("ssh");
  const [name, setName] = useState("");
  const [ssh, setSsh] = useState("");
  const [tier, setTier] = useState<MachineTier>("rented");
  const [on, setOn] = useState(real.find((m) => m.installed)?.name ?? "");
  const [memory, setMemory] = useState("");
  const [cpus, setCpus] = useState("");
  const valid =
    NAME.test(name) &&
    name !== LOCAL_MACHINE &&
    (kind === "ssh" ? ALIAS.test(ssh) : on !== "" && (memory === "" || MEMORY.test(memory)) && (cpus === "" || CPUS.test(cpus)));
  return (
    <form
      aria-label={t("env.machine.add")}
      className="flex flex-col gap-2 rounded border border-border p-2 text-sm"
      onSubmit={(e) => {
        e.preventDefault();
        if (!valid) return;
        onAdd(kind === "ssh" ? { kind, name, tier, ssh } : { kind, name, tier, on, memory: memory || null, cpus: cpus || null });
      }}
    >
      <h3 className="font-medium">{t("env.machine.add")}</h3>
      <fieldset className="flex gap-3 text-xs">
        <legend className="sr-only">{t("env.machine.kind")}</legend>
        <label className="flex items-center gap-1">
          <input type="radio" name="machine-kind" checked={kind === "ssh"} onChange={() => setKind("ssh")} />
          {t("env.machine.kind.ssh")}
        </label>
        <label className="flex items-center gap-1">
          <input type="radio" name="machine-kind" checked={kind === "simulated"} disabled={!real.some((m) => m.installed)} onChange={() => setKind("simulated")} />
          {t("env.machine.kind.simulated")}
        </label>
      </fieldset>
      <label htmlFor={ids.name} className="flex flex-col gap-1">
        <span>{t("env.machine.name")}</span>
        <input id={ids.name} className="w-48 rounded border border-border bg-background px-2 py-1" value={name} onChange={(e) => setName(e.target.value.trim())} />
      </label>
      {kind === "ssh" ? (
        <div className="flex flex-col gap-1">
          <label htmlFor={ids.ssh}>{t("env.machine.ssh")}</label>
          <input id={ids.ssh} aria-describedby={ids.sshHint} className="w-64 rounded border border-border bg-background px-2 py-1" value={ssh} onChange={(e) => setSsh(e.target.value.trim())} />
          <span id={ids.sshHint} className="text-xs text-muted-foreground">
            {t("env.machine.sshHint")}
          </span>
        </div>
      ) : (
        <>
          <label htmlFor={ids.on} className="flex flex-col gap-1">
            <span>{t("env.machine.on")}</span>
            <select id={ids.on} className="w-48 rounded border border-border bg-background px-2 py-1" value={on} onChange={(e) => setOn(e.target.value)}>
              {real
                .filter((m) => m.installed)
                .map((m) => (
                  <option key={m.name} value={m.name}>
                    {m.name}
                  </option>
                ))}
            </select>
          </label>
          <div className="flex gap-3">
            <label htmlFor={ids.memory} className="flex flex-col gap-1">
              <span>{t("env.machine.memory")}</span>
              <input id={ids.memory} placeholder="4g" className="w-24 rounded border border-border bg-background px-2 py-1" value={memory} onChange={(e) => setMemory(e.target.value.trim())} />
            </label>
            <label htmlFor={ids.cpus} className="flex flex-col gap-1">
              <span>{t("env.machine.cpus")}</span>
              <input id={ids.cpus} placeholder="2" className="w-24 rounded border border-border bg-background px-2 py-1" value={cpus} onChange={(e) => setCpus(e.target.value.trim())} />
            </label>
          </div>
          <p className="text-xs text-muted-foreground">{t("env.machine.simulatedNote")}</p>
        </>
      )}
      <div className="flex flex-col gap-1">
        <label htmlFor={ids.tier}>{t("env.machine.tier")}</label>
        <select id={ids.tier} aria-describedby={ids.tierHint} className="w-64 rounded border border-border bg-background px-2 py-1" value={tier} onChange={(e) => setTier(e.target.value as MachineTier)}>
          {MACHINE_TIERS.map((x) => (
            <option key={x} value={x}>
              {tierText(x)}
            </option>
          ))}
        </select>
        <span id={ids.tierHint} className="text-xs text-muted-foreground">
          {t("env.machine.tierHint")}
        </span>
      </div>
      <button type="submit" disabled={busy || !valid} className="w-fit rounded bg-primary px-3 py-1 text-primary-foreground disabled:opacity-50">
        {t("env.machine.addSubmit")}
      </button>
    </form>
  );
}
