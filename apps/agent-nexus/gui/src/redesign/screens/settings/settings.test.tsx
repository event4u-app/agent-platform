import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { setLangForTests, setLanguagePref } from "../../../i18n/index.js";
import { PET_WELCOME } from "../../../pet/model.js";
import { getLanguagePref, setUpdateInstalledVersion } from "../../../settings-store.js";
import { AcRoot } from "../../../ui/AcRoot.js";
import type { Actions } from "../../../vm/actions.js";
import { emptyViewModel } from "../../../vm/load.js";
import { ASProvider, useAS, type SettingsTab } from "../../../vm/store.js";
import type { Account, ViewModel } from "../../../vm/types.js";
import {
  protectionThresholds,
  providersToDisable,
  scopeTags,
  suggestedPoolTags,
  uninstallArmed,
} from "./prefs.js";
import { readStarAsk, REDDIT_POST_URL, REPO_URL } from "../../../star-ask.js";
import { providerRows } from "./providers.js";
import { Settings, SETTINGS_GROUPS } from "./Settings.js";
import { DistributionSettings } from "./distribution.js";
import { GeneralSettings } from "./general.js";

const nearLimit = vi.hoisted(() => ({ fireNearLimitIfCrossed: vi.fn(async () => false) }));
vi.mock("../../engines/near-limit.js", () => nearLimit);
const shell = vi.hoisted(() => ({ open: vi.fn((_url: string) => Promise.resolve()) }));
vi.mock("@tauri-apps/plugin-shell", () => shell);

const ipcMock = vi.hoisted(() => ({
  getAutoSwitch: vi.fn(),
  setAutoSwitch: vi.fn(),
  getOsNotify: vi.fn(),
  setOsNotify: vi.fn(),
  getQuietHours: vi.fn(),
  setQuietHours: vi.fn(),
  getKeepSignedIn: vi.fn(),
  setKeepSignedIn: vi.fn(),
  getCodexAutoReset: vi.fn(),
  getLinkAutoConnect: vi.fn(),
  getPaceSuggest: vi.fn(),
  setPaceSuggest: vi.fn(),
  setLinkAutoConnect: vi.fn(),
  getLinkExecutor: vi.fn(),
  setLinkExecutor: vi.fn(),
  getStrategy: vi.fn(),
  setStrategy: vi.fn(),
  setCodexAutoReset: vi.fn(),
  getNotifyConfig: vi.fn(),
  setNotify: vi.fn(),
  installSessionHooks: vi.fn(),
  uninstallSessionHooks: vi.fn(),
  setNoticeMutes: vi.fn(),
  setMinimizeToDock: vi.fn(),
  petShow: vi.fn(),
  petHide: vi.fn(),
  createPool: vi.fn(),
  addPoolMember: vi.fn(),
  getProtectionDefault: vi.fn(),
  setProtectionDefault: vi.fn(),
  setProtectionWaitAll: vi.fn(),
  privacyStatus: vi.fn(),
  privacyRearm: vi.fn(),
}));

vi.mock("../../../ipc.js", async (orig) => ({ ...(await orig<typeof import("../../../ipc.js")>()), ...ipcMock }));
vi.mock("../../../notifications.js", async (orig) => ({
  ...(await orig<typeof import("../../../notifications.js")>()),
  desktopPermission: () => Promise.resolve("granted"),
  requestDesktopPermission: () => Promise.resolve("granted"),
}));

const NOW = 1_800_000_000_000;

function acc(name: string, over: Partial<Account> = {}): Account {
  return {
    id: `claude:${name}`,
    tool: "claude",
    name,
    identity: null,
    plan: null,
    label: null,
    color: "blue",
    isDefault: false,
    state: "ready",
    windows: [],
    checkedAt: NOW,
    resetCredits: null,
    threshold: 98,
    protection: { enabled: true, thresholdPct: 98 },
    auth: null,
    surfaces: [],
    liveSessions: 0,
    pools: [],
    ...over,
  };
}

function fixture(over: Partial<ViewModel> = {}): ViewModel {
  return {
    ...emptyViewModel(NOW),
    platform: "mac",
    readiness: "ready",
    accounts: [acc("work", { label: "Work" }), acc("side", { label: "Work" })],
    guard: { policy: "warn", loaded: [] },
    autostart: { desired: null, actual: "enabled" },
    providers: [
      { id: "claude", installed: true, binaryPath: null, binName: "claude", cli: true, gui: false },
      { id: "antigravity", installed: false, binaryPath: null, binName: "agy", cli: false, gui: false },
    ],
    ...over,
  };
}

function Where() {
  const s = useAS();
  return <p data-testid="where">{`${s.screen}/${s.settingsTab}/${s.accountsTab}`}</p>;
}

function mount(tab: SettingsTab, act: Actions = {}, vm: ViewModel = fixture()) {
  return render(
    <AcRoot>
      <ASProvider initial={vm} startScreen="settings" startSettingsTab={tab} actions={() => act}>
        <Settings />
        <Where />
      </ASProvider>
    </AcRoot>,
  );
}

