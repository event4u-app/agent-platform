import { useEffect, useRef, useState } from "react";
import { FileText, LogOut, MessageCircle, Star } from "lucide-react";
import { setLanguagePref, t, type LanguagePref } from "../../../i18n/index.js";
import { debugLog } from "../../../debug-log.js";
import * as ipc from "../../../ipc.js";
import {
  getAutoRefreshLimits,
  getDevMode,
  getLanguagePref,
  getMinimizeToDock,
  getRefreshMinutes,
  REFRESH_INTERVAL_CHOICES,
  setAutoRefreshLimitsFlag,
  setDevModeFlag,
  setHideSummariesFlag,
  setMinimizeToDockFlag,
  getAutoClearContext,
  getSpaceGiveSession,
  setSpaceGiveSessionFlag,
  setAutoClearContextFlag,
  setNextUsageRefreshAt,
  setRefreshMinutes,
  setTrayShowDisabledFlag,
} from "../../../settings-store.js";
import { REDDIT_POST_URL, REPO_URL, setStarAskStopped } from "../../../star-ask.js";
import { applyTheme, getTheme, type Theme } from "../../../theme.js";
import { Badge } from "../../../ui/Badge.js";
import { Button } from "../../../ui/Button.js";
import { Segmented } from "../../../ui/Segmented.js";
import { Select } from "../../../ui/Select.js";
import { SettingGroup, SettingRow } from "../../../ui/Setting.js";
import { Switch } from "../../../ui/Switch.js";
import { useAS } from "../../../vm/store.js";
import { ShareButtons } from "../star-ask-banner.js";
import { openExternal } from "../tools.js";
import { usePref, useRun } from "./prefs.js";
import { StoredDataGroup } from "./privacy.js";
import { WithReason } from "./shared.js";

const IS_DEV = import.meta.env.DEV;

function writeMinimizeToDock(on: boolean) {
  setMinimizeToDockFlag(on);
  void ipc.setMinimizeToDock(on).catch(() => {}); // keep the Rust window-event handler in sync
}

function writeAutoRefresh(on: boolean) {
  setAutoRefreshLimitsFlag(on);
  // Restart the countdown so the toggle takes effect from now (classic window).
  if (on) setNextUsageRefreshAt(Date.now() + getRefreshMinutes() * 60_000);
}

/** The debug log's switch and its file. A CLI without `debug-log` (older-cli.ts)
 *  writes none, so the row is not offered. */
export function DebugLogRow({ status = ipc.debugLogStatus }: { status?: () => Promise<{ enabled: boolean }> } = {}) {
  const run = useRun();
  const [has, setHas] = useState<boolean | null>(null);
  useEffect(() => {
    status().then(
      () => setHas(true),
      (e: unknown) => setHas(!(e instanceof ipc.CliLacksCommand)),
    );
  }, [status]);
  const [debugLogOn, setDebugLogState] = useState(() => debugLog()?.enabled() ?? true);
  // The CLI's switch first (every process obeys it); the app follows only once it took.
  const setDebugLogOn = (on: boolean) =>
    void run(async () => {
      await ipc.setDebugLogFile(on);
      debugLog()?.setEnabled(on);
      setDebugLogState(on);
    });
  if (has === false) return null;
  return (
    <SettingRow title={t("settings.general.debugLog")} detail={t("settings.general.debugLogDetail")}>
      <span className="flex items-center gap-2">
        <Button size="sm" onClick={() => void run(() => ipc.revealDebugLog())}>
          <FileText /> {t("settings.general.debugLogShow")}
        </Button>
        <Switch label={t("settings.general.debugLog")} checked={debugLogOn} onChange={setDebugLogOn} />
      </span>
    </SettingRow>
  );
}

/** "Offer to delete the branch too" (`worktree-branch-offer`, second pass 3.4): after Remove or
 *  Clean up took a tree, a second question about its merged Agent Nexus branch. Default off; a CLI
 *  without the command (older-cli.ts) leaves the switch disabled. */
export function BranchOfferRow({ read = ipc.getBranchOffer, write = ipc.setBranchOffer }: { read?: () => Promise<boolean>; write?: (on: boolean) => Promise<void> } = {}) {
  const run = useRun();
  const [on, setOn] = useState<boolean | null>(null);
  useEffect(() => {
    read().then(setOn, () => setOn(null));
  }, [read]);
  async function toggle(next: boolean) {
    setOn(next);
    const ok = await run(async () => (await write(next), true));
    if (!ok) setOn(!next);
  }
  return (
    <SettingRow title={t("worktrees.branchOffer.title")} detail={t("worktrees.branchOffer.detail")}>
      <Switch label={t("worktrees.branchOffer.title")} checked={on ?? false} disabled={on === null} onChange={(v) => void toggle(v)} />
    </SettingRow>
  );
}

