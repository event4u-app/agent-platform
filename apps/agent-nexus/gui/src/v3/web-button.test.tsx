vi.mock("@tauri-apps/api/path", () => ({ homeDir: async () => "/Users/x" }));
vi.mock("../ipc.js", async (orig) => ({
  ...(await orig<typeof import("../ipc.js")>()),
  listProfiles: async () => [],
  usageHistory: async () => [],
  listBrowsers: async () => [],
}));

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { ReactNode } from "react";
import type { BrowserListJson } from "../ipc.js";
import { OverlayHost } from "../redesign/Hosts.js";
import { AcRoot } from "../ui/AcRoot.js";
import { emptyViewModel } from "../vm/load.js";
import { ASProvider } from "../vm/store.js";
import type { Account } from "../vm/types.js";
import { LimitRow, LimitsPopover, TrayAccount, type LimitAccount } from "./limits.js";
import { AccountsPage, type PageAccount } from "./pages.js";
import { BrowserSeatSheet, clickAction, seatStateOf, webTitle, WebSeatsContext, type WebSeats } from "./web-seat.js";
import { webRequest } from "./adapter/web-seats.js";
import { leaseOf } from "./adapter/data.js";
import { TRAY_WEB } from "./adapter/V3TrayApp.js";
import { OpenInSettings } from "./settings.js";

vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });

const NOW = 1_800_000_000_000;
const limit = (over: Partial<LimitAccount> = {}): LimitAccount => ({ key: "claude:work", tool: "claude", name: "work", color: "blue", protect: 98, next: false, signIn: false, checkedMs: NOW, windows: [{ label: "5h", used: 10, resetsAtMs: null, pace: null }], identity: "w@example.test", ...over });
const page = (over: Partial<PageAccount> = {}): PageAccount => ({ ...limit(), email: "w@example.test", label: null, isDefault: false, running: 0, ...over });
const account: Account = { id: "claude:work", tool: "claude", name: "work", identity: "w@example.test", plan: null, label: null, color: "blue", isDefault: false, state: "ready", windows: [], checkedAt: NOW, resetCredits: null, threshold: 98, protection: null, auth: null, surfaces: [], liveSessions: 0, pools: [] };

const seats = (over: Partial<WebSeats> = {}): WebSeats & { act: ReturnType<typeof vi.fn> } => ({ seatOf: () => ({ kind: "ready", browser: "chrome", witnessed: true }), act: vi.fn(), ...over }) as never;
const withSeats = (ws: WebSeats, node: ReactNode) => render(<WebSeatsContext.Provider value={ws}>{node}</WebSeatsContext.Provider>);
const accountsOn = { add() {}, refresh() {}, start() {}, signIn() {}, terminal() {}, more() {} };

afterEach(cleanup);

describe("the web button is on every account surface (browser 4.6)", () => {
  const surfaces: [string, () => ReactNode][] = [
    ["tray row", () => <TrayAccount a={limit()} nowMs={NOW} onOpen={() => {}} onSignIn={() => {}} app={{ name: "Claude", onOpen: () => {} }} />],
    ["Limits row", () => <LimitRow a={limit()} nowMs={NOW} onOpen={() => {}} onSignIn={() => {}} />],
    ["Accounts page", () => <AccountsPage accounts={[page()]} nowMs={NOW} nextRefreshMs={null} view="accounts" onView={() => {}} history={null} pools={null} poolCount={0} on={accountsOn} />],
    [
      "account sheet",
      () => (
        <AcRoot>
          <ASProvider initial={{ ...emptyViewModel(NOW), accounts: [account] }} startOverlay={{ kind: "account", id: "claude:work" }}>
            <OverlayHost />
          </ASProvider>
        </AcRoot>
      ),
    ],
  ];
  it.each(surfaces)("%s", async (_name, el) => {
    const ws = seats();
    withSeats(ws, el());
    const b = await screen.findByRole("button", { name: "Open claude.ai as w@example.test" });
    expect(b.querySelector("svg.lucide-globe")).toBeTruthy();
    fireEvent.click(b);
    expect(ws.act).toHaveBeenCalledWith("claude:work", "open");
  });

  it("without the window's seats (the 2.11 window) no button shows", () => {
    render(<LimitRow a={limit()} nowMs={NOW} onOpen={() => {}} onSignIn={() => {}} />);
    expect(screen.queryByRole("button", { name: /Open claude\.ai/ })).toBeNull();
  });
});

