vi.mock("@tauri-apps/plugin-shell", () => ({ open: vi.fn() }));
vi.mock("../cli-command.js", () => ({ Command: { create: vi.fn(() => ({ execute: async () => ({ code: 1, stdout: "", stderr: "fake" }), spawn: async () => ({}) })) } }));
vi.mock("@tauri-apps/api/webviewWindow", () => ({ getCurrentWebviewWindow: () => ({ label: "tray", onFocusChanged: async () => () => {} }) }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => null) }));
vi.mock("@tauri-apps/plugin-autostart", () => ({ enable: vi.fn(), disable: vi.fn(), isEnabled: vi.fn(async () => false) }));
vi.mock("@tauri-apps/api/path", () => ({ homeDir: async () => "/Users/x" }));

import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, renderHook, screen, waitFor } from "@testing-library/react";
import { CliLacksCommand, type BrowserListJson } from "../ipc.js";
import { TrayAccount, type LimitAccount } from "./limits.js";
import { setLangForTests } from "../i18n/index.js";
import { seatProblem, webMenuItems, webTitle, WebSeatsContext } from "./web-seat.js";
import { useTrayWeb } from "./adapter/V3TrayApp.js";
import { useNewSwarm } from "./adapter/swarms.js";
import { OpenInSettings } from "./settings.js";
import { onWindows } from "./platform.js";

vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
afterEach(cleanup);

const NOW = 1_800_000_000_000;
const limit: LimitAccount = { key: "claude:work", tool: "claude", name: "work", color: "blue", protect: 98, next: false, signIn: false, checkedMs: NOW, windows: [{ label: "5h", used: 10, resetsAtMs: null, pace: null }], identity: "w@example.test" };
const list: BrowserListJson = { seats: [], browsers: [] };

function TrayRow({ read, tick = 0 }: { read: () => Promise<BrowserListJson>; tick?: number }) {
  const web = useTrayWeb(read, tick);
  return (
    <WebSeatsContext.Provider value={web}>
      <TrayAccount a={limit} nowMs={NOW} onOpen={() => {}} onSignIn={() => {}} />
    </WebSeatsContext.Provider>
  );
}

describe("tray globe on an older CLI", () => {
  it("is not drawn when `browser list` is lacking, and not before it answered", async () => {
    let reject!: (e: unknown) => void;
    const { container } = render(<TrayRow read={() => new Promise((_, r) => (reject = r))} />);
    expect(container.querySelector("[data-web-button]")).toBeNull();
    await act(async () => reject(new CliLacksCommand("browser list")));
    expect(container.querySelector("[data-web-button]")).toBeNull();
  });
  it("is drawn after the CLI is upgraded: the tray's next refresh asks again while it was lacking", async () => {
    const read = vi.fn<() => Promise<BrowserListJson>>().mockRejectedValueOnce(new CliLacksCommand("browser list")).mockResolvedValue(list);
    const view = (tick: number) => <TrayRow read={read} tick={tick} />;
    const { container, rerender } = render(view(0));
    await act(async () => {});
    expect(read).toHaveBeenCalledTimes(1);
    expect(container.querySelector("[data-web-button]")).toBeNull();
    rerender(view(1));
    await waitFor(() => expect(container.querySelector("[data-web-button]")).not.toBeNull());
    expect(read).toHaveBeenCalledTimes(2);
    // Once drawn it is not asked again.
    rerender(view(2));
    await act(async () => {});
    expect(read).toHaveBeenCalledTimes(2);
  });
  it("is drawn once the list answered", async () => {
    const { container } = render(<TrayRow read={async () => list} />);
    await waitFor(() => expect(container.querySelector("[data-web-button]")).not.toBeNull());
  });
  it("is drawn after another failure: the main window shows that error", async () => {
    const { container } = render(<TrayRow read={async () => Promise.reject(new Error("boom"))} />);
    await waitFor(() => expect(container.querySelector("[data-web-button]")).not.toBeNull());
  });
});

