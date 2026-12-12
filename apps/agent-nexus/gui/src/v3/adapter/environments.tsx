/**
 * The window's one environment reading (road-to-environments-started-from-nexus 2.1, 2.4, 2.6): one provider polls
 * `environment status --json` and every place that shows an environment (the Environments page, the project, the
 * tree, the session's status bar) reads it from here, so the window asks once and never keeps an answer longer than
 * the next reading. Actions go through ipc.ts's `environment*` calls and read status again after each. Warnings
 * become Nexus notices, each once per environment, clock and deadline; a lifetime warning carries the one-step
 * extend.
 */

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";

import * as ipc from "../../ipc.js";
import { t, type TKey } from "../../i18n/index.js";
import { EXTEND_STEP, followNexusLanguage, freshWarnings, viewOf, type EnvironmentView, type StatusWarning } from "../../environment-bridge.js";

/** How often the window reads status while Agent Environment answers. */
export const POLL_MS = 30_000;
/** How often while it is absent, too old or not answering: an install shows up within this long. */
export const QUIET_POLL_MS = 5 * 60_000;

export interface EnvironmentsIo {
  status(o: { surface?: ipc.EnvironmentSurface }): Promise<ipc.EnvironmentAnswer>;
  start(id: string): Promise<ipc.EnvironmentAnswer>;
  stop(id: string): Promise<ipc.EnvironmentAnswer>;
  extend(id: string, by: string): Promise<ipc.EnvironmentAnswer>;
  park(id: string): Promise<ipc.EnvironmentAnswer>;
}

export const ENVIRONMENTS_IO: EnvironmentsIo = {
  status: (o) => ipc.environmentStatus(o),
  start: ipc.environmentStart,
  stop: ipc.environmentStop,
  extend: ipc.environmentExtend,
  park: ipc.environmentPark,
};

export interface EnvironmentNotice {
  tone: "warn" | "alert" | "ok";
  text: string;
  action?: { label: string; run: () => void };
}

export interface EnvironmentActions {
  open(url: string): void;
  copy(url: string): void;
  start(id: string): Promise<void>;
  stop(id: string): Promise<void>;
  extend(id: string): Promise<void>;
  /** `remove <env>`: parks it, its data stays. Removing the data is a person's act in a terminal (roadmap 2.3). */
  park(id: string): Promise<void>;
}

export interface EnvironmentsState {
  view: EnvironmentView;
  /** When the last answer came: the clock the views count time left from. */
  now: Date;
  /** The environments an action of this window is under way for. */
  busy: ReadonlySet<string>;
  refresh(): Promise<void>;
  actions: EnvironmentActions;
}

const NOOP_ACTIONS: EnvironmentActions = { open: () => {}, copy: () => {}, start: async () => {}, stop: async () => {}, extend: async () => {}, park: async () => {} };
const OUTSIDE: EnvironmentsState = { view: { kind: "loading" }, now: new Date(0), busy: new Set(), refresh: async () => {}, actions: NOOP_ACTIONS };

const Ctx = createContext<EnvironmentsState>(OUTSIDE);

/** The window's environment reading; outside a provider: loading, and every action does nothing. */
export function useEnvironments(): EnvironmentsState {
  return useContext(Ctx);
}

const NOTICE_KEYS: Record<StatusWarning["clock"], TKey> = {
  lifetime: "environments.notice.lifetime",
  retention: "environments.notice.retention",
  share: "environments.notice.share",
};

function shown(): boolean {
  try {
    return document.visibilityState === "visible";
  } catch {
    return false;
  }
}

