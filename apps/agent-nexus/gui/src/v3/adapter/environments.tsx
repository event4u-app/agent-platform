/**
 * The window's one environment reading (road-to-environments-started-from-nexus 2.1, 2.4, 2.6): one provider polls
 * `environment status --json` and every place that shows an environment (the Environments page, the project, the
 * tree, the session's status bar) reads it from here, so the window asks once and never keeps an answer longer than
 * the next reading. Actions go through ipc.ts's `environment*` calls and read status again after each. Warnings
 * become Nexus notices, each once per environment, clock and deadline; a lifetime warning carries the one-step
 * extend. With the warning notices setting off (environment-notices.ts) the window no longer names itself as a surface,
 * so Agent Environment's own desktop notification reaches the person; until the product stops counting the window as
 * open (SURFACE_OPEN_MS after it last named itself), the window keeps showing them, since then neither would.
 */

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";

import { envKey, shareCredentialOf, type ShareCredential } from "@event4u/environment-ui";

import * as ipc from "../../ipc.js";
import { t, type TKey } from "../../i18n/index.js";
import type { EnvironmentRecord } from "@event4u/environment-ui";
import { EXTEND_STEP, followNexusLanguage, freshWarnings, viewOf, type EnvironmentView, type StatusWarning } from "../../environment-bridge.js";
import { heldStartOf, refusedCapacityOf } from "../../environment-capacity.js";
import { ENVIRONMENT_NOTICES, type NoticesStore } from "./environment-notices.js";
import { START_IO, type EnvironmentStartIo } from "./environment-start.js";

/** How often the window reads status while Agent Environment answers. */
export const POLL_MS = 30_000;
/** How often while it is absent, too old or not answering: an install shows up within this long. */
export const QUIET_POLL_MS = 5 * 60_000;
/** How long Agent Environment counts a surface as open after its last `status --surface` (its src/warnings.ts
 *  SURFACE_OPEN_MS, 3 minutes); while it does, it sends no desktop notice of its own. */
export const SURFACE_OPEN_MS = 3 * 60_000;

export interface EnvironmentsIo {
  status(o: { surface?: ipc.EnvironmentSurface }): Promise<ipc.EnvironmentAnswer>;
  start(id: string): Promise<ipc.EnvironmentAnswer>;
  stop(id: string): Promise<ipc.EnvironmentAnswer>;
  extend(id: string, by: string): Promise<ipc.EnvironmentAnswer>;
  park(id: string): Promise<ipc.EnvironmentAnswer>;
  /** The editor's calls (roadmap 2.3); absent: ipc.ts's. `setLifetime` is a new end time (`for`) or the retention after stop (`keep`). */
  setLifetime?(id: string, which: "for" | "keep", value: string): Promise<ipc.EnvironmentAnswer>;
  /** Keeps it running with no end, after the app's own dialog. */
  keepForever?(id: string): Promise<ipc.EnvironmentAnswer>;
  /** Shares it, or lengthens a share, after the app's own dialog with the product's facts. */
  share?(id: string, operation: "share" | "share-for", minutes: 15 | 30): Promise<ipc.EnvironmentAnswer>;
  unshare?(id: string): Promise<ipc.EnvironmentAnswer>;
  /** `status <env> --services`: the state per part and the values each switch takes (read when a card shows, never in
   *  the 30 s reading). Absent: the card shows the parts from the trees. */
  statusOne?(id: string): Promise<ipc.EnvironmentAnswer>;
  /** `switch <env> <name> <value>`. Absent: the card offers no switch. */
  switch?(id: string, name: string, value: string): Promise<ipc.EnvironmentAnswer>;
  /** `logs <env> [<service>] --tail n`. Absent: the card offers no logs. */
  logs?(id: string, tail: number, service?: string): Promise<ipc.EnvironmentAnswer>;
  /** `repair <env> <service>`: recreates one part whose link is broken. Absent: the card offers no repair. */
  repair?(id: string, service: string): Promise<ipc.EnvironmentAnswer>;
  /** The start dialog's calls (environment-start.tsx); absent: ipc.ts's. */
  plan?: EnvironmentStartIo["plan"];
  up?: EnvironmentStartIo["up"];
}

/**
 * An environment's key (`envKey`: the id, or `<machine>/<id>` on another machine; road-to-environments-wherever-they-run
 * 3.2) back into its id and machine. The window keys busy, credentials and acts by it, since one id may run on two machines.
 */
export function splitKey(key: string): { id: string; machine?: string } {
  const i = key.indexOf("/");
  return i < 0 ? { id: key } : { machine: key.slice(0, i), id: key.slice(i + 1) };
}