describe("useNewSwarm", () => {
  const swarms = { swarms: [] } as never;
  it("is not offered before swarm list answered, then offered", async () => {
    let ok!: (v: never) => void;
    const { result } = renderHook(() => useNewSwarm(() => new Promise((r) => (ok = r))));
    expect(result.current).toBe(false);
    await act(async () => ok(swarms));
    expect(result.current).toBe(true);
  });
  it("stays not offered on a CLI without swarm", async () => {
    const { result } = renderHook(() => useNewSwarm(() => Promise.reject(new CliLacksCommand("swarm list"))));
    await act(async () => {});
    expect(result.current).toBe(false);
  });
  it("is offered after another error", async () => {
    const { result } = renderHook(() => useNewSwarm(() => Promise.reject(new Error("boom"))));
    await waitFor(() => expect(result.current).toBe(true));
  });
});

describe("account-browser switch per platform", () => {
  const props = { targets: [], defaultTarget: null, perRepo: {}, focusTerminal: true, linksAsAccount: false, on: { setDefault() {}, focusTerminal() {}, linksAsAccount() {} } };
  const SW = "Open a session's links in its account's browser";
  it("is not offered on Windows", () => {
    render(<OpenInSettings {...props} windows />);
    expect(screen.queryByRole("switch", { name: SW })).toBeNull();
  });
  it("is offered on macOS and Linux", () => {
    render(<OpenInSettings {...props} windows={false} />);
    expect(screen.getByRole("switch", { name: SW })).toBeTruthy();
  });
  it("detects Windows from the user agent", () => {
    expect(onWindows("Mozilla/5.0 (Windows NT 10.0; Win64; x64)")).toBe(true);
    expect(onWindows("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15)")).toBe(false);
    expect(onWindows("Mozilla/5.0 (X11; Linux x86_64)")).toBe(false);
  });
});

describe("the account-browser texts in a German window", () => {
  const props = { targets: [], defaultTarget: null, perRepo: {}, focusTerminal: true, linksAsAccount: false, windows: false, on: { setDefault() {}, focusTerminal() {}, linksAsAccount() {} } };
  const de = (fn: () => void) => {
    setLangForTests("de");
    try {
      fn();
    } finally {
      setLangForTests("en");
    }
  };
  it("the Settings switch row (title, description, switch label) is German", () =>
    de(() => {
      render(<OpenInSettings {...props} />);
      const sw = screen.getByRole("switch", { name: "Links einer Sitzung im Browser ihres Kontos öffnen" });
      expect(sw).toBeTruthy();
      expect(screen.getByText(/Der Pull Request und die Checks einer Sitzung öffnen sich/)).toBeTruthy();
      expect(screen.queryByText("Open a session's links in its account's browser")).toBeNull();
    }));
  it("the globe's hover title is German in every state", () =>
    de(() => {
      expect(webTitle("claude", "w@x", undefined)).toBe("claude.ai als w@x öffnen");
      expect(webTitle("claude", "w@x", { kind: "none" })).toBe("claude.ai als w@x öffnen\nNoch kein Browser gewählt — öffnet „Browser für dieses Konto“");
      expect(webTitle("claude", "w@x", { kind: "missing", why: "x" })).toBe("claude.ai als w@x öffnen\nx — öffnet „Browser für dieses Konto“");
      expect(webTitle("claude", "w@x", { kind: "ready", browser: "chrome", witnessed: false })).toBe("claude.ai als w@x öffnen\nHier noch nicht angemeldet");
      expect(webTitle("other", "w@x", undefined)).toBe("das Web als w@x öffnen");
    }));
  it("the globe's context menu is German", () =>
    de(() => {
      const labels = webMenuItems({ kind: "ready", browser: "chrome", witnessed: true }, () => {}).filter((i) => !("divider" in i && i.divider)).map((i) => i.label);
      expect(labels).toEqual(["Nutzungsseite öffnen", "In neuem Fenster öffnen", "Erneut anmelden", "Browser für dieses Konto…"]);
      expect(seatProblem({ problems: [{ code: "own-folder-missing" }] } as never)).toBe("Der eigene Browser-Ordner ist weg");
    }));
});
