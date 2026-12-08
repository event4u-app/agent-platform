import { t } from "../i18n/index.js";

/** The line that says a clear with nothing typed after it is under way: shown from the bridge's `clear-waiting` until its `session` or `clear-failed`. */
export function ClearWaitingNote({ waiting }: { waiting: boolean }) {
  if (!waiting) return null;
  return (
    <p role="status" className="shrink-0 border-b border-ac-line bg-ac-raise px-4 py-1.5 text-xs text-ac-muted">
      {t("clearctx.waiting")}
    </p>
  );
}
