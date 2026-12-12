import { useId } from "react";
import { t, useLang } from "../i18n/index.js";
import { DURATION_PRESETS, type LifetimeChoice } from "../lifetime.js";

export interface LifetimePickerProps {
  choice: LifetimeChoice;
  onChange: (c: LifetimeChoice) => void;
  /** Keeping an environment until it is stopped by hand is a person's act (D11):
   *  the option exists only when the caller is a person. */
  person: boolean;
}

/** `datetime-local` wants local time without a zone. */
function localInput(d: Date): string {
  if (Number.isNaN(d.getTime())) return "";
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

export function LifetimePicker({ choice, onChange, person }: LifetimePickerProps) {
  useLang();
  const name = useId();
  const custom = choice.kind === "duration" && !DURATION_PRESETS.includes(choice.value);
  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="text-sm font-medium">{t("env.start.lifetime")}</legend>
      <label className="flex items-center gap-2 text-sm">
        <input type="radio" name={name} checked={choice.kind === "duration"} onChange={() => onChange({ kind: "duration", value: "8h" })} />
        {t("env.start.mode.duration")}
      </label>
      {choice.kind === "duration" && (
        <div className="ml-6 flex flex-wrap items-center gap-2">
          <select
            aria-label={t("env.start.duration")}
            className="rounded border border-border bg-background px-2 py-1 text-sm"
            value={custom ? "" : choice.value}
            onChange={(e) => onChange({ kind: "duration", value: e.target.value })}
          >
            {DURATION_PRESETS.map((p) => (
              <option key={p} value={p}>
                {p}
              </option>
            ))}
            <option value="">{t("env.start.other")}</option>
          </select>
          {custom && (
            <input
              aria-label={t("env.start.custom")}
              placeholder={t("env.start.customPlaceholder")}
              className="w-24 rounded border border-border bg-background px-2 py-1 text-sm"
              value={choice.value}
              onChange={(e) => onChange({ kind: "duration", value: e.target.value })}
            />
          )}
        </div>
      )}
      <label className="flex items-center gap-2 text-sm">
        <input type="radio" name={name} checked={choice.kind === "until"} onChange={() => onChange({ kind: "until", at: new Date(Date.now() + 8 * 3_600_000) })} />
        {t("env.start.mode.until")}
      </label>
      {choice.kind === "until" && (
        <input
          type="datetime-local"
          aria-label={t("env.start.until")}
          className="ml-6 w-fit rounded border border-border bg-background px-2 py-1 text-sm"
          value={localInput(choice.at)}
          onChange={(e) => onChange({ kind: "until", at: new Date(e.target.value) })}
        />
      )}
      {person && (
        <label className="flex items-center gap-2 text-sm">
          <input type="radio" name={name} checked={choice.kind === "never"} onChange={() => onChange({ kind: "never" })} />
          {t("env.start.mode.never")}
        </label>
      )}
      {person && choice.kind === "never" && <p className="ml-6 text-xs text-muted-foreground">{t("env.start.neverNote")}</p>}
    </fieldset>
  );
}
