/**
 * The web button (road-to-a-browser-that-opens-as-the-account Phase 4): one
 * globe beside the desktop-app button on every account row — tray, Limits,
 * Accounts page, account sheet. Click opens the account's web home in its own
 * browser seat (`browser open`); right-click offers the usage page, a new
 * window, signing in again and "Browser for this account…", the sheet that
 * picks the seat (`browser link` / `browser new-folder`). The window provides
 * what the button reads and does (`WebSeatsContext`); without it no button shows.
 */

import { createContext, useContext, useState, type MouseEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { AppWindow, Gauge, Globe, LogIn, Settings2 } from "lucide-react";
import { cn } from "../lib/utils.js";
import { t } from "../i18n/index.js";
import type { BrowserListJson, BrowserSeatJson } from "../ipc.js";
import { Sheet } from "../ui/Overlay.js";
import { Button } from "../ui/Button.js";
import { AccountMark, Chip } from "./kit.js";
import { Anchored, Menu, type MenuItem } from "./menus.js";
import type { IdentityColor } from "../vm/types.js";

export type WebAction = "open" | "usage" | "new-window" | "sign-in" | "seat";
export const WEB_ACTIONS: readonly WebAction[] = [
  "open",
  "usage",
  "new-window",
  "sign-in",
  "seat",
];

/** What the button knows of an account's seat. Absent (not read): the CLI decides on click. */
export type SeatState =
  /** No seat recorded, set to none, or a kind agent-nexus cannot open yet: the click opens the sheet. */
  | { kind: "none" }
  | { kind: "ready"; browser: string | null; witnessed: boolean }
  /** Recorded, but it cannot open (its browser, folder or profile is gone): orange, the click opens the sheet. */
  | { kind: "missing"; why: string };

export interface WebSeats {
  /** The CLI has no `browser` (older-cli.ts): no button, since opening would fail. */
  absent?: true;
  seatOf(accountKey: string): SeatState | undefined;
  act(accountKey: string, action: WebAction): void;
}

export const WebSeatsContext = createContext<WebSeats | null>(null);

type SeatRow = BrowserListJson["seats"][number];

/** Why a recorded seat cannot open, in words; null when it can. Pure. */
export function seatProblem(
  row: Pick<SeatRow, "problems">,
  names: (id: string) => string = (id) => id,
): string | null {
  const p = row.problems[0];
  if (!p) return null;
  switch (p.code) {
    case "browser-missing":
      return t("sessions.web.problem.browserMissing", { browser: names(p.browser ?? t("sessions.web.problem.itsBrowser")) });
    case "own-folder-missing":
      return t("sessions.web.problem.ownFolderMissing");
    case "linked-profile-missing":
      return t("sessions.web.problem.linkedProfileMissing");
    case "brand-mismatch":
      return t("sessions.web.problem.brandMismatch");
    default:
      return t("sessions.web.problem.other");
  }
}

/** `browser list --json` row → the button's state; undefined = not read. Pure. */
export function seatStateOf(
  row: SeatRow | undefined,
  names?: (id: string) => string,
): SeatState | undefined {
  if (!row) return undefined;
  const seat = row.seat;
  if (!seat || seat.kind === "none" || seat.kind === "agent-browser")
    return { kind: "none" };
  const why = seatProblem(row, names);
  if (why) return { kind: "missing", why };
  return { kind: "ready", browser: seat.browser, witnessed: !!seat.witness };
}

const WEB_HOST: Record<string, string> = {
  claude: "claude.ai",
  codex: "chatgpt.com",
};
export const webHost = (tool: string) => WEB_HOST[tool] ?? t("sessions.web.hostFallback");

/** The button's tooltip: what a click does, then the seat's note. Pure. */
export function webTitle(
  tool: string,
  who: string,
  state: SeatState | undefined,
): string {
  const base = t("sessions.web.openAs", { host: webHost(tool), who });
  if (!state) return base;
  if (state.kind === "none")
    return `${base}\n${t("sessions.web.noSeat")}`;
  if (state.kind === "missing")
    return `${base}\n${t("sessions.web.problemOpens", { why: state.why })}`;
  return state.witnessed ? base : `${base}\n${t("sessions.web.notSignedIn")}`;
}

/** What a click does: open, or the sheet when there is nothing to open. Pure. */
export const clickAction = (state: SeatState | undefined): WebAction =>
  state?.kind === "none" || state?.kind === "missing" ? "seat" : "open";

/** The button's menu. Pure. */
export function webMenuItems(
  state: SeatState | undefined,
  act: (a: WebAction) => void,
): MenuItem[] {
  const opens = clickAction(state) === "open";
  return [
    {
      id: "usage",
      label: t("sessions.web.menu.usage"),
      icon: <Gauge />,
      onClick: () => act(opens ? "usage" : "seat"),
    },
    {
      id: "new-window",
      label: t("sessions.web.menu.newWindow"),
      icon: <AppWindow />,
      onClick: () => act(opens ? "new-window" : "seat"),
    },
    {
      id: "sign-in",
      label: t("sessions.web.menu.signIn"),
      icon: <LogIn />,
      onClick: () => act("sign-in"),
    },
    { divider: true, label: "" },
    {
      id: "seat",
      label: t("sessions.web.menu.seat"),
      icon: <Settings2 />,
      hint:
        state?.kind === "missing" ? (
          <span className="text-ac-warn-text">{t("sessions.web.menu.fix")}</span>
        ) : undefined,
      onClick: () => act("seat"),
    },
  ];
}

export interface WebAccount {
  key: string;
  tool: string;
  name: string;
  identity?: string | null;
}

/** The globe. Same size and look as the desktop-app button it sits beside. */
export function WebButton({
  a,
  className,
}: {
  a: WebAccount;
  className?: string;
}) {
  const ws = useContext(WebSeatsContext);
  const [menu, setMenu] = useState<{
    top: number;
    left: number;
    host: HTMLElement;
    fixed: boolean;
  } | null>(null);
  if (!ws || ws.absent) return null;
  const state = ws.seatOf(a.key);
  const title = webTitle(a.tool, a.identity || a.name, state);
  const act = (x: WebAction) => {
    setMenu(null);
    ws.act(a.key, x);
  };
  const openMenu = (e: MouseEvent<HTMLButtonElement>) => {
    e.preventDefault();
    e.stopPropagation();
    // Inside a sheet the layer goes into it (a modal sheet blocks everything outside); elsewhere over the page.
    const dialog = e.currentTarget.closest<HTMLElement>('[role="dialog"]');
    const r = dialog?.getBoundingClientRect();
    setMenu(
      dialog && r
        ? {
            top: e.clientY - r.top,
            left: e.clientX - r.left,
            host: dialog,
            fixed: false,
          }
        : { top: e.clientY, left: e.clientX, host: document.body, fixed: true },
    );
  };
  return (
    <>
      <button
        type="button"
        data-web-button=""
        aria-label={t("sessions.web.openAs", { host: webHost(a.tool), who: a.identity || a.name })}
        title={title}
        onClick={(e) => (
          e.stopPropagation(),
          ws.act(a.key, clickAction(state))
        )}
        onContextMenu={openMenu}
        onKeyDown={(e) => e.stopPropagation()}
        className={cn(
          "inline-flex size-6 shrink-0 items-center justify-center rounded-md hover:bg-ac-line",
          state?.kind === "missing"
            ? "text-ac-warn-text"
            : state?.kind === "ready" && !state.witnessed
              ? "text-ac-info-text"
              : "text-ac-muted hover:text-ac-text",
          className,
        )}
      >
        <Globe className="size-3.5" />
      </button>
      {menu &&
        createPortal(
          <Anchored
            className={cn(menu.fixed ? "fixed" : "absolute", "z-50")}
            style={{ top: menu.top, left: menu.left }}
            onClose={() => setMenu(null)}
          >
            <Menu
              label={t("sessions.web.menuAria", { name: a.name })}
              width={240}
              autoFocus
              items={webMenuItems(state, act)}
            />
          </Anchored>,
          menu.host,
        )}
    </>
  );
}

// ---------- "Browser for this account" (4.3) ----------

/** A seat in words, for the sheet's head. Pure. */
export function seatText(
  seat: BrowserSeatJson | null,
  names: (id: string) => string,
): string {
  if (!seat) return "Not chosen yet — the first open makes a folder of its own";
  switch (seat.kind) {
    case "own-folder":
      return seat.browser
        ? `Its own folder in ${names(seat.browser)}`
        : "Its own folder (the next open settles the browser)";
    case "linked":
      return `${names(seat.browser ?? "")} profile “${seat.profileName ?? seat.profileDirectory}”${seat.profileEmail ? ` · ${seat.profileEmail}` : ""}`;
    case "agent-browser":
      return "An Agent Browser profile, which agent-nexus cannot open yet";
    case "none":
      return "No browser on purpose";
  }
}

export type SeatPick =
  | { kind: "own-folder"; browser: string }
  | { kind: "linked"; browser: string; directory: string };

/** The account that already opens in this native profile (one profile, one account per provider). Pure. */
export function profileTakenBy(
  list: BrowserListJson,
  provider: string,
  name: string,
  browser: string,
  directory: string,
): string | null {
  const other = list.seats.find(
    (r) =>
      r.provider === provider &&
      r.name !== name &&
      r.seat?.kind === "linked" &&
      r.seat.browser === browser &&
      r.seat.profileDirectory === directory,
  );
  return other ? other.name : null;
}

/** A row of a seat group: the same look as a pick, with a trailing control when it has one. */
export function SeatRow({
  title,
  detail,
  danger,
  trailing,
}: {
  title: ReactNode;
  detail?: ReactNode;
  danger?: boolean;
  trailing?: ReactNode;
}) {
  return (
    <div data-seat-row="" className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs text-ac-soft">
      <span className="min-w-0 flex-1">
        <span className="block truncate">{title}</span>
        {detail && <span className={cn("block text-[11px]", danger ? "text-ac-alert-text" : "text-ac-muted")}>{detail}</span>}
      </span>
      {trailing}
    </div>
  );
}

/** A bordered group of seat rows under a heading (a browser, the agent's browser). */
export function SeatGroup({ label, children }: { label: string; children: ReactNode }) {
  return (
    <section data-seat-group="" aria-label={label} className="rounded-[10px] border border-ac-line p-1.5">
      <div className="flex h-6 items-center px-2 text-[11px] font-semibold text-ac-soft">{label}</div>
      {children}
    </section>
  );
}

function Pick({
  on,
  title,
  detail,
  why,
  danger,
  onPick,
}: {
  on?: boolean;
  title: string;
  detail?: string | null;
  why?: string | null;
  danger?: boolean;
  onPick: () => void;
}) {
  const off = !!why || on;
  return (
    <button
      type="button"
      data-seat-row=""
      role="radio"
      aria-checked={!!on}
      aria-disabled={off || undefined}
      title={why ?? undefined}
      aria-description={why ?? undefined}
      onClick={off ? undefined : onPick}
      className={cn(
        "flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs",
        on
          ? "bg-ac-raise text-ac-text"
          : why
            ? "cursor-default text-ac-faint"
            : "text-ac-soft hover:bg-ac-raise hover:text-ac-text",
      )}
    >
      <span className="min-w-0 flex-1">
        <span className="block truncate">{title}</span>
        {(detail || why) && (
          <span
            className={cn(
              "block truncate text-[11px]",
              danger ? "text-ac-alert-text" : "text-ac-muted",
            )}
          >
            {why ?? detail}
          </span>
        )}
      </span>
      {on && <Chip>In use</Chip>}
    </button>
  );
}

/**
 * Installed browsers; under each its own folder and the native profiles found,
 * with their e-mails. What a browser cannot do is shown as such, disabled with
 * the reason. A new own folder deletes an old one: that pick asks once more.
 */
export function BrowserSeatSheet({
  a,
  color,
  list,
  error,
  extra,
  onPick,
  onClose,
}: {
  a: WebAccount;
  color: IdentityColor;
  list: BrowserListJson | null;
  error?: string | null;
  /** More below the browsers (the agent's browser). */
  extra?: ReactNode;
  onPick: (p: SeatPick, replace: boolean) => void;
  onClose: () => void;
}) {
  const [arm, setArm] = useState<string | null>(null);
  const names = (id: string) =>
    list?.browsers.find((b) => b.id === id)?.name ?? id;
  const row = list?.seats.find(
    (r) => r.provider === a.tool && r.name === a.name,
  );
  const seat = row?.seat ?? null;
  // Any recorded seat may leave a folder of its own behind; the CLI deletes it without asking from here.
  const replaces = !!seat && seat.kind !== "none";
  const problem = row ? seatProblem(row, names) : null;
  return (
    <Sheet
      open
      onOpenChange={(o) => !o && onClose()}
      kicker="Browser for this account"
      title={
        <span className="inline-flex items-center gap-2.5">
          <AccountMark color={color} /> {a.name}
        </span>
      }
      width={460}
      footer={
        <Button size="sm" variant="ghost" onClick={onClose}>
          Done
        </Button>
      }
    >
      <div className="flex flex-col gap-4">
        <p className="text-xs text-ac-muted">
          {webHost(a.tool)} as {a.identity || a.name} opens in:{" "}
          <span className="text-ac-text">
            {list ? seatText(seat, names) : "…"}
          </span>
          {seat && seat.kind !== "none" && !seat.witness && (
            <span className="block text-ac-info-text">
              Not signed in here yet — sign in once there and it stays.
            </span>
          )}
          {problem && (
            <span className="block text-ac-warn-text">
              {problem} — pick another below.
            </span>
          )}
        </p>
        {error && <p className="text-xs text-ac-alert-text">{error}</p>}
        {list && list.browsers.length === 0 && (
          <p className="text-xs text-ac-muted">
            No supported browser is installed. Install Chrome, Brave, Edge,
            Vivaldi or Chromium.
          </p>
        )}
        {list?.browsers
          .slice()
          .sort((x, y) => Number(y.isolatable) - Number(x.isolatable))
          .map((b) => {
            const ownKey = `own:${b.id}`;
            const ownOn =
              seat?.kind === "own-folder" && seat.browser === b.id && !problem;
            return (
              <SeatGroup key={b.id} label={b.name}>
                <div role="radiogroup" aria-label={b.name}>
                  <Pick
                    on={ownOn}
                    title={
                      b.isolatable ? "Its own folder" : "No profile of its own"
                    }
                    detail={
                      arm === ownKey
                        ? "Deletes the old folder and the web sign-in in it — click again"
                        : "A folder only this account uses; sign in once there"
                    }
                    danger={arm === ownKey}
                    why={b.isolatable ? null : `${b.name} ${b.opens}`}
                    onPick={() => {
                      if (replaces && arm !== ownKey) return setArm(ownKey);
                      setArm(null);
                      onPick({ kind: "own-folder", browser: b.id }, replaces);
                    }}
                  />
                  {b.isolatable &&
                    b.profiles.map((p) => {
                      const on =
                        seat?.kind === "linked" &&
                        seat.browser === b.id &&
                        seat.profileDirectory === p.directory &&
                        !problem;
                      const taken = list
                        ? profileTakenBy(
                            list,
                            a.tool,
                            a.name,
                            b.id,
                            p.directory,
                          )
                        : null;
                      return (
                        <Pick
                          key={p.directory}
                          on={on}
                          title={p.name}
                          detail={p.email ?? "no e-mail signed in"}
                          why={taken ? `Already opens ${taken}` : null}
                          onPick={() => (
                            setArm(null),
                            onPick(
                              {
                                kind: "linked",
                                browser: b.id,
                                directory: p.directory,
                              },
                              false,
                            )
                          )}
                        />
                      );
                    })}
                </div>
              </SeatGroup>
            );
          })}
        {extra}
        <p className="text-[11px] text-ac-faint">
          Browser data separation is a convenience, not a security boundary. A
          linked profile stays yours: agent-nexus never writes or deletes it.
        </p>
      </div>
    </Sheet>
  );
}
