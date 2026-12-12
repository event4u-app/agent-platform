/** The v3 tray card on real data. The tray window may only run its read-only
 *  calls (src-tauri/cli-allowlist.json, window "tray"), so it reads the queue, the hosted
 *  sessions and the engine status and nothing else; every action opens or drives the main window; a Needs-you verb goes to its item there.
 *  The one exception is a running environment (roadmap 3.1): the tray reads its status and may copy its address,
 *  extend it by one step and stop it, the calls the allowlist gives the tray for that. */

import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";

import { LangKeyed } from "../../i18n/LangKeyed.js";
import * as ipc from "../../ipc.js";
import { useCapacityStatus } from "../capacity.js";
import { forwardNeedToMain, forwardToMain, openAppFromTray, openMainWindow, webFromTray, type ForwardedOverlay } from "../../redesign/tray/bridge.js";
import { appFor } from "../../redesign/screens/logic.js";
import { useAgentConfigLatest } from "../../redesign/screens/tools.js";
import type { LimitAccount } from "../limits.js";
import { TrayBridge, TrayLifecycle, trayActions, useFitWindow } from "../../redesign/tray/TrayApp.js";
import { AcRoot } from "../../ui/AcRoot.js";
import { emptyViewModel, loadViewModel } from "../../vm/load.js";
import { ASProvider, useAS } from "../../vm/store.js";
import { DEFAULT_APPEARANCE } from "../themes/resolve.js";
import { allNeeds } from "../tools.js";
import { useHeldUpdates } from "../update-later.js";
import { V3Tray, type TrayTool } from "../tray.js";
import { TrayEnvironments, useTrayEnvironments } from "../tray-environments.js";
import type { V3Data } from "../window.js";
import type { Readiness } from "../../vm/types.js";
import { WebSeatsContext, type WebSeats } from "../web-seat.js";
import { toV3Data } from "./data.js";
import { useV3Feeds, type FeedDeps } from "./useFeeds.js";
import { useTheme } from "./V3App.js";
import { TrayVoice } from "../../voice/status.js";

/** The store key of the shared view-model snapshot; the same value as the window's. */
const SNAPSHOT_KEY = "vm";
const notInTray = () => Promise.reject(new Error("not read in the tray"));

/** The reads the tray scope allows; the rest are never attempted. */
export const TRAY_DEPS: FeedDeps = {
  needs: ipc.listNeeds,
  host: ipc.hostList,
  // Read-only: the head says "Check health" while an older engine runs (1.6); a stopped engine leaves the head to the health check.
  engine: ipc.engineStatus,
  library: notInTray,
  openTargets: notInTray,
  agents: notInTray,
  remote: notInTray,
  terminalSync: notInTray,
  // Codex sessions the app does not host (the user's own terminal, the Codex app), as the window reads them.
  codexRows: () => ipc.listSessions(undefined, 20, "codex"),
};

/** What each tray control does: the main window comes up on what it names (a session, an account, its
 *  sign-in, the Needs-you sheet); the rest only bring the window up. */
export function trayHandlers(io: { forward: (o: ForwardedOverlay) => Promise<void>; need: (id: string) => Promise<void>; main: () => Promise<void> } = { forward: forwardToMain, need: forwardNeedToMain, main: openMainWindow }) {
  const main = () => void io.main();
  const inbox = () => void io.forward({ kind: "notifications" });
  return {
    verb: (n: { id: string }) => void io.need(n.id),
    moreNeeds: inbox,
    away: inbox,
    session: (key: string) => void io.forward({ kind: "session", id: key }),
    moreSessions: main,
    account: (key: string) => void io.forward({ kind: "account", id: key }),
    signIn: (key: string) => void io.forward({ kind: "reauth", accountId: key }),
    start: () => void io.forward({ kind: "start" }),
    open: main,
  };
}

type Picks = Partial<Record<TrayTool, { name: string | null; why: string[] }>>;

/** Where a plain start of each tool goes and why, read again whenever the tray opens. */
export async function readPicks(resolve: (p: TrayTool) => Promise<ipc.DirResolution> = ipc.resolvePlainStart): Promise<Picks> {
  const tools: TrayTool[] = ["claude", "codex"];
  const out: Picks = {};
  await Promise.all(
    tools.map((t) =>
      resolve(t).then(
        (r) => void (out[t] = { name: r.profile ? r.profile.slice(r.profile.indexOf("/") + 1) : null, why: r.why ?? [] }),
        () => undefined,
      ),
    ),
  );
  return out;
}

/** The tray may not read seats or open a browser: every web action goes to the main window, which checks it. */
export const TRAY_WEB: WebSeats = { seatOf: () => undefined, act: (accountId, action) => void webFromTray(accountId, action) };

/** The tray's web seats: the globe is drawn only once `browser list` answered — never on a CLI
 *  without `browser` (older-cli.ts), and not before the answer, so it does not flash. Any other
 *  failure keeps it: the main window, which takes the action, shows that error. The popover
 *  webview is reused, so a CLI upgraded meanwhile is noticed: every `refresh` tick asks again
 *  while the answer was "lacking" (once it is there it is not asked again). */
