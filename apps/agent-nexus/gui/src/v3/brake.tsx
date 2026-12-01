/**
 * The protection brake in the window (owner, 2026-12-01): no popup — a quiet bar
 * above a paused session's input says why it waits and offers the one way on,
 * moving it to another account. The move sheet belongs to the window; the bar
 * lives in a chat or terminal view, so the window registers how to open it.
 */
import { CirclePause } from "lucide-react";
import { Button } from "../ui/Button.js";
import { t } from "../i18n/index.js";
import type { SessionRow } from "../transforms.js";
import { duration } from "./kit.js";

let opener: ((sessionKey: string) => void) | null = null;

/** The window: how a bar opens the move sheet for one session; null when it unmounts. */
export function setMoveOpener(fn: ((sessionKey: string) => void) | null): void {
  opener = fn;
}

/** Opens the move sheet for `sessionKey`; false when no window listens. */
export function requestMove(sessionKey: string): boolean {
  if (!opener) return false;
  opener(sessionKey);
  return true;
}

export type Brake = NonNullable<SessionRow["brake"]>;

export function BrakeBar({ sessionKey, brake, nowMs = Date.now() }: { sessionKey: string; brake: Brake; nowMs?: number }) {
  const left = brake.resetsAt ? Date.parse(brake.resetsAt) - nowMs : NaN;
  return (
    <div role="status" className="flex items-center gap-3 border-t border-ac-line bg-ac-warn-tint px-4 py-2.5 text-[12.5px]">
      <CirclePause className="size-4 shrink-0 text-ac-warn" aria-hidden="true" />
      <div className="min-w-0 flex-1">
        <div className="text-ac-text">
          {t("dialogs.brake.text", { account: brake.account, pct: brake.pct, window: brake.window })}
          {Number.isFinite(left) && left > 0 ? ` ${t("dialogs.brake.resets", { resetsIn: duration(left) })}` : ""}
        </div>
        <div className="text-[11.5px] text-ac-muted">{t("dialogs.brake.hint")}</div>
      </div>
      <Button variant="primary" size="sm" onClick={() => requestMove(sessionKey)}>
        {t("dialogs.brake.move")}
      </Button>
    </div>
  );
}
