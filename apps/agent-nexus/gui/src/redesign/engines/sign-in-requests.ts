/**
 * Sign-ins handed over by `agent-nexus login` in a plain terminal (owner,
 * 2026-12-01): the window polls for open requests, brings itself to the front
 * and opens the account's sign-in dialog, which starts the sign-in in the
 * app's own window and reports the outcome back to the waiting `login`.
 */

import { useEffect, useRef } from "react";
import { finishSignInRequest, takeSignInRequests, type SignInRequestRow } from "../../ipc.js";
import { useAS } from "../../vm/store.js";
import type { Account } from "../../vm/types.js";
import { openMainWindow } from "../tray/bridge.js";

export const SIGN_IN_POLL_MS = 3000;

/** What to do with one taken request: open the account's dialog, or report it unknown. */
export function routeSignInRequest(r: SignInRequestRow, accounts: readonly Pick<Account, "id">[]): { open: string } | { unknown: true } {
  const accountId = `${r.provider}:${r.name}`;
  return accounts.some((a) => a.id === accountId) ? { open: accountId } : { unknown: true };
}

export function useSignInRequests(pollMs: number = SIGN_IN_POLL_MS): void {
  const s = useAS();
  const sRef = useRef(s);
  sRef.current = s;
  useEffect(() => {
    let busy = false;
    const tick = async () => {
      // Not before the first read: the account list decides whether a request names a known account.
      if (busy || !sRef.current.loaded) return;
      busy = true;
      try {
        for (const r of await takeSignInRequests()) {
          const route = routeSignInRequest(r, sRef.current.accounts);
          if ("unknown" in route) {
            await finishSignInRequest(r.id, "error").catch(() => {});
            continue;
          }
          await openMainWindow();
          sRef.current.open({ kind: "reauth", accountId: route.open, requestId: r.id });
        }
      } catch {
        /* no CLI yet, or a CLI without the command: try again next tick */
      } finally {
        busy = false;
      }
    };
    void tick();
    const id = setInterval(() => void tick(), pollMs);
    return () => clearInterval(id);
  }, [pollMs]);
}
