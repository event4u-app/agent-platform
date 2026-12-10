/**
 * The machine holding agent starts while it is short on room (road-to-a-spawn-the-machine-can-carry,
 * Phase 3): the reason in words, the pressure chip, the tray line and the Settings switch. The data is
 * `capacity status --json`; a CLI that does not know it shows nothing of this.
 */

import { useEffect, useState } from "react";

import * as ipc from "../ipc.js";
import { t, tp, type TKey } from "../i18n/index.js";
import { cn } from "../lib/utils.js";
import { Switch } from "../ui/Switch.js";
import { Group, Row } from "./settings.js";

export const CAPACITY_POLL_MS = 5000;

const REASONS: Record<string, TKey> = {
  "memory-low": "capacity.reason.memory-low",
  "memory-pressure": "capacity.reason.memory-pressure",
  "mac-pressure-warn": "capacity.reason.mac-pressure-warn",
  "load-high": "capacity.reason.load-high",
  "cpu-pressure": "capacity.reason.cpu-pressure",
  "mac-pressure-critical": "capacity.reason.mac-pressure-critical",
  "hold-pending": "capacity.reason.hold-pending",
  "cgroup-memory": "capacity.reason.cgroup-memory",
  stale: "capacity.reason.stale",
  "no-reading": "capacity.reason.no-reading",
  interrupted: "capacity.reason.interrupted",
  "task-unread": "capacity.reason.task-unread",
};

/** A stable reason code in the person's language; any code the window does not know reads as the generic wait. Pure. */
export function waitReasonText(code: string | undefined | null): string {
  return t(code && Object.hasOwn(REASONS, code) ? REASONS[code]! : "capacity.reason.other");
}

/** The machine's verdict, read now and every few seconds; null before the first read and when the CLI cannot answer. */
export function useCapacityStatus(read: typeof ipc.capacityStatus = ipc.capacityStatus, pollMs = CAPACITY_POLL_MS): ipc.CapacityStatusJson | null {
  const [status, setStatus] = useState<ipc.CapacityStatusJson | null>(null);
  useEffect(() => {
    let gone = false;
    const tick = () =>
      read().then(
        (s) => !gone && setStatus(s),
        () => !gone && setStatus(null),
      );
    void tick();
    const id = setInterval(tick, pollMs);
    return () => {
      gone = true;
      clearInterval(id);
    };
  }, [read, pollMs]);
  return status;
}

const waitingText = (n: number) => (n > 0 ? tp("capacity.chip.waiting", n) : null);

/** A small chip in the session list: only while the machine holds (verdict hold). With the hold setting off it reads as a readout. */
export function PressureChip({ status, className }: { status: ipc.CapacityStatusJson | null; className?: string }) {
  if (!status || status.verdict !== "hold") return null;
  const shadow = !status.hold;
  const reason = waitReasonText(status.reason);
  const waiting = waitingText(status.waiting);
  return (
    <span
      role="status"
      data-shadow={shadow ? "true" : "false"}
      aria-label={t(shadow ? "capacity.chip.ariaReadout" : "capacity.chip.aria", { reason })}
      title={reason}
      className={cn("inline-flex shrink-0 items-center gap-1.5 rounded-md border px-1.5 py-0.5 text-[11px]", shadow ? "border-ac-line text-ac-muted" : "border-ac-warn-line text-ac-warn-text", className)}
    >
      <span aria-hidden className={cn("size-1.5 rounded-full", shadow ? "bg-ac-faint" : "bg-ac-warn")} />
      {t(shadow ? "capacity.chip.readout" : "capacity.chip.busy")}
      {waiting ? <span className="tabular-nums">· {waiting}</span> : null}
    </span>
  );
}

/** The tray's line: shown while the machine holds or while anything waits. */
export function PressureLine({ status }: { status: ipc.CapacityStatusJson | null }) {
  if (!status || (status.verdict !== "hold" && !(status.waiting > 0))) return null;
  const reason = waitReasonText(status.reason);
  const shadow = !status.hold;
  const waiting = waitingText(status.waiting);
  return (
    <p role="status" title={reason} className={cn("flex items-center gap-1.5 border-b border-ac-line px-3 py-1.5 text-[11px]", shadow ? "text-ac-muted" : "text-ac-warn-text")}>
      <span aria-hidden className={cn("size-1.5 rounded-full", shadow ? "bg-ac-faint" : "bg-ac-warn")} />
      {status.verdict === "hold" ? t(shadow ? "capacity.chip.readout" : "capacity.chip.busy") : null}
      {status.verdict === "hold" && waiting ? " · " : null}
      {waiting}
    </p>
  );
}

/** Settings › Advanced: "Hold agent starts while the machine is short" (default off, `capacity hold on|off`). Nothing where the CLI lacks it. */
export function CapacitySetting({ read = ipc.capacityStatus, set = ipc.setCapacityHold }: { read?: typeof ipc.capacityStatus; set?: typeof ipc.setCapacityHold }) {
  const [hold, setHold] = useState<boolean | null>(null);
  useEffect(() => {
    let gone = false;
    read().then(
      (s) => !gone && setHold(s.hold),
      () => !gone && setHold(null),
    );
    return () => void (gone = true);
  }, [read]);
  if (hold === null) return null;
  return (
    <Group title={t("capacity.setting.group")}>
      <div className="rounded-[10px] border border-ac-line bg-ac-panel px-4">
        <Row title={t("capacity.setting.title")} detail={t("capacity.setting.detail")}>
          <Switch
            checked={hold}
            label={t("capacity.setting.title")}
            onChange={(next) =>
              void set(next).then(
                (r) => setHold(r.hold),
                () => {},
              )
            }
          />
        </Row>
      </div>
    </Group>
  );
}
