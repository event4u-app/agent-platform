import { useState } from "react";
import { t } from "../../i18n/index.js";
import { openNexus } from "../../ipc.js";

/** The other product is installed: the window shows the CLI's refusal instead of the app. */
export function Refused({ message }: { message: string }) {
  return (
    <div role="alert" className="flex h-full items-center justify-center p-8">
      <pre className="max-w-2xl whitespace-pre-wrap text-sm">{message}</pre>
    </div>
  );
}

/** Beside Agent Nexus: this app shows where the accounts are now and opens Nexus. */
export function BesideNexus() {
  const [error, setError] = useState<string | null>(null);
  return (
    <div role="status" className="flex h-full flex-col items-center justify-center gap-4 p-8 text-center">
      <h1 className="text-lg font-semibold">{t("engines.bridge.title")}</h1>
      <p className="max-w-md text-sm">{t("engines.bridge.body")}</p>
      <button
        type="button"
        className="rounded-md border px-4 py-2 text-sm font-medium"
        onClick={() => {
          setError(null);
          openNexus().catch((e: unknown) => setError(t("engines.bridge.openFailed", { error: e instanceof Error ? e.message : String(e) })));
        }}
      >
        {t("engines.bridge.open")}
      </button>
      {error && <p role="alert" className="text-sm">{error}</p>}
    </div>
  );
}
