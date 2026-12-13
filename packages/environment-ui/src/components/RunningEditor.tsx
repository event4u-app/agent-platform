import { useState } from "react";
import { t, useLang } from "../i18n/index.js";
import { RUNNING_STATES, type EnvironmentRecord } from "../contract.js";
import { DURATION_PRESETS, forValue } from "../lifetime.js";
import type { ShareCredential } from "../contract.js";
import { ShareCredentialPanel } from "./ShareCredentialPanel.js";

export interface RunningEditorProps {
  env: EnvironmentRecord;
  now: Date;
  busy?: boolean;
  onExtend?: (id: string) => void;
  /** `until` is the ISO instant ending in `Z`; never a time that has passed. */
  onSetEnd?: (id: string, until: string) => void;
  onKeepForever?: (id: string) => void;
  onStop?: (id: string) => void;
  /** How long it is kept after it stops, a duration like `7d`. */
  onRetention?: (id: string, duration: string) => void;
  onShare?: (id: string, minutes: 15 | 30) => void;
  onLengthen?: (id: string, minutes: 15 | 30) => void;
  onUnshare?: (id: string) => void;
  /** The credential of the share just made, shown once while the environment is shared; the caller keeps it in memory only. */
  credential?: ShareCredential | null;
  onDismissCredential?: (id: string) => void;
}

const MINUTES: readonly (15 | 30)[] = [15, 30];
const button = "rounded border border-border px-2 py-1 text-xs disabled:opacity-70";
const field = "rounded border border-border bg-background px-2 py-1 text-xs";

/** `datetime-local` wants local time without a zone. */
function localInput(d: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** What a person can change on a running environment: its end, what happens after, and its sharing. */
export function RunningEditor({ env, now, busy, onExtend, onSetEnd, onKeepForever, onStop, onRetention, onShare, onLengthen, onUnshare, credential, onDismissCredential }: RunningEditorProps) {
  useLang();
  const [end, setEnd] = useState("");
  const [retention, setRetention] = useState("7d");
  const [refused, setRefused] = useState(false);
  if (!RUNNING_STATES.includes(env.state)) return null;
  const shared = env.bind.shared;
  const setEndNow = () => {
    const iso = end ? forValue({ kind: "until", at: new Date(end) }, now) : null;
    setRefused(iso === null);
    if (iso !== null) onSetEnd?.(env.id, iso);
  };
  return (
    <div role="group" aria-label={t("env.edit.label", { id: env.id })} className="flex flex-col gap-2 rounded-lg border border-border bg-card p-3 text-xs text-card-foreground">
      <div className="flex flex-wrap items-center gap-2">
        {onExtend && (
          <button type="button" className={button} disabled={busy} onClick={() => onExtend(env.id)}>
            {t("env.edit.extend")}
          </button>
        )}
        {onKeepForever && (
          <button type="button" className={button} disabled={busy} onClick={() => onKeepForever(env.id)}>
            {t("env.edit.keepForever")}
          </button>
        )}
        {onStop && (
          <button type="button" className={button} disabled={busy} onClick={() => onStop(env.id)}>
            {t("env.edit.stop")}
          </button>
        )}
      </div>
      {onSetEnd && (
        <div className="flex flex-wrap items-center gap-2">
          <input
            type="datetime-local"
            aria-label={t("env.edit.end")}
            className={field}
            value={end}
            min={localInput(now)}
            disabled={busy}
            onChange={(e) => {
              setEnd(e.target.value);
              setRefused(false);
            }}
          />
          <button type="button" className={button} disabled={busy} onClick={setEndNow}>
            {t("env.edit.setEnd")}
          </button>
          {refused && (
            <p role="alert" className="text-destructive">
              {t("env.edit.past")}
            </p>
          )}
        </div>
      )}
      {onRetention && (
        <div className="flex flex-wrap items-center gap-2">
          <select aria-label={t("env.edit.retention")} className={field} value={retention} disabled={busy} onChange={(e) => setRetention(e.target.value)}>
            {DURATION_PRESETS.map((p) => (
              <option key={p} value={p}>
                {p}
              </option>
            ))}
          </select>
          <button type="button" className={button} disabled={busy} onClick={() => onRetention(env.id, retention)}>
            {t("env.edit.setRetention")}
          </button>
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2">
        {!shared && onShare && MINUTES.map((m) => (
          <button key={m} type="button" className={button} disabled={busy} onClick={() => onShare(env.id, m)}>
            {t("env.edit.share", { minutes: m })}
          </button>
        ))}
        {shared && onLengthen && MINUTES.map((m) => (
          <button key={m} type="button" className={button} disabled={busy} onClick={() => onLengthen(env.id, m)}>
            {t("env.edit.lengthen", { minutes: m })}
          </button>
        ))}
        {shared && onUnshare && (
          <button type="button" className={button} disabled={busy} onClick={() => onUnshare(env.id)}>
            {t("env.edit.unshare")}
          </button>
        )}
      </div>
      {shared && credential && <ShareCredentialPanel credential={credential} onDismiss={() => onDismissCredential?.(env.id)} />}
    </div>
  );
}