export function EnvironmentsProvider({
  io = ENVIRONMENTS_IO,
  toast,
  openUrl,
  visible = shown,
  children,
}: {
  io?: EnvironmentsIo;
  toast: (n: EnvironmentNotice) => void;
  openUrl: (url: string) => void;
  /** Whether the window is shown: only then does it name itself as a surface, so the product's own desktop
   *  notice still reaches a person whose Nexus window is hidden (AE contract § Warnings). */
  visible?: () => boolean;
  children?: ReactNode;
}) {
  const [view, setView] = useState<EnvironmentView>({ kind: "loading" });
  const [now, setNow] = useState(() => new Date());
  const [busy, setBusy] = useState<ReadonlySet<string>>(new Set());
  const seen = useRef(new Set<string>());
  const live = useRef(true);
  const extendRef = useRef<(id: string) => Promise<void>>(async () => {});
  /** The number of the newest reading asked for: an older answer that arrives after it is dropped. */
  const asked = useRef(0);
  /** The environments an action is under way for, read synchronously: a second click never sends a second call. */
  const inFlight = useRef(new Set<string>());
  // The window's callbacks may be new on every render; the reading must not start again because of that.
  const toastRef = useRef(toast);
  toastRef.current = toast;
  const visibleRef = useRef(visible);
  visibleRef.current = visible;
  const openRef = useRef(openUrl);
  openRef.current = openUrl;
  const say = useCallback((n: EnvironmentNotice) => toastRef.current(n), []);

  useEffect(() => followNexusLanguage(), []);

  const refresh = useCallback(async () => {
    const mine = ++asked.current;
    const shownNow = visibleRef.current();
    const answer = await io.status(shownNow ? { surface: "nexus" } : {});
    if (!live.current || mine !== asked.current) return;
    const next = viewOf(answer);
    setView(next);
    setNow(new Date());
    // A hidden window shows no notice and keeps the warning for when it is shown; meanwhile it does not name itself
    // as a surface, so the product's own desktop notice reaches the person.
    if (next.kind !== "ok" || !shownNow) return;
    for (const w of freshWarnings(next.warnings, seen.current)) {
      say({
        tone: "warn",
        text: t(NOTICE_KEYS[w.clock], { env: w.env, minutes: w.minutes }),
        ...(w.clock === "lifetime" ? { action: { label: t("environments.notice.extend"), run: () => void extendRef.current(w.env) } } : {}),
      });
    }
  }, [io, say]);

  const run = useCallback(
    async (id: string, call: () => Promise<ipc.EnvironmentAnswer>) => {
      if (inFlight.current.has(id)) return;
      inFlight.current.add(id);
      setBusy((b) => new Set(b).add(id));
      try {
        const a = await call();
        if (!a.ok) say({ tone: "alert", text: t("environments.error.action", { message: a.message || a.reason }) });
      } finally {
        inFlight.current.delete(id);
        if (live.current)
          setBusy((b) => {
            const n = new Set(b);
            n.delete(id);
            return n;
          });
        await refresh();
      }
    },
    [refresh, say],
  );

  const actions = useMemo<EnvironmentActions>(
    () => ({
      open: (url) => openRef.current(url),
      copy: (url) => void navigator.clipboard?.writeText(url).then(() => say({ tone: "ok", text: t("environments.copied") }), () => {}),
      start: (id) => run(id, () => io.start(id)),
      stop: (id) => run(id, () => io.stop(id)),
      extend: (id) => run(id, () => io.extend(id, EXTEND_STEP)),
      park: (id) => run(id, () => io.park(id)),
    }),
    [io, run, say],
  );
  extendRef.current = actions.extend;

  // One reading at a time: the next is timed from the end of the last, slower while the product does not answer.
  const quiet = view.kind === "absent" || view.kind === "lacking" || view.kind === "unavailable";
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  useEffect(() => {
    void refresh();
  }, [refresh]);
  useEffect(() => {
    const id = setTimeout(() => void refresh(), quiet ? QUIET_POLL_MS : POLL_MS);
    return () => clearTimeout(id);
  }, [now, quiet, refresh]);

  const state = useMemo<EnvironmentsState>(() => ({ view, now, busy, refresh, actions }), [view, now, busy, refresh, actions]);
  return <Ctx.Provider value={state}>{children}</Ctx.Provider>;
}