describe("web button states and menu (browser 4.2, 4.4)", () => {
  it("click on a row never opens the row; right-click offers the four entries", () => {
    const ws = seats();
    const onOpen = vi.fn();
    withSeats(ws, <LimitRow a={limit()} nowMs={NOW} onOpen={onOpen} onSignIn={() => {}} />);
    const b = screen.getByRole("button", { name: "Open claude.ai as w@example.test" });
    fireEvent.click(b);
    expect(onOpen).not.toHaveBeenCalled();
    fireEvent.contextMenu(b, { clientX: 10, clientY: 10 });
    const menu = screen.getByRole("menu");
    expect(within(menu).getAllByRole("menuitem").map((m) => m.textContent)).toEqual(["Open usage page", "Open in new window", "Sign in again", "Browser for this account…"]);
    fireEvent.click(within(menu).getByRole("menuitem", { name: "Open usage page" }));
    expect(ws.act).toHaveBeenLastCalledWith("claude:work", "usage");
    expect(screen.queryByRole("menu")).toBeNull();
    fireEvent.contextMenu(b);
    fireEvent.click(screen.getByRole("menuitem", { name: "Sign in again" }));
    expect(ws.act).toHaveBeenLastCalledWith("claude:work", "sign-in");
  });

  it("no seat → the sheet; no witness → opens, blue, 'not signed in here yet'; browser missing → orange, the sheet", () => {
    expect(clickAction({ kind: "none" })).toBe("seat");
    expect(clickAction({ kind: "missing", why: "Brave is not installed" })).toBe("seat");
    expect(clickAction({ kind: "ready", browser: "chrome", witnessed: false })).toBe("open");
    expect(clickAction(undefined)).toBe("open");
    expect(webTitle("claude", "w@x", { kind: "ready", browser: "chrome", witnessed: false })).toBe("Open claude.ai as w@x\nNot signed in here yet");
    const ws = seats({ seatOf: () => ({ kind: "missing", why: "Brave is not installed" }) });
    withSeats(ws, <TrayAccount a={limit()} nowMs={NOW} onOpen={() => {}} onSignIn={() => {}} />);
    const b = screen.getByRole("button", { name: "Open claude.ai as w@example.test" });
    expect(b.className).toContain("text-ac-warn-text");
    expect(b.title).toContain("Brave is not installed");
    fireEvent.click(b);
    expect(ws.act).toHaveBeenCalledWith("claude:work", "seat");
    cleanup();
    withSeats(seats({ seatOf: () => ({ kind: "ready", browser: "chrome", witnessed: false }) }), <TrayAccount a={limit()} nowMs={NOW} onOpen={() => {}} onSignIn={() => {}} />);
    expect(screen.getByRole("button", { name: "Open claude.ai as w@example.test" }).className).toContain("text-ac-info-text");
  });

  it("seat rows from browser list: none, missing browser, ready with or without witness", () => {
    const row = (seat: BrowserListJson["seats"][number]["seat"], problems: BrowserListJson["seats"][number]["problems"] = []) => ({ provider: "claude" as const, name: "work", seat, problems });
    expect(seatStateOf(undefined)).toBeUndefined();
    expect(seatStateOf(row(null))).toEqual({ kind: "none" });
    expect(seatStateOf(row({ kind: "own-folder", browser: "brave", witness: null }, [{ code: "browser-missing", browser: "brave" }]), () => "Brave")).toEqual({ kind: "missing", why: "Brave is not installed" });
    expect(seatStateOf(row({ kind: "linked", browser: "chrome", witness: { account: "w@x", at: "t" } }))).toEqual({ kind: "ready", browser: "chrome", witnessed: true });
  });

  it("the tray hands every web action to the main window, which takes only its own accounts and the menu's actions", () => {
    expect(TRAY_WEB.seatOf("claude:work")).toBeUndefined();
    const accounts = [{ id: "claude:work" }];
    expect(webRequest(accounts, { accountId: "claude:work", action: "usage" })).toEqual({ accountId: "claude:work", action: "usage" });
    expect(webRequest(accounts, { accountId: "claude:other", action: "open" })).toBeNull();
    expect(webRequest(accounts, { accountId: "claude:work", action: "rm -rf" })).toBeNull();
    expect(webRequest(accounts, null)).toBeNull();
  });
});

