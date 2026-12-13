import { useId, useState } from "react";
import type { ClockSource } from "../contract.js";
import { sourceText, tierText } from "../format.js";
import { t, useLang } from "../i18n/index.js";
import { forValue, initialChoice, type LifetimeChoice } from "../lifetime.js";
import { LifetimePicker } from "./LifetimePicker.js";

export interface StartRequest {
  /** The `--for` value. */
  for: string;
  /** The parts the person switched, by name. */
  switches: Record<string, "on" | "off">;
  /** Where it starts, when the dialog offered machines (wherever-they-run 3.1); `local` is this machine. */
  machine?: string;
}

/** A machine the start dialog offers: its tier, and whether it can take a start now. */
export interface StartMachine {
  name: string;
  tier: string;
  /** False when it is not installed or did not answer: shown, not chosen. */
  ready: boolean;
}

export interface StartDialogProps {
  /** What starts, as the caller names it (a project and tree). */
  target: string;
  /** The resolved default lifetime (global → project) and where it came from. */
  defaultLifetime: { value: string; source: ClockSource };
  /** Whether the caller is a person; only a person is offered `never`. */
  person: boolean;
  /** Switchable parts with their defaults (gps is off unless the manifest says otherwise). */
  switches?: Record<string, "on" | "off">;
  /** Expected memory, when the caller knows it. */
  weightMiB?: number | null;
  /** The machines it may start on, besides this one; none: no machine field. */
  machines?: StartMachine[];
  /** The machine preselected (the setting machine.default); `local` is this one. */
  machine?: string;
  now: Date;
  busy?: boolean;
  error?: string | null;
  onStart: (req: StartRequest) => void;
  onCancel: () => void;
}

export function StartDialog({ target, defaultLifetime, person, switches, weightMiB, machines, machine, now, busy, error, onStart, onCancel }: StartDialogProps) {
  useLang();
  const titleId = useId();
  const [choice, setChoice] = useState<LifetimeChoice>(() => initialChoice(defaultLifetime.value, person));
  const [parts, setParts] = useState<Record<string, "on" | "off">>(() => ({ ...(switches ?? {}) }));
  const offered = machines ?? [];
  const [where, setWhere] = useState<string>(() => (machine && offered.some((m) => m.name === machine && m.ready) ? machine : "local"));
  const machineId = useId();
  const value = forValue(choice, now);
  const invalid = value === null ? (choice.kind === "until" ? t("env.start.invalidUntil") : t("env.start.invalidDuration")) : null;
  return (
    <div role="dialog" aria-modal="true" aria-labelledby={titleId} className="flex flex-col gap-3 rounded-lg border border-border bg-popover p-4 text-popover-foreground">
      <h2 id={titleId} className="text-base font-semibold">
        {t("env.start.title")}
      </h2>
      <p className="text-sm text-muted-foreground">{t("env.start.for", { target })}</p>
      {offered.length > 0 && (
        <label htmlFor={machineId} className="flex flex-col gap-1 text-sm">
          <span>{t("env.start.machine")}</span>
          <select id={machineId} className="rounded border border-border bg-background px-2 py-1" value={where} onChange={(e) => setWhere(e.target.value)}>
            <option value="local">{t("env.machine.here")}</option>
            {offered.map((m) => (
              <option key={m.name} value={m.name} disabled={!m.ready}>
                {m.ready ? t("env.start.machineOption", { name: m.name, tier: tierText(m.tier) }) : t("env.start.machineUnready", { name: m.name, tier: tierText(m.tier) })}
              </option>
            ))}
          </select>
        </label>
      )}
      <LifetimePicker choice={choice} onChange={setChoice} person={person} />
      <p data-testid="env-start-default" className="text-xs text-muted-foreground">
        {t("env.start.default", { source: sourceText(defaultLifetime.source), value: defaultLifetime.value })}
      </p>
      {Object.keys(parts).length > 0 && (
        <fieldset className="flex flex-col gap-1">
          <legend className="text-sm font-medium">{t("env.start.switches")}</legend>
          {Object.entries(parts).map(([name, on]) => (
            <label key={name} className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={on === "on"} onChange={(e) => setParts({ ...parts, [name]: e.target.checked ? "on" : "off" })} />
              {name}
            </label>
          ))}
        </fieldset>
      )}
      {typeof weightMiB === "number" && <p className="text-xs text-muted-foreground">{t("env.start.weight", { mib: weightMiB })}</p>}
      {invalid && (
        <p role="alert" className="text-xs text-destructive">
          {invalid}
        </p>
      )}
      {error && (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}
      <div className="flex justify-end gap-2">
        <button type="button" className="rounded border border-border px-3 py-1 text-sm" onClick={onCancel}>
          {t("env.start.cancel")}
        </button>
        <button
          type="button"
          className="rounded bg-primary px-3 py-1 text-sm text-primary-foreground disabled:opacity-50"
          disabled={busy || value === null}
          onClick={() => value !== null && onStart({ for: value, switches: parts, ...(offered.length > 0 ? { machine: where } : {}) })}
        >
          {t("env.start.submit")}
        </button>
      </div>
    </div>
  );
}
