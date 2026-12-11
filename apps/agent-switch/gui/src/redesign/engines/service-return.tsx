import { useEffect, useState } from "react";
import { t } from "../../i18n/index.js";
import { dismissServiceReturn, installService, serviceReturnStatus } from "../../ipc.js";
import { BesideBar } from "./beside-bar.js";

/**
 * Agent Nexus is gone again, and its step-down had removed this product's
 * background service: one bar offers it back (road-to-nexus-beside-switch 1.3).
 * Asked once per start, after the claim went through; an older CLI without
 * `service return` answers nothing, and nothing is offered. Nothing installs
 * without the click. "No" drops the record for good; the X hides it until the
 * next start.
 */
export function ServiceReturnOffer() {
  const [shown, setShown] = useState(false);
  const [fenced, setFenced] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    void serviceReturnStatus()
      .then((s) => {
        if (!live || !s?.due) return;
        setFenced(s.fenced !== null);
        setShown(true);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, []);

  if (!shown) return null;
  // `service install` would be refused: say why, and offer nothing it would refuse.
  if (fenced) return <BesideBar text={t("engines.serviceReturn.fenced")} />;

  async function install() {
    setBusy(true);
    setError(null);
    try {
      await installService();
      const after = await serviceReturnStatus();
      if (after?.due) setError(t("engines.serviceReturn.stillMissing"));
      else setShown(false);
    } catch (e) {
      setError(t("engines.serviceReturn.installFailed", { error: e instanceof Error ? e.message : String(e) }));
    } finally {
      setBusy(false);
    }
  }

  function no() {
    setShown(false);
    void dismissServiceReturn().catch(() => {});
  }

  return (
    <BesideBar
      text={error ?? t("engines.serviceReturn.body")}
      actions={[
        { label: t("engines.serviceReturn.install"), run: () => void install(), disabled: busy },
        { label: t("common.no"), run: no, disabled: busy },
      ]}
    />
  );
}
