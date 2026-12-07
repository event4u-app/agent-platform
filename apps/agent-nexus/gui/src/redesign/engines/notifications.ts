/**
 * The notification fire path (ported from the classic window's
 * syncNotifications): re-read the shared log, refresh the sheet + badge, and
 * deliver each event newer than the last one delivered to up to three sinks —
 * the desktop pet, an OS desktop notification, and an in-window toast as the
 * fallback when the desktop can't show it. Events from before the window
 * opened are never delivered (they still list in the sheet).
 */

import { useCallback, useEffect, useRef } from "react";
import { getNoticeMutes, getOsNotify, getQuietHours, installSessionHooks, listNotifications, petDeliver, setNoticeMutes } from "../../ipc.js";
import { inQuietHours, parseQuietHours } from "../../quiet-hours.js";
import {
  onNotificationClick,
  sendDesktopNotification,
  showAppWindow,
  type AppNotification,
  type NotificationKind,
} from "../../notifications.js";
import { isNoticeMuted, type NoticeCategory } from "../../notice-category.js";
import { bubbleAction, decidePetRouting, type PetTier } from "../../pet/model.js";
import { getMutedNotices, setMutedNotices, getNotifLastRead, getPetEnabled, getPetReactKinds, getPetTier, getSessionMonitoring } from "../../settings-store.js";
import { noticeFromNotification } from "../../vm/build.js";
import { useAS, type Toast } from "../../vm/store.js";
import { onSyncRequest } from "./bus.js";
import { localizeNotification } from "./notice-text.js";
import { pollTopic } from "../../v3/adapter/engine-notices.js";

/** While session monitoring is on, the log is re-read this often so a "Claude
 *  finished / is waiting" hook reaches the pet within seconds. */
export const SESSION_NOTIFY_POLL_MS = 5000;
/** At most this many fresh events are delivered per sync. */
export const MAX_DELIVER = 5;

export interface FireContext {
  petEnabled: boolean;
  petTier: PetTier;
  petKinds: NotificationKind[];
  muted: NoticeCategory[];
  /** The "Desktop notifications" master; off → the toast stands in. */
  osNotify: boolean;
  /** Inside quiet hours: nothing goes to the desktop, the toast stands in. */
  quiet?: boolean;
}

export interface FireSinks {
  pet(n: AppNotification): void;
  desktop(title: string, body: string): Promise<boolean>;
  toast(n: AppNotification): void;
}

const TOAST_TONE: Record<NotificationKind, NonNullable<Toast["tone"]>> = {
  success: "ok",
  error: "alert",
  warning: "warn",
  info: "info",
};

/** Title plus message in the live language: the title alone ("Account
 *  switched") drops the detail. */
export function noticeText(n: AppNotification): string {
  const { title, message } = localizeNotification(n);
  return message ? `${title} — ${message}` : title;
}

export function toastFor(n: AppNotification): Omit<Toast, "id"> {
  return { text: noticeText(n), tone: TOAST_TONE[n.kind] };
}

/** Events newer than `since`, and the new high-water mark. */
export function freshSince(list: readonly AppNotification[], since: number): { fresh: AppNotification[]; since: number } {
  const fresh = list.filter((n) => n.ts > since);
  return { fresh, since: fresh.length ? Math.max(since, ...fresh.map((n) => n.ts)) : since };
}

/** Deliver fresh events. The pet is gated by its OWN per-kind set (not the
 *  desktop mutes); in tier "pet-only" it replaces desktop + toast for the
 *  events it handles. Events the daemon already showed, and muted alert types,
 *  skip desktop + toast. */
export async function deliver(fresh: readonly AppNotification[], ctx: FireContext, sinks: FireSinks): Promise<void> {
  for (const n of fresh.slice(0, MAX_DELIVER)) {
    const routing = decidePetRouting({
      petEnabled: ctx.petEnabled,
      tier: ctx.petTier,
      petKinds: ctx.petKinds,
      kind: n.kind,
      osNotified: !!n.osNotified,
    });
    if (routing.toPet) sinks.pet(n);
    if (n.osNotified || isNoticeMuted(n, ctx.muted)) continue;
    if (routing.suppressDesktopAndToast) continue;
    const shown = ctx.osNotify && !ctx.quiet ? await sinks.desktop(...desktopText(n)) : false;
    if (!shown) sinks.toast(n);
  }
}

