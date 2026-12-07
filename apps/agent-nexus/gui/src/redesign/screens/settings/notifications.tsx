import { useEffect, useState } from "react";
import { fmtNumber, t, type TKey } from "../../../i18n/index.js";
import { tx } from "../../../i18n/react.js";
import * as ipc from "../../../ipc.js";
import { desktopPermission, requestDesktopPermission, type DesktopPermission } from "../../../notifications.js";
import type { NoticeCategory } from "../../../notice-category.js";
import {
  getMutedNotices,
  getNotifyOnSwitch,
  getSessionMonitoring,
  setMutedNotices,
  setNotifyOnSwitchFlag,
  setSessionMonitoringFlag,
} from "../../../settings-store.js";
import { formatQuietHours, parseQuietHours } from "../../../quiet-hours.js";
import { SettingGroup, SettingRow } from "../../../ui/Setting.js";
import { Switch } from "../../../ui/Switch.js";
import { TextInput } from "../../../ui/TextInput.js";
import { describeError, usePref, useRun } from "./prefs.js";
import { WithReason } from "./shared.js";

/** The alert-type switches (bundle `$0`): each mutes exactly the notices
 *  `noticeCategory` files under it. */
const ALERT_TYPES: { category: NoticeCategory; labelKey: TKey; hintKey: TKey }[] = [
  { category: "switch", labelKey: "settings.notifications.kindSwitches", hintKey: "settings.notifications.kindSwitchesHint" },
  { category: "fetch", labelKey: "settings.notifications.kindFetch", hintKey: "settings.notifications.kindFetchHint" },
  { category: "threshold", labelKey: "settings.notifications.kindThreshold", hintKey: "settings.notifications.kindThresholdHint" },
  { category: "error", labelKey: "settings.notifications.kindErrors", hintKey: "settings.notifications.kindErrorsHint" },
];

const PERMISSION_LABEL: Record<DesktopPermission, TKey> = {
  granted: "settings.notifications.permGranted",
  denied: "settings.notifications.permDenied",
  default: "settings.notifications.permDefault",
  unavailable: "settings.notifications.permUnavailable",
};

/** Key of why the per-event switches follow Monitor Claude sessions (translate with `t()` at render). */
export const SESSION_EVENTS_UNAVAILABLE = "settings.notifications.sessionEventsUnavailable" satisfies TKey;

/** Session events the hooks report; each is on exactly while monitoring is. */
const SESSION_EVENTS: readonly TKey[] = [
  "settings.notifications.eventContinued",
  "settings.notifications.eventFinished",
  "settings.notifications.eventSignIn",
];

function writeSessionMonitoring(on: boolean) {
  setSessionMonitoringFlag(on);
}

const QUIET_DEFAULT = { from: "22:00", to: "07:00" };

/** Quiet hours: no desktop notification inside the window; the list still records them. */
export function QuietHoursRow() {
  const run = useRun();
  // undefined while loading; null = off.
  const [stored, setStored] = useState<string | null | undefined>(undefined);
  const [draft, setDraft] = useState(QUIET_DEFAULT);
  const [hint, setHint] = useState<string | null>(null);

  useEffect(() => {
    ipc
      .getQuietHours()
      .then((w) => {
        setStored(w);
        const q = parseQuietHours(w);
        if (q) {
          const [from, to] = formatQuietHours(q).split("-");
          setDraft({ from, to });
        }
      })
      // Not read (a CLI without `quiet-hours`, older-cli.ts): the switch stays disabled, nothing is guessed.
      .catch(() => setStored(undefined));
  }, []);

  async function save(next: string | null) {
    const before = stored;
    setStored(next);
    const ok = await run(async () => (await ipc.setQuietHours(next), true));
    if (!ok) setStored(before);
  }

  function edit(next: { from: string; to: string }) {
    setDraft(next);
    const q = parseQuietHours(`${next.from}-${next.to}`);
    if (!q) return setHint(t("settings.notifications.quietSame"));
    setHint(null);
    void save(formatQuietHours(q));
  }

  return (
    <SettingRow
      title={t("settings.notifications.quiet")}
      detail={
        <>
          {t("settings.notifications.quietDetail")}
          {hint && <span className="mt-1 block text-ac-warn-text">{hint}</span>}
        </>
      }
    >
      <div className="flex items-center gap-2">
        {stored && (
          <>
            <TextInput type="time" aria-label={t("settings.notifications.quietFrom")} value={draft.from} onChange={(e) => edit({ ...draft, from: e.target.value })} className="w-[92px]" />
            <span className="text-xs text-ac-muted">–</span>
            <TextInput type="time" aria-label={t("settings.notifications.quietTo")} value={draft.to} onChange={(e) => edit({ ...draft, to: e.target.value })} className="w-[92px]" />
          </>
        )}
        <Switch
          label={t("settings.notifications.quiet")}
          checked={!!stored}
          disabled={stored === undefined}
          onChange={(on) => {
            setHint(null);
            void save(on ? `${draft.from}-${draft.to}` : null);
          }}
        />
      </div>
    </SettingRow>
  );
}

