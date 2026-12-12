import { useState } from "react";
import { SETTING_KEYS, type EnvironmentSettings, type SettingKey } from "../contract.js";
import { t, useLang, type TKey } from "../i18n/index.js";
import { parseDuration } from "../lifetime.js";

export interface SettingsPageProps {
  settings: EnvironmentSettings;
  busy?: boolean;
  error?: string | null;
  /** Only the keys whose value changed. */
  onSave: (changed: Partial<Record<SettingKey, string>>) => void;
}

const LABEL: Record<SettingKey, TKey> = {
  lifetime: "env.settings.lifetime",
  retention: "env.settings.retention",
  share: "env.settings.share",
  warning: "env.settings.warning",
};
const HINT: Record<SettingKey, TKey> = {
  lifetime: "env.settings.hint.lifetime",
  retention: "env.settings.hint.retention",
  share: "env.settings.hint.share",
  warning: "env.settings.hint.warning",
};

/** The global defaults of the three clocks and the warning lead. */
export function SettingsPage({ settings, busy, error, onSave }: SettingsPageProps) {
  useLang();
  const [values, setValues] = useState<Record<SettingKey, string>>(() => Object.fromEntries(SETTING_KEYS.map((k) => [k, settings[k].value])) as Record<SettingKey, string>);
  const changedKeys = SETTING_KEYS.filter((k) => values[k].trim() !== settings[k].value);
  // Only an edited field must be a duration the windows may write; a loaded value
  // the CLI wrote (`never`, an ISO time) is never "invalid" for an unrelated edit.
  const invalid = changedKeys.filter((k) => parseDuration(values[k]) === null);
  const changed = Object.fromEntries(changedKeys.map((k) => [k, values[k].trim()])) as Partial<Record<SettingKey, string>>;
  return (
    <section aria-label={t("env.settings.title")} className="flex flex-col gap-3">
      <h2 className="text-base font-semibold">{t("env.settings.title")}</h2>
      <p className="text-xs text-muted-foreground">{t("env.settings.running")}</p>
      {SETTING_KEYS.map((k) => (
        <label key={k} className="flex flex-col gap-1 text-sm">
          <span className="font-medium">{t(LABEL[k])}</span>
          <input
            className="w-28 rounded border border-border bg-background px-2 py-1"
            aria-invalid={invalid.includes(k)}
            value={values[k]}
            onChange={(e) => setValues({ ...values, [k]: e.target.value })}
          />
          <span className="text-xs text-muted-foreground">
            {t(HINT[k])} {settings[k].source === "built-in" ? t("env.settings.source.built-in") : t("env.settings.source.setting")}
          </span>
        </label>
      ))}
      {invalid.length > 0 && (
        <p role="alert" className="text-xs text-destructive">
          {t("env.settings.invalid")}
        </p>
      )}
      {error && (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}
      <button
        type="button"
        className="w-fit rounded bg-primary px-3 py-1 text-sm text-primary-foreground disabled:opacity-50"
        disabled={busy || invalid.length > 0 || Object.keys(changed).length === 0}
        onClick={() => onSave(changed)}
      >
        {t("env.settings.save")}
      </button>
    </section>
  );
}
