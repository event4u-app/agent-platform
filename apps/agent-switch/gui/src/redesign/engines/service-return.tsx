import { useEffect, useState } from "react";
import { t } from "../../i18n/index.js";
import { dismissServiceReturn, installService, releaseNexusClaim, serviceReturnStatus, type ReleaseCode } from "../../ipc.js";
import { BesideBar } from "./beside-bar.js";

/**
 * Agent Nexus is gone again, and its step-down had removed this product's
 * background service: one bar offers it back (road-to-nexus-beside-switch 1.3).
 * Asked once per start, after the claim went through; an older CLI without
 * `service return` answers nothing, and nothing is offered. Nothing installs
 * without the click. "No" drops the record for good; the X hides it until the
 * next start.
 *
 * Fenced by an owner record that still names Nexus while nothing says Nexus
 * runs (`fenced-stale`): the bar offers to release that claim, and releases
 * only after a second click on the confirmation. The CLI checks every condition
 * again and refuses when Nexus started meanwhile.
 */
type Mode = "install" | "fenced" | "stale" | "confirm" | "refused";

/** A refusal in the window's language: the CLI's English reason is not shown. */
function refusedText(code: ReleaseCode | null): string {
  switch (code) {
    case "heartbeat": return t("engines.serviceReturn.refused.heartbeat");
    case "running": return t("engines.serviceReturn.refused.running");
    case "registered": return t("engines.serviceReturn.refused.registered");
    case "cli-found": return t("engines.serviceReturn.refused.cliFound");
    case "changed": return t("engines.serviceReturn.refused.changed");
    case "replace": return t("engines.serviceReturn.refused.replace");
    case "not-nexus": return t("engines.serviceReturn.refused.notNexus");
    case "offer-missing": return t("engines.serviceReturn.refused.offerMissing");
    default: return t("engines.serviceReturn.refused.locked");
  }
}

/**
 * `releaseOnly`: on the refusal screen, where nothing but the release can help;
 * `onReleased` then runs the start-up claim again instead of the install offer,
 * and `onRefused` checks the claim again after a refusal. A refusal stays shown
 * until it is closed or a later step succeeds, also when the offer is gone.
 */
export function ServiceReturnOffer({
  releaseOnly = false,
  onReleased,
  onRefused,
}: { releaseOnly?: boolean; onReleased?: () => void; onRefused?: () => void } = {}) {
  const [mode, setMode] = useState<Mode | null>(null);
  const [offer, setOffer] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function show(s: Awaited<ReturnType<typeof serviceReturnStatus>>): void {
    if (s?.state === "fenced-stale" && s.release) {
      setOffer(s.release);
      setMode("stale");
    } else if (s?.due && !releaseOnly) setMode(s.fenced !== null ? "fenced" : "install");
    else setMode(null);
  }

  useEffect(() => {
    let live = true;
    void serviceReturnStatus()
      .then((s) => {
        if (live) show(s);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, []);

  if (mode === null) return null;
  // `service install` would be refused: say why, and offer nothing it would refuse.
  if (mode === "fenced") return <BesideBar text={t("engines.serviceReturn.fenced")} />;

  async function install() {
    setBusy(true);
    setError(null);
    try {
      await installService();
      const after = await serviceReturnStatus();
      if (after?.due) setError(t("engines.serviceReturn.stillMissing"));
      else setMode(null);
    } catch (e) {
      setError(t("engines.serviceReturn.installFailed", { error: e instanceof Error ? e.message : String(e) }));
    } finally {
      setBusy(false);
    }
  }

  async function release() {
    if (!offer) return;
    setBusy(true);
    setError(null);
    try {
      const r = await releaseNexusClaim(offer);
      if (!r.released) {
        setError(refusedText(r.code));
        // What changed may have ended the offer (Nexus is back): ask again, keep the message.
        const now = await serviceReturnStatus().catch(() => null);
        if (now?.state === "fenced-stale" && now.release) {
          setOffer(now.release);
          setMode("stale");
        } else setMode("refused");
        onRefused?.();
      } else if (onReleased) onReleased();
      else show(await serviceReturnStatus());
    } catch (e) {
      setMode("stale");
      setError(t("engines.serviceReturn.releaseFailed", { error: e instanceof Error ? e.message : String(e) }));
    } finally {
      setBusy(false);
    }
  }

  function no() {
    setMode(null);
    void dismissServiceReturn().catch(() => {});
  }

  if (mode === "refused") return <BesideBar key="refused" text={error ?? t("engines.serviceReturn.refused.locked")} />;
  if (mode === "stale") {
    return (
      <BesideBar
        key="stale"
        text={error ?? t("engines.serviceReturn.stale")}
        actions={[{ label: t("engines.serviceReturn.release"), run: () => setMode("confirm"), disabled: busy }]}
      />
    );
  }
  if (mode === "confirm") {
    return (
      <BesideBar
        key="confirm"
        text={t("engines.serviceReturn.releaseConfirm")}
        actions={[
          { label: t("engines.serviceReturn.releaseYes"), run: () => void release(), disabled: busy },
          { label: t("common.cancel"), run: () => setMode("stale"), disabled: busy },
        ]}
      />
    );
  }

  return (
    <BesideBar
      key="install"
      text={error ?? t("engines.serviceReturn.body")}
      actions={[
        { label: t("engines.serviceReturn.install"), run: () => void install(), disabled: busy },
        { label: t("common.no"), run: no, disabled: busy },
      ]}
    />
  );
}
