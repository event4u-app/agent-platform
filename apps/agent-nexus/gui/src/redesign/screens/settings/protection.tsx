import { useEffect, useState } from "react";
import { tagLabel } from "../account-logic.js";
import { t, type TKey } from "../../../i18n/index.js";
import * as ipc from "../../../ipc.js";
import type { AutoSwitchMap } from "../../../ipc.js";
import { getAutoSwitchGlobal, getLimitAutoOpen, setAutoSwitchGlobalFlag, setLimitAutoOpen } from "../../../settings-store.js";
import { fireNearLimitIfCrossed } from "../../engines/near-limit.js";
import { hasUsageReadout, type AutoSwitchTag, type ProviderId } from "../../../transforms.js";
import { AccountDot } from "../../../ui/AccountDot.js";
import { Select } from "../../../ui/Select.js";
import { SettingGroup, SettingRow } from "../../../ui/Setting.js";
import { Switch } from "../../../ui/Switch.js";
import { TOOL_LABEL } from "../../../vm/rules.js";
import { useAS } from "../../../vm/store.js";
import type { Account } from "../../../vm/types.js";
import {
  NEAR_LIMIT_PROVIDERS,
  NOTIFY_THRESHOLD_CHOICES,
  protectionThresholds,
  providersToDisable,
  scopeTags,
  useFoundation,
  useRun,
} from "./prefs.js";

/** Keys of the unavailable reasons (translate with `t()` at render). */
export const UNKNOWN_USAGE_UNAVAILABLE = "settings.protection.unknownUsageUnavailable" satisfies TKey;

function AccountProtectionRow({ account: a }: { account: Account }) {
  const fa = useFoundation();
  const run = useRun();
  const p = a.protection;
  const label = `${TOOL_LABEL[a.tool]} · ${a.name}`;
  return (
    <SettingRow
      title={
        <span className="flex items-center gap-2">
          <AccountDot color={a.color} />
          {label}
        </span>
      }
      detail={
        p
          ? p.enabled
            ? t("settings.protection.warnsAt", { pct: p.thresholdPct })
            : t("settings.protection.accountOff")
          : t("settings.protection.notRead")
      }
    >
      <div className="w-[120px]">
        <Select
          ariaLabel={t("settings.protection.warnAt", { name: label })}
          value={String(p?.thresholdPct ?? 98)}
          disabled={!p}
          onChange={(v) => void run(() => fa.setProtection(a.id, { thresholdPct: Number(v) }))}
          options={protectionThresholds(p?.thresholdPct ?? null).map((pct) => ({
            value: String(pct),
            label: `${pct} %`,
            hint: pct === 98 ? t("settings.protection.recommended") : undefined,
          }))}
        />
      </div>
      <Switch
        label={t("settings.protection.protectAccount", { name: label })}
        checked={!!p?.enabled}
        disabled={!p}
        onChange={(on) => void run(() => fa.setProtection(a.id, { enabled: on }))}
      />
    </SettingRow>
  );
}

/** "Protect new accounts" — `protection default`: what an account added from
 *  now on gets. Existing accounts keep their own row below. */
export function ProtectNewRow() {
  const run = useRun();
  // null until read: the controls stay disabled rather than showing a guess.
  const [policy, setPolicy] = useState<{ enabled: boolean; thresholdPct: number } | null>(null);
  useEffect(() => {
    ipc
      .getProtectionDefault()
      .then(setPolicy)
      .catch(() => setPolicy(null));
  }, []);

  async function change(patch: { enabled?: boolean; thresholdPct?: number }) {
    const prev = policy;
    if (prev) setPolicy({ ...prev, ...patch });
    const next = await run(() => ipc.setProtectionDefault(patch));
    setPolicy(next ?? prev);
  }

  return (
    <SettingRow
      title={t("settings.protection.protectNew")}
      detail={policy ? t("settings.protection.protectNewDetail") : t("settings.protection.newNotRead")}
    >
      <div className="w-[120px]">
        <Select
          ariaLabel={t("settings.protection.newWarnAt")}
          value={String(policy?.thresholdPct ?? 98)}
          disabled={!policy}
          onChange={(v) => void change({ thresholdPct: Number(v) })}
          options={protectionThresholds(policy?.thresholdPct ?? null).map((pct) => ({
            value: String(pct),
            label: `${pct} %`,
            hint: pct === 98 ? t("settings.protection.recommended") : undefined,
          }))}
        />
      </div>
      <Switch label={t("settings.protection.protectNew")} checked={!!policy?.enabled} disabled={!policy} onChange={(on) => void change({ enabled: on })} />
    </SettingRow>
  );
}

