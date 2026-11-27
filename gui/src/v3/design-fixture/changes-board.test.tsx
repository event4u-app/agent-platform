/** The canvas's Changes board (owner, 2026-11-27): a session pushed without a PR shows the
 *  dot on its Changes button, and the Changes window offers Create PR — no strip above the session. */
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

describe("the Changes board", () => {
  it("its steps reach the Changes window, which names the commits and offers Create PR", () => {
    render(<Scene />);
    for (const s of BOARDS["changes-pr"].steps ?? []) {
      if (!("click" in s)) continue;
      fireEvent.click(screen.getAllByRole("button", { name: new RegExp(s.click.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")) })[0]);
    }
    expect(screen.getByText("8 commits on dev/v3 without a PR")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Create PR…" })).toBeTruthy();
    expect(screen.queryByRole("alert", { name: /without a PR/ })).toBeNull();
  });
});
