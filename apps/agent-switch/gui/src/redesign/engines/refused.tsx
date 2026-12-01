import { useState } from "react";
import { t } from "../../i18n/index.js";
import { openNexus } from "../../ipc.js";
import { BesideBar } from "./beside-bar.js";

/** The other product is installed: the window shows the CLI's refusal instead of the app. */
export function Refused({ message }: { message: string }) {
  return (
    <div role="alert" className="flex h-full items-center justify-center p-8">
      <pre className="max-w-2xl whitespace-pre-wrap text-sm">{message}</pre>
    </div>
  );
}

/** Beside Agent Nexus: the window works through Nexus, and a bar says one of
 *  the two is enough and opens Nexus. */
export function BesideNexus() {
  const [error, setError] = useState<string | null>(null);
  return (
    <BesideBar
      text={error ?? t("engines.bridge.body")}
      action={{
        label: t("engines.bridge.open"),
        run: () => {
          setError(null);
          openNexus().catch((e: unknown) => setError(t("engines.bridge.openFailed", { error: e instanceof Error ? e.message : String(e) })));
        },
      }}
    />
  );
}