/** Settings › Notifications (bundle `fR`, artboard 23). */
export function NotificationSettings() {
  const run = useRun();
  const [perm, setPerm] = useState<DesktopPermission | null>(null);
  const [osNotify, setOsNotifyState] = useState<boolean | null>(null);
  const [contextAlerts, setContextAlerts] = useState<boolean | null>(null);
  const [thresholds, setThresholds] = useState<number[]>([]);
  const [hint, setHint] = useState<string | null>(null);
  const [notifyOnSwitch, setNotifyOnSwitch] = usePref(getNotifyOnSwitch, setNotifyOnSwitchFlag);
  const [monitoring, setMonitoring] = usePref(getSessionMonitoring, writeSessionMonitoring);
  const [muted, setMutedPref] = usePref<NoticeCategory[]>(getMutedNotices, setMutedNotices);

  // The daemon reads the CLI's copy, so a muted type stays off the desktop
  // while the app is closed too.
  function setMuted(next: NoticeCategory[]) {
    setMutedPref(next);
    void run(() => ipc.setNoticeMutes(next));
  }

  useEffect(() => {
    desktopPermission()
      .then(setPerm)
      .catch(() => setPerm("unavailable"));
    ipc
      .getOsNotify()
      .then(setOsNotifyState)
      .catch(() => setOsNotifyState(false));
    ipc
      .getNotifyConfig()
      .then((c) => {
        setContextAlerts(c.notify);
        setThresholds(c.contextThresholds);
      })
      .catch(() => setContextAlerts(false));
  }, []);

  // ON asks the OS first and only enables when permission ends up granted;
  // OFF just clears the flag. Optimistic with revert (classic window).
  async function toggleDesktop(next: boolean) {
    setHint(null);
    if (!next) {
      setOsNotifyState(false);
      const ok = await run(async () => (await ipc.setOsNotify(false), true));
      if (!ok) setOsNotifyState(true);
      return;
    }
    let p = perm;
    if (p !== "granted") {
      p = await requestDesktopPermission();
      setPerm(p);
    }
    if (p !== "granted") {
      setHint(
        p === "unavailable"
          ? t("settings.notifications.notOnPlatform")
          : t("settings.notifications.blockedByOs"),
      );
      return;
    }
    setOsNotifyState(true);
    const ok = await run(async () => (await ipc.setOsNotify(true), true));
    if (!ok) setOsNotifyState(false);
  }

  async function toggleContext(next: boolean) {
    try {
      await ipc.setNotify(next, thresholds);
      setContextAlerts(next);
    } catch (e) {
      setHint(describeError(e));
    }
  }

  function toggleMonitoring(on: boolean) {
    setMonitoring(on);
    // Additive, reversible hooks in every Claude account's settings.json.
    void run(() => (on ? ipc.installSessionHooks() : ipc.uninstallSessionHooks()));
  }

  return (
    <>
      <SettingGroup>
        <SettingRow
          title={t("settings.notifications.desktop")}
          detail={
            <>
              {t("settings.notifications.desktopDetail")}
              <span className="mt-1 block">
                {tx("settings.notifications.osPermission", {
                  state: <span className="text-ac-soft">{perm ? t(PERMISSION_LABEL[perm]) : "…"}</span>,
                })}
              </span>
              {hint && <span className="mt-1 block text-ac-warn-text">{hint}</span>}
            </>
          }
        >
          <Switch
            label={t("settings.notifications.desktop")}
            checked={!!osNotify}
            disabled={osNotify === null || perm === "unavailable"}
            onChange={(v) => void toggleDesktop(v)}
          />
        </SettingRow>
        <SettingRow
          title={t("settings.notifications.onSwitch")}
          detail={t("settings.notifications.onSwitchDetail")}
        >
          <Switch label={t("settings.notifications.onSwitch")} checked={notifyOnSwitch} onChange={setNotifyOnSwitch} />
        </SettingRow>
        <SettingRow
          title={t("settings.notifications.monitor")}
          detail={t("settings.notifications.monitorDetail")}
        >
          <Switch label={t("settings.notifications.monitor")} checked={monitoring} onChange={toggleMonitoring} />
        </SettingRow>
        <QuietHoursRow />
      </SettingGroup>

      <SettingGroup title={t("settings.notifications.alertTypes")} detail={t("settings.notifications.alertTypesDetail")}>
        <SettingRow
          title={t("settings.notifications.contextAlerts")}
          detail={
            thresholds.length
              ? t("settings.notifications.contextAlertsDetailWith", { list: thresholds.map((n) => `${fmtNumber(n)} %`).join(", ") })
              : t("settings.notifications.contextAlertsDetail")
          }
        >
          <Switch
            label={t("settings.notifications.contextAlerts")}
            checked={!!contextAlerts}
            disabled={contextAlerts === null}
            onChange={(v) => void toggleContext(v)}
          />
        </SettingRow>
        {ALERT_TYPES.map(({ category, labelKey, hintKey }) => (
          <SettingRow key={category} title={t(labelKey)} detail={t(hintKey)}>
            <Switch
              label={t(labelKey)}
              checked={!muted.includes(category)}
              onChange={(on) => setMuted(on ? muted.filter((k) => k !== category) : [...muted, category])}
            />
          </SettingRow>
        ))}
      </SettingGroup>

      <SettingGroup title={t("settings.notifications.sessionsAndSignIns")}>
        {SESSION_EVENTS.map((titleKey) => (
          <SettingRow key={titleKey} title={t(titleKey)} detail={<WithReason reason={t(SESSION_EVENTS_UNAVAILABLE)} />}>
            <Switch label={t(titleKey)} checked={monitoring} disabled onChange={() => {}} />
          </SettingRow>
        ))}
      </SettingGroup>
    </>
  );
}
