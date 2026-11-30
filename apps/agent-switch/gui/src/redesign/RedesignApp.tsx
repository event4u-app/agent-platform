import { LangKeyed } from "../i18n/LangKeyed.js";
import { setNotifLastRead } from "../settings-store.js";
import { AcRoot } from "../ui/AcRoot.js";
import { Toaster } from "../ui/Toaster.js";
import { createAccountActions, createActions, type Actions } from "../vm/actions.js";
import { createFoundationActions } from "../vm/actions-foundations.js";
import { emptyViewModel, loadViewModel } from "../vm/load.js";
import { ASProvider, useAS } from "../vm/store.js";
import type { ViewModel } from "../vm/types.js";
import { useEngines, useStartupEngines } from "./engines/index.js";
import { Refused } from "./engines/refused.js";
import { withSwitchEffects } from "./engines/switch-effects.js";
import { OverlayHost, ScreenHost } from "./Hosts.js";
import { Shell } from "./Shell.js";
import { appRequest, useTrayRequests } from "./tray/bridge.js";
import { t } from "../i18n/index.js";

/** One `act`: the session/tool actions, the foundation readouts (protection,
 *  pools, folder rules) and the account extras — switches carry their
 *  notification and shared-setup relink (engines/switch-effects.ts). */
function allActions(getVm: () => ViewModel, reload: () => Promise<void>): Actions {
  return withSwitchEffects(
    { ...createActions(getVm, reload), ...createFoundationActions(getVm, reload), ...createAccountActions() },
    getVm,
  );
}

function StoreToaster() {
  const s = useAS();
  return <Toaster toasts={s.toasts} onDismiss={s.dismissToast} />;
}

function Engines() {
  useEngines();
  return null;
}

function Frame() {
  const s = useAS();
  useTrayRequests(s.open, s.go, (payload) => {
    const req = appRequest(s, payload);
    if (!req || !s.act.openApp) return;
    const name = s.accountById(req.accountId)?.name ?? t("shell.app.thisAccount");
    s.act.openApp(req.appId, req.accountId).catch((e: unknown) =>
      s.toast({ tone: "alert", text: t("shell.app.openFailed", { name, error: e instanceof Error ? e.message : String(e) }) }),
    );
  });
  // With the other product installed, no other engine starts: the window only shows why.
  const refused = useStartupEngines();
  if (refused) return <Refused message={refused} />;
  return (
    <>
      {refused === null && <Engines />}
      <Shell isMac={s.platform === "mac"}>
        <ScreenHost />
      </Shell>
      <OverlayHost />
      <StoreToaster />
    </>
  );
}

/** The main window, fed by the real CLI (bundle `jR`), with its background
 *  engines (engines/*). */
export default function RedesignApp() {
  return (
    <AcRoot className="h-full">
      <ASProvider initial={emptyViewModel()} load={loadViewModel} actions={allActions} onNoticesRead={setNotifLastRead}>
        <LangKeyed>
          <Frame />
        </LangKeyed>
      </ASProvider>
    </AcRoot>
  );
}