/** Desktop notification title and body in the live language. */
function desktopText(n: AppNotification): [string, string] {
  const { title, message } = localizeNotification(n);
  return [title, message];
}

/** Whether `now` (local time) is inside the quiet-hours window (`HH:MM-HH:MM`). */
export function quietNow(window: string | null, now: Date): boolean {
  return inQuietHours(parseQuietHours(window), now);
}

async function readFireContext(): Promise<FireContext> {
  // Unreadable → not quiet: the window is the user's opt-in, and a failed read
  // must not silently swallow every desktop notice.
  const window = await getQuietHours().catch(() => null);
  return {
    petEnabled: getPetEnabled(),
    petTier: getPetTier(),
    petKinds: getPetReactKinds(),
    muted: getMutedNotices(),
    osNotify: await getOsNotify().catch(() => false),
    quiet: quietNow(window, new Date()),
  };
}

export function useNotificationEngine(): void {
  const s = useAS();
  const sRef = useRef(s);
  sRef.current = s;
  const sinceRef = useRef(Date.now());
  const running = useRef<Promise<void> | null>(null);

  const sync = useCallback(async () => {
    // One sync at a time; a request during a run waits for it, then re-reads.
    while (running.current) await running.current;
    const run = (async () => {
      const list = await listNotifications().catch(() => null);
      if (!list) return;
      const muted = getMutedNotices();
      const lastRead = getNotifLastRead();
      sRef.current.update({ notices: list.filter((n) => !isNoticeMuted(n, muted)).map((n) => noticeFromNotification(n, lastRead)) });
      const { fresh, since } = freshSince(list, sinceRef.current);
      sinceRef.current = since;
      if (fresh.length === 0) return;
      await deliver(fresh, await readFireContext(), {
        pet: (n) => void petDeliver(n.kind, noticeText(n), bubbleAction(n.title, n.message)),
        desktop: sendDesktopNotification,
        toast: (n) => sRef.current.toast(toastFor(n)),
      });
    })();
    running.current = run;
    try {
      await run;
    } finally {
      running.current = null;
    }
  }, []);

  // Every store load re-read the log; deliver what it brought.
  useEffect(() => {
    void sync();
  }, [s.accounts, sync]);

  useEffect(() => onSyncRequest(() => void sync()), [sync]);

  // The daemon keeps muted alert types off the desktop from the CLI's copy:
  // once stored there it wins; until then the app hands over its own (which
  // also carries a set made before the daemon honoured mutes).
  useEffect(() => {
    void getNoticeMutes()
      .then((cli) => (cli.set ? setMutedNotices(cli.muted) : setNoticeMutes(getMutedNotices())))
      .catch(() => {});
  }, []);

  // Session monitoring: re-ensure the hooks once (a profile created since gets
  // them too — install is idempotent), then poll fast while it stays on.
  useEffect(() => {
    if (getSessionMonitoring()) void installSessionHooks().catch(() => {});
    // A hook event writes the log (views-that-are-told 2.3): a sessions or needs notice reads it at
    // once; with the watch held the timer runs once a minute.
    return pollTopic({ topics: ["needs", "sessions"], fastMs: SESSION_NOTIFY_POLL_MS, tick: () => (getSessionMonitoring() ? sync() : undefined) });
  }, [sync]);

  // A clicked desktop notification brings the window up on the notifications sheet.
  useEffect(() => {
    let unlisten: (() => void) | null = null;
    let gone = false;
    void onNotificationClick(() => {
      void showAppWindow();
      sRef.current.open({ kind: "notifications" });
    }).then((fn) => {
      if (gone) fn();
      else unlisten = fn;
    });
    return () => {
      gone = true;
      unlisten?.();
    };
  }, []);
}
