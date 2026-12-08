/**
 * Pin a message to carry it over a clear (road-to-a-window-that-keeps-its-conversation D10, 4.4): a small control that
 * shows on a message when the pointer or focus is on it. A pin is a reference to the message; its text is copied into a
 * carry-over note only when the person clears, and the dialog says which pins fit.
 */

import type { ReactNode } from "react";
import { Pin, PinOff } from "lucide-react";

import { cn } from "../lib/utils.js";
import { t } from "../i18n/index.js";

export interface PinHandlers {
  pinned: ReadonlySet<string>;
  /** `part`: the conversation part the message came from; absent, the chat's current key. */
  toggle: (messageId: string, part?: string) => void;
}

/** The rows a person can pin: what was said, by either side. */
export const pinnable = (kind: string, id = ""): boolean => (kind === "user" || kind === "assistant") && !id.startsWith("local-");

/** `children` unchanged when there is nothing to pin with (no pins handler, or a row that is no message). */
export function Pinnable({ row, pin, children }: { row: { k: string; id: string; part?: string }; pin?: PinHandlers; children: ReactNode }) {
  if (!pin || !pinnable(row.k, row.id)) return <>{children}</>;
  const on = pin.pinned.has(row.id);
  const label = t(on ? "clearctx.pin.remove" : "clearctx.pin.add");
  return (
    <div data-pinnable={row.id} className="group relative">
      {children}
      <button
        type="button"
        aria-label={label}
        aria-pressed={on}
        title={label}
        onClick={() => pin.toggle(row.id, row.part)}
        className={cn("absolute -top-2 right-0 inline-flex size-6 items-center justify-center rounded-md border border-ac-line bg-ac-panel text-ac-muted hover:text-ac-text focus-visible:opacity-100 group-hover:opacity-100 [&_svg]:size-3.5", on ? "text-ac-brand-text opacity-100" : "opacity-0")}
      >
        {on ? <PinOff /> : <Pin />}
      </button>
    </div>
  );
}
