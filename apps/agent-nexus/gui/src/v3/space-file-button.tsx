/** File in Space on a chat message (road-to-a-memory-that-travels-with-its-owner 3.3): a small control beside Pin
 *  that shows on hover or focus and opens the capture form with the message's text. */

import { BookMarked } from "lucide-react";

import { t } from "../i18n/index.js";

export function FileInSpaceButton({ onClick }: { onClick: () => void }) {
  const label = t("space.file.action");
  return (
    <button type="button" aria-label={label} title={label} onClick={onClick} className="absolute -top-2 right-7 inline-flex size-6 items-center justify-center rounded-md border border-ac-line bg-ac-panel text-ac-muted opacity-0 hover:text-ac-text focus-visible:opacity-100 group-hover:opacity-100 [&_svg]:size-3.5">
      <BookMarked />
    </button>
  );
}
