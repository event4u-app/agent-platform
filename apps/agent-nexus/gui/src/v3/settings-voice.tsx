/**
 * Settings › Voice (road-to-a-voice-that-stops-when-you-do 3.7, 3.10, OQ-V6;
 * owner 2026-12-09: "everything configurable, default off"): approvals by voice
 * in three states, the voice hint, the self-opening mic and sending to other sessions. Reads and writes
 * through `agent-nexus voice settings`; every change goes to the window's
 * conversation controller at once, so it counts from the next approval on. Saves go
 * one at a time, so a later answer never lands before an earlier one; the CLI
 * changes one key under a file lock, so two windows never undo each other.
 * Way out: "Turn everything off" (`voice settings reset`).
 */

import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { t, useLang, type TKey } from "../i18n/index.js";
import * as ipc from "../ipc.js";
import type { VoiceSettings, VoiceSettingsResult } from "../ipc.js";
import { Button } from "../ui/Button.js";
import { SettingGroup, SettingRow } from "../ui/Setting.js";
import { Switch } from "../ui/Switch.js";
import { conversation } from "../voice/conversation-store.js";

type Approvals = VoiceSettings["approvals"];
type Write = (key: "approvals" | "hint" | "selfOpen" | "sendOthers", value: string) => Promise<VoiceSettingsResult>;

/** Each state with the keys of its name and its explanation. */
const STATES = [
  ["off", "voice.settings.approvals.off", "voice.settings.approvals.offHint"],
  ["key-held", "voice.settings.approvals.keyHeld", "voice.settings.approvals.keyHeldHint"],
  ["allowed", "voice.settings.approvals.allowed", "voice.settings.approvals.allowedHint"],
] as const satisfies readonly (readonly [Approvals, TKey, TKey])[];

const why = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function VoiceSettingsPage({
  read = ipc.voiceSettings,
  write = ipc.setVoiceSetting as Write,
  reset = ipc.resetVoiceSettings,
  onChange = (s) => conversation.voiceSettings(s),
}: {
  read?: () => Promise<VoiceSettings>;
  write?: Write;
  reset?: () => Promise<VoiceSettingsResult>;
  onChange?: (s: VoiceSettings) => void;
}) {
  useLang();
  const name = useId();
  const [s, setS] = useState<VoiceSettings | null>(null);
  const [error, setError] = useState<ReactNode | null>(null);
  const latest = useRef(0);
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const inFlight = useRef(0);

  useEffect(() => {
    let live = true;
    setS(null);
    setError(null);
    read().then(
      (v) => live && setS(v),
      (e: unknown) => live && setError(t("voice.settings.readFailed", { error: why(e) })),
    );
    return () => {
      live = false;
    };
  }, [read]);

  /** One write in flight; the next starts once it was answered. Every confirmed result reaches the screen and the controller in order; only the newest request's failure is shown. */
  const apply = (run: () => Promise<VoiceSettingsResult>) => {
    const mine = ++latest.current;
    const go = (): Promise<void> =>
      run().then(
        (r) => {
          if (r.ok) {
            if (mine === latest.current) setError(null);
            setS(r.settings);
            onChange(r.settings);
          } else if (mine === latest.current) setError(t("voice.settings.saveFailed", { error: r.error }));
        },
        (e: unknown) => {
          if (mine === latest.current) setError(t("voice.settings.saveFailed", { error: why(e) }));
        },
      );
    const result = inFlight.current === 0 ? go() : queue.current.then(go, go);
    inFlight.current++;
    queue.current = result.finally(() => {
      inFlight.current--;
    });
  };

  if (!s) return error ? <p role="alert" className="text-[13px] text-ac-alert-text">{error}</p> : <p className="text-[13px] text-ac-muted">{t("voice.settings.loading")}</p>;

  return (
    <>
      {error && <p role="alert" className="text-[13px] text-ac-alert-text">{error}</p>}
      <SettingGroup title={t("voice.settings.approvals.title")} detail={t("voice.settings.approvals.detail")}>
        <div role="radiogroup" aria-label={t("voice.settings.approvals.title")} className="flex flex-col divide-y divide-ac-line">
          {STATES.map(([id, titleKey, hintKey]) => (
            <label key={id} className="flex cursor-pointer items-start gap-3 px-4 py-3.5">
              <input
                type="radio"
                name={name}
                value={id}
                checked={s.approvals === id}
                onChange={() => apply(() => write("approvals", id))}
                aria-describedby={`${name}-${id}`}
                className="mt-0.5 accent-[var(--ac-brand)]"
              />
              <span className="min-w-0">
                <span className="block text-[13px] text-ac-text">{t(titleKey)}</span>
                <span id={`${name}-${id}`} className="mt-0.5 block text-xs text-ac-muted">
                  {t(hintKey)}
                </span>
              </span>
            </label>
          ))}
        </div>
      </SettingGroup>
      <SettingGroup title={t("voice.settings.conversation.title")}>
        <SettingRow title={t("voice.settings.hint.title")} detail={t("voice.settings.hint.detail")}>
          <Switch checked={s.hint} onChange={(v) => apply(() => write("hint", v ? "on" : "off"))} label={t("voice.settings.hint.title")} />
        </SettingRow>
        <SettingRow title={t("voice.settings.selfOpen.title")} detail={t("voice.settings.selfOpen.detail")}>
          <Switch checked={s.selfOpen} onChange={(v) => apply(() => write("selfOpen", v ? "on" : "off"))} label={t("voice.settings.selfOpen.title")} />
        </SettingRow>
        <SettingRow title={t("voice.settings.sendOthers.title")} detail={t("voice.settings.sendOthers.detail")}>
          <Switch checked={s.sendOthers} onChange={(v) => apply(() => write("sendOthers", v ? "on" : "off"))} label={t("voice.settings.sendOthers.title")} />
        </SettingRow>
      </SettingGroup>
      <SettingGroup>
        <SettingRow title={t("voice.settings.reset.title")} detail={t("voice.settings.reset.detail")}>
          <Button size="sm" variant="ghost" onClick={() => apply(reset)}>
            {t("voice.settings.reset.title")}
          </Button>
        </SettingRow>
      </SettingGroup>
    </>
  );
}
