/**
 * The tray (spec §10.7): the same components as the window. The head opens the
 * window. Needs you stays across tools, so nothing urgent hides behind the
 * switch; below it a segmented switch per tool — Claude first and the default,
 * the others when they have a live session or an account — and one box with
 * that tool's sessions (5 rows, same order) and its accounts (two lines each,
 * as in v2). "Open Agent Nexus" on the left, "Start session" on the right.
 */

import { useState, type ReactNode } from "react";
import { ArrowUpRight } from "lucide-react";
import { t } from "../i18n/index.js";
import { cn } from "../lib/utils.js";
import { AppLogo } from "../ui/AppLogo.js";
import { Button } from "../ui/Button.js";
import { Segmented } from "../ui/Segmented.js";
import type { BatchActions } from "./kit.js";
import { LimitSkeleton, TrayAccount, type LimitAccount } from "./limits.js";
import { NeedsZone, type AwayDigest, type NeedItem } from "./needs.js";
import { DEFAULT_SORT, SessionsZone, sortLive, type RowSession } from "./sessions.js";
import { useEngaged, useHeldOrder } from "./held-order.js";
import { PressureLine } from "./capacity.js";
import type { CapacityStatusJson } from "../ipc.js";
import { trayMaxHeight } from "../redesign/tray/tray-height.js";

export const TRAY_SESSIONS = 5;

export type TrayTool = "claude" | "codex";
const TOOL_NAME: Record<TrayTool, string> = {
  claude: "Claude",
  codex: "Codex",
};

/** A session's tool, from its key (`<tool>/<account>/<id>`). Pure. */
export const toolOf = (key: string): string => key.split("/")[0];

/** Claude always (the default), then every other tool with a live session. Pure. */
export function trayTools(live: readonly RowSession[], accounts: readonly Pick<LimitAccount, "tool">[] = []): TrayTool[] {
  // A tool with an account shows even without a live session, so its limits stay in reach.
  return (["claude", "codex"] as const).filter(
    (t) => t === "claude" || live.some((s) => toolOf(s.key) === t) || accounts.some((a) => a.tool === t),
  );
}

const noBatch: BatchActions = {
  onClear: () => {},
  onPin: () => {},
  onArchive: () => {},
  onClean: () => {},
  onEnd: () => {},
};

