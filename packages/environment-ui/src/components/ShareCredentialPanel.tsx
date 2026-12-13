import { t, useLang } from "../i18n/index.js";
import type { ShareCredential } from "../contract.js";

export interface ShareCredentialPanelProps {
  credential: ShareCredential;
  onDismiss: () => void;
}

const copyButton = "shrink-0 rounded border border-border px-1.5 py-0.5 text-[11px]";

/** The credential of a new share, shown once: the caller keeps it in memory only and drops it on dismissal. */
export function ShareCredentialPanel({ credential, onDismiss }: ShareCredentialPanelProps) {
  useLang();
  const until = new Date(credential.until);
  const time = Number.isNaN(until.getTime()) ? credential.until : until.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  const rows: readonly [string, string, string][] = [
    [t("env.credential.address"), credential.url, t("env.credential.copy", { field: t("env.credential.address") })],
    [t("env.credential.user"), credential.user, t("env.credential.copy", { field: t("env.credential.user") })],
    [t("env.credential.password"), credential.password, t("env.credential.copy", { field: t("env.credential.password") })],
  ];
  return (
    <div role="group" aria-label={t("env.credential.title")} className="flex flex-col gap-1 rounded border border-border p-2 text-xs">
      <div className="font-medium">{t("env.credential.title")}</div>
      {rows.map(([label, value, aria]) => (
        <div key={label} className="flex items-center gap-2">
          <span className="w-16 shrink-0 opacity-70">{label}</span>
          <code className="min-w-0 flex-1 select-all break-all">{value}</code>
          <button type="button" className={copyButton} aria-label={aria} onClick={() => void navigator.clipboard?.writeText(value)?.catch(() => {})}>
            {t("env.credential.copyShort")}
          </button>
        </div>
      ))}
      <div className="opacity-70">{t("env.credential.until", { time })}</div>
      <div className="opacity-70">{t("env.credential.once")}</div>
      <button type="button" className={`${copyButton} self-start`} onClick={onDismiss}>
        {t("env.credential.dismiss")}
      </button>
    </div>
  );
}
