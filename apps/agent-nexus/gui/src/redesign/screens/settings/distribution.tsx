import { useState } from "react";
import { t } from "../../../i18n/index.js";
import * as ipc from "../../../ipc.js";
import { Button } from "../../../ui/Button.js";
import { SettingGroup, SettingRow } from "../../../ui/Setting.js";
import { splitAccountId } from "../../../vm/actions.js";
import { useAS } from "../../../vm/store.js";
import { suggestedPoolTags, useRun } from "./prefs.js";
import { StartStrategyRows } from "./protection.js";

/** Settings › Distribution (bundle `dR`). `onProjectsAndPools` is the host
 *  window's own way to open Accounts › pools (v3); without it the 2.11 store's
 *  screen is used. */
export function DistributionSettings({ onProjectsAndPools }: { onProjectsAndPools?: () => void } = {}) {
  const s = useAS();
  const run = useRun();
  const [creating, setCreating] = useState<string | null>(null);
  const suggested = suggestedPoolTags(s.accounts, s.pools);

  async function createFromTag(tag: string) {
    setCreating(tag);
    await run(async () => {
      const pool = await ipc.createPool(tag);
      for (const a of s.accounts.filter((x) => x.label === tag)) {
        const [provider, name] = splitAccountId(a.id);
        await ipc.addPoolMember(pool.id, provider, name);
      }
      s.toast({ text: t("settings.distribution.createdPool", { tag }), tone: "ok" });
    });
    setCreating(null);
    await s.reload();
  }

  return (
    <>
      <SettingGroup>
        {/* The CLI's start strategy decides every start without a folder rule. */}
        <SettingRow title={t("settings.distribution.unbound")} detail={t("settings.distribution.unboundDetail")} />
        <StartStrategyRows />
        <SettingRow
          title={t("settings.distribution.accountsAndPools")}
          detail={t("settings.distribution.accountsAndPoolsDetail")}
        >
          <Button
            size="sm"
            onClick={() => {
              if (onProjectsAndPools) return onProjectsAndPools();
              s.go("accounts");
              s.setAccountsTab("projects");
            }}
          >
            {t("settings.distribution.projectsAndPools")}
          </Button>
        </SettingRow>
      </SettingGroup>
      {suggested.length > 0 && (
        <SettingGroup title={t("settings.distribution.suggested")}>
          {suggested.map((tag) => (
            <SettingRow
              key={tag}
              title={t("settings.distribution.createFromTag", { tag })}
              detail={t("settings.distribution.onlySuggestion")}
            >
              <Button size="sm" disabled={creating !== null} onClick={() => void createFromTag(tag)}>
                {creating === tag ? t("settings.distribution.creating") : t("settings.distribution.createPool")}
              </Button>
            </SettingRow>
          ))}
        </SettingGroup>
      )}
    </>
  );
}