/** "Point terminals at Agent Nexus" (`active-cli-repair`, road-to-nexus-beside-switch 5.1 D): when
 *  terminals still call Agent Switch's installed CLI, the next command it passes on points them at
 *  Nexus. Default off; a CLI without the command (older-cli.ts) leaves the switch disabled. */
export function ActiveCliRepairRow({ read = ipc.getActiveCliRepair, write = ipc.setActiveCliRepair }: { read?: () => Promise<boolean>; write?: (on: boolean) => Promise<void> } = {}) {
  const run = useRun();
  const [on, setOn] = useState<boolean | null>(null);
  useEffect(() => {
    read().then(setOn, () => setOn(null));
  }, [read]);
  async function toggle(next: boolean) {
    setOn(next);
    const ok = await run(async () => (await write(next), true));
    if (!ok) setOn(!next);
  }
  return (
    <SettingRow title={t("settings.general.activeCliRepair")} detail={t("settings.general.activeCliRepairDetail")}>
      <Switch label={t("settings.general.activeCliRepair")} checked={on ?? false} disabled={on === null} onChange={(v) => void toggle(v)} />
    </SettingRow>
  );
}

/** Settings › General (bundle `lR`, artboard 27). `appearance: false` leaves out
 *  Light/Dark/System: the v3 window themes itself from its own Appearance page. */
