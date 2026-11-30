import { useEffect, useState } from "react";
import { t } from "../../../i18n/index.js";
import * as ipc from "../../../ipc.js";
import { Card } from "../../../ui/Card.js";
import { SettingGroup, SettingRow } from "../../../ui/Setting.js";
import { Select } from "../../../ui/Select.js";
import { Switch } from "../../../ui/Switch.js";
import { getSignInAuto, setSignInAuto, type SignInAuto } from "../../../settings-store.js";
import { useRun } from "./prefs.js";

/** Settings › Sign-ins (bundle `cR`, artboard 12). "Keep accounts signed in"
 *  is the CLI's `keep-signed-in`. */
export function SignInSettings() {
  const run = useRun();
  // null until read: the switch stays disabled rather than showing a guess.
  const [keep, setKeep] = useState<boolean | null>(null);
  const [steps, setSteps] = useState<SignInAuto>(getSignInAuto);
  useEffect(() => {
    ipc
      .getKeepSignedIn()
      .then(setKeep)
      .catch(() => setKeep(null));
  }, []);

  async function toggleKeep(next: boolean) {
    setKeep(next);
    const ok = await run(async () => (await ipc.setKeepSignedIn(next), true));
    if (!ok) setKeep(!next);
  }

  return (
    <>
      <SettingGroup>
        <SettingRow
          title={t("settings.signIns.keep")}
          detail={
            <>
              {t("settings.signIns.keepDetail")}
              <span className="mt-1 block text-ac-faint">{t("settings.signIns.keepCoverage")}</span>
            </>
          }
        >
          <Switch
            label={t("settings.signIns.keep")}
            checked={keep ?? false}
            disabled={keep === null}
            onChange={(v) => void toggleKeep(v)}
          />
        </SettingRow>
        <SettingRow title={t("settings.signIns.steps")} detail={t("settings.signIns.stepsDetail")}>
          <Select
            ariaLabel={t("settings.signIns.steps")}
            value={steps}
            onChange={(v) => {
              setSteps(v as SignInAuto);
              setSignInAuto(v as SignInAuto);
            }}
            options={[
              { value: "all", label: t("settings.signIns.stepsAll") },
              { value: "email", label: t("settings.signIns.stepsEmail") },
              { value: "off", label: t("settings.signIns.stepsOff") },
            ]}
          />
        </SettingRow>
      </SettingGroup>
      <Card className="flex flex-col gap-2 p-4">
        <p className="text-[13px] text-ac-text">{t("settings.signIns.cantPrevent")}</p>
        <p className="text-xs text-ac-muted">{t("settings.signIns.cantPreventDetail")}</p>
      </Card>
    </>
  );
}
