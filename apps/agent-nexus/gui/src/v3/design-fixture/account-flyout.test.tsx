/**
 * The canvas renders the real window; Accounts › More opens the account's profile flyout there too,
 * as it does in the app (owner, 2026-11-26).
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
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

describe("the canvas's Accounts page", () => {
  it("More opens that account's profile flyout", () => {
    render(<Scene />);
    fireEvent.click(screen.getAllByRole("button", { name: "Accounts" })[0]);
    expect(screen.getAllByText("work@example.com").length).toBeGreaterThan(0);
    fireEvent.click(screen.getAllByRole("button", { name: "More" })[0]);
    const sheet = screen.getByRole("dialog");
    expect(within(sheet).getAllByText(/work/).length).toBeGreaterThan(0);
  });
});