/** "Continue after the reset" — Claude Code's own auto-continue
 *  (`protection wait on|off --all`). `default` is Claude's own behaviour: wait
 *  and continue, so it counts as on. */
function ContinueAfterResetRow({ accounts }: { accounts: Account[] }) {
  const s = useAS();
  const run = useRun();
  const states = accounts.filter((a) => a.tool === "claude").map((a) => a.protection?.hostWaits ?? null);
  const known = states.filter((w): w is "on" | "off" | "default" => w === "on" || w === "off" || w === "default");
  const waiting = known.filter((w) => w !== "off").length;
  const stopping = known.length - waiting;
  const [busy, setBusy] = useState(false);

  async function toggle(on: boolean) {
    setBusy(true);
    await run(() => ipc.setProtectionWaitAll(on));
    await s.reload();
    setBusy(false);
  }

  const detail =
    known.length === 0
      ? t("settings.protection.continueUnread")
      : waiting > 0 && stopping > 0
        ? t("settings.protection.continueMixed", { on: waiting, off: stopping })
        : t("settings.protection.continueAfterResetDetail");
  return (
    <SettingRow title={t("settings.protection.continueAfterReset")} detail={detail}>
      <Switch
        label={t("settings.protection.continueAfterReset")}
        checked={known.length > 0 && stopping === 0}
        disabled={known.length === 0 || busy}
        onChange={(on) => void toggle(on)}
      />
    </SettingRow>
  );
}

/** Settings › Protection (bundle `uR`). Shows what exists: the per-account
 *  limit warning (`protection`) and near-limit notifications (`autoswitch`). */
export function ProtectionSettings() {
  const s = useAS();
  const run = useRun();
  const [auto, setAuto] = useState<AutoSwitchMap | null>(null);
  const [master, setMaster] = useState(getAutoSwitchGlobal);

  const readAuto = () =>
    ipc
      .getAutoSwitch()
      .then(setAuto)
      .catch(() => setAuto(null));
  useEffect(() => {
    void readAuto();
  }, []);

  /** True when the CLI took the write (a failure is toasted by `run`). */
  async function writeAuto(pid: ProviderId, enabled: boolean, threshold?: number, tag?: AutoSwitchTag): Promise<boolean> {
    const ok = await run(async () => {
      await ipc.setAutoSwitch(pid, enabled, threshold, tag);
      return true;
    });
    await readAuto();
    return ok === true;
  }

  async function toggleMaster(on: boolean) {
    setAutoSwitchGlobalFlag(on);
    setMaster(on);
    // Off switches every provider off — nothing may notify behind a disabled
    // master. On only re-exposes the per-provider toggles.
    if (!on) {
      await run(() => Promise.all(providersToDisable(auto).map((p) => ipc.setAutoSwitch(p, false))));
      await readAuto();
    }
  }

  return (
    <>
      <SettingGroup
        title={t("settings.protection.session")}
        detail={t("settings.protection.sessionDetail")}
      >
        <ProtectNewRow />
        {/* Only accounts with a usage readout can ever reach a threshold. */}
        {s.accounts
          .filter((a) => a.tool !== "gemini" && hasUsageReadout(a.tool))
          .map((a) => (
            <AccountProtectionRow key={a.id} account={a} />
          ))}
        <ContinueAfterResetRow accounts={s.accounts} />
        {/* No option is in force yet, so this is a statement, not a choice. */}
        <SettingRow title={t("settings.protection.unknownUsage")} detail={t(UNKNOWN_USAGE_UNAVAILABLE)} />
      </SettingGroup>

      <SettingGroup title={t("settings.protection.nearLimit")}>
        <SettingRow
          title={t("settings.protection.notifyNearLimit")}
          detail={t("settings.protection.notifyNearLimitDetail")}
        >
          <Switch label={t("settings.protection.notifyNearLimit")} checked={master} onChange={(v) => void toggleMaster(v)} />
        </SettingRow>
        {master &&
          auto &&
          NEAR_LIMIT_PROVIDERS.filter((pid) => auto[pid]).map((pid) => {
            const cfg = auto[pid];
            const name = TOOL_LABEL[pid];
            const count = s.accounts.filter((a) => a.tool === pid).length;
            const can = count >= 2;
            const tags = scopeTags(s.accounts, pid);
            return (
              <div key={pid} className="flex flex-col divide-y divide-ac-line">
                <SettingRow
                  title={t("settings.protection.notifyNearLimitFor", { name })}
                  detail={can ? t("settings.protection.notifyAtUsage") : t("settings.protection.needsTwo", { name })}
                >
                  {can && cfg.enabled && (
                    <div className="w-[100px]">
                      <Select
                        ariaLabel={t("settings.protection.thresholdFor", { name })}
                        value={String(cfg.threshold)}
                        onChange={(v) =>
                          void writeAuto(pid, cfg.enabled, Number(v), cfg.tag).then((ok) =>
                            ok && cfg.enabled ? fireNearLimitIfCrossed(s.accounts, pid, Number(v), cfg.tag) : false,
                          )
                        }
                        options={NOTIFY_THRESHOLD_CHOICES.map((pct) => ({ value: String(pct), label: `${pct}%` }))}
                      />
                    </div>
                  )}
                  <Switch
                    label={t("settings.protection.notifyNearLimitFor", { name })}
                    checked={cfg.enabled}
                    disabled={!can}
                    onChange={(on) => void writeAuto(pid, on)}
                  />
                </SettingRow>
                {tags && (
                  <SettingRow
                    title={t("settings.protection.suggestFrom", { name })}
                    detail={t("settings.protection.suggestFromDetail")}
                  >
                    <div className="w-[180px]">
                      <Select
                        ariaLabel={t("settings.protection.suggestFrom", { name })}
                        value={cfg.tag}
                        onChange={(v) => void writeAuto(pid, cfg.enabled, cfg.threshold, v as AutoSwitchTag)}
                        options={tags.map((tag) => ({
                          value: tag,
                          label: tag === "all" ? t("settings.protection.allAccounts") : t("settings.protection.tagAccounts", { tag: tagLabel(tag) }),
                        }))}
                      />
                    </div>
                  </SettingRow>
                )}
              </div>
            );
          })}
      </SettingGroup>
      <StartStrategyGroup />
      <LimitAutoOpenGroup />
      <PaceSuggestGroup />
      <AgentConfigLinkGroup />
      <CodexAutoResetGroup />
    </>
  );
}