export const ENVIRONMENTS_IO: EnvironmentsIo = {
  status: (o) => ipc.environmentStatusAll(o),
  start: (k) => ipc.environmentStart(splitKey(k).id, splitKey(k).machine),
  stop: (k) => ipc.environmentStop(splitKey(k).id, splitKey(k).machine),
  extend: (k, by) => ipc.environmentExtend(splitKey(k).id, by, splitKey(k).machine),
  park: (k) => ipc.environmentPark(splitKey(k).id, splitKey(k).machine),
  setLifetime: (k, which, value) => ipc.environmentSetLifetime(splitKey(k).id, which, value, splitKey(k).machine),
  // The app's own dialogs act on this machine's environments only: the cards offer them for those (environment-cards.tsx).
  keepForever: ipc.environmentKeepForever,
  share: (id, operation, minutes) => ipc.environmentShare(id, operation, minutes),
  unshare: (k) => ipc.environmentUnshare(splitKey(k).id, splitKey(k).machine),
  statusOne: (k) => ipc.environmentStatusOne(splitKey(k).id, undefined, true, splitKey(k).machine),
  switch: (k, name, value) => ipc.environmentSwitch(splitKey(k).id, name, value as ipc.EnvironmentSwitchState, splitKey(k).machine),
  logs: (k, tail, service) => ipc.environmentLogs(splitKey(k).id, tail, service, splitKey(k).machine),
  repair: (k, service) => ipc.environmentRepair(splitKey(k).id, service, splitKey(k).machine),
  plan: START_IO.plan,
  up: START_IO.up,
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
  /** `lifetime --for <ISO until>`: a new end time. */
  setEnd(id: string, until: string): Promise<void>;
  /** `lifetime --keep <duration>`: how long it is kept after it stops. */
  setRetention(id: string, duration: string): Promise<void>;
  /** Keeps it running with no end, behind the app's own dialog. */
  keepForever(id: string): Promise<void>;
  /** Shares it for 15 or 30 minutes, behind the app's own dialog. */
  share(id: string, minutes: 15 | 30): Promise<void>;
  /** Keeps a running share 15 or 30 minutes longer, behind the app's own dialog. */
  lengthen(id: string, minutes: 15 | 30): Promise<void>;
  unshare(id: string): Promise<void>;
  /** Drops the credential a new share showed; it is never shown again. */
  dismissCredential(id: string): void;
  /** Set one switch; absent when the io cannot. A refusal becomes a notice. */
  setSwitch?(id: string, name: string, value: string): Promise<void>;
  /** Recreate one part whose link is broken; absent when the io cannot. A refusal becomes a notice. */
  repair?(id: string, service: string): Promise<void>;
  /** The newest log lines of the environment or one part; null when they could not be read (a notice said why). */
  logs?(id: string, service?: string): Promise<string | null>;
}

/** How many log lines the card asks for. */
export const LOG_TAIL = 200;

/** What `status <env> --services` adds to the shared record. */
export interface EnvironmentParts {
  services?: EnvironmentRecord["services"];
  switchValues?: EnvironmentRecord["switchValues"];
}

export interface EnvironmentsState {
  view: EnvironmentView;
  /** When the last answer came: the clock the views count time left from. */
  now: Date;
  /** The environments an action of this window is under way for. */
  busy: ReadonlySet<string>;
  /** The credential of a share this window just made, by environment: memory only, shown once. */
  credentials: Readonly<Record<string, ShareCredential>>;
  refresh(): Promise<void>;
  actions: EnvironmentActions;
  /** How many actions of an environment have ended: a card reads its parts again when its number moves. */
  acted: ReadonlyMap<string, number>;
  /** The parts of one environment (`status --services`); null when the product cannot answer or the io has none. */
  readParts?(id: string): Promise<EnvironmentParts | null>;
  /** What the start dialog calls. */
  startIo: EnvironmentStartIo;
}

const NOOP_ACTIONS: EnvironmentActions = { open: () => {}, copy: () => {}, start: async () => {}, stop: async () => {}, extend: async () => {}, park: async () => {}, setEnd: async () => {}, setRetention: async () => {}, keepForever: async () => {}, share: async () => {}, lengthen: async () => {}, unshare: async () => {}, dismissCredential: () => {} };
const OUTSIDE: EnvironmentsState = { view: { kind: "loading" }, now: new Date(0), busy: new Set(), credentials: {}, refresh: async () => {}, actions: NOOP_ACTIONS, acted: new Map(), startIo: START_IO };

const Ctx = createContext<EnvironmentsState>(OUTSIDE);

