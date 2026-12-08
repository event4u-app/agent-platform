/**
 * "Agent's browser" (road-to-a-browser-the-agent-enters-by-its-own-door 2.4): the agent's own
 * browser folder inside the "Browser for this account" sheet. Folder state, the sites the
 * agent may use each with a read/act switch, "Open to sign in" and a remove that asks first.
 * Built from the seat section's own rows and group (`SeatRow`, `SeatGroup`) and the shared
 * `Switch`, so it cannot drift from the section above it.
 *
 * Acting on signed-in sites waits for the owner's decision (`actAllowed` is false): the act
 * switch is shown but disabled with the reason, and the window never sends `--act`.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import * as ipc from "../ipc.js";
import type { AgentSeatJson } from "../ipc.js";
import type { ProviderId } from "../transforms.js";
import { t } from "../i18n/index.js";
import type { Toast } from "../vm/store.js";
import { Button } from "../ui/Button.js";
import { TextInput } from "../ui/TextInput.js";
import { Switch } from "../ui/Switch.js";
import { SeatGroup, SeatRow } from "./web-seat.js";

export interface AgentSeatIpc {
  agentSeatShow(provider: ProviderId, name: string): Promise<AgentSeatJson>;
  agentSeatNew(provider: ProviderId, name: string): Promise<void>;
  agentSeatOpen(provider: ProviderId, name: string, url?: string): Promise<void>;
  agentSeatOriginAdd(provider: ProviderId, name: string, origin: string): Promise<void>;
  agentSeatOriginRm(provider: ProviderId, name: string, origin: string): Promise<void>;
  agentSeatRemove(provider: ProviderId, name: string): Promise<void>;
}

const onWindows = () => typeof navigator !== "undefined" && /\bWindows\b/.test(navigator.userAgent);

const KNOWN_PROBLEMS = new Set([
  "agent-seat-none", "record-malformed", "path-absolute", "path-escapes", "path-not-fixed", "origin-refused", "act-refused",
  "browser-not-isolatable", "browser-missing", "brand-mismatch", "agent-folder-missing", "agent-folder-symlink",
  "user-seat-folder", "native-profile", "lock-malformed", "lock-stale",
]);
const problemText = (code: string) => (KNOWN_PROBLEMS.has(code) ? t(`agentSeat.problem.${code}` as "agentSeat.problem.unknown") : t("agentSeat.problem.unknown"));

function since(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString();
}

export function AgentSeatSection({
  provider,
  name,
  io: given,
  toast,
}: {
  provider: ProviderId;
  name: string;
  io?: AgentSeatIpc;
  toast: (t: Omit<Toast, "id">) => void;
}) {
  const io = given ?? (ipc as unknown as AgentSeatIpc);
  const [data, setData] = useState<AgentSeatJson | null>(null);
  const [absent, setAbsent] = useState(false);
  const [origin, setOrigin] = useState("");
  const [arm, setArm] = useState(false);
  const ioRef = useRef(io);
  ioRef.current = io;

  const load = useCallback(() => {
    ioRef.current.agentSeatShow(provider, name).then(setData, (e: unknown) => setAbsent(e instanceof ipc.CliLacksCommand));
  }, [provider, name]);
  useEffect(load, [load]);

  if (absent) return null;
  const run = (job: Promise<void>, ok?: string) =>
    job.then(
      () => {
        if (ok) toast({ tone: "ok", text: ok });
        load();
      },
      () => toast({ tone: "alert", text: t("agentSeat.toast.failed") }),
    );

  const title = t("agentSeat.title");
  if (!data) {
    return (
      <SeatGroup label={title}>
        <SeatRow title={t("agentSeat.loading")} />
      </SeatGroup>
    );
  }
  const seat = data.seat;
  const damaged = !seat && data.recordExists === true;
  const removeRow = (
    <SeatRow
      title={t("agentSeat.remove")}
      detail={arm ? t("agentSeat.removeAsk") : undefined}
      danger={arm}
      trailing={
        <Button
          size="sm"
          variant="danger"
          onClick={() => {
            if (!arm) return setArm(true);
            setArm(false);
            void run(io.agentSeatRemove(provider, name), t("agentSeat.toast.removed"));
          }}
        >
          {t("agentSeat.remove")}
        </Button>
      }
    />
  );
  return (
    <SeatGroup label={title}>
      <p className="px-2 pb-1 text-[11px] text-ac-muted">{t("agentSeat.intro")}</p>
      {damaged ? (
        <SeatRow title={t("agentSeat.invalid")} detail={t("agentSeat.invalidHint")} danger />
      ) : !seat ? (
        <SeatRow
          title={t("agentSeat.none")}
          trailing={
            <Button size="sm" variant="secondary" onClick={() => void run(io.agentSeatNew(provider, name), t("agentSeat.toast.created"))}>
              {t("agentSeat.create")}
            </Button>
          }
        />
      ) : (
        <SeatRow
          title={t("agentSeat.folder")}
          detail={t(data.folderExists ? "agentSeat.folderExists" : "agentSeat.folderMissing", { path: data.folder })}
          danger={!data.folderExists}
        />
      )}
      {data.problems.map((p) => (
        <SeatRow key={p.code} title={t("agentSeat.problem")} detail={<span title={p.message}>{problemText(p.code)}</span>} danger />
      ))}
      {data.lock && (
        <SeatRow
          title={t("agentSeat.lockTitle")}
          detail={t("agentSeat.lockHeld", { session: data.lock.session, pid: String(data.lock.pid), since: since(data.lock.startedAt) })}
        />
      )}
      {seat && (
        <>
          <div className="px-2 pt-1 text-[11px] font-semibold text-ac-soft">{t("agentSeat.origins")}</div>
          {seat.origins.length === 0 && <SeatRow title={t("agentSeat.originsEmpty")} />}
          {seat.origins.map((o) => (
            <SeatRow
              key={o.origin}
              title={o.origin}
              detail={t(o.mode === "act" ? "agentSeat.mode.act" : "agentSeat.mode.read")}
              trailing={
                <>
                  <Switch checked={o.mode === "act"} disabled onChange={() => {}} label={t("agentSeat.modeSwitch", { origin: o.origin })} />
                  <Button size="sm" variant="ghost" aria-label={t("agentSeat.originRemoveLabel", { origin: o.origin })} onClick={() => void run(io.agentSeatOriginRm(provider, name, o.origin))}>
                    {t("agentSeat.originRemove")}
                  </Button>
                </>
              }
            />
          ))}
          {!data.actAllowed && <p className="px-2 pb-1 text-[11px] text-ac-info-text">{t("agentSeat.actWaits")}</p>}
          <SeatRow
            title={
              <TextInput
                className="w-full"
                mono
                value={origin}
                placeholder={t("agentSeat.originInput")}
                aria-label={t("agentSeat.originInput")}
                onChange={(e) => setOrigin(e.target.value)}
              />
            }
            trailing={
              <Button
                size="sm"
                variant="secondary"
                disabled={!origin.trim()}
                onClick={() => {
                  const o = origin.trim();
                  setOrigin("");
                  void run(io.agentSeatOriginAdd(provider, name, o));
                }}
              >
                {t("agentSeat.originAdd")}
              </Button>
            }
          />
          {onWindows() ? (
            <p className="px-2 pb-1 text-[11px] text-ac-muted">{t("agentSeat.windowsOpen")}</p>
          ) : (
            <SeatRow
              title={t("agentSeat.openSignIn")}
              detail={t("agentSeat.openHint")}
              trailing={
                <Button size="sm" variant="secondary" onClick={() => void run(io.agentSeatOpen(provider, name))}>
                  {t("agentSeat.openSignIn")}
                </Button>
              }
            />
          )}
          {removeRow}
        </>
      )}
      {damaged && removeRow}
    </SeatGroup>
  );
}
