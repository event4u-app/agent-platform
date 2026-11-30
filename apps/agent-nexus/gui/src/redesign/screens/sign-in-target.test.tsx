/** Where a sign-in from the app opens (owner, 2026-11-29): Agent Switch's own sign-in window by default. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

vi.mock("../../ipc.js", async (orig) => ({ ...(await orig<typeof import("../../ipc.js")>()), listBrowsers: vi.fn(async () => [{ id: "safari", name: "Safari" }, { id: "chrome", name: "Google Chrome", isolatable: true }]), listProfiles: vi.fn(async () => []) }));

import { APP_WINDOW, DEFAULT_BROWSER_ID, loginArgs, reloginArgs } from "../../ipc.js";
import { LoginBrowserField, useLoginBrowser } from "./reauth.js";

const store = new Map<string, string>();
vi.stubGlobal("localStorage", { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k), clear: () => store.clear() });

afterEach(() => {
  cleanup();
  store.clear();
});

describe("sign-in target → CLI arguments", () => {
  it("the window adds nothing (the CLI's default from the app); the default browser asks for it; a browser is named", () => {
    expect(reloginArgs("claude", "work", APP_WINDOW)).toEqual(["login", "work", "--provider", "claude"]);
    expect(reloginArgs("claude", "work")).toEqual(["login", "work", "--provider", "claude"]);
    expect(reloginArgs("claude", "work", DEFAULT_BROWSER_ID)).toEqual(["login", "work", "--provider", "claude", "--window", "browser"]);
    expect(reloginArgs("claude", "work", "chrome", true)).toEqual(["login", "work", "--provider", "claude", "--browser", "chrome", "--isolated"]);
    expect(loginArgs("claude", "new", "safari")).toEqual(["add", "new", "--provider", "claude", "--browser", "safari"]);
    expect(reloginArgs("claude", "work", "x; rm -rf /")).toEqual(["login", "work", "--provider", "claude", "--window", "browser"]);
  });
});

function Field() {
  const login = useLoginBrowser("claude");
  return (
    <>
      <LoginBrowserField tool="claude" login={login} />
      <output data-testid="target">{login.browser}</output>
    </>
  );
}

describe("the sign-in dialog's picker", () => {
  it("opens on Agent Switch's window; a browser picked is remembered", async () => {
    render(<Field />);
    expect(screen.getByTestId("target").textContent).toBe(APP_WINDOW);
    expect(await screen.findByText("Agent Switch (sign-in window)")).toBeTruthy();
    cleanup();
    localStorage.setItem("agent-switch-login-target", "safari");
    render(<Field />);
    await screen.findByText("Safari");
    expect(screen.getByTestId("target").textContent).toBe("safari");
  });

  it("a browser remembered under the old key does not carry over", () => {
    localStorage.setItem("agent-switch-login-browser", "safari");
    render(<Field />);
    expect(screen.getByTestId("target").textContent).toBe(APP_WINDOW);
  });
});