export function GeneralSettings({ appearance = true }: { appearance?: boolean } = {}) {
  const s = useAS();
  const run = useRun();
  const [autostart, setAutostartState] = useState<boolean | null>(() =>
    s.autostart.actual == null ? null : s.autostart.actual === "enabled",
  );
  const [autostartFailed, setAutostartFailed] = useState(false);
  // Follow the system state as reloads bring it (switched off in System
  // Settings, or on again) — except while our own toggle is in flight.
  const toggling = useRef(false);
  const actual = s.autostart.actual;
  useEffect(() => {
    if (toggling.current || actual == null) return;
    setAutostartState(actual === "enabled");
  }, [actual]);
  const [minimizeToDock, setMinimizeToDock] = usePref(getMinimizeToDock, writeMinimizeToDock);
  const [autoClear, setAutoClear] = usePref(getAutoClearContext, setAutoClearContextFlag);
  const [spaceGive, setSpaceGive] = usePref(getSpaceGiveSession, setSpaceGiveSessionFlag);
  const [theme, setTheme] = usePref<Theme>(getTheme, applyTheme);
  const [autoRefresh, setAutoRefresh] = usePref(getAutoRefreshLimits, writeAutoRefresh);
  const [refreshMinutes, setRefresh] = usePref(getRefreshMinutes, setRefreshMinutes);
  const [devMode, setDevMode] = usePref(() => IS_DEV && getDevMode(), setDevModeFlag);
  const [language, setLanguage] = usePref<LanguagePref>(getLanguagePref, setLanguagePref);
  const on = autostart ?? false;

  async function toggleAutostart(next: boolean) {
    setAutostartState(next);
    setAutostartFailed(false);
    toggling.current = true;
    const ok = await run(async () => {
      if (!s.act.setAutostart) throw new Error(t("settings.general.startAtLoginUnavailable"));
      await s.act.setAutostart(next);
      return true;
    }).finally(() => {
      toggling.current = false;
    });
    if (!ok) {
      setAutostartState(!next);
      setAutostartFailed(true);
    }
  }

  return (
    <>
      <SettingGroup>
        <SettingRow
          title={t("settings.general.startAtLogin")}
          detail={
            !autostartFailed && (s.autostart.actual === "enabled" || !on)
              ? t("settings.general.startAtLoginDetail")
              : t("settings.general.startAtLoginFailed")
          }
        >
          {on && s.autostart.actual === "enabled" && <Badge tone="ok">{t("settings.general.checked")}</Badge>}
          <Switch label={t("settings.general.startAtLogin")} checked={on} disabled={autostart === null} onChange={(v) => void toggleAutostart(v)} />
        </SettingRow>
        <SettingRow
          title={t("settings.general.trayShowDisabled")}
          detail={t("settings.general.trayShowDisabledDetail")}
        >
          <Switch
            label={t("settings.general.trayShowDisabled")}
            checked={s.trayShowDisabled}
            onChange={(v) => {
              setTrayShowDisabledFlag(v);
              s.update({ trayShowDisabled: v });
            }}
          />
        </SettingRow>
        {s.platform === "mac" && (
          <SettingRow
            title={t("settings.general.minimizeToDock")}
            detail={t("settings.general.minimizeToDockDetail")}
          >
            <Switch label={t("settings.general.minimizeToDock")} checked={minimizeToDock} onChange={setMinimizeToDock} />
          </SettingRow>
        )}
        <SettingRow title={t("clearctx.setting.label")} detail={t("clearctx.setting.detail")}>
          <Switch label={t("clearctx.setting.label")} checked={autoClear} onChange={setAutoClear} />
        </SettingRow>
        <SettingRow title={t("space.setting.give.label")} detail={t("space.setting.give.detail")}>
          <Switch label={t("space.setting.give.label")} checked={spaceGive} onChange={setSpaceGive} />
        </SettingRow>
        <BranchOfferRow />
        <ActiveCliRepairRow />
        {appearance && (
          <SettingRow title={t("settings.general.appearance")} detail={t("settings.general.appearanceDetail")}>
            <Segmented<Theme>
              label={t("settings.general.appearance")}
              size="sm"
              value={theme}
              onChange={setTheme}
              options={[
                { value: "light", label: t("settings.general.themeLight") },
                { value: "dark", label: t("settings.general.themeDark") },
                { value: "system", label: t("settings.general.themeSystem") },
              ]}
            />
          </SettingRow>
        )}
        <SettingRow title={t("settings.general.language")} detail={t("settings.general.languageDetail")}>
          <Segmented<LanguagePref>
            label={t("settings.general.language")}
            size="sm"
            value={language}
            onChange={setLanguage}
            options={[
              { value: "system", label: t("settings.general.languageSystem") },
              { value: "en", label: t("settings.general.languageEnglish") },
              { value: "de", label: t("settings.general.languageGerman") },
            ]}
          />
        </SettingRow>
      </SettingGroup>

      <SettingGroup title={t("settings.general.usageLimits")}>
        <SettingRow
          title={t("settings.general.autoRefresh")}
          detail={t("settings.general.autoRefreshDetail")}
        >
          <Switch label={t("settings.general.autoRefresh")} checked={autoRefresh} onChange={setAutoRefresh} />
        </SettingRow>
        <SettingRow
          title={t("settings.general.refreshInterval")}
          detail={t("settings.general.refreshIntervalDetail")}
        >
          <div className="w-[120px]">
            <Select
              ariaLabel={t("settings.general.refreshInterval")}
              value={String(refreshMinutes)}
              onChange={(v) => setRefresh(Number(v))}
              options={REFRESH_INTERVAL_CHOICES.map((m) => ({ value: String(m), label: t("settings.general.minutes", { n: m }) }))}
            />
          </div>
        </SettingRow>
      </SettingGroup>

      <SettingGroup title={t("settings.general.privacy")}>
        <SettingRow
          title={t("settings.general.hideSummaries")}
          detail={t("settings.general.hideSummariesDetail")}
        >
          <Switch
            label={t("settings.general.hideSummaries")}
            checked={s.hideSummaries}
            onChange={(v) => {
              setHideSummariesFlag(v);
              s.update({ hideSummaries: v });
            }}
          />
        </SettingRow>
      </SettingGroup>

      <StoredDataGroup />

      <SettingGroup title={t("settings.general.developer")}>
        <SettingRow
          title={t("settings.general.devMode")}
          detail={
            IS_DEV ? (
              t("settings.general.devModeDetail")
            ) : (
              <WithReason detail={t("settings.general.devModeDetail")} reason={t("settings.general.devModeReason")} />
            )
          }
        >
          <Switch label={t("settings.general.devMode")} checked={devMode} disabled={!IS_DEV} onChange={setDevMode} />
        </SettingRow>
        <DebugLogRow />
      </SettingGroup>

      <SettingGroup
        tone="violet"
        title={t("settings.general.support")}
        detail={t("settings.general.supportDetail")}
      >
        <SettingRow title={t("settings.general.starOnGitHub")} detail={t("settings.general.starDetail")}>
          <Button
            size="sm"
            variant="primary"
            className="bg-ac-violet"
            title={REPO_URL}
            onClick={() => {
              openExternal(REPO_URL);
              setStarAskStopped("starred");
            }}
          >
            <Star /> {t("settings.general.star")}
          </Button>
        </SettingRow>
        <SettingRow title={t("settings.general.voteOnReddit")} detail={t("settings.general.voteDetail")}>
          <Button size="sm" variant="primary" className="bg-ac-violet" title={REDDIT_POST_URL} onClick={() => openExternal(REDDIT_POST_URL)}>
            <MessageCircle /> {t("settings.general.openRedditPost")}
          </Button>
        </SettingRow>
        <SettingRow title={t("settings.general.share")} detail={t("settings.general.shareDetail")} stacked>
          <ShareButtons variant="violet" />
        </SettingRow>
      </SettingGroup>

      <SettingGroup>
        <SettingRow
          title={t("settings.general.quitTitle")}
          detail={t("settings.general.quitDetail")}
        >
          <Button size="sm" disabled={!s.act.quit} onClick={() => s.open({ kind: "quit" })}>
            <LogOut /> {t("settings.general.quit")}
          </Button>
        </SettingRow>
      </SettingGroup>
    </>
  );
}