describe("Browser for this account (browser 4.3)", () => {
  const list: BrowserListJson = {
    seats: [
      { provider: "claude", name: "work", seat: { kind: "own-folder", browser: "chrome", witness: null }, problems: [] },
      { provider: "claude", name: "home", seat: { kind: "linked", browser: "chrome", profileDirectory: "Profile 2", profileName: "Home", profileEmail: "h@x", witness: null }, problems: [] },
    ],
    browsers: [
      { id: "chrome", name: "Google Chrome", isolatable: true, opens: "own folder or a native profile", profiles: [{ directory: "Default", name: "Person 1", email: "w@example.test" }, { directory: "Profile 2", name: "Home", email: "h@x" }] },
      { id: "safari", name: "Safari", isolatable: false, opens: "opens, cannot choose a profile", profiles: [] },
    ],
  };
  const a = { key: "claude:work", tool: "claude", name: "work", identity: "w@example.test" };

  it("lists each browser's own folder and native profiles with e-mails; what it cannot do is disabled with the reason", () => {
    const onPick = vi.fn();
    render(<BrowserSeatSheet a={a} color="blue" list={list} onPick={onPick} onClose={() => {}} />);
    const chrome = screen.getByRole("radiogroup", { name: "Google Chrome" });
    expect(within(chrome).getByRole("radio", { name: /Its own folder/ }).getAttribute("aria-checked")).toBe("true");
    expect(within(chrome).getByRole("radio", { name: /Person 1/ }).textContent).toContain("w@example.test");
    const taken = within(chrome).getByRole("radio", { name: /Home/ });
    expect(taken.getAttribute("aria-disabled")).toBe("true");
    expect(taken.textContent).toContain("Already opens home");
    const safari = within(screen.getByRole("radiogroup", { name: "Safari" })).getByRole("radio");
    expect(safari.getAttribute("aria-disabled")).toBe("true");
    expect(safari.textContent).toContain("cannot choose a profile");
    fireEvent.click(within(chrome).getByRole("radio", { name: /Person 1/ }));
    expect(onPick).toHaveBeenCalledWith({ kind: "linked", browser: "chrome", directory: "Default" }, false);
  });

  it("browsers that can hold an account come first; one that cannot is not offered 'its own folder'", () => {
    const safariFirst = { ...list, browsers: [...list.browsers].reverse() };
    render(<BrowserSeatSheet a={a} color="blue" list={safariFirst} onPick={() => {}} onClose={() => {}} />);
    expect(screen.getAllByRole("radiogroup").map((g) => g.getAttribute("aria-label"))).toEqual(["Google Chrome", "Safari"]);
    const safari = within(screen.getByRole("radiogroup", { name: "Safari" })).getByRole("radio");
    expect(safari.textContent).not.toContain("Its own folder");
    expect(safari.textContent).toContain("No profile of its own");
  });

  it("a new own folder that replaces a seat asks with a second click, then deletes the old one", () => {
    const onPick = vi.fn();
    const linked: BrowserListJson = { ...list, seats: [{ provider: "claude", name: "work", seat: { kind: "linked", browser: "chrome", profileDirectory: "Default", witness: null }, problems: [] }] };
    render(<BrowserSeatSheet a={a} color="blue" list={linked} onPick={onPick} onClose={() => {}} />);
    const own = within(screen.getByRole("radiogroup", { name: "Google Chrome" })).getByRole("radio", { name: /Its own folder/ });
    fireEvent.click(own);
    expect(onPick).not.toHaveBeenCalled();
    expect(own.textContent).toContain("Deletes the old folder");
    fireEvent.click(own);
    expect(onPick).toHaveBeenCalledWith({ kind: "own-folder", browser: "chrome" }, true);
  });
});

