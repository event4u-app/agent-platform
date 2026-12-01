import { X } from "lucide-react";
import { useState } from "react";
import { t } from "../../i18n/index.js";
import { IconButton } from "../../ui/Button.js";

/** Both products installed: one of the two is enough, yet both may stay (owner
 *  decision O7), so this is a note the user can close, never a lock. */
export function BesideBar({ text, action }: { text: string; action?: { label: string; run: () => void } }) {
  const [shown, setShown] = useState(true);
  if (!shown) return null;
  return (
    <div
      role="status"
      className="pointer-events-auto fixed bottom-4 left-4 z-[60] flex max-w-[min(520px,calc(100vw-32px))] items-center gap-3 rounded-lg border border-ac-line2 bg-ac-panel py-2 pl-3 pr-1.5 shadow-lg"
    >
      <span className="size-2 shrink-0 rounded-full bg-ac-info" aria-hidden />
      <span className="min-w-0 flex-1 text-xs text-ac-text">{text}</span>
      {action && (
        <button type="button" onClick={action.run} className="h-7 shrink-0 rounded-md px-2 text-xs font-medium text-ac-brand-text hover:bg-ac-raise">
          {action.label}
        </button>
      )}
      <IconButton label={t("common.dismiss")} className="size-7" onClick={() => setShown(false)}>
        <X />
      </IconButton>
    </div>
  );
}