export function useTrayWeb(read: () => Promise<unknown> = ipc.browserList, refresh = 0): WebSeats {
  const [state, setState] = useState<"unknown" | "there" | "absent">("unknown");
  const there = useRef(false);
  useEffect(() => {
    if (there.current) return;
    let gone = false;
    const settle = (next: "there" | "absent") => {
      if (gone) return;
      there.current = next === "there";
      setState(next);
    };
    read().then(
      () => settle("there"),
      (e: unknown) => settle(e instanceof ipc.CliLacksCommand ? "absent" : "there"),
    );
    return () => void (gone = true);
  }, [read, refresh]);
  return useMemo<WebSeats>(() => (state === "there" ? TRAY_WEB : { ...TRAY_WEB, absent: true }), [state]);
}

/** The tray head's Ready (undefined before the first load): the health check's readiness, and
 *  not while an older engine runs (1.6) — the window says what it cannot do. Pure. */
export function trayReady(loaded: boolean, readiness: Readiness, health: V3Data["health"]): boolean | undefined {
  if (!loaded) return undefined;
  return readiness === "ready" && !(health.state === "ready" && health.older);
}

function V3TrayFrame() {
  const s = useAS();
  const [probe, setProbe] = useState(0);
  const web = useTrayWeb(undefined, probe);
  // agent-config's latest comes from its releases, not the load: looked up here too, so the tray counts its update.
  useAgentConfigLatest(s);
  const ref = useFitWindow();
  const { feeds, refresh: refreshFeeds } = useV3Feeds(TRAY_DEPS, "feeds.tray");
  const pressure = useCapacityStatus();
  const [picks, setPicks] = useState<Picks>({});
  // Running environments: read when the tray is shown (`probe` ticks on focus), never on a timer.
  const envs = useTrayEnvironments(undefined, probe);
  const refresh = () => {
    setProbe((n) => n + 1);
    refreshFeeds();
    void readPicks().then(setPicks);
  };
  useEffect(() => void readPicks().then(setPicks), []);
  // Opening the tray reads the queue at once: an open question is on top when it shows.
  useEffect(() => {
    let unlisten: (() => void) | null = null;
    let gone = false;
    try {
      getCurrentWebviewWindow()
        .onFocusChanged(({ payload: focused }) => focused && refresh())
        .then((u) => (gone ? u() : (unlisten = u)))
        .catch(() => {});
    } catch {
      /* non-Tauri env */
    }
    return () => {
      gone = true;
      unlisten?.();
    };
    // `refresh` only kicks the poll; it is stable in effect.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const d = toV3Data(s, feeds, {
    now: s.now,
    appearance: DEFAULT_APPEARANCE,
    prefersDark: true,
    focusTerminal: true,
    engineDownSince: null,
    plan: { folder: "~", gitState: null, worktree: false, tool: "claude", model: "", thinking: "", where: "terminal" },
    terminalApp: "",
    changes: new Map(),
    wantChanges: () => {},
  });
  const held = useHeldUpdates();
  // Same rule as the v2 tray: a detected desktop app, for a usable account.
  const app = (a: LimitAccount) => {
    const id = appFor(s, a.tool);
    if (!id || a.signIn) return undefined;
    return { name: s.surfaces.find((x) => x.id === id)?.name ?? "app", onOpen: () => void openAppFromTray(id, a.key) };
  };
  return (
    <div ref={ref} className="w-[360px]">
      <WebSeatsContext.Provider value={web}>
      <TrayBridge />
      <TrayLifecycle />
      <V3Tray
        needs={allNeeds({ ...d, held })}
        away={d.away}
        sessions={d.sessions}
        accounts={d.trayAccounts}
        nowMs={d.nowMs}
        loading={!s.loaded && !s.fromSnapshot}
        ready={trayReady(s.loaded, s.readiness, d.health)}
        lastActiveOf={(k) => d.table.find((t) => t.key === k)?.lastActiveMs ?? null}
        appFor={app}
        picks={picks}
        pressure={pressure}
        environments={
          <TrayEnvironments
            envs={envs.envs}
            warned={envs.warned}
            now={envs.now}
            busy={envs.busy}
            copied={envs.copied}
            error={envs.error}
            credentials={envs.credentials}
            on={{ dismissCredential: envs.dismissCredential, copy: (url, id) => envs.copy(id, url), extend: (id) => void envs.extend(id), stop: (id) => void envs.stop(id), share: (id) => void envs.share(id), unshare: (id) => void envs.unshare(id) }}
          />
        }
        on={trayHandlers()}
      />
      <TrayVoice />
      </WebSeatsContext.Provider>
    </div>
  );
}

/** Second entry (tray.html) when the v3 window is on. */
export default function V3TrayApp() {
  const { vars, mode } = useTheme();
  return (
    <AcRoot mode={mode} style={vars as CSSProperties}>
      <ASProvider initial={emptyViewModel()} load={loadViewModel} snapshotKey={SNAPSHOT_KEY} actions={trayActions}>
        <LangKeyed>
          <V3TrayFrame />
        </LangKeyed>
      </ASProvider>
    </AcRoot>
  );
}