describe("a lease on both account rows (profile 3.6)", () => {
  it("the lender says 'lent to X', the borrower carries the accent; End now restores the borrower", () => {
    const lender = { tool: "claude" as const, name: "home", auth: { lentTo: "work" } as Account["auth"] };
    const borrower = { tool: "claude" as const, name: "work", auth: null };
    expect(leaseOf(lender, [lender, borrower])).toEqual({ lentTo: "work" });
    expect(leaseOf(borrower, [lender, borrower])).toEqual({ borrowedFrom: "home" });
    withSeats(seats(), <LimitRow a={limit({ name: "home", key: "claude:home", lease: { lentTo: "work" } })} nowMs={NOW} onOpen={() => {}} onSignIn={() => {}} />);
    const note = screen.getByText("lent to work");
    expect(note.className).toContain("text-ac-muted");
    expect(note.title).toContain("lent to work through a rebind");
    cleanup();
    render(<TrayAccount a={limit({ lease: { borrowedFrom: "home" } })} nowMs={NOW} onOpen={() => {}} onSignIn={() => {}} />);
    expect(screen.getByText("on home").className).toContain("text-ac-brand-text");
    cleanup();
    const onEndLease = vi.fn();
    render(<LimitsPopover a={limit({ name: "home", lease: { lentTo: "work" } })} nowMs={NOW} onMove={() => {}} onAccounts={() => {}} onEndLease={onEndLease} />);
    fireEvent.click(screen.getByRole("button", { name: "End now" }));
    expect(onEndLease).toHaveBeenCalledWith("work");
    cleanup();
    const endLease = vi.fn();
    render(<AccountsPage accounts={[page({ lease: { borrowedFrom: "home" } })]} nowMs={NOW} nextRefreshMs={null} view="accounts" onView={() => {}} history={null} pools={null} poolCount={0} on={{ ...accountsOn, endLease }} />);
    fireEvent.click(screen.getByRole("button", { name: "End now" }));
    expect(endLease).toHaveBeenCalledWith("work");
  });
});

describe("Settings › Open in: a session's links as its account (browser 5.1)", () => {
  it("a switch, default off, that says what it does", () => {
    const linksAsAccount = vi.fn();
    render(<OpenInSettings targets={[]} defaultTarget={null} perRepo={{}} focusTerminal on={{ setDefault() {}, focusTerminal() {}, linksAsAccount }} />);
    const sw = screen.getByRole("switch", { name: "Open a session's links in its account's browser" });
    expect(sw.getAttribute("aria-checked")).toBe("false");
    fireEvent.click(sw);
    expect(linksAsAccount).toHaveBeenCalledWith(true);
  });

  it("is not offered when the CLI has no `browser`: the link could not open there", () => {
    const seats: WebSeats = { absent: true, seatOf: () => undefined, act: () => {} };
    render(
      <WebSeatsContext.Provider value={seats}>
        <OpenInSettings targets={[]} defaultTarget={null} perRepo={{}} focusTerminal on={{ setDefault() {}, focusTerminal() {}, linksAsAccount() {} }} />
      </WebSeatsContext.Provider>,
    );
    expect(screen.queryByRole("switch", { name: "Open a session's links in its account's browser" })).toBeNull();
    expect(screen.getByRole("switch", { name: "Focus terminal" })).toBeTruthy();
  });
});
