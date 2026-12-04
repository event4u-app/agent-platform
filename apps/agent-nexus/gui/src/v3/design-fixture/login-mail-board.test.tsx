/** The canvas's login-mail board (owner, 2026-11-30): Settings › Login mail shows the real page on made-up
 *  mailboxes, reached by the same clicks as in the app. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { BOARDS } from "./embed.js";
import { Scene } from "./scene.js";

vi.mock("@xterm/xterm", () => ({
  Terminal: class {
    rows = 24;
    cols = 80;
    options = {};
    loadAddon() {}
    open() {}
    focus() {}
    onData() {}
    registerLinkProvider() {
      return { dispose() {} };
    }
    onRender() {
      return { dispose() {} };
    }
    write() {}
    dispose() {}
  },
}));
vi.mock("@xterm/addon-fit", () => ({ FitAddon: class { fit() {} } }));
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

afterEach(cleanup);

describe("the login-mail board", () => {
  it("opens Settings › Login mail with Mail on this Mac, an IMAP box and one that lost its sign-in", () => {
    expect(BOARDS["login-mail"].steps).toEqual([{ click: "Settings" }, { click: "Login mail" }]);
    render(<Scene />);
    fireEvent.click(screen.getByRole("button", { name: /^Settings/ }));
    fireEvent.click(screen.getByRole("button", { name: /^Login mail/ }));
    expect(document.querySelector('[data-mailbox="mail-app"]')?.textContent).toContain("me@example.com");
    expect(document.querySelector('[data-mailbox="imap-work"]')?.textContent).toContain("imap.example.com:993");
    expect(document.querySelector('[data-mailbox="imap-old"]')?.textContent).toContain("not signed in");
  });
});