/** "Ask me when a session reaches its limit" — opens the decision sheet by itself. */
function LimitAutoOpenGroup() {
  const [on, setOn] = useState(getLimitAutoOpen);
  return (
    <SettingGroup title={t("settings.protection.atTheLimit")}>
      <SettingRow title={t("settings.protection.limitAutoOpen")} detail={t("settings.protection.limitAutoOpenDetail")}>
        <Switch
          label={t("settings.protection.limitAutoOpen")}
          checked={on}
          onChange={(v) => {
            setLimitAutoOpen(v);
            setOn(v);
          }}
        />
      </SettingRow>
    </SettingGroup>
  );
}

const STRATEGY_TOOLS: ProviderId[] = ["claude", "codex"];

/** "New sessions" — the CLI's `strategy`, per tool. */
function StartStrategyGroup() {
  return (
    <SettingGroup title={t("settings.protection.newSessions")} detail={t("settings.protection.newSessionsDetail")}>
      <StartStrategyRows />
    </SettingGroup>
  );
}

/** One row per tool for the CLI's `strategy` (what a start without a folder
 *  rule does). Also shown under Settings › Distribution. */
export function StartStrategyRows() {
  const run = useRun();
  const [values, setValues] = useState<Partial<Record<ProviderId, ipc.StartStrategy>>>({});
  useEffect(() => {
    for (const p of STRATEGY_TOOLS) {
      ipc
        .getStrategy(p)
        .then((v) => setValues((cur) => ({ ...cur, [p]: v })))
        .catch(() => {});
    }
  }, []);

  async function change(p: ProviderId, next: ipc.StartStrategy) {
    const prev = values[p];
    setValues((cur) => ({ ...cur, [p]: next }));
    const ok = await run(async () => (await ipc.setStrategy(p, next), true));
    if (!ok) setValues((cur) => ({ ...cur, [p]: prev }));
  }

  return (
    <>
      {STRATEGY_TOOLS.map((p) => {
        const name = TOOL_LABEL[p];
        return (
          <SettingRow key={p} title={t("settings.protection.strategyFor", { name })}>
            <div className="w-[220px]">
              <Select
                ariaLabel={t("settings.protection.strategyFor", { name })}
                value={values[p] ?? "balance"}
                disabled={values[p] === undefined}
                onChange={(v) => void change(p, v as ipc.StartStrategy)}
                options={[
                  { value: "balance", label: t("settings.protection.strategyBalance"), hint: t("settings.protection.strategyBalanceHint") },
                  { value: "fill", label: t("settings.protection.strategyFill"), hint: t("settings.protection.strategyFillHint") },
                  { value: "default", label: t("settings.protection.strategyDefault"), hint: t("settings.protection.strategyDefaultHint") },
                  { value: "ask", label: t("settings.protection.strategyAsk"), hint: t("settings.protection.strategyAskHint") },
                ]}
              />
            </div>
          </SettingRow>
        );
      })}
    </>
  );
}