// jsdom's localStorage is an unreliable stub here (see settings-store.test.ts):
// install a hermetic in-memory Storage per test.
beforeEach(() => {
  const map = new Map<string, string>();
  const mem: Pick<Storage, "getItem" | "setItem" | "removeItem" | "clear"> = {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => void map.set(k, String(v)),
    removeItem: (k) => void map.delete(k),
    clear: () => map.clear(),
  };
  Object.defineProperty(globalThis, "localStorage", { value: mem, configurable: true });
  ipcMock.getAutoSwitch.mockResolvedValue({
    claude: { enabled: true, threshold: 90, tag: "all" },
    codex: { enabled: false, threshold: 90, tag: "all" },
    antigravity: { enabled: false, threshold: 90, tag: "all" },
  });
  ipcMock.setAutoSwitch.mockResolvedValue(undefined);
  ipcMock.getOsNotify.mockResolvedValue(false);
  ipcMock.setOsNotify.mockResolvedValue(undefined);
  ipcMock.getQuietHours.mockResolvedValue(null);
  ipcMock.setQuietHours.mockResolvedValue(undefined);
  ipcMock.getKeepSignedIn.mockResolvedValue(true);
  ipcMock.setKeepSignedIn.mockResolvedValue(undefined);
  ipcMock.getCodexAutoReset.mockResolvedValue(false);
  ipcMock.getLinkAutoConnect.mockResolvedValue(true);
  ipcMock.getPaceSuggest.mockResolvedValue(true);
  ipcMock.setPaceSuggest.mockResolvedValue(undefined);
  ipcMock.setLinkAutoConnect.mockResolvedValue(undefined);
  ipcMock.getLinkExecutor.mockResolvedValue("app");
  ipcMock.setLinkExecutor.mockResolvedValue(undefined);
  ipcMock.getStrategy.mockImplementation(async (p: string) => (p === "codex" ? "fill" : "balance"));
  ipcMock.setStrategy.mockResolvedValue(undefined);
  ipcMock.setCodexAutoReset.mockResolvedValue(undefined);
  ipcMock.getNotifyConfig.mockResolvedValue({ notify: true, contextThresholds: [80, 95] });
  ipcMock.installSessionHooks.mockResolvedValue(undefined);
  ipcMock.uninstallSessionHooks.mockResolvedValue(undefined);
  ipcMock.setMinimizeToDock.mockResolvedValue(undefined);
  ipcMock.petShow.mockResolvedValue(false);
  ipcMock.petHide.mockResolvedValue(undefined);
  ipcMock.createPool.mockResolvedValue({ id: "work", label: "Work", members: [] });
  ipcMock.addPoolMember.mockResolvedValue({ id: "work", label: "Work", members: [] });
  ipcMock.getProtectionDefault.mockResolvedValue({ enabled: true, thresholdPct: 98 });
  ipcMock.setProtectionDefault.mockImplementation(async (patch: object) => ({ enabled: true, thresholdPct: 98, ...patch }));
  ipcMock.setProtectionWaitAll.mockResolvedValue(undefined);
  ipcMock.privacyStatus.mockResolvedValue({ byClass: {}, sessionText: [], hits: [], quarantine: { total: 0, stores: {} } });
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("settings logic", () => {
  it("offers the design thresholds plus a custom current one", () => {
    expect(protectionThresholds(98)).toEqual([95, 98, 99]);
    expect(protectionThresholds(90)).toEqual([90, 95, 98, 99]);
    expect(protectionThresholds(null)).toEqual([95, 98, 99]);
  });

  it("scopes suggestions only with 2+ accounts and a tag", () => {
    expect(scopeTags([acc("a", { label: "Work" }), acc("b")], "claude")).toEqual(["all", "Work"]);
    expect(scopeTags([acc("a", { label: "Work" })], "claude")).toBeNull();
    expect(scopeTags([acc("a"), acc("b")], "claude")).toBeNull();
  });

  it("turns off only the providers that are on", () => {
    expect(
      providersToDisable({
        claude: { enabled: true, threshold: 90, tag: "all" },
        codex: { enabled: false, threshold: 90, tag: "all" },
        antigravity: { enabled: true, threshold: 90, tag: "all" },
      }),
    ).toEqual(["claude", "antigravity"]);
    expect(providersToDisable(null)).toEqual([]);
  });

  it("suggests a pool per tag with 2+ accounts and no pool of that name", () => {
    const accounts = [acc("a", { label: "Work" }), acc("b", { label: "Work" }), acc("c", { label: "Personal" })];
    expect(suggestedPoolTags(accounts, [])).toEqual(["Work"]);
    expect(suggestedPoolTags(accounts, [{ id: "w", label: "work", accountIds: [] }])).toEqual([]);
  });

  it("arms uninstall only on the typed word", () => {
    expect(uninstallArmed(" Uninstall ")).toBe(true);
    expect(uninstallArmed("uninstal")).toBe(false);
  });

  it("lists Gemini as planned when the backend lacks it", () => {
    const rows = providerRows([{ id: "claude", installed: true, binaryPath: null, binName: "claude", cli: true, gui: false }]);
    expect(rows.map((r) => [r.id, !!r.planned])).toEqual([
      ["claude", false],
      ["gemini", true],
    ]);
  });
});

describe("Settings shell", () => {
  it("shows the title and the nine groups and switches between them", () => {
    mount("general");
    expect(screen.getByRole("heading", { name: "How should it behave?" })).toBeTruthy();
    const nav = screen.getByRole("navigation", { name: "Settings groups" });
    expect(nav.querySelectorAll("button")).toHaveLength(10);
    expect(SETTINGS_GROUPS.map((g) => g.label)).toEqual([
      "General",
      "Sign-ins",
      "Protection",
      "Distribution",
      "Notifications",
      "Desktop pet",
      "Providers",
      "Claude Code",
      "Updates",
      "Advanced",
    ]);
    fireEvent.click(screen.getByRole("button", { name: "Advanced" }));
    expect(screen.getByTestId("where").textContent).toBe("settings/advanced/accounts");
    expect(screen.getByText("Same account in two places")).toBeTruthy();
  });
});

describe("General", () => {
  it("persists hide summaries and marks a confirmed login item", () => {
    const setAutostart = vi.fn(() => Promise.resolve());
    mount("general", { setAutostart });
    expect(screen.getByText("Checked")).toBeTruthy();
    fireEvent.click(screen.getByRole("switch", { name: "Hide session summaries" }));
    expect(screen.getByRole("switch", { name: "Hide session summaries" }).getAttribute("aria-checked")).toBe("true");
    fireEvent.click(screen.getByRole("switch", { name: "Start at login" }));
    expect(setAutostart).toHaveBeenCalledWith(false);
    // Nothing can turn "Open the window on start" on (no setting, no startup read): the row is gone.
    expect(screen.queryByRole("switch", { name: "Open the window on start" })).toBeNull();
  });

  it("offers Light/Dark/System only where it themes the window: not in v3, which has its own Appearance page", () => {
    const { unmount } = render(
      <AcRoot>
        <ASProvider initial={fixture()} actions={() => ({})}>
          <GeneralSettings appearance={false} />
        </ASProvider>
      </AcRoot>,
    );
    expect(screen.queryByRole("radio", { name: "Light" })).toBeNull();
    expect(screen.getByRole("radio", { name: "Deutsch" })).toBeTruthy();
    unmount();
    mount("general");
    expect(screen.getByRole("radio", { name: "Light" })).toBeTruthy();
  });

  it("Give Space entries to a session ships off and persists (road-to-a-memory-that-travels-with-its-owner 3.3)", () => {
    mount("general");
    const sw = () => screen.getByRole("switch", { name: "Give Space entries to a session" });
    expect(sw().getAttribute("aria-checked")).toBe("false");
    fireEvent.click(sw());
    expect(sw().getAttribute("aria-checked")).toBe("true");
    expect(localStorage.getItem("agent-nexus-space-give-session")).toBe("on");
  });

  it("persists Show disabled accounts in the menu bar (default off)", () => {
    mount("general");
    const sw = () => screen.getByRole("switch", { name: "Show disabled accounts in the menu bar" });
    expect(sw().getAttribute("aria-checked")).toBe("false");
    fireEvent.click(sw());
    expect(sw().getAttribute("aria-checked")).toBe("true");
    expect(localStorage.getItem("agent-switch-tray-show-disabled")).toBe("on");
  });

  it("the Start at login switch follows the system state when the store updates", () => {
    let store: ReturnType<typeof useAS> | null = null;
    function Grab() {
      store = useAS();
      return null;
    }
    render(
      <AcRoot>
        <ASProvider initial={fixture()} startScreen="settings" startSettingsTab="general">
          <Settings />
          <Grab />
        </ASProvider>
      </AcRoot>,
    );
    const sw = () => screen.getByRole("switch", { name: "Start at login" });
    expect(sw().getAttribute("aria-checked")).toBe("true");
    act(() => store!.update({ autostart: { desired: null, actual: "disabled" } }));
    expect(sw().getAttribute("aria-checked")).toBe("false");
    act(() => store!.update({ autostart: { desired: null, actual: "enabled" } }));
    expect(sw().getAttribute("aria-checked")).toBe("true");
  });

  it("offers star, Reddit vote and sharing; a star there also stops the Overview ask", () => {
    shell.open.mockClear();
    mount("general");
    fireEvent.click(screen.getByRole("button", { name: "Open the Reddit post" }));
    expect(shell.open).toHaveBeenCalledWith(REDDIT_POST_URL);
    fireEvent.click(screen.getByRole("button", { name: "LinkedIn" }));
    expect(shell.open.mock.calls.at(-1)?.[0]).toContain("linkedin.com");
    expect(readStarAsk(Date.now()).stopped).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Star" }));
    expect(shell.open).toHaveBeenCalledWith(REPO_URL);
    expect(readStarAsk(Date.now()).stopped).toBe("starred");
  });

  describe("language override", () => {
    afterEach(() => {
      setLanguagePref("system");
      setLangForTests("en");
    });

    it("offers System, English and Deutsch and switches the live language", () => {
      mount("general");
      const group = screen.getByRole("radiogroup", { name: "Language" });
      expect([...group.querySelectorAll('[role="radio"]')].map((r) => r.textContent)).toEqual(["System", "English", "Deutsch"]);
      expect(getLanguagePref()).toBe("system");
      fireEvent.click(screen.getByRole("radio", { name: "Deutsch" }));
      expect(getLanguagePref()).toBe("de");
      expect(screen.getByRole("switch", { name: "Sitzungszusammenfassungen ausblenden" })).toBeTruthy();
      expect(screen.getByText("Sprache")).toBeTruthy();
      expect(screen.getByRole("radio", { name: "Deutsch" }).getAttribute("aria-checked")).toBe("true");
    });
  });

  it("minimize-into-Dock is on until switched off, and the change goes to Rust", () => {
    localStorage.removeItem("agent-switch-minimize-to-dock");
    mount("general");
    const sw = screen.getByRole("switch", { name: "Minimize into Dock" });
    expect(sw.getAttribute("aria-checked")).toBe("true");
    fireEvent.click(sw);
    expect(ipcMock.setMinimizeToDock).toHaveBeenCalledWith(false);
    expect(localStorage.getItem("agent-switch-minimize-to-dock")).toBe("off");
  });
});

describe("Settings › General: clear context on its own", () => {
  it("is off by default, one switch for every account, and the change is stored", () => {
    localStorage.removeItem("agent-nexus-auto-clear-context");
    mount("general");
    const sw = screen.getByRole("switch", { name: "Clear context on its own when the cache is cold and context is high" });
    expect(sw.getAttribute("aria-checked")).toBe("false");
    fireEvent.click(sw);
    expect(localStorage.getItem("agent-nexus-auto-clear-context")).toBe("on");
    fireEvent.click(screen.getByRole("switch", { name: "Clear context on its own when the cache is cold and context is high" }));
    expect(localStorage.getItem("agent-nexus-auto-clear-context")).toBe("off");
  });
});

describe("Sign-ins", () => {
  it("reads Keep accounts signed in from the CLI and writes a change back", async () => {
    mount("sign-ins");
    const sw = () => screen.getByRole("switch", { name: "Keep accounts signed in" }) as HTMLButtonElement;
    await waitFor(() => expect(sw().getAttribute("aria-checked")).toBe("true"));
    expect(sw().disabled).toBe(false);
    fireEvent.click(sw());
    await waitFor(() => expect(ipcMock.setKeepSignedIn).toHaveBeenCalledWith(false));
    expect(sw().getAttribute("aria-checked")).toBe("false");
    // The expiry reminder had no backend and is gone; the one coverage limit left is named.
    expect(screen.queryAllByTestId("unavailable-reason")).toHaveLength(0);
    expect(screen.queryByRole("combobox", { name: "Remind me before a sign-in expires" })).toBeNull();
    expect(screen.getByText(/Antigravity only on macOS/)).toBeTruthy();
    expect(screen.getByText("What Agent Nexus can't prevent")).toBeTruthy();
  });

  it("turns the switch back when the write fails", async () => {
    ipcMock.setKeepSignedIn.mockRejectedValueOnce(new Error("cli failed"));
    mount("sign-ins");
    const sw = () => screen.getByRole("switch", { name: "Keep accounts signed in" }) as HTMLButtonElement;
    await waitFor(() => expect(sw().getAttribute("aria-checked")).toBe("true"));
    fireEvent.click(sw());
    await waitFor(() => expect(sw().getAttribute("aria-checked")).toBe("true"));
    expect(ipcMock.setKeepSignedIn).toHaveBeenCalledWith(false);
  });
});

describe("Protection", () => {
  it("reads the pace suggestion from the CLI (on by default) and writes a change back", async () => {
    mount("protection");
    const sw = () => screen.getByRole("switch", { name: "Suggest a switch when accounts run at different paces" }) as HTMLButtonElement;
    await waitFor(() => expect(sw().disabled).toBe(false));
    expect(sw().getAttribute("aria-checked")).toBe("true");
    fireEvent.click(sw());
    await waitFor(() => expect(ipcMock.setPaceSuggest).toHaveBeenCalledWith(false));
    expect(sw().getAttribute("aria-checked")).toBe("false");
  });

  it("reads Let agent-config connect from the CLI (off by default) and writes a change back", async () => {
    ipcMock.getLinkAutoConnect.mockResolvedValue(false);
    mount("protection");
    const sw = () => screen.getByRole("switch", { name: "Let agent-config connect" }) as HTMLButtonElement;
    await waitFor(() => expect(sw().disabled).toBe(false));
    expect(sw().getAttribute("aria-checked")).toBe("false");
    fireEvent.click(sw());
    await waitFor(() => expect(ipcMock.setLinkAutoConnect).toHaveBeenCalledWith(true));
    expect(sw().getAttribute("aria-checked")).toBe("true");
  });

  it("reads who carries out moves from the CLI (the app by default) and writes `service` on", async () => {
    mount("protection");
    const sw = () => screen.getByRole("switch", { name: "Let the background service carry out moves" }) as HTMLButtonElement;
    await waitFor(() => expect(sw().disabled).toBe(false));
    expect(sw().getAttribute("aria-checked")).toBe("false");
    fireEvent.click(sw());
    await waitFor(() => expect(ipcMock.setLinkExecutor).toHaveBeenCalledWith("service"));
    expect(sw().getAttribute("aria-checked")).toBe("true");
  });

  it("reads Redeem Codex resets automatically from the CLI (off by default) and writes a change back", async () => {
    mount("protection");
    const sw = () => screen.getByRole("switch", { name: "Redeem Codex resets automatically" }) as HTMLButtonElement;
    await waitFor(() => expect(sw().disabled).toBe(false));
    expect(sw().getAttribute("aria-checked")).toBe("false");
    fireEvent.click(sw());
    await waitFor(() => expect(ipcMock.setCodexAutoReset).toHaveBeenCalledWith(true));
    expect(sw().getAttribute("aria-checked")).toBe("true");
  });

  it("reads the start strategy per tool and writes a change back", async () => {
    mount("protection");
    await waitFor(() => expect(ipcMock.getStrategy).toHaveBeenCalledWith("codex"));
    expect(ipcMock.getStrategy).toHaveBeenCalledWith("claude");
    expect(screen.getByText("Claude starts")).toBeTruthy();
    expect(screen.getByText("Codex starts")).toBeTruthy();
    const claude = () => screen.getByRole("combobox", { name: "Claude starts" }) as HTMLButtonElement;
    await waitFor(() => expect(claude().disabled).toBe(false));
    fireEvent.click(claude());
    expect(screen.getByRole("option", { name: /Always the preferred account/ })).toBeTruthy();
    fireEvent.click(screen.getByRole("option", { name: /Ask me/ }));
    await waitFor(() => expect(ipcMock.setStrategy).toHaveBeenCalledWith("claude", "ask"));
  });

  it("turns the auto-reset switch back when the write fails", async () => {
    ipcMock.setCodexAutoReset.mockRejectedValueOnce(new Error("cli failed"));
    mount("protection");
    const sw = () => screen.getByRole("switch", { name: "Redeem Codex resets automatically" }) as HTMLButtonElement;
    await waitFor(() => expect(sw().disabled).toBe(false));
    fireEvent.click(sw());
    await waitFor(() => expect(sw().getAttribute("aria-checked")).toBe("false"));
    expect(ipcMock.setCodexAutoReset).toHaveBeenCalledWith(true);
  });

  it("writes per-account protection and near-limit notifications", async () => {
    localStorage.setItem("agent-switch-autoswitch-global", "on");
    const setProtection = vi.fn(() => Promise.resolve());
    mount("protection", { setProtection });
    fireEvent.click(screen.getByRole("switch", { name: "Protect Claude · work" }));
    await waitFor(() => expect(setProtection).toHaveBeenCalledWith("claude:work", { enabled: false }));
    const perTool = await screen.findByRole("switch", { name: "Notify near limit for Claude" });
    expect(perTool.getAttribute("aria-checked")).toBe("true");
    fireEvent.click(screen.getByRole("switch", { name: "Notify near limit" }));
    await waitFor(() => expect(ipcMock.setAutoSwitch).toHaveBeenCalledWith("claude", false));
    expect(localStorage.getItem("agent-switch-autoswitch-global")).toBe("off");
  });

  it("Notify near limit says what it leaves on: the 75/90 % usage notices and each account's protection", async () => {
    mount("protection");
    expect(await screen.findByText(/usage notices at 75 % and 90 % and each account's protection warning are not affected/)).toBeTruthy();
  });

  it("fires the near-limit test notice only when the threshold write succeeded", async () => {
    localStorage.setItem("agent-switch-autoswitch-global", "on");
    mount("protection");
    const pick = async (value: string) => {
      fireEvent.click(await screen.findByRole("combobox", { name: "Near-limit notify threshold for Claude" }));
      fireEvent.click(screen.getByRole("option", { name: value }));
    };
    ipcMock.setAutoSwitch.mockRejectedValueOnce(new Error("nope"));
    await pick("80%");
    await waitFor(() => expect(ipcMock.setAutoSwitch).toHaveBeenCalledWith("claude", true, 80, "all"));
    await new Promise((r) => setTimeout(r, 0));
    expect(nearLimit.fireNearLimitIfCrossed).not.toHaveBeenCalled();
    ipcMock.setAutoSwitch.mockResolvedValueOnce(undefined);
    await pick("80%");
    await waitFor(() => expect(nearLimit.fireNearLimitIfCrossed).toHaveBeenCalledTimes(1));
  });

  it("describes Protect new accounts as the warning it is, not a pause", () => {
    mount("protection");
    expect(screen.queryByText(/Sessions pause at a safe point/)).toBeNull();
  });

  it("shows the values in force on its disabled controls", () => {
    mount("protection");
    // Unknown usage: no option is in force today, and the text says what happens instead.
    expect(screen.getAllByText(/no warning is sent while usage is unknown/).length).toBeGreaterThan(0);
    // No choice offered while no option is in force.
    expect(screen.queryByRole("radiogroup", { name: "When usage is unknown" })).toBeNull();
  });
});

describe("Protection: new accounts, continue after the reset, accounts without a readout", () => {
  it("reads the default for new accounts from the CLI and writes the switch and the threshold back", async () => {
    mount("protection");
    const sw = () => screen.getByRole("switch", { name: "Protect new accounts" }) as HTMLButtonElement;
    await waitFor(() => expect(sw().disabled).toBe(false));
    expect(sw().getAttribute("aria-checked")).toBe("true");
    fireEvent.click(sw());
    await waitFor(() => expect(ipcMock.setProtectionDefault).toHaveBeenCalledWith({ enabled: false }));
    await waitFor(() => expect(sw().getAttribute("aria-checked")).toBe("false"));
    fireEvent.click(screen.getByRole("combobox", { name: "Protect new accounts at" }));
    fireEvent.click(screen.getByRole("option", { name: /95 %/ }));
    await waitFor(() => expect(ipcMock.setProtectionDefault).toHaveBeenCalledWith({ thresholdPct: 95 }));
    expect(screen.queryByText(/not adjustable here yet/)).toBeNull();
  });

  it("keeps the new-accounts switch disabled while the CLI did not report the default", async () => {
    ipcMock.getProtectionDefault.mockRejectedValue(new Error("older CLI"));
    mount("protection");
    await waitFor(() => expect(ipcMock.getProtectionDefault).toHaveBeenCalled());
    expect((screen.getByRole("switch", { name: "Protect new accounts" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("Continue after the reset shows Claude's real wait (default = on) and writes every Claude profile", async () => {
    const vm = fixture({
      accounts: [
        acc("work", { protection: { enabled: true, thresholdPct: 98, hostWaits: "default" } }),
        acc("side", { protection: { enabled: true, thresholdPct: 98, hostWaits: "on" } }),
        acc("cx", { id: "codex:cx", tool: "codex", protection: { enabled: true, thresholdPct: 98, hostWaits: null } }),
      ],
    });
    mount("protection", {}, vm);
    const sw = screen.getByRole("switch", { name: "Continue after the reset" }) as HTMLButtonElement;
    expect(sw.disabled).toBe(false);
    expect(sw.getAttribute("aria-checked")).toBe("true");
    expect(screen.queryByText(/Needs the protection engine/)).toBeNull();
    fireEvent.click(sw);
    await waitFor(() => expect(ipcMock.setProtectionWaitAll).toHaveBeenCalledWith(false));
  });

  it("Continue after the reset says when the Claude accounts differ, and is disabled when none was read", () => {
    mount(
      "protection",
      {},
      fixture({
        accounts: [
          acc("work", { protection: { enabled: true, thresholdPct: 98, hostWaits: "off" } }),
          acc("side", { protection: { enabled: true, thresholdPct: 98, hostWaits: "default" } }),
        ],
      }),
    );
    expect(screen.getByText(/Differs between accounts: 1 waits? at the limit, 1 stops?/)).toBeTruthy();
    cleanup();
    mount("protection", {}, fixture({ accounts: [acc("work", { protection: { enabled: true, thresholdPct: 98 } })] }));
    expect((screen.getByRole("switch", { name: "Continue after the reset" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("draws no protection row for an account without a usage readout (Antigravity)", () => {
    mount("protection", {}, fixture({ accounts: [acc("work"), acc("MatneX", { id: "antigravity:MatneX", tool: "antigravity" })] }));
    expect(screen.getByRole("switch", { name: "Protect Claude · work" })).toBeTruthy();
    expect(screen.queryByRole("switch", { name: /Protect Antigravity/ })).toBeNull();
  });
});

describe("Distribution", () => {
  it("Starts without a project binding shows the real start strategy per tool and writes a change", async () => {
    mount("distribution");
    const claude = () => screen.getByRole("combobox", { name: "Claude starts" }) as HTMLButtonElement;
    await waitFor(() => expect(claude().disabled).toBe(false));
    expect(claude().textContent).toMatch(/Spread/);
    expect(screen.queryByText(/a plain start uses the default account/)).toBeNull();
    // No per-account session cap exists in the CLI: no permanently disabled picker for one.
    expect(screen.queryByRole("combobox", { name: "Sessions per account" })).toBeNull();
    fireEvent.click(claude());
    fireEvent.click(screen.getByRole("option", { name: /Ask me/ }));
    await waitFor(() => expect(ipcMock.setStrategy).toHaveBeenCalledWith("claude", "ask"));
  });

  it("Projects & pools uses the window's own navigation when it is given (v3)", () => {
    const open = vi.fn();
    render(
      <AcRoot>
        <ASProvider initial={fixture()} startScreen="settings" startSettingsTab="distribution" actions={() => ({})}>
          <DistributionSettings onProjectsAndPools={open} />
          <Where />
        </ASProvider>
      </AcRoot>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Folder rules & pools" }));
    expect(open).toHaveBeenCalledTimes(1);
    // The 2.11 store's screen is left alone: v3 never reads it.
    expect(screen.getByTestId("where").textContent).toMatch(/^settings\/distribution\//);
  });

  it("creates a suggested pool from tagged accounts", async () => {
    mount("distribution");
    fireEvent.click(screen.getByRole("button", { name: "Create pool" }));
    await waitFor(() => expect(ipcMock.addPoolMember).toHaveBeenCalledTimes(2));
    expect(ipcMock.createPool).toHaveBeenCalledWith("Work");
    fireEvent.click(screen.getByRole("button", { name: "Folder rules & pools" }));
    expect(screen.getByTestId("where").textContent).toBe("accounts/distribution/projects");
  });
});

describe("Notifications", () => {
  it("installs session hooks and reads context thresholds", async () => {
    mount("notifications");
    expect(await screen.findByText("A session's context window passing a threshold (80 %, 95 %).")).toBeTruthy();
    const mon = screen.getByRole("switch", { name: "Monitor Claude sessions" });
    fireEvent.click(mon);
    expect(ipcMock[mon.getAttribute("aria-checked") === "true" ? "installSessionHooks" : "uninstallSessionHooks"]).toHaveBeenCalled();
    fireEvent.click(screen.getByRole("switch", { name: "Desktop notifications" }));
    await waitFor(() => expect(ipcMock.setOsNotify).toHaveBeenCalledWith(true));
  });
});

describe("Notification alert types", () => {
  it("each switch says what it mutes, fetch failures start muted, and a change reaches the background service", async () => {
    mount("notifications");
    const fetch = await screen.findByRole("switch", { name: "Fetch failures" });
    expect(fetch.getAttribute("aria-checked")).toBe("false");
    expect(screen.getByText(/Session notices, limit asks, limit resets and protection notices always come through/)).toBeTruthy();
    const threshold = screen.getByRole("switch", { name: "Threshold crossings" });
    expect(threshold.getAttribute("aria-checked")).toBe("true");
    fireEvent.click(threshold);
    await waitFor(() => expect(ipcMock.setNoticeMutes).toHaveBeenCalledWith(["fetch", "threshold"]));
  });

  it("session events show the Monitor Claude sessions state, and there is no paused row", async () => {
    mount("notifications");
    const finished = await screen.findByRole("switch", { name: "A session finished" });
    expect(finished.getAttribute("aria-checked")).toBe("false");
    expect(screen.queryByText("A session paused")).toBeNull();
    fireEvent.click(screen.getByRole("switch", { name: "Monitor Claude sessions" }));
    expect(screen.getByRole("switch", { name: "A session finished" }).getAttribute("aria-checked")).toBe("true");
    expect(screen.getByRole("switch", { name: "A session continued after the reset" }).getAttribute("aria-checked")).toBe("true");
  });

  it("the pet's switches name notification kinds, not the desktop alert types", () => {
    mount("pet");
    expect(screen.getByRole("switch", { name: "Pet reacts to Warnings" })).toBeTruthy();
    expect(screen.queryByRole("switch", { name: "Pet reacts to Fetch failures" })).toBeNull();
  });
});

describe("Quiet hours", () => {
  it("turns quiet hours on at 22:00–07:00, moves an edge, and turns them off", async () => {
    mount("notifications");
    const sw = await screen.findByRole("switch", { name: "Quiet hours" });
    expect(screen.queryByLabelText("Quiet from")).toBeNull();
    fireEvent.click(sw);
    await waitFor(() => expect(ipcMock.setQuietHours).toHaveBeenCalledWith("22:00-07:00"));
    fireEvent.change(screen.getByLabelText("Quiet until"), { target: { value: "06:30" } });
    await waitFor(() => expect(ipcMock.setQuietHours).toHaveBeenLastCalledWith("22:00-06:30"));
    fireEvent.click(screen.getByRole("switch", { name: "Quiet hours" }));
    await waitFor(() => expect(ipcMock.setQuietHours).toHaveBeenLastCalledWith(null));
  });

  it("shows a stored window, and never saves an empty one", async () => {
    ipcMock.getQuietHours.mockResolvedValue("23:00-06:00");
    mount("notifications");
    expect(((await screen.findByLabelText("Quiet from")) as HTMLInputElement).value).toBe("23:00");
    fireEvent.change(screen.getByLabelText("Quiet until"), { target: { value: "23:00" } });
    expect(ipcMock.setQuietHours).not.toHaveBeenCalled();
    expect(screen.getByText("Start and end must differ.")).toBeTruthy();
  });
});

describe("Desktop pet", () => {
  it("shows the intro text verbatim and the pet grid", () => {
    mount("pet");
    expect(screen.getByText(PET_WELCOME)).toBeTruthy();
    expect(screen.getByRole("radiogroup", { name: "Pet" }).querySelectorAll('[role="radio"]')).toHaveLength(8);
    expect(screen.getByTitle("Agent 007 Switch")).toBeTruthy();
    fireEvent.click(screen.getByTitle("The CEO"));
    expect(screen.getByTitle("The CEO").getAttribute("aria-checked")).toBe("true");
  });
});

describe("Quit", () => {
  it("asks before quitting instead of quitting on the click", () => {
    const quit = vi.fn(() => Promise.resolve());
    function Overlay() {
      return <p data-testid="overlay">{useAS().overlay.kind}</p>;
    }
    render(
      <AcRoot>
        <ASProvider initial={fixture()} startScreen="settings" startSettingsTab="general" actions={() => ({ quit })}>
          <Settings />
          <Overlay />
        </ASProvider>
      </AcRoot>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Quit" }));
    expect(screen.getByTestId("overlay").textContent).toBe("quit");
    expect(quit).not.toHaveBeenCalled();
  });
});

describe("Advanced", () => {
  it("sets the guard and gates uninstall behind the typed word", async () => {
    const setGuard = vi.fn(() => Promise.resolve());
    const uninstall = vi.fn(() => Promise.resolve());
    const quit = vi.fn(() => Promise.resolve());
    mount("advanced", { setGuard, uninstall, quit });
    fireEvent.click(screen.getByRole("radio", { name: "Block" }));
    await waitFor(() => expect(setGuard).toHaveBeenCalledWith("block"));
    // No diagnostics export exists (doctor's report carries paths and account names): no dead Export button.
    expect(screen.queryByRole("button", { name: "Export" })).toBeNull();
    expect(screen.queryByText("Diagnostics")).toBeNull();
    const go = screen.getByRole("button", { name: /Uninstall Agent Nexus/ }) as HTMLButtonElement;
    expect(go.disabled).toBe(true);
    fireEvent.change(screen.getByPlaceholderText("uninstall"), { target: { value: "uninstall" } });
    expect(go.disabled).toBe(false);
    fireEvent.click(go);
    await waitFor(() => expect(quit).toHaveBeenCalled());
    expect(uninstall).toHaveBeenCalled();
  });
});

describe("Updates", () => {
  const upToDate = (current: string) => vi.fn(async () => ({ kind: "uptodate" as const, current, latest: current }));

  it("offers the restart for a version the update check installed while the app still runs the old one", async () => {
    setUpdateInstalledVersion("v1.0.1");
    const restart = vi.fn(() => Promise.resolve());
    mount("updates", { checkForUpdate: upToDate("1.0.0"), restart });
    const btn = await screen.findByRole("button", { name: /Restart now/ });
    fireEvent.click(btn);
    expect(restart).toHaveBeenCalledTimes(1);
  });

  describe("the manual update", () => {
    const release = { tag: "v1.0.1", name: "v1.0.1", url: "https://example.test/r", notes: "", publishedAt: "" };
    const available = () => vi.fn(async () => ({ kind: "available" as const, current: "1.0.0", release }));
    const ok = () => vi.fn(async () => ({ ok: true, output: "" }));

    it("refuses a withdrawn version and says why", async () => {
      const selfUpdate = ok();
      mount("updates", { checkForUpdate: available(), selfUpdate, withdrawnReason: vi.fn(async () => "breaks sign-in") });
      fireEvent.click(await screen.findByRole("button", { name: /Update to v1.0.1/ }));
      expect(await screen.findByText("This release was withdrawn and is not installed: breaks sign-in")).toBeTruthy();
      expect(selfUpdate).not.toHaveBeenCalled();
    });

    it("installs a version nothing withdraws", async () => {
      const selfUpdate = ok();
      const withdrawnReason = vi.fn(async () => null);
      mount("updates", { checkForUpdate: available(), selfUpdate, withdrawnReason });
      fireEvent.click(await screen.findByRole("button", { name: /Update to v1.0.1/ }));
      await waitFor(() => expect(selfUpdate).toHaveBeenCalledTimes(1));
      expect(selfUpdate).toHaveBeenCalledWith("v1.0.1");
      expect(withdrawnReason).toHaveBeenCalledWith(release);
    });

    it("installs on the user's click when the withdraw status cannot be read (the automatic path sends them here)", async () => {
      const selfUpdate = ok();
      mount("updates", { checkForUpdate: available(), selfUpdate, withdrawnReason: vi.fn(async () => Promise.reject(new Error("registry down"))) });
      fireEvent.click(await screen.findByRole("button", { name: /Update to v1.0.1/ }));
      await waitFor(() => expect(selfUpdate).toHaveBeenCalledTimes(1));
    });
  });

  it("offers no restart once the app runs that version, or when nothing was installed", async () => {
    setUpdateInstalledVersion("v1.0.1");
    mount("updates", { checkForUpdate: upToDate("1.0.1"), restart: vi.fn() });
    await screen.findByText(/on the latest version/);
    expect(screen.queryByRole("button", { name: /Restart now/ })).toBeNull();
    cleanup();
    setUpdateInstalledVersion("");
    mount("updates", { checkForUpdate: upToDate("1.0.0"), restart: vi.fn() });
    await screen.findByText(/on the latest version/);
    expect(screen.queryByRole("button", { name: /Restart now/ })).toBeNull();
  });
});
