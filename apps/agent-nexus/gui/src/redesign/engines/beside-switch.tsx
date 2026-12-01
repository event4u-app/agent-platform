import { useEffect, useState } from "react";
import { t } from "../../i18n/index.js";
import { besideSwitch } from "../../ipc.js";
import { BesideBar } from "./beside-bar.js";

/** Agent Switch installed too: a bar says one of the two is enough. Asked once per start. */
export function SwitchBeside() {
  const [remove, setRemove] = useState<string | null | undefined>(undefined);
  useEffect(() => {
    let live = true;
    void besideSwitch().then((b) => {
      if (live && b.installed) setRemove(b.remove);
    });
    return () => {
      live = false;
    };
  }, []);
  if (remove === undefined) return null;
  return <BesideBar text={remove ? t("engines.besideSwitch.body", { remove }) : t("engines.besideSwitch.bodyApp")} />;
}
