/** The web button's data and actions in the main window (road-to-a-browser-that-opens-as-the-account
 *  Phase 4): seats from `browser list --json`, opening through `browser open`, the
 *  seat sheet through `browser link` / `browser new-folder`. */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import * as ipc from "../../ipc.js";
import type { BrowserListJson } from "../../ipc.js";
import type { ProviderId } from "../../transforms.js";
import { splitAccountId } from "../../vm/actions.js";
import type { Overlay, Toast } from "../../vm/store.js";
import type { Account } from "../../vm/types.js";
import { BrowserSeatSheet, clickAction, seatStateOf, WEB_ACTIONS, type SeatPick, type WebAction, type WebSeats } from "../web-seat.js";
import { AgentSeatSection } from "../agent-seat.js";
import { t } from "../../i18n/index.js";
import { openSignIn } from "./actions.js";

export interface WebSeatIpc {
  browserList(): Promise<BrowserListJson>;
  browserOpen(provider: ProviderId, name: string, opts?: { url?: string; usage?: boolean; newWindow?: boolean }): Promise<void>;
  browserLink(provider: ProviderId, name: string, browser: string, profileDirectory: string): Promise<void>;
  browserNewFolder(provider: ProviderId, name: string, browser: string | null, replace: boolean): Promise<void>;
}

const failed = (e: unknown) => (e instanceof Error ? e.message : String(e)).replace(/^agent-nexus:\s*/, "").trim();

/** The context value the web buttons read, and the list the sheet shows. */
export function useWebSeats(deps: { open: (o: Overlay) => void; toast: (t: Omit<Toast, "id">) => void; ipc?: WebSeatIpc }): { seats: WebSeats; list: BrowserListJson | null; reload: () => void } {
  const io = deps.ipc ?? (ipc as unknown as WebSeatIpc);
  const [list, setList] = useState<BrowserListJson | null>(null);
  const [absent, setAbsent] = useState(false);
  const ref = useRef(deps);
  ref.current = deps;
  const reload = useCallback(() => {
    io.browserList().then(setList, (e: unknown) => setAbsent(e instanceof ipc.CliLacksCommand));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(reload, [reload]);
  const seats = useMemo<WebSeats>(() => {
    const names = (id: string) => list?.browsers.find((b) => b.id === id)?.name ?? id;
    return {
      ...(absent ? { absent: true } : {}),
      seatOf: (key) => {
        if (!list) return undefined;
        const [provider, name] = splitAccountId(key);
        return seatStateOf(list.seats.find((r) => r.provider === provider && r.name === name), names) ?? { kind: "none" };
      },
      act: (key, action) => {
        // Without `browser` there is nothing to open or link: the button is inert, wherever it was.
        if (absent && action !== "sign-in") return;
        const d = ref.current;
        const [provider, name] = splitAccountId(key);
        if (action === "sign-in") return openSignIn(key, d);
        if (action === "seat") {
          reload();
          return d.open({ kind: "browser-seat", accountId: key });
        }
        io.browserOpen(provider, name, { usage: action === "usage", newWindow: action === "new-window" }).catch((e: unknown) => d.toast({ tone: "alert", text: t("seatSlots.openFailed", { error: failed(e) }) }));
      },
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [list, absent, reload]);
  return { seats, list, reload };
}

/** Main side: the web action the tray sent, or null. Trusts nothing in the payload:
 *  the account must be one of the window's, the action one of the menu's. */
export function webRequest(accounts: readonly Pick<Account, "id">[], x: unknown): { accountId: string; action: WebAction } | null {
  if (!x || typeof x !== "object") return null;
  const { accountId, action } = x as Record<string, unknown>;
  if (typeof accountId !== "string" || !accounts.some((a) => a.id === accountId)) return null;
  const a = WEB_ACTIONS.find((w) => w === action);
  return a ? { accountId, action: a } : null;
}

/** The tray's web button, in the main window: validated, then the same action as this window's
 *  button. The tray cannot read seats, so an open with nothing to open becomes the sheet here. */
export function trayWeb(seats: WebSeats, accounts: readonly Pick<Account, "id">[], payload: unknown, showWindow: () => void = () => void ipc.showWindow().catch(() => {})): void {
  const req = webRequest(accounts, payload);
  if (!req) return;
  if (seats.absent && req.action !== "sign-in") return;
  const action = req.action === "sign-in" || req.action === "seat" ? req.action : clickAction(seats.seatOf(req.accountId)) === "seat" ? "seat" : req.action;
  if (action === "seat" || action === "sign-in") showWindow();
  seats.act(req.accountId, action);
}

/** The "Browser for this account" sheet on the window's data. */
export function BrowserSeatHost({ account, list, reload, close, toast, ipc: given }: { account: Account; list: BrowserListJson | null; reload: () => void; close: () => void; toast: (t: Omit<Toast, "id">) => void; ipc?: WebSeatIpc }) {
  const io = given ?? (ipc as unknown as WebSeatIpc);
  const [error, setError] = useState<string | null>(null);
  const pick = (p: SeatPick, replace: boolean) => {
    setError(null);
    const done = p.kind === "linked" ? io.browserLink(account.tool as ProviderId, account.name, p.browser, p.directory) : io.browserNewFolder(account.tool as ProviderId, account.name, p.browser, replace);
    done.then(
      () => {
        reload();
        toast({ tone: "ok", text: t("seatSlots.opensIn", { account: account.name, browser: list?.browsers.find((b) => b.id === p.browser)?.name ?? p.browser }) });
      },
      (e: unknown) => setError(failed(e)),
    );
  };
  return <BrowserSeatSheet a={{ key: account.id, tool: account.tool, name: account.name, identity: account.identity }} color={account.color} list={list} error={error} onPick={pick} onClose={close} extra={<AgentSeatSection provider={account.tool as ProviderId} name={account.name} toast={toast} />} />;
}