/** The window's environment reading; outside a provider: loading, and every action does nothing. */
export function useEnvironments(): EnvironmentsState {
  return useContext(Ctx);
}

function dropped(c: Readonly<Record<string, ShareCredential>>, id: string): Readonly<Record<string, ShareCredential>> {
  if (!(id in c)) return c;
  const { [id]: _gone, ...rest } = c;
  return rest;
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
  notices = ENVIRONMENT_NOTICES,
  children,
}: {
  io?: EnvironmentsIo;
  toast: (n: EnvironmentNotice) => void;
  openUrl: (url: string) => void;
  /** Whether the window is shown: only then does it name itself as a surface, so the product's own desktop
   *  notice still reaches a person whose Nexus window is hidden (AE contract § Warnings). */
  visible?: () => boolean;
  /** Whether warnings become notices; the first reading waits until it is known. */
  notices?: NoticesStore;
  children?: ReactNode;
}) {
  const [view, setView] = useState<EnvironmentView>({ kind: "loading" });
  const [now, setNow] = useState(() => new Date());
  const [busy, setBusy] = useState<ReadonlySet<string>>(new Set());
  const [credentials, setCredentials] = useState<Readonly<Record<string, ShareCredential>>>({});
  const [acted, setActed] = useState<ReadonlyMap<string, number>>(new Map());
  const seen = useRef(new Set<string>());
  const live = useRef(true);
  const extendRef = useRef<(id: string) => Promise<void>>(async () => {});
  /** The number of the newest reading asked for: an older answer that arrives after it is dropped. */
  const asked = useRef(0);
  /** When the window last named itself as a surface (Date.now() at the answer, at or after the product's record). */
  const namedAt = useRef<number | null>(null);
  /** The environments an action is under way for, read synchronously: a second click never sends a second call. */
  const inFlight = useRef(new Set<string>());
  // The window's callbacks may be new on every render; the reading must not start again because of that.
  const toastRef = useRef(toast);
  toastRef.current = toast;
  const visibleRef = useRef(visible);
  visibleRef.current = visible;
  const openRef = useRef(openUrl);
  openRef.current = openUrl;
  const noticesState = useSyncExternalStore(notices.subscribe, notices.get);
  const noticesRef = useRef(noticesState);
  noticesRef.current = noticesState;
  useEffect(() => notices.load(), [notices]);
  // The setting may change outside the window (`agent-nexus environment-notices off` in a terminal): read it again
  // whenever the window comes back to the front.
  useEffect(() => {
    const again = () => {
      if (visibleRef.current()) notices.reload();
    };
    document.addEventListener("visibilitychange", again);
    window.addEventListener("focus", again);
    return () => {
      document.removeEventListener("visibilitychange", again);
      window.removeEventListener("focus", again);
    };
  }, [notices]);
  const say = useCallback((n: EnvironmentNotice) => toastRef.current(n), []);

  useEffect(() => followNexusLanguage(), []);

  const refresh = useCallback(async () => {
    const mine = ++asked.current;
    // Off: the window does not name itself, so the product's own desktop notice reaches the person.
    const visibleNow = visibleRef.current();
    const naming = visibleNow && noticesRef.current !== "off";
    const answer = await io.status(naming ? { surface: "nexus" } : {});
    if (naming) namedAt.current = Date.now();
    if (!live.current || mine !== asked.current) return;
    const next = viewOf(answer);
    setView(next);
    setNow(new Date());
    // A credential outlives nothing: once the reading says an environment is not shared (or is gone), it goes.
    if (next.kind === "ok") {
      const shared = new Set(next.environments.filter((e) => e.bind.shared).map((e) => envKey(e)));
      setCredentials((c) => (Object.keys(c).every((id) => shared.has(id)) ? c : Object.fromEntries(Object.entries(c).filter(([id]) => shared.has(id)))));
    }
    // Shown when the product counted the window as open for this reading: it named itself now, or within
    // SURFACE_OPEN_MS before (switched off since). Otherwise the product's desktop notice went out, and the warning
    // stays unseen for when the window is shown and on again. A hidden window shows no notice either.
    const counted = naming || (namedAt.current !== null && Date.now() - namedAt.current < SURFACE_OPEN_MS);
    if (next.kind !== "ok" || !visibleNow || !counted) return;
    for (const w of freshWarnings(next.warnings, seen.current)) {
      say({
        tone: "warn",
        text: t(NOTICE_KEYS[w.clock], { env: w.env, minutes: w.minutes }),
        ...(w.clock === "lifetime" ? { action: { label: t("environments.notice.extend"), run: () => void extendRef.current(envKey({ id: w.env, machine: w.machine })) } } : {}),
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
        // A dialog the person did not confirm is their answer, not a failure. The app's own refusal (Windows, a busy
        // environment, a bad id) already speaks the window's language, so it is shown as it came.
        if (!a.ok && a.reason === "cancelled") return;
        if (!a.ok && a.reason === "refused" && a.message) say({ tone: "alert", text: a.message });
        else if (!a.ok) say({ tone: "alert", text: refusedCapacityOf(a) ?? t("environments.error.action", { message: a.message || a.reason }) });
        else {
          const held = heldStartOf(a);
          if (held) say({ tone: "ok", text: t("environments.capacity.startedAnyway", { reason: held }) });
        }
      } finally {
        inFlight.current.delete(id);
        if (live.current) {
          setBusy((b) => {
            const n = new Set(b);
            n.delete(id);
            return n;
          });
          setActed((m) => new Map(m).set(id, (m.get(id) ?? 0) + 1));
        }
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
      setEnd: (id, until) => run(id, () => (io.setLifetime ?? ENVIRONMENTS_IO.setLifetime!)(id, "for", until)),
      setRetention: (id, duration) => run(id, () => (io.setLifetime ?? ENVIRONMENTS_IO.setLifetime!)(id, "keep", duration)),
      keepForever: (id) => run(id, () => (io.keepForever ?? ENVIRONMENTS_IO.keepForever!)(id)),
      share: (id, minutes) =>
        run(id, async () => {
          const a = await (io.share ?? ENVIRONMENTS_IO.share!)(id, "share", minutes);
          // Only a new share carries a credential; it is kept here, in memory, until dismissed or unshared.
          const credential = a.ok ? shareCredentialOf(a.value) : null;
          if (credential && live.current) setCredentials((c) => ({ ...c, [id]: credential }));
          return a;
        }),
      lengthen: (id, minutes) => run(id, () => (io.share ?? ENVIRONMENTS_IO.share!)(id, "share-for", minutes)),
      unshare: (id) =>
        run(id, async () => {
          const a = await (io.unshare ?? ENVIRONMENTS_IO.unshare!)(id);
          if (a.ok && live.current) setCredentials((c) => dropped(c, id));
          return a;
        }),
      dismissCredential: (id) => setCredentials((c) => dropped(c, id)),
      ...(io.switch ? { setSwitch: (id: string, name: string, value: string) => run(id, () => io.switch!(id, name, value)) } : {}),
      ...(io.repair ? { repair: (id: string, service: string) => run(id, () => io.repair!(id, service)) } : {}),
      ...(io.logs
        ? {
            logs: async (id: string, service?: string) => {
              const a = await io.logs!(id, LOG_TAIL, service);
              if (!a.ok) {
                say({ tone: "alert", text: t("environments.error.action", { message: a.message || a.reason }) });
                return null;
              }
              return typeof a.value.logs === "string" ? a.value.logs : "";
            },
          }
        : {}),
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
  const known = noticesState !== "unknown";
  useEffect(() => {
    if (known) void refresh();
  }, [refresh, known]);
  useEffect(() => {
    // Until the setting is known the reading waits, the first one and every later one.
    if (!known) return;
    const id = setTimeout(() => void refresh(), quiet ? QUIET_POLL_MS : POLL_MS);
    return () => clearTimeout(id);
  }, [now, quiet, refresh, known]);

  const startIo = useMemo<EnvironmentStartIo>(() => ({ plan: io.plan ?? START_IO.plan, up: io.up ?? START_IO.up }), [io]);
  const readParts = useMemo<EnvironmentsState["readParts"]>(() => {
    const one = io.statusOne;
    if (!one) return undefined;
    return async (id) => {
      const a = await one(id);
      if (!a.ok) return null;
      const env = (a.value.environment ?? (Array.isArray(a.value.environments) ? a.value.environments[0] : null)) as EnvironmentParts | null;
      if (!env || typeof env !== "object") return null;
      return {
        ...(Array.isArray(env.services) ? { services: env.services } : {}),
        ...(env.switchValues && typeof env.switchValues === "object" ? { switchValues: env.switchValues } : {}),
      };
    };
  }, [io]);
  const state = useMemo<EnvironmentsState>(
    () => ({ view, now, busy, credentials, refresh, actions, acted, ...(readParts ? { readParts } : {}), startIo }),
    [view, now, busy, credentials, refresh, actions, acted, readParts, startIo],
  );
  return <Ctx.Provider value={state}>{children}</Ctx.Provider>;
}