export function V3Tray({
  needs,
  away,
  sessions,
  accounts,
  nowMs,
  loading,
  ready,
  lastActiveOf,
  appFor,
  picks,
  maxHeight = trayMaxHeight(),
  pressure,
  environments,
  on,
}: {
  /** The running environments (tray-environments.tsx), above the footer; nothing while none runs. */
  environments?: ReactNode;
  /** `capacity status`: a line under the head while the machine holds starts or anything waits. */
  pressure?: CapacityStatusJson | null;
  /** The card's tallest height: the window follows the card and stops there, so the card stops first and its
   *  sessions box scrolls — the footer is never cut off (owner, 2026-11-29). */
  maxHeight?: number;
  /** Where a plain start of each tool goes and why (`dir --plain --json`); absent = not read. */
  picks?: Partial<Record<TrayTool, { name: string | null; why: string[] }>>;
  /** Last activity per session key, for the window's default order. */
  lastActiveOf?: (key: string) => number | null;
  /** The account's desktop app, when one is detected and the account is usable. */
  appFor?: (
    a: LimitAccount,
  ) => { name: string; onOpen: () => void } | undefined;
  /** The first read has not settled: no "No sessions running" yet. */
  loading?: boolean;
  /** Health as the tray reads it; omitted = not shown. */
  ready?: boolean;
  needs: NeedItem[];
  away: AwayDigest | null;
  sessions: RowSession[];
  accounts: LimitAccount[];
  nowMs: number;
  on: {
    verb: (n: NeedItem) => void;
    moreNeeds: () => void;
    away: () => void;
    session: (key: string) => void;
    moreSessions: () => void;
    account: (key: string) => void;
    signIn: (key: string) => void;
    start: () => void;
    open: () => void;
  };
}) {
  const [picked, setPicked] = useState<TrayTool>("claude");
  // The window's default order: status first, newest first inside each rank (spec §5.2).
  const all = sortLive(sessions, DEFAULT_SORT, lastActiveOf ?? (() => null));
  const tools = trayTools(all, accounts);
  // A tool whose last session ended drops its tab; fall back to the default.
  const tab = tools.includes(picked) ? picked : "claude";
  const sorted = all.filter((s) => toolOf(s.key) === tab);
  // D9: the pointer or keyboard focus in the session list holds its order, before the cut to TRAY_SESSIONS.
  const { engaged, bind: holdBind } = useEngaged();
  const order = useHeldOrder(sorted.map((s) => s.key), engaged);
  const byKey = new Map(sorted.map((s) => [s.key, s]));
  const live = order.map((k) => byKey.get(k)!);
  const shown = live.slice(0, TRAY_SESSIONS);
  const pick = picks?.[tab];
  // The CLI's pick outranks the preferred-account guess the marks start from.
  const limits = accounts.filter((a) => a.tool === tab).map((a) => (pick?.name ? { ...a, next: a.name === pick.name } : a));
  return (
    <div
      className="flex w-[360px] flex-col overflow-hidden rounded-xl border border-ac-line2 bg-ac-panel [&>*]:shrink-0"
      style={{ boxShadow: "var(--ac-shadow)", maxHeight }}
    >
      <button
        type="button"
        onClick={on.open}
        title={t("v3tray.openApp")}
        className="group flex w-full items-center gap-2 border-b border-ac-line px-3 py-2.5 text-left hover:bg-ac-raise"
      >
        <AppLogo className="size-5" />
        <span className="text-[13px] font-semibold text-ac-text">
          Agent Nexus
        </span>
        <ArrowUpRight
          aria-hidden
          className="size-3.5 text-ac-faint group-hover:text-ac-text"
        />
        {ready !== undefined && (
          <span
            className={cn(
              "ml-auto inline-flex items-center gap-1.5 text-[11px]",
              ready ? "text-ac-ok-text" : "text-ac-warn-text",
            )}
          >
            <span
              className={cn(
                "size-1.5 rounded-full",
                ready ? "bg-ac-ok" : "bg-ac-warn",
              )}
            />
            {ready ? t("tray.ready") : t("tray.checkHealth")}
          </span>
        )}
      </button>
      <PressureLine status={pressure ?? null} />
      <NeedsZone
        tray
        items={needs}
        away={away}
        onVerb={on.verb}
        onMore={on.moreNeeds}
        onAway={on.away}
      />
      {/* Tools as a segmented control, the same one the start dialog uses for its tool. */}
      <div className="px-3 pb-2 pt-1.5">
        <Segmented
          label={t("v3tray.tool")}
          size="sm"
          fill
          value={tab}
          onChange={setPicked}
          options={tools.map((t) => ({
            value: t,
            label: (
              <>
                {TOOL_NAME[t]}
                <span className="ml-1.5 font-ac-mono text-[11px] font-normal text-ac-muted">
                  {all.filter((s) => toolOf(s.key) === t).length}
                </span>
              </>
            ),
          }))}
        />
      </div>
      {/* One box under the switch, same width and look (border, radius, inset fill).
          The card stops at `maxHeight` (720 px, less on a short screen): this box gives way and scrolls,
          head, needs and footer keep their height. */}
      <div className="flex min-h-0 !shrink flex-col px-3 pb-3">
        <div
          role="region"
          aria-label={TOOL_NAME[tab]}
          className="max-h-[400px] min-h-0 overflow-y-auto rounded-md border border-ac-line bg-ac-bg"
        >
          <div className="pb-1" data-session-list {...holdBind}>
            <SessionsZone
              tray
              divider={false}
              sessions={shown}
              activeKey={null}
              selection={null}
              openKeys={new Set()}
              onSelect={on.session}
              onToggleChildren={() => {}}
              onCheck={() => {}}
              onDoneToday={() => {}}
              onStart={on.start}
              loading={loading}
              sort={DEFAULT_SORT}
              lastActiveOf={lastActiveOf}
              nowMs={nowMs}
              holdOrder={engaged}
              batch={noBatch}
            />
            {live.length > TRAY_SESSIONS && (
              <button
                type="button"
                onClick={on.moreSessions}
                className="ml-1.5 h-6 px-2 text-[11px] text-ac-muted hover:text-ac-text"
              >
                {t("v3tray.more", { count: live.length - TRAY_SESSIONS })}
              </button>
            )}
          </div>
          {loading && accounts.length === 0 && (
            <section aria-label={t("v3tray.limits")} className="border-t border-ac-line px-1.5 pb-1.5 pt-1">
              <div className="flex h-7 items-center px-2 text-[11px] font-semibold text-ac-soft">{t("v3tray.limits")}</div>
              <LimitSkeleton rows={2} />
            </section>
          )}
          {limits.length > 0 && (
            <section
              aria-label={t("v3tray.limits")}
              className="border-t border-ac-line px-1.5 pb-1.5 pt-1"
            >
              <div className="flex h-7 items-center px-2 text-[11px] font-semibold text-ac-soft">
                {t("v3tray.limits")}
              </div>
              {limits.map((a) => (
                <TrayAccount
                  key={a.key}
                  a={a}
                  nowMs={nowMs}
                  onOpen={on.account}
                  onSignIn={on.signIn}
                  app={appFor?.(a)}
                />
              ))}
            </section>
          )}
        </div>
      </div>
      {environments}
      <div className="flex items-center gap-2 border-t border-ac-line px-3 py-2">
        <Button variant="ghost" size="sm" onClick={on.open}>
          {t("v3tray.openApp")}
        </Button>
        <Button
          variant="primary"
          size="sm"
          className="ml-auto"
          onClick={on.start}
        >
          {t("tray.startSession")}
        </Button>
      </div>
    </div>
  );
}