/** "Let agent-config connect" — `agent-nexus link` (default off). Off is the
 *  safety switch: `mcp serve` offers no tools and agent-config unwires itself. */
function AgentConfigLinkGroup() {
  const run = useRun();
  const [on, setOn] = useState<boolean | null>(null);
  useEffect(() => {
    ipc
      .getLinkAutoConnect()
      .then(setOn)
      .catch(() => setOn(null));
  }, []);

  async function toggle(next: boolean) {
    setOn(next);
    const ok = await run(async () => (await ipc.setLinkAutoConnect(next), true));
    if (!ok) setOn(!next);
  }

  return (
    <SettingGroup title={t("settings.protection.agentConfig")}>
      <SettingRow title={t("settings.protection.agentConfigLink")} detail={t("settings.protection.agentConfigLinkDetail")}>
        <Switch label={t("settings.protection.agentConfigLink")} checked={on ?? false} disabled={on === null} onChange={(v) => void toggle(v)} />
      </SettingRow>
      <LinkExecutorRow />
    </SettingGroup>
  );
}

/** "Let the background service carry out moves" — `agent-nexus link executor`.
 *  Off (the app carries out what it hosts) by default; the detail names what
 *  the service cannot do for a session that runs in the app. */
function LinkExecutorRow() {
  const run = useRun();
  const [on, setOn] = useState<boolean | null>(null);
  useEffect(() => {
    ipc
      .getLinkExecutor()
      .then((e) => setOn(e === "service"))
      .catch(() => setOn(null));
  }, []);

  async function toggle(next: boolean) {
    setOn(next);
    const ok = await run(async () => (await ipc.setLinkExecutor(next ? "service" : "app"), true));
    if (!ok) setOn(!next);
  }

  return (
    <SettingRow title={t("settings.protection.linkExecutor")} detail={t("settings.protection.linkExecutorDetail")}>
      <Switch label={t("settings.protection.linkExecutor")} checked={on ?? false} disabled={on === null} onChange={(v) => void toggle(v)} />
    </SettingRow>
  );
}

/** "Suggest a switch when accounts run at different paces" — `agent-nexus pace`
 *  (default on). It only asks; the limit ask at 90 % stays either way. */
export function PaceSuggestGroup() {
  const run = useRun();
  const [on, setOn] = useState<boolean | null>(null);
  useEffect(() => {
    ipc
      .getPaceSuggest()
      .then(setOn)
      .catch(() => setOn(null));
  }, []);

  async function toggle(next: boolean) {
    setOn(next);
    const ok = await run(async () => (await ipc.setPaceSuggest(next), true));
    if (!ok) setOn(!next);
  }

  return (
    <SettingGroup title={t("settings.protection.pace")}>
      <SettingRow title={t("settings.protection.paceSuggest")} detail={t("settings.protection.paceSuggestDetail")}>
        <Switch label={t("settings.protection.paceSuggest")} checked={on ?? false} disabled={on === null} onChange={(v) => void toggle(v)} />
      </SettingRow>
    </SettingGroup>
  );
}

/** "Redeem Codex resets automatically" — the CLI's `auto-reset`. Off by
 *  default: a banked reset is scarce and cannot be returned. */
function CodexAutoResetGroup() {
  const run = useRun();
  // null until read: the switch stays disabled rather than showing a guess.
  const [on, setOn] = useState<boolean | null>(null);
  useEffect(() => {
    ipc
      .getCodexAutoReset()
      .then(setOn)
      .catch(() => setOn(null));
  }, []);

  async function toggle(next: boolean) {
    setOn(next);
    const ok = await run(async () => (await ipc.setCodexAutoReset(next), true));
    if (!ok) setOn(!next);
  }

  return (
    <SettingGroup title={t("settings.protection.codexResets")}>
      <SettingRow title={t("settings.protection.autoReset")} detail={t("settings.protection.autoResetDetail")}>
        <Switch label={t("settings.protection.autoReset")} checked={on ?? false} disabled={on === null} onChange={(v) => void toggle(v)} />
      </SettingRow>
    </SettingGroup>
  );
}
